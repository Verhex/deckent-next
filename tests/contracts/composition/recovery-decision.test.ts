import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RECOVERY_POLICY_SEED, freezeRecoveryPolicy, loadRecoveryPolicy, type AttemptIdentity } from '#domain/index.js';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { executeRuntimeApplicationOperation, modelInvocationRequestDigest, modelInvocationResponseContentDescriptor, modelInvocationTargetId, providerSpendQuoteDigest, parseRuntimeServiceResponse, runProposalDigest, RUNTIME_SERVICE_SCHEMA_VERSION } from '#engine/index.js';
import { createMcpServer } from '#surfaces/core/mcp/index.js';
import { openLocalIntegrityAuthority, openSqliteInventoryReader, openSqliteAttemptStore, openSqliteModelInvocationStore, readLocalOsIdentity, type SqliteAttemptStore } from '#adapters/index.js';
import { SqliteRunProposals } from '#adapters/core/run-proposal-store/index.js';
import { openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { clearConfigCache, loadConfig } from '#platform/index.js';
import { prepareConfiguredRecovery } from '#composition/core/runs/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { applyModelCatalog, inspectRun, proposeRun } from '../../../src/index.js';
import { brainProviderFixture } from '../support/brain-provider.js';
import { admitRunAttempts } from '../support/admission.js';
import { custodyOrDockerProfiles, dispatchAdmission, dockerDispatchProfile, grantTestLaunch } from '../support/custody.js';
import { proposalFixture } from '../support/run-proposal.js';
import { renderRunInspect } from '#surfaces/core/cli-run/index.js';
import { LEDGER_OPTIONS, LOST_TIMING, loseAttempt, sealDetection } from '../support/lost-task.js';

// S6R-5 through the real composition (config, policy file, ledger, S2 role registry, catalog, model invocation and spend ledger, audit chain): the
// recovery pass decides a sealed lost-worker case under the composition-root recovery principal. Only the provider's HTTP effect is the brain-provider
// fixture's bounded in-memory fake — no model is called. Models, makers and prices are synthetic catalog data.
beforeEach(context => { if (process.platform === 'win32') context.skip('LOCAL_OS_PRINCIPAL_UNSUPPORTED: configured policy/integrity flows require a verified POSIX UID'); });
const fixtures: Awaited<ReturnType<typeof brainProviderFixture>>[] = [], stores: SqliteAttemptStore[] = [];
afterEach(async () => { for (const store of stores.splice(0)) store.close(); await Promise.all(fixtures.splice(0).map(f => f.close())); });
const CHANNEL = 'test-operator', modelId = 'vendor/model';
const roles = { schemaVersion: 1, overlays: [{ schemaVersion: 1, revision: 'fixture-recovery-roles', roles: [],
  models: [{ channelId: CHANNEL, modelId, version: 1, tier: 'frontier', roles: ['brain', 'recovery-decision'] }], exceptions: [] }] };
type Choice = Record<string, unknown>;

async function setup(input: { mode: 'shadow' | 'live'; invokeGrant?: boolean; choice?: Choice; roles?: unknown; frozen?: 'shadow' | 'live'; wouldStop?: boolean; dockerVersion?: 2 | 3; ceiling?: number; legacy?: boolean }) {
  const f = await brainProviderFixture({ response: '', modelRoles: input.roles ?? roles, maxOutputTokens: 1024, ...(input.ceiling === undefined ? {} : { standing: true }) }); fixtures.push(f);
  const local = readLocalOsIdentity(), person = { issuer: local.issuer, subject: local.subject }, recoveryRef = { issuer: `${person.issuer}/recovery`, subject: person.subject };
  const config = JSON.parse(await readFile(join(f.project, '.deckent/config.json'), 'utf8')) as Record<string, unknown>;
  await writeFile(join(f.project, '.deckent/config.json'), JSON.stringify({ ...config, runRuntime: { recovery: { mode: input.mode } } })); clearConfigCache();
  const policy = JSON.parse(await readFile(join(f.data, 'policy.json'), 'utf8')) as { grants: object[] };
  const grant = (id: string, principals: object[], kind: string, actions: string[], ids: 'all' | string[] = 'all') => ({ id, effect: 'allow', actions, scopes: ['s'], principals, resource: { kind, ids } });
  policy.grants.push({ ...grant('person-catalog', [person], 'model-activation', ['activate', 'inspect']), scopes: 'all' }, grant('person-hold', [person], 'run', ['cancel']), grant('recovery-standing', [person], 'recovery-action', ['apply'], ['continue-new-attempt']),
    ...(input.invokeGrant === false ? [] : [grant('recovery-model', [recoveryRef], 'model-invocation', ['invoke'], [modelInvocationTargetId(f.reference)])]));
  await writeFile(join(f.data, 'policy.json'), JSON.stringify(policy), { mode: 0o600 });
  // The catalog row of the fixture channel: its billing axis is catalog data (per-token here: metered, no consent needed).
  const seed = JSON.parse(await readFile(new URL('../../../assets/model-catalog/anthropic-api.json', import.meta.url), 'utf8')) as { providers: { id: string; models: Record<string, unknown>[] }[] };
  const model = { ...seed.providers[0]!.models[0]!, id: modelId, nativeId: modelId, channelModelId: modelId, canonicalModelId: modelId, vendorId: 'maker-b' };
  await applyModelCatalog(f.project, { schemaVersion: 1, commandId: 'register-recovery', scopeId: 's', action: 'register',
    catalog: { ...seed, revision: 'fixture-recovery-catalog', recommendedActivations: [], providers: [{ ...seed.providers[0]!, id: f.reference.providerId, models: [model] }] } }, f.options);
  // One Run admitted with frozen recovery bounds whose only Attempt was lost and released with an exit proof; the Nervous detection sealed with the installation key.
  const store = await openSqliteAttemptStore(f.path, LEDGER_OPTIONS, LOST_TIMING, 'forbid', custodyOrDockerProfiles); stores.push(store);
  const { layout } = await openConfiguredAttemptStore(f.project, f.options).then(opened => { opened.store.close(); return opened; });
  const identity: AttemptIdentity = { scopeId: 's', runId: input.ceiling === undefined ? 'lost-run' : 'r', taskId: 'task', attemptId: 'attempt-1', layoutRevision: layout.revision, generation: 1 };
  // The dispatch record the real composition port reads: today's Docker profile (v3, isolation block) unless a case asks for a pre-alpha.56 v2 record.
  const profile = dockerDispatchProfile(input.dockerVersion ?? 3);
  if (input.ceiling !== undefined) {
    // A metered job through the real proposal, policy, admission and Run transaction; only its worker is a ledger fixture.
    const proposal = { ...proposalFixture('business', { id: local.id, ...person }), budgetCeiling: { currency: 'USD', limitMinorUnits: input.ceiling } };
    if (input.legacy) {
      // What an older release left between recording and admission: a proposal whose card said that only admission checks the limit.
      const { proposal: { binding } } = await proposeRun(f.project, { ...proposal, commandId: 'twin', proposalId: 'twin', runId: 'twin' }, f.options), digest = runProposalDigest(proposal);
      const db = openSqliteLedger(f.path, LEDGER_OPTIONS, 'forbid');
      try { await new SqliteRunProposals(db).recordProposal({ schemaVersion: 1, proposal, digest, revision: 0, recordedAt: binding.admission!.budget!.checkedAt, status: 'recorded', reason: null, approval: null, authority: null,
        binding: { ...binding, proposalId: proposal.proposalId, digest, admission: { ...binding.admission!, budgetSemantics: 'admission-check-only' } } }); } finally { db.close(); }
    }
    const proposed = await proposeRun(f.project, proposal, f.options);
    expect(proposed).toMatchObject({ proposal: { status: 'accepted', reason: null }, runtimeTotalSpendEnforced: !input.legacy });
    const run = (await store.loadRun('s', 'r'))!;
    await store.reserveRunTasks({ commandId: 'reserve:r', actor: { id: 'fixture', issuer: 'test', subject: 'service' }, scopeId: 's', runId: 'r', expectedRevision: run.revision, now: Date.now(), identities: [identity] });
  } else await admitRunAttempts(store, [identity], { recovery: freezeRecoveryPolicy(loadRecoveryPolicy(RECOVERY_POLICY_SEED), input.frozen ?? input.mode, ['task']) });
  if (input.wouldStop) { const claim = { request: { protocolVersion: 1 as const, identity, workspace: f.data, argv: ['fixture'] }, owner: 'owner-attempt-1' };
    await store.claimDispatch(dispatchAdmission(claim, profile)); await grantTestLaunch(store, claim); } else await loseAttempt(store, f.data, identity, undefined, undefined, profile);
  const integrity = await openLocalIntegrityAuthority(layout, (await loadConfig(f.project, f.options)).approvals.keyFile, true);
  const caseId = await sealDetection(f.path, identity, 'launcher-dead-orphan', integrity, input.wouldStop ? 'shadow-only' : 'execute');
  f.setOutput(body => { const messages = (JSON.parse(body) as { messages: { content: string }[] }).messages, user = JSON.parse(messages.at(-1)!.content) as { caseId: string; evidenceDigest: string };
    return JSON.stringify({ schemaVersion: 1, caseId: user.caseId, evidenceDigest: user.evidenceDigest, action: 'continue-new-attempt', causeClass: 'infra-transient',
      rationale: 'The launcher died; nothing is open.', nextAttemptNote: 'previous-attempt-launcher-died', ...input.choice }); });
  const rows = (sql: string) => { const db = new DatabaseSync(f.path, { readOnly: true }); try { return db.prepare(sql).all(); } finally { db.close(); } };
  const sealed = () => rows("SELECT record FROM audit_events WHERE kind='recovery-decision' ORDER BY sequence").map(row => JSON.parse(String(row['record'])).event);
  return { f, store, identity, caseId, sealed, rows, recoveryRef };
}

it('off loads nothing; live decides the released case once under the recovery principal, seals it, continues the task; a restarted pass replays without a call', async () => {
  expect(prepareConfiguredRecovery('/nowhere', {}, 'off')).toBeNull();
  const h = await setup({ mode: 'live' });
  expect(await prepareConfiguredRecovery(h.f.project, h.f.options, 'live')!.run('s')).toEqual([expect.objectContaining({ kind: 'continued', replay: false })]);
  expect(h.f.posts).toBe(1);
  const [event] = h.sealed();
  expect(event).toMatchObject({ principal: h.recoveryRef, subject: { kind: 'recovery-decision', caseId: h.caseId, mode: 'live', action: 'continue-new-attempt',
    note: 'previous-attempt-launcher-died', model: { channelId: CHANNEL, modelId, template: { id: 'recovery-decision', version: 2 } } } });
  expect(event.subject.model.invocationId).toEqual(expect.any(String));
  // A Run created without a proposal has no approved limit, but its paid call still names the job.
  expect(spend(h).reservations.map(row => row.descriptor.source)).toEqual([expect.objectContaining({ runId: 'lost-run', attemptId: 'attempt-1', proposalDigest: null })]);
  const run = (await h.store.loadRun('s', 'lost-run'))!;
  expect(run.progress[0]).toMatchObject({ phase: 'pending', unresolvedEffects: false });
  expect(run.previousBindings).toEqual([expect.objectContaining({ observedKind: 'lost', recoveryContext: { note: 'previous-attempt-launcher-died', facts: [] } })]);
  // The provider saw only the typed evidence projection: no policy, principal or path.
  expect(h.f.bodies[0]).not.toMatch(/policy|recovery-standing|\/home|\/tmp/u);
  // A restart: a fresh pass re-reads the detections from the start; the sealed, applied case replays, nothing is sent again.
  expect(await prepareConfiguredRecovery(h.f.project, h.f.options, 'live')!.run('s')).toEqual([expect.objectContaining({ kind: 'continued', replay: true })]);
  expect(h.f.posts).toBe(1); expect(h.sealed()).toHaveLength(1);
  // The lost generation has a dispatch. Its reserved replacement has none, so it must not hide resume.
  const actor = { id: 'fixture', issuer: 'test', subject: 'service' }, replacement = { ...h.identity, generation: 2, attemptId: 'attempt-2' };
  const reserved = await h.store.reserveRunTasks({ actor, commandId: 'reserve-next', scopeId: 's', runId: 'lost-run',
    expectedRevision: run.revision, now: Date.now(), identities: [replacement] });
  await h.store.commitRunLifecycle({ schemaVersion: 1, scopeId: 's', runId: 'lost-run', action: 'park-progression', commandId: 'park-next',
    failureCode: 'NATIVE_WORKER_PREPARATION_BUSY', actor: readLocalOsIdentity(), expectedRevision: reserved.snapshot.revision, now: Date.now(), timeoutMs: 1000 }, () => {});
  expect(h.rows("SELECT attempt_id FROM dispatches WHERE scope_id='s'")).toEqual([{ attempt_id: h.identity.attemptId }]);
  const reader = await openSqliteInventoryReader(h.f.path, { busyTimeoutMs: LEDGER_OPTIONS.busyTimeoutMs });
  try { expect((await reader.loadRunPoolEvidence('s', 'lost-run')).activeDispatch).toBe(false); } finally { reader.close(); }
});

it('without the recovery principal\'s model grant the call is refused before any provider effect: sealed escalation with the typed reason, the Run held for a person', async () => {
  const h = await setup({ mode: 'live', invokeGrant: false });
  expect(await prepareConfiguredRecovery(h.f.project, h.f.options, 'live')!.run('s')).toEqual([expect.objectContaining({ kind: 'escalated', case: expect.objectContaining({
    decision: { action: 'escalate-human', code: 'model-failed' } }) })]);
  expect(h.f.posts).toBe(0);
  expect(h.sealed().map(event => [event.subject.code, event.subject.failure])).toEqual([['model-failed', 'POLICY_DENIED']]);
  expect((await h.store.loadRun('s', 'lost-run'))!.state).toMatchObject({ kind: 'parked', holdSource: 'nervous' });
});

it('alpha.56 D2: a lost Attempt whose dispatch record predates the isolation block (Docker v2) is held for a person through the real port, no model call', async () => {
  const h = await setup({ mode: 'live', dockerVersion: 2 });
  expect(await prepareConfiguredRecovery(h.f.project, h.f.options, 'live')!.run('s')).toEqual([expect.objectContaining({ kind: 'escalated', case: expect.objectContaining({
    decision: { action: 'escalate-human', code: 'isolation-unproven' } }) })]);
  expect(h.f.posts).toBe(0); expect(h.sealed().map(event => [event.subject.code, event.subject.model])).toEqual([['isolation-unproven', null]]);
  expect((await h.store.loadRun('s', 'lost-run'))!.state).toMatchObject({ kind: 'parked', holdSource: 'nervous' });
});

it('no active recovery-decision role row: escalated without a model call (the Brain role alone never decides recovery)', async () => {
  const h = await setup({ mode: 'live', roles: { schemaVersion: 1, overlays: [{ schemaVersion: 1, revision: 'fixture-brain-only', roles: [],
    models: [{ channelId: CHANNEL, modelId, version: 1, tier: 'frontier', roles: ['brain'] }], exceptions: [] }] } });
  expect(await prepareConfiguredRecovery(h.f.project, h.f.options, 'live')!.run('s')).toEqual([expect.objectContaining({ kind: 'escalated' })]);
  expect(h.f.posts).toBe(0); expect(h.sealed().map(event => event.subject.code)).toEqual(['no-eligible-model']);
});

it('shadow: the model is asked once on the real case, the decision sealed, and the Run, its case table and its custody stay exactly as they were', async () => {
  const h = await setup({ mode: 'shadow', frozen: 'live' }), before = await h.store.loadRun('s', 'lost-run');
  expect(await prepareConfiguredRecovery(h.f.project, h.f.options, 'shadow')!.run('s')).toEqual([{ kind: 'shadow', action: 'continue-new-attempt', code: null, replay: false }]);
  expect(h.f.posts).toBe(1); expect(h.sealed().map(event => event.subject.mode)).toEqual(['shadow']);
  expect(await h.store.loadRun('s', 'lost-run')).toEqual(before); expect(h.rows('SELECT count(*) AS n FROM recovery_cases')).toEqual([{ n: 0 }]);
  // alpha.56 R2 (R-DESIGN §2 G1, Q-A6): BUD4 — the shadow call is no Run's spend: no Run is bound to it and no Run quota wait opens (the Run is unchanged above).
  expect(h.rows('SELECT count(*) AS n FROM run_quota_waits')).toEqual([{ n: 0 }]);
  // S9 — it is the installation's spend on the receipted invocation path: exactly one provider spend reservation, under the sealed call's invocation.
  expect(h.rows('SELECT invocation_id FROM model_invocation_spend_reservations')).toEqual([{ invocation_id: h.sealed()[0].subject.model.invocationId }]);
  expect(spend(h).reservations[0].descriptor).not.toHaveProperty('source');
  expect(await prepareConfiguredRecovery(h.f.project, h.f.options, 'shadow')!.run('s')).toEqual([{ kind: 'shadow', action: 'continue-new-attempt', code: null, replay: true }]);
  expect(h.f.posts).toBe(1);
});

it('alpha.56 G1: a shadow-only stop detection (Nervous in shadow stopped nothing) reaches the decision as would-stop input; nothing changes', async () => {
  const h = await setup({ mode: 'live', wouldStop: true }), before = await h.store.loadRun('s', 'lost-run');
  expect(await prepareConfiguredRecovery(h.f.project, h.f.options, 'live')!.run('s')).toEqual([{ kind: 'shadow', action: 'continue-new-attempt', code: null, replay: false }]);
  expect(h.f.posts).toBe(1);
  expect(spend(h).reservations.map(row => 'source' in row.descriptor)).toEqual([false]); // decided as shadow under a live setting: still no job's money
  expect(h.sealed().map(event => [event.subject.mode, event.subject.basis, event.subject.terminationReceiptId])).toEqual([['shadow', 'would-stop', null]]);
  expect(await h.store.loadRun('s', 'lost-run')).toEqual(before); expect(h.rows('SELECT count(*) AS n FROM recovery_cases')).toEqual([{ n: 0 }]);
});

const spend = (h: Awaited<ReturnType<typeof setup>>) => ({ reservations: h.rows('SELECT record FROM model_invocation_spend_reservations').map(row => JSON.parse(String(row['record']))),
  accounts: h.rows('SELECT record FROM provider_spend_accounts'), allocations: h.rows('SELECT * FROM model_invocation_allocations'), invocations: h.rows('SELECT invocation_id FROM model_invocations') });
const view = (h: Awaited<ReturnType<typeof setup>>) => inspectRun(h.f.project, { schemaVersion: 1, scopeId: 's', runId: 'r' }, h.f.options);

it('a paid call for a job stops at the limit its card approved: exactly at it the call is sent, one unit below nothing is reserved or sent and the job waits', async () => {
  const wide = await setup({ mode: 'live', ceiling: 200 });
  expect(await prepareConfiguredRecovery(wide.f.project, wide.f.options, 'live')!.run('s')).toEqual([expect.objectContaining({ kind: 'continued' })]);
  const run = (await wide.store.loadRun('s', 'r'))!, [paid] = spend(wide).reservations, maximum = paid.descriptor.quote.maxChargeMinorUnits as number;
  expect(run.proposal!.admission!.budgetSemantics).toBe('run-ceiling');
  const { layoutRevision: _layout, ...attempt } = wide.identity; void _layout;
  expect(paid.descriptor).toMatchObject({ schemaVersion: 2, source: { ...attempt, proposalDigest: run.proposal!.digest } });
  expect(maximum).toBeGreaterThan(0);
  expect((await view(wide)).spending).toMatchObject({ enforced: true, currency: 'USD', limitMinorUnits: 200, heldMinorUnits: 0, settledExactMinorUnits: paid.measurement?.exactMinorUnits ?? String(paid.disposition.amountMinorUnits) });

  const exact = await setup({ mode: 'live', ceiling: maximum });
  expect(await prepareConfiguredRecovery(exact.f.project, exact.f.options, 'live')!.run('s')).toEqual([expect.objectContaining({ kind: 'continued' })]);
  expect(exact.f.posts).toBe(1);

  const short = await setup({ mode: 'live', ceiling: maximum - 1 }), before = spend(short);
  expect(await prepareConfiguredRecovery(short.f.project, short.f.options, 'live')!.run('s')).toEqual([expect.objectContaining({ kind: 'escalated',
    case: expect.objectContaining({ decision: { action: 'escalate-human', code: 'spending-limit' } }) })]);
  expect(short.f.posts).toBe(0); expect(spend(short)).toEqual(before);
  // No model answered or was asked, so the refusal does not feed the breaker other jobs share.
  expect(short.sealed().map(event => [event.subject.code, event.subject.failure, event.subject.model])).toEqual([['spending-limit', 'PROVIDER_SPEND_RUN_CEILING', null]]);
  const held = (await short.store.loadRun('s', 'r'))!;
  expect(held.state).toMatchObject({ kind: 'parked', holdSource: 'nervous' });
  const shown = await view(short), en = renderRunInspect(shown, 'en', false), tr = renderRunInspect(shown, 'tr', false);
  expect(shown.spending).toEqual({ enforced: true, currency: 'USD', limitMinorUnits: maximum - 1, settledExactMinorUnits: '0', settledMinorUnits: 0, heldMinorUnits: 0, remainingMinorUnits: maximum - 1 });
  // The same figures cross the service operation and MCP as the client receives them.
  const query = { schemaVersion: 1 as const, scopeId: 's', runId: 'r' }, inspectR = () => inspectRun(short.f.project, query, short.f.options);
  const answered = await executeRuntimeApplicationOperation({ inspectRun: inspectR } as never, { operation: 'inspectRun', input: query } as never);
  expect(parseRuntimeServiceResponse('q', JSON.parse(JSON.stringify({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'q', ok: true, result: answered })))).toMatchObject({ ok: true, result: { spending: shown.spending } });
  const server = createMcpServer({ inspectRun: inspectR, inspectInventory: async () => ({}) }, { maxConcurrentCalls: 2, responseMaxBytes: 65536 }, 'en');
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair(); await server.connect(serverTransport);
  const client = new Client({ name: 'spending-test', version: '1' }); await client.connect(clientTransport);
  try { expect((await client.callTool({ name: 'inspect_run', arguments: query })).structuredContent).toMatchObject({ spending: shown.spending }); } finally { await client.close(); await server.close(); }
  expect(en).toContain('approved spending limit'); expect(en).toMatch(/Resuming does not raise/u); expect(tr).toMatch(/Sürdürmek .*tavanı artırmaz/u);
  // The person continues the job: the limit stays as approved, and the same step is not asked or paid again.
  await short.store.commitRunLifecycle({ schemaVersion: 1, scopeId: 's', runId: 'r', action: 'resume', commandId: 'person-resume', actor: readLocalOsIdentity(), expectedRevision: held.revision, now: Date.now(), timeoutMs: 1000,
    decision: { schemaVersion: 1, step: 'human-step', policyRevision: 'policy', deciderClass: 'human-tty' } }, () => {});
  expect((await short.store.loadRun('s', 'r'))!.proposal).toEqual(held.proposal);
  await prepareConfiguredRecovery(short.f.project, short.f.options, 'live')!.run('s');
  expect(short.f.posts).toBe(0); expect(spend(short)).toEqual(before);
});

it('a paid call whose job passed its limit after the reservation is not sent: its money returns and the job waits with the same reason', async () => {
  const probe = await setup({ mode: 'live', ceiling: 200 }); await prepareConfiguredRecovery(probe.f.project, probe.f.options, 'live')!.run('s');
  const maximum = spend(probe).reservations[0].descriptor.quote.maxChargeMinorUnits as number, h = await setup({ mode: 'live', ceiling: maximum + 1 });
  const opened = await openSqliteModelInvocationStore(h.f.path, LEDGER_OPTIONS, 'forbid'), store = Object.getPrototypeOf(opened) as typeof opened; opened.close();
  const { claim, permitSend } = store; let settleEarlier: (() => Promise<unknown>) | undefined;
  // Another call of the same job, reserved at 1 first, is billed at 2 between this call's reservation and its permission to send.
  const claiming = vi.spyOn(store, 'claim').mockImplementationOnce(async function (this: typeof opened, input) {
    const command = { ...input.command, commandId: 'earlier' }, requestDigest = modelInvocationRequestDigest(command), quote = { ...input.spending!.quote, requestDigest, maxChargeMinorUnits: 1 };
    const earlier = (await claim.call(this, { ...input, command, requestDigest, invocationId: 'earlier', spending: { ...input.spending!, quote } })).record.receipt.claim;
    await permitSend.call(this, earlier, 'other', input.claimedAtMs);
    const response = { schemaVersion: 1 as const, native: { id: 'earlier' }, usage: null }, digest = 'b'.repeat(64);
    settleEarlier = () => this.recordResponse(earlier, response, input.claimedAtMs, { schemaVersion: 1, basis: 'provider-reported', currency: 'USD', exactMinorUnits: '2', roundedMinorUnits: 2,
      quoteDigest: providerSpendQuoteDigest(quote), requestDigest, profileDigest: input.profileDigest, responseContentDigest: modelInvocationResponseContentDescriptor(response).digest,
      source: { id: 'fixture', version: 1, field: 'usage.cost', generationId: 'g', modelId, numericSource: '0.02', minorUnitsPerCurrencyUnit: 100, bodyDigest: digest, responseDigest: digest,
        requestBodyDigest: digest, tariffDigest: quote.pricing.digest, selectedEndpointTag: 'fixture' } });
    return claim.call(this, input);
  }), permitting = vi.spyOn(store, 'permitSend').mockImplementationOnce(async function (this: typeof opened, ...args) { await settleEarlier!(); return permitSend.apply(this, args); });
  try {
    expect(await prepareConfiguredRecovery(h.f.project, h.f.options, 'live')!.run('s')).toEqual([expect.objectContaining({ kind: 'escalated',
      case: expect.objectContaining({ decision: { action: 'escalate-human', code: 'spending-limit' } }) })]);
  } finally { claiming.mockRestore(); permitting.mockRestore(); }
  expect(h.f.posts).toBe(0); expect((await h.store.loadRun('s', 'r'))!.state).toMatchObject({ kind: 'parked', holdSource: 'nervous' });
  expect((await view(h)).spending).toMatchObject({ settledMinorUnits: 0, heldMinorUnits: 2, remainingMinorUnits: maximum - 1 });
});

it('a job admitted before the limit was enforced keeps its old meaning: the call carries its source, is not stopped, and no surface claims a limit', async () => {
  const h = await setup({ mode: 'live', ceiling: 1, legacy: true });
  expect(await prepareConfiguredRecovery(h.f.project, h.f.options, 'live')!.run('s')).toEqual([expect.objectContaining({ kind: 'continued' })]);
  expect(h.f.posts).toBe(1); expect(spend(h).reservations[0].descriptor).toMatchObject({ schemaVersion: 2, source: { runId: 'r' } });
  const shown = await view(h);
  expect(shown.spending).toMatchObject({ enforced: false }); expect(renderRunInspect(shown, 'en', false)).toContain('no total Run spending limit is enforced');
});
