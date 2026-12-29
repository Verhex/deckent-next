import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createAgentProposals } from '#composition/core/same-turn-planning/index.js';
import { afterEach, expect, it } from 'vitest';
import { openSqliteAgentTurnStore, openSqliteRunProposalStore, openSqliteAttemptStore, type SqliteAttemptStore } from '#adapters/index.js';
import legacyRows from '../../fixtures/work-v80.json' with { type: 'json' };
import { DOWNGRADE_TO_V75_LEDGER_SQL, DOWNGRADE_TO_V80_LEDGER_SQL } from '../../fixtures/ledger-previous.js';
import { migrateLedger } from '#adapters/core/sqlite-ledger/index.js';
import { AI_PROPOSAL_TOOL_SPECS, type AgentTurnPorts, agentTurnWorkCommand, brainRunId, runDurableAgentTurn, ApprovalApplication, RunAdmissionApplication, RunIntentApplication, RunProposalApplication, RunProposalInspectionApplication,
  createProviderSpendAccount, createProviderSpendCheckpoint, validateRunProposal, type RunProposalStore } from '#engine/index.js';
import { type AgentTurnEvent, mcpPrincipalRef, workClassRegistrySchema, type RunProposal, type VerifiedPrincipal, type WorkClassRegistry } from '#domain/index.js';
import { ErrorRegistry, sha256, type DeckentError } from '#platform/index.js';
import { fixtureExecution } from '../support/execution-registry.js';
import { fixtureRunAuthority } from '../support/run-authority.js';
const fixtures: { root: string; close(): void }[] = [];
afterEach(async () => { for (const f of fixtures.splice(0)) { f.close(); await rm(f.root, { recursive: true, force: true }); } });
const principal: VerifiedPrincipal = { id: 'owner', issuer: 'local-test', subject: 'owner', assurance: 'os-user', scopeIds: ['s'] };
const profile = { schemaVersion: 1, version: 1, criterionTypes: ['completion'], evidenceTypes: ['observed-readback'],
  rubric: [{ criterionType: 'completion', evidenceTypes: ['observed-readback'], weight: 1 }], ceilingRules: [], decisionThresholds: { rejectBelow: 0.2, acceptAt: 1 } };
function registry(standing = true): WorkClassRegistry { return workClassRegistrySchema.parse({ schemaVersion: 2, revision: 'business-v1',
  classes: [{ id: 'business', parentClassId: 'small', defaultEffort: 'high', acceptanceProfile: profile,
    proposalAdmission: { risk: 'low', standingAdmission: standing } }], bindings: [{ kind: 'business-process', classId: 'business' }] }); }
const proposal: RunProposal = { schemaVersion: 1, commandId: 'propose', proposalId: 'plan', scopeId: 's', runId: 'r',
  proposer: { id: 'owner', issuer: 'local-test', subject: 'owner' }, source: { kind: 'human' }, budgetCeiling: { currency: 'USD', limitMinorUnits: 200 },
  requiredPermissions: [], graph: { schemaVersion: 4, revision: 1, tasks: [{ id: 'task', kind: 'business-process', workClass: 'business', dependencies: [], acceptanceCriteria: ['readback'] }],
    criterionDefinitions: [{ id: 'readback', version: 1, description: 'Durable business readback', evaluator: { id: 'test-evaluator', version: 1 }, parameters: {} }] } };
async function fixture(standing = true, effect: 'allow' | 'deny' | 'require-approval' = 'allow', inspectRuns = false,
  reopen?: { path: string; integrity: ReturnType<typeof fixtureRunAuthority>['integrity'] }) {
  const root = reopen ? dirname(reopen.path) : await mkdtemp(join(tmpdir(), 'deckent-proposal-')), path = join(root, 'ledger.db');
  const store = await openSqliteAttemptStore(path, { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' }, { now: () => 100, timeoutMs: 1000 });
  if (!reopen) await store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity: { executionSlots: 2, inFlightSlots: 2 } });
  const state = { now: 100, principal, registry: registry(standing), effect, permissionEffect: 'allow' as 'allow' | 'deny' | 'require-approval', inspect: true, modelSource: false, session: undefined as RunAdmissionApplication['beginSession'] | undefined, samples: 0, spending: undefined as { semantics: 'metered' | 'not-metered'; digest: string } | undefined,
    agents: undefined as Map<string, { agentId: string; revision: number; standing: 'active' | 'candidate' }> | undefined, sealed: new Map<string, object>() };
  const source = { async load() { state.samples++; return { schemaVersion: 1, revision: 'p1', restrictions: [], grants: [
    { id: 'run-create', effect: state.effect, actions: inspectRuns ? ['create', 'inspect'] : ['create'], scopes: ['s'], principals: 'all', resource: { kind: 'run', ids: 'all' } },
    { id: 'permission', effect: state.permissionEffect, actions: ['execute'], scopes: ['s'], principals: 'all', resource: { kind: 'task', ids: 'all' } },
    { id: 'approve', effect: 'allow', actions: 'all', scopes: ['s'], principals: [{ issuer: principal.issuer, subject: principal.subject }], resource: { kind: 'approval', ids: 'all' } },
  ] }; } };
  const f = fixtureRunAuthority(path, source, () => state.now, reopen?.integrity);
  const proposals = await openSqliteRunProposalStore(path, { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' });
  let checkpoint = createProviderSpendCheckpoint(createProviderSpendAccount({ schemaVersion: 1, scopeId: 's', budgetId: 'scope-budget', revision: 1, currency: 'USD', limitMinorUnits: 1000 }), 1, 0);
  function budget(value: typeof checkpoint | null) {
    checkpoint = value!;
    f.db.prepare('DELETE FROM provider_spend_accounts WHERE scope_id=?').run('s');
    if (value) f.db.prepare('INSERT INTO provider_spend_accounts(scope_id,revision,reservation_count,digest,record) VALUES(?,?,?,?,?)')
      .run('s', value.revision, value.reservationCount, value.digest, JSON.stringify(value.account));
  }
  if (!reopen) budget(checkpoint);
  const runs = (port: Pick<SqliteAttemptStore, 'createRun' | 'loadRunReceipt' | 'loadRunWorkspaceCustody'> = store) => new RunAdmissionApplication(port, { verify: async () => state.principal }, f.authority,
    { authorize: async () => {} }, { ...(state.session && { session: state.session }), async resolve(command) { return { now: state.now, layoutRevision: 'layout', execution: (() => { const value = fixtureExecution(command.graph, { workClasses: state.registry });
        return state.spending?.semantics === 'not-metered' ? { ...value, tasks: value.tasks.map(row => ({ ...row, profile: { ...row.profile,
          parameters: { ...row.profile.parameters, nativeSubscription: { schemaVersion: 2, provider: 'claude' } } } })) } : { ...value, tasks: value.tasks.map(row => state.sealed.has(row.taskId) ? { ...row, agent: state.sealed.get(row.taskId) } : row) }; })(),
      policy: { schemaVersion: 2, poolId: 'p', capacity: { executionSlots: 2, inFlightSlots: 2 }, ordering: command.graph.tasks.map(t => t.id) } }; } });
  const app = (port: RunProposalStore = proposals, runPort?: Pick<SqliteAttemptStore, 'createRun' | 'loadRunReceipt' | 'loadRunWorkspaceCustody'>) => new RunProposalApplication(port,
    { verify: async () => state.principal }, f.authority, runs(runPort), { registry: state.registry, clock: f.clock,
      loadBudget: async () => checkpoint, ...(state.spending ? { classifySpending: async () => state.spending! } : {}), ...(state.agents ? { selectAgents: async () => state.agents! } : {}), verifySource: async value => { if (value.source.kind === 'model' && !state.modelSource) throw ErrorRegistry.createError('RUN_PROPOSAL_SOURCE_INVALID'); } });
  const inspect = () => new RunProposalInspectionApplication(proposals, { verify: async () => state.principal }, { authorize: async () => { if (!state.inspect) throw ErrorRegistry.createError('POLICY_DENIED'); } }, state.registry);
  const sessions = { verifySession: async () => ({ principal, session: { schemaVersion: 1, sessionId: 'human', authorityRef: 'verified-test-authority', kind: 'os-user', principalRef: proposal.proposer,
    scopeIds: ['s'], authenticatedAt: 0, expiresAt: 10000 } }), isSessionActive: async () => true, revoke: async () => {} };
  const approval = (actor = principal) => new ApprovalApplication(f.approvals, { verify: async () => actor }, sessions, source, f.integrity, f.clock, 'local-terminal-card', 100, undefined, undefined, { interactive: async () => true });
  async function decide(decision: 'allow' | 'deny' = 'allow') {
    const record = f.approvals.findRunCreate('s', 'propose')!;
    return approval().decide({ schemaVersion: 1, commandId: 'decision', scopeId: 's', approvalId: record.request.approvalId, expectedRevision: record.revision, decision, reason: 'Reviewed the exact proposed business process' });
  }
  let closed = false;
  const close = () => { if (!closed) { closed = true; f.close(); store.close(); proposals.close(); } };
  fixtures.push({ root, close });
  return { ...f, close, path, source, state, store, proposals, app, runs, inspect, approval, decide, budget, checkpoint: () => checkpoint };
}
function noRun(f: Awaited<ReturnType<typeof fixture>>) { for (const name of ['runs', 'run_receipts', 'run_execution_intents', 'attempts']) expect(f.db.prepare(`SELECT count(*) AS n FROM ${name}`).get()!.n).toBe(0); }
it('standing low-risk proposal commits one decision, one Run and an atomic acceptance receipt, with general business criteria', async () => {
  const f = await fixture(), first = await f.app().propose(proposal);
  expect(first).toMatchObject({ proposal: { status: 'accepted', revision: 1 }, run: { runId: 'r' }, runtimeTotalSpendEnforced: false, budgetSemantics: 'admission-check-only' });
  expect(first.run!.tasks[0]!.acceptance).toMatchObject({ workClass: 'business' });
  expect(first.run!.proposal).toEqual(first.proposal.binding);
  const sealed = f.audit.load('s', first.proposal.authority!.decision.eventId)!;
  const persisted = JSON.parse((await f.store.loadRunReceipt('s', 'propose'))!.command);
  const admission = { schemaVersion: 1, commandId: 'propose', scopeId: 's', runId: 'r', graph: proposal.graph, proposal: first.proposal.binding };
  const { encodeCommandProjection } = await import('#domain/index.js');
  expect(sealed.event.subject).toMatchObject({ inputDigest: sha256(encodeCommandProjection('run-admission:1', admission)), verdict: { decision: 'allow' } });
  expect(persisted.proposal.budgetCeiling).toEqual(proposal.budgetCeiling);
  expect(persisted.proposal.admission.budget.checkpointDigest).toBe(f.checkpoint().digest);
  expect(f.approvals.list('s', null, 10)).toEqual([]);
  expect(f.db.prepare('SELECT count(*) AS n FROM run_proposal_receipts').get()!.n).toBe(2);
  // Replay uses retained basis even after budget deletion, registry drift and expired admission windows.
  f.budget(null); f.state.registry = registry(false); f.state.now = 20000;
  expect(await f.app().propose(proposal)).toEqual(first);
  expect(f.audit.list('s', 0, 10)).toHaveLength(1);
  expect(f.db.prepare('SELECT count(*) AS n FROM runs').get()!.n).toBe(1);
});
it.each([true, false])('concurrent identical submissions preserve one durable result and one admission chain (standing=%s)', async standing => {
  const f = await fixture(standing), [first, second] = await Promise.all([f.app().propose(proposal), f.app().propose(proposal)]);
  expect(second).toEqual(first); expect(first.proposal.status).toBe(standing ? 'accepted' : 'pending');
  expect(f.audit.list('s', 0, 10)).toHaveLength(1);
  expect(f.db.prepare('SELECT count(*) AS n FROM runs').get()!.n).toBe(standing ? 1 : 0);
  expect(f.db.prepare('SELECT count(*) AS n FROM run_proposal_receipts').get()!.n).toBe(2);
});
it.each(['unmarked', 'no-metadata', 'high-risk'] as const)('%s proposals require the existing Run-create broker even under policy allow', async mode => {
  const f = await fixture(false);
  if (f.state.registry.schemaVersion !== 1) {
    const row = f.state.registry.classes[0]!;
    f.state.registry = workClassRegistrySchema.parse({ ...f.state.registry, classes: [{ ...row, proposalAdmission: mode === 'no-metadata' ? undefined : { risk: mode === 'high-risk' ? 'high' : 'low', standingAdmission: false } }] });
  }
  const first = await f.app().propose(proposal); expect(first.proposal.status).toBe('pending'); noRun(f);
  expect(await f.app().propose(proposal)).toEqual(first);
  expect(f.approvals.list('s', null, 10)).toHaveLength(1);
  await f.decide(); const accepted = await f.app().propose(proposal);
  expect(accepted.proposal.status).toBe('accepted'); expect(accepted.run!.authority!.approval).toBeDefined();
});
it('standing admission never lowers a policy require-approval', async () => {
  const f = await fixture(true, 'require-approval'); expect((await f.app().propose(proposal)).proposal.status).toBe('pending'); noRun(f);
});
it('a proposer cannot relabel an unbound task kind as the standing low-risk class to bypass approval', async () => {
  const f = await fixture(), task = proposal.graph.tasks[0]!;
  const input = { ...proposal, graph: { ...proposal.graph, tasks: [{ ...task, kind: 'unbound-business-process' }] } };
  expect((await f.app().propose(input)).proposal.status).toBe('pending'); noRun(f);
});
it('MCP cannot decide either allow or deny; the proposal remains pending and no Run exists', async () => {
  const f = await fixture(false), pending = await f.app().propose(proposal), ref = mcpPrincipalRef(principal);
  for (const decision of ['allow', 'deny'] as const) await expect(f.approval({ ...principal, ...ref }).decide({ schemaVersion: 1, commandId: 'mcp-' + decision,
    scopeId: 's', approvalId: pending.proposal.approval!.approvalId, expectedRevision: 0, decision, reason: 'MCP attempt' })).rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
  expect((await f.app().propose(proposal)).proposal.status).toBe('pending'); noRun(f);
});
it('a verified MCP proposer needs the person card even with standing admission and broad allow', async () => {
  const f = await fixture(true), ref = mcpPrincipalRef(principal);
  f.state.principal = { ...principal, ...ref, id: 'mcp-proposer' };
  const policy = await f.source.load();
  // MCP needs named grants; principals: all does not cover its separate actor.
  f.source.load = async () => ({ ...policy, grants: [...policy.grants, ...policy.grants.filter(row => ['run', 'task'].includes(row.resource.kind))
    .map(row => ({ ...row, id: 'mcp-' + row.id, principals: [{ issuer: ref.issuer, subject: ref.subject }] }))] });
  const input = { ...proposal, proposer: { id: f.state.principal.id, issuer: ref.issuer, subject: ref.subject },
    requiredPermissions: [{ kind: 'task', action: 'execute', resourceId: 'task' }] };
  const pending = await f.app().propose(input); expect(pending.proposal.status).toBe('pending'); noRun(f);
  const approval = await f.approval().inspect({ schemaVersion: 1, scopeId: 's', approvalId: pending.proposal.approval!.approvalId });
  expect(approval!.request.requester).toEqual(input.proposer);
  expect(approval!.request.summary).toContain('business-process'); expect(approval!.request.summary).toContain('business');
  // The declared task/execute/task is the derived requirement itself: shown as checked, not repeated as advisory.
  expect(approval!.request.summary).toContain('Checked by policy at the start: permission to run each task (tasks: 1)'); expect(approval!.request.summary).not.toContain('task / execute / task');
  expect(approval!.request.summary).toContain('$2.00');
  expect(approval!.request.summary).toContain('only at admission');
  expect(pending.proposal.binding!.admission!.standingAdmission).toBe(true);
  await f.decide('deny');
  expect((await f.app().propose(input)).proposal).toMatchObject({ status: 'rejected', reason: 'APPROVAL_DENIED' }); noRun(f);
  const direct = await f.runs().create({ schemaVersion: 1, commandId: 'direct-ai', scopeId: 's', runId: 'direct-ai', graph: proposal.graph });
  expect(direct.run.runId).toBe('direct-ai'); expect(direct.run.authority!.approval).toBeUndefined();
});
it('policy deny seals a denial and never persists an executable proposal or Run', async () => {
  const f = await fixture(true, 'deny'); await expect(f.app().propose(proposal)).rejects.toMatchObject({ code: 'POLICY_DENIED' }); noRun(f);
  expect(f.audit.list('s', 0, 10)[0]!.event.subject).toMatchObject({ verdict: { decision: 'deny' }, basisDigest: null });
});
it('registered permissions still pass current policy; deny cannot be bypassed by standing admission', async () => {
  const f = await fixture(); f.state.permissionEffect = 'deny';
  expect((await f.app().propose({ ...proposal, requiredPermissions: [{ kind: 'task', action: 'execute', resourceId: 'task' }] })).proposal).toMatchObject({ status: 'rejected', reason: 'POLICY_DENIED' }); noRun(f);
});
it('the proposer list is advisory: invented entries are not evaluated and an ungranted task restriction is not a refusal (live 2026-10-18)', async () => {
  const f = await fixture(); const policy = await f.source.load();
  // Only Run create is granted: no task, scope or model-invocation grant (the first-run template grants no task/execute either).
  f.source.load = async () => ({ ...policy, grants: policy.grants.filter(row => row.id !== 'permission') });
  const input = { ...proposal, requiredPermissions: [{ kind: 'task', action: 'execute', resourceId: 'task' }, { kind: 'scope', action: 'inspect', resourceId: 'live' },
    { kind: 'model-invocation', action: 'invoke', resourceId: 'gpt-6.1-sol' }, { kind: 'run', action: 'reserve', resourceId: 'elsewhere' }] };
  const accepted = await f.app().propose(input);
  expect(accepted.proposal).toMatchObject({ status: 'accepted', reason: null }); expect(accepted.proposal.binding.requiredPermissions).toEqual(input.requiredPermissions);
  expect(f.audit.list('s', 0, 10)[0]!.event.subject).toMatchObject({ verdict: { decision: 'allow' } });
});
it('the system-derived task restriction is evaluated even when the proposer lists nothing; an explicit deny refuses the plan', async () => {
  const f = await fixture(); f.state.permissionEffect = 'deny';
  expect((await f.app().propose(proposal)).proposal).toMatchObject({ status: 'rejected', reason: 'POLICY_DENIED' }); noRun(f);
  expect(f.audit.list('s', 0, 10)[0]!.event.subject).toMatchObject({ verdict: { decision: 'deny', reason: 'DENIED', ruleId: 'permission' }, basisDigest: null });
});
// g4-cift-onay (owner-approved card text 2026-10-18): a task-level require-approval used to raise the plan (Run create) decision as well, so the
// person was asked twice. It is now asked once, by TaskApprovalAdmission when the task runs; the plan card says so.
it('a task-level require-approval does not raise the plan decision; the plan card names the task asked before it runs', async () => {
  const standing = await fixture(); standing.state.permissionEffect = 'require-approval';
  expect((await standing.app().propose(proposal)).proposal).toMatchObject({ status: 'accepted', reason: null });
  expect(standing.audit.list('s', 0, 10)[0]!.event.subject).toMatchObject({ verdict: { decision: 'allow' } });
  const gated = await fixture(false); gated.state.permissionEffect = 'require-approval';
  const pending = await gated.app().propose(proposal); expect(pending.proposal.status).toBe('pending'); noRun(gated);
  const approval = await gated.approval().inspect({ schemaVersion: 1, scopeId: 's', approvalId: pending.proposal.approval!.approvalId });
  expect(approval!.request.summary).toContain('Asked once, just before it runs (task approval on the policy current then): task');
  // Without a task rule the line is absent.
  const plain = await fixture(false); const quiet = await plain.app().propose(proposal);
  expect((await plain.approval().inspect({ schemaVersion: 1, scopeId: 's', approvalId: quiet.proposal.approval!.approvalId }))!.request.summary).not.toContain('Asked once');
  // An explicit Run-create require-approval still asks at plan time, whatever the task rule says.
  const create = await fixture(true, 'require-approval'); create.state.permissionEffect = 'require-approval';
  expect((await create.app().propose(proposal)).proposal.status).toBe('pending'); noRun(create);
});
it.each(['en', 'tr'] as const)('the owner-approved card text for the execution-time task approval is verbatim (%s)', async locale => {
  const { t } = await import('#platform/index.js');
  expect(t('approval.plan.askedAtExecution', { tasks: '{tasks}' }, locale)).toBe(locale === 'tr'
    ? 'Çalışmadan hemen önce bir kez sorulacak (o anki politikaya göre görev onayı): {tasks}'
    : 'Asked once, just before it runs (task approval on the policy current then): {tasks}');
});
// accept_mark (owner 2026-10-18, Jev 2f191a60): the list is advisory and evaluates nothing. A model's unregistered or repeated entry is marked
// (response-only, each once) instead of refusing the plan; a person's own list stays strict. Authority is only the system-derived task set.
const modelSource = { kind: 'model' as const, receipt: { commandId: 'plan', invocationId: 'inv',
  reference: { providerId: 'fixture-api', providerVersion: 1, modelId: 'fixture-model', modelVersion: 1 }, responseDigest: 'a'.repeat(64) } };
const registered = { kind: 'scope', action: 'inspect', resourceId: 'live' }, unregistered = { kind: 'erp-ledger', action: 'post', resourceId: 'invoice' };
const inventedAction = { kind: 'run', action: 'invented', resourceId: 'r' }, noisy = [registered, unregistered, registered, unregistered, inventedAction];
it('a model proposal keeps unregistered and repeated entries as an unrecognised mark, never a refusal; only the derived task set is evaluated', async () => {
  // The fixture policy grants no scope, erp-ledger or run/invented permission: evaluating any advisory entry would deny the plan.
  const f = await fixture(); f.state.modelSource = true; const input = { ...proposal, source: modelSource, requiredPermissions: noisy };
  const accepted = await f.app().propose(input);
  expect(accepted.proposal).toMatchObject({ status: 'accepted', reason: null }); expect(accepted.run).toMatchObject({ runId: 'r' });
  expect(accepted.proposal.binding.requiredPermissions).toEqual(noisy);
  expect(accepted.unrecognisedPermissions).toEqual([unregistered, inventedAction]);
  expect(f.audit.list('s', 0, 10)[0]!.event.subject).toMatchObject({ verdict: { decision: 'allow' } });
  expect(await f.app().propose(input)).toEqual(accepted);
  expect((await f.inspect().inspect({ schemaVersion: 1, scopeId: 's', runId: 'r', commandId: 'propose' }))!.unrecognisedPermissions).toEqual([unregistered, inventedAction]);
  // The derived task/execute is still decided by policy: a deny on it refuses the same noisy model plan.
  const denied = await fixture(); denied.state.modelSource = true; denied.state.permissionEffect = 'deny';
  expect((await denied.app().propose(input)).proposal).toMatchObject({ status: 'rejected', reason: 'POLICY_DENIED' }); noRun(denied);
  expect(denied.audit.list('s', 0, 10)[0]!.event.subject).toMatchObject({ verdict: { decision: 'deny', ruleId: 'permission' } });
});
it.each(['en', 'tr'] as const)('the approval card lists each advisory entry once and marks the unrecognised ones (%s)', async locale => {
  const f = await fixture(false); f.state.modelSource = true;
  const pending = await f.app().propose({ ...proposal, source: modelSource, requiredPermissions: noisy });
  expect(pending.proposal.status).toBe('pending'); noRun(f);
  const summary = (await f.approval().inspect({ schemaVersion: 1, scopeId: 's', approvalId: pending.proposal.approval!.approvalId }))!.request.summary;
  const count = (text: string) => summary.split(text).length - 1;
  // The fixture authority renders English; the TR catalog carries the same marker key.
  expect(count('• Permission: scope / inspect / live')).toBe(1);
  expect(count('• Permission (not recognised by this installation): erp-ledger / post / invoice')).toBe(1);
  expect(count('• Permission (not recognised by this installation): run / invented / r')).toBe(1);
  expect(summary).toContain('Also mentioned by the proposal (advisory, not evaluated, grants nothing): 3');
  const { t } = await import('#platform/index.js');
  expect(t('approval.plan.permission.unrecognised', { kind: 'k', action: 'a', resource: 'r' }, locale)).toBe(locale === 'tr' ? '• İzin (bu kurulumda tanınmayan): k / a / r' : '• Permission (not recognised by this installation): k / a / r');
});
it.each([['unregistered', [unregistered], [unregistered]], ['repeated', [registered, registered], undefined]] as const)(
  "a person's own proposal still refuses an %s entry", async (_case, list, marked) => {
    const f = await fixture(), refused = await f.app().propose({ ...proposal, requiredPermissions: list });
    expect(refused.proposal).toMatchObject({ status: 'rejected', reason: 'RUN_PROPOSAL_PERMISSION_UNKNOWN' }); noRun(f);
    expect(refused.unrecognisedPermissions).toEqual(marked);
    for (const locale of ['en', 'tr'] as const) expect(ErrorRegistry.createError('RUN_PROPOSAL_PERMISSION_UNKNOWN', { locale }).message)
      .toBe(locale === 'tr' ? 'Listelediğiniz bir izin bu kurulumda tanınmıyor veya iki kez yazılmış. Yalnız kayıtlı tür/eylem çiftlerini birer kez yazıp yeniden gönderin; hiçbir şey değerlendirilmedi veya kabul edilmedi.'
        : 'A permission you listed is not recognised by this installation or is listed twice. List only registered kind/action pairs, each once, and submit again; nothing was evaluated or admitted.');
  });
it('a plain Run create without a proposal keeps its single create decision (no derived proposal check)', async () => {
  const f = await fixture(); f.state.permissionEffect = 'deny';
  const created = await f.runs().create({ schemaVersion: 1, commandId: 'plain', scopeId: 's', runId: 'plain-run', graph: proposal.graph });
  expect(created.run.runId).toBe('plain-run');
});
it.each(['cycle', 'missing-criterion', 'unknown-class', 'unknown-permission', 'no-class'] as const)('retains a typed %s rejection and never admits a Run', async failure => {
  const f = await fixture(); let input: RunProposal = proposal;
  if (failure === 'cycle') input = { ...input, graph: { ...input.graph, tasks: [{ ...input.graph.tasks[0]!, dependencies: ['task'] }] } };
  if (failure === 'missing-criterion') input = { ...input, graph: { ...input.graph, criterionDefinitions: [] } };
  if (failure === 'unknown-class') input = { ...input, graph: { ...input.graph, tasks: [{ ...input.graph.tasks[0]!, workClass: 'unknown' }] } };
  if (failure === 'unknown-permission') input = { ...input, requiredPermissions: [{ kind: 'run', action: 'invented', resourceId: 'r' }] };
  if (failure === 'no-class') { const task = { ...input.graph.tasks[0]! }; delete task.workClass; input = { ...input, graph: { ...input.graph, tasks: [task] } }; }
  const rejected = await f.app().propose(input);
  expect(rejected.proposal.status).toBe('rejected'); expect(rejected.proposal.reason).toBeTruthy(); noRun(f);
  expect(await f.app().propose(input)).toEqual(rejected);
});
it.each(['missing', 'over-ceiling', 'currency', 'frozen'] as const)('budget %s refuses before Run creation', async failure => {
  const f = await fixture(); let input = proposal;
  if (failure === 'missing') f.budget(null);
  if (failure === 'over-ceiling') input = { ...proposal, budgetCeiling: { currency: 'USD', limitMinorUnits: 1001 } };
  if (failure === 'currency') input = { ...proposal, budgetCeiling: { currency: 'EUR', limitMinorUnits: 200 } };
  if (failure === 'frozen') f.budget(createProviderSpendCheckpoint({ ...f.checkpoint().account, frozen: true }, 2, 0));
  expect((await f.app().propose(input)).proposal.status).toBe('rejected'); noRun(f);
});
it('an over-ceiling refusal returns the remaining money with the rejected record, without storing it', async () => {
  const f = await fixture(), refused = await f.app().propose({ ...proposal, budgetCeiling: { currency: 'USD', limitMinorUnits: 1001 } });
  expect(refused).toMatchObject({ proposal: { status: 'rejected', reason: 'RUN_PROPOSAL_BUDGET_EXCEEDED' }, reasonParams: { remaining: 1000, ceiling: 1001, currency: 'USD' } });
  expect(refused.proposal).not.toHaveProperty('reasonParams'); noRun(f);
});
it('budget gates subtract reserved and settled money, accept equality using exact integer arithmetic', async () => {
  const f = await fixture(), account = { ...f.checkpoint().account, reservedMinorUnits: 700, settledMinorUnits: 100, settledExactMinorUnits: '100' };
  const cp = createProviderSpendCheckpoint(account, 2, 0);
  expect(validateRunProposal(proposal, f.state.registry, cp, 100).budget!.remainingMinorUnits).toBe(200);
  expect(() => validateRunProposal({ ...proposal, budgetCeiling: { currency: 'USD', limitMinorUnits: 201 } }, f.state.registry, cp, 100)).toThrow(expect.objectContaining({ code: 'RUN_PROPOSAL_BUDGET_EXCEEDED',
    params: { remaining: 200, ceiling: 201, currency: 'USD' } }));
  // The refusal names the remaining money in both languages (owner 2026-10-17: a refused plan says what is left).
  const refused = (() => { try { validateRunProposal({ ...proposal, budgetCeiling: { currency: 'USD', limitMinorUnits: 201 } }, f.state.registry, cp, 100); } catch (error) { return error as DeckentError; } throw new Error('NOT_REFUSED'); })();
  expect(refused.localize('en').message).toContain('$2.00'); expect(refused.localize('en').message).toContain('$2.01');
  expect(refused.localize('tr').message).toContain('2,00'); expect(refused.localize('tr').message).toContain('kalan');
  const overrun = createProviderSpendCheckpoint({ ...account, settledMinorUnits: 1000, settledExactMinorUnits: '1000', frozen: true }, 3, 0);
  expect(() => validateRunProposal(proposal, f.state.registry, overrun, 100)).toThrow(expect.objectContaining({ code: 'RUN_PROPOSAL_BUDGET_EXCEEDED',
    params: { remaining: 0, ceiling: 200, currency: 'USD' } }));
});
// recheck_ceiling (owner 2026-10-18, Jev b7d6c0cf): the person approved the declared ceiling, never the moving balance. Registry, budget identity,
// budget revision and currency stay exact; a parallel charge that still leaves the ceiling covered admits, one that does not is refused.
it.each(['registry', 'budget-id', 'budget-revision'] as const)('a pending proposal parks after %s drift rather than consuming its old approval', async changed => {
  const f = await fixture(false); await f.app().propose(proposal); await f.decide(); const account = f.checkpoint().account;
  if (changed === 'registry') f.state.registry = workClassRegistrySchema.parse({ ...f.state.registry, revision: 'business-v2' });
  else f.budget(createProviderSpendCheckpoint({ ...account, budget: changed === 'budget-id' ? { ...account.budget, budgetId: 'other-budget' } : { ...account.budget, revision: 2 } }, 2, 0));
  expect((await f.app().propose(proposal)).proposal).toMatchObject({ status: 'parked', reason: 'RUN_PROPOSAL_BASIS_STALE' }); noRun(f);
});
it('a pending proposal admits after a parallel charge that still leaves its approved ceiling covered', async () => {
  const f = await fixture(false), pending = await f.app().propose(proposal); await f.decide();
  f.budget(createProviderSpendCheckpoint({ ...f.checkpoint().account, reservedMinorUnits: 1 }, 2, 0));
  const admitted = await f.app().propose(proposal);
  expect(admitted).toMatchObject({ proposal: { status: 'accepted' }, run: { runId: 'r' } });
  // The Run keeps the basis the person approved; the moved balance never rewrites the sealed binding.
  expect(admitted.proposal.binding).toEqual(pending.proposal.binding);
  expect(admitted.proposal.binding.admission!.budget!.checkpointDigest).not.toBe(f.checkpoint().digest);
});
it.each(['below-ceiling', 'frozen'] as const)('a pending proposal is refused with the money left when the balance is %s', async changed => {
  const f = await fixture(false); await f.app().propose(proposal); await f.decide(); const account = f.checkpoint().account;
  f.budget(createProviderSpendCheckpoint(changed === 'frozen' ? { ...account, frozen: true } : { ...account, reservedMinorUnits: 801 }, 2, 0));
  const refused = await f.app().propose(proposal);
  expect(refused.proposal).toMatchObject({ status: 'rejected', reason: 'RUN_PROPOSAL_BUDGET_EXCEEDED' });
  expect(refused.reasonParams).toMatchObject({ ceiling: 200, currency: 'USD', remaining: changed === 'frozen' ? 1000 : 199 }); noRun(f);
});
it('an expired approval is a durable typed park; repeated submission never creates a new approval', async () => {
  const f = await fixture(false); await f.app().propose(proposal); f.state.now = 1100;
  const parked = await f.app().propose(proposal); expect(parked.proposal).toMatchObject({ status: 'parked', reason: 'APPROVAL_EXPIRED' }); noRun(f);
  expect(await f.app().propose(proposal)).toEqual(parked); expect(f.approvals.list('s', null, 10)).toHaveLength(1);
});
it('changed input under the same command is a typed conflict, including changed ceilings and model attribution', async () => {
  const f = await fixture(); await f.app().propose(proposal);
  await expect(f.app().propose({ ...proposal, budgetCeiling: { currency: 'USD', limitMinorUnits: 199 } })).rejects.toMatchObject({ code: 'RUN_PROPOSAL_COMMAND_CONFLICT' });
  expect(f.db.prepare('SELECT count(*) AS n FROM runs').get()!.n).toBe(1);
});
it('a proposal identity cannot be reused with a second command to create another Run', async () => {
  const f = await fixture(); await f.app().propose(proposal);
  await expect(f.app().propose({ ...proposal, commandId: 'second', runId: 'second-run' })).rejects.toMatchObject({ code: 'RUN_PROPOSAL_COMMAND_CONFLICT' });
  expect(f.db.prepare('SELECT count(*) AS n FROM runs').get()!.n).toBe(1);
});
it('receipts are append-only and an accepted projection without its Run receipt is corrupt', async () => {
  const f = await fixture(); await f.app().propose(proposal);
  expect(() => f.db.exec('UPDATE run_proposal_receipts SET record=record')).toThrow('RUN_PROPOSAL_APPEND_ONLY');
  expect(() => f.db.exec('DELETE FROM run_proposal_receipts')).toThrow('RUN_PROPOSAL_APPEND_ONLY');
  f.db.exec('DELETE FROM run_receipts');
  await expect(f.proposals.loadProposal('s', 'propose')).rejects.toMatchObject({ code: 'RUN_PROPOSAL_CORRUPT' });
});
it.each(['proposal', 'decision', 'acceptance'] as const)('%s write failure leaves no Run, receipt, intent or attempt', async failed => {
  const f = await fixture();
  const table = failed === 'proposal' ? 'run_proposals' : failed === 'decision' ? 'audit_events' : 'run_proposal_receipts';
  const condition = failed === 'acceptance' ? 'WHEN NEW.revision=1' : '';
  f.db.exec(`CREATE TRIGGER failure BEFORE INSERT ON ${table} ${condition} BEGIN SELECT RAISE(ABORT,'injected write failure'); END;`);
  await expect(f.app().propose(proposal)).rejects.toBeDefined(); noRun(f);
  if (failed === 'acceptance') expect((await f.proposals.loadProposal('s', 'propose'))!.status).toBe('recorded');
});
// The Run transaction repeats the recheck under the writer lock against the account a parallel charge moved after validation (recheck_ceiling).
it.each([['covered', 'accepted', null], ['revision', 'parked', 'RUN_PROPOSAL_BASIS_STALE'], ['below-ceiling', 'rejected', 'RUN_PROPOSAL_BUDGET_EXCEEDED']] as const)(
  'a %s budget change during execution-registry resolution is decided inside the same Run transaction', async (change, status, reason) => {
    const f = await fixture(); const original = f.store.createRun.bind(f.store), account = f.checkpoint().account;
    const moved = change === 'revision' ? { ...account, budget: { ...account.budget, revision: 2 } } : { ...account, reservedMinorUnits: change === 'covered' ? 1 : 900 };
    const port = { loadRunReceipt: f.store.loadRunReceipt.bind(f.store), loadRunWorkspaceCustody: f.store.loadRunWorkspaceCustody.bind(f.store),
      createRun: async (...args: Parameters<typeof original>) => { f.budget(createProviderSpendCheckpoint(moved, 2, 0)); return original(...args); } };
    const result = await f.app(f.proposals, port).propose(proposal);
    expect(result.proposal).toMatchObject({ status, reason });
    if (status === 'accepted') { expect(result.run).toMatchObject({ runId: 'r' }); return; }
    if (reason === 'RUN_PROPOSAL_BUDGET_EXCEEDED') expect(result.reasonParams).toMatchObject({ remaining: 100, ceiling: 200, currency: 'USD' });
    noRun(f);
  });
it('inspect authorizes the exact Run before reading proposal content; spoofed attribution and wire authority are refused', async () => {
  const f = await fixture(); await f.app().propose(proposal); f.state.inspect = false;
  await expect(f.inspect().inspect({ schemaVersion: 1, scopeId: 's', runId: 'r', commandId: 'propose' })).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  await expect(f.app().propose({ ...proposal, proposer: { ...proposal.proposer, subject: 'someone-else' } })).rejects.toMatchObject({ code: 'RUN_PROPOSAL_ACTOR_MISMATCH' });
  await expect(f.runs().create({ schemaVersion: 1, commandId: 'forged', scopeId: 's', runId: 'other', graph: proposal.graph, proposal: { standingAdmission: true } })).rejects.toBeDefined();
});

it('trusted subscription selection admits without budget; approval and policy remain binding', async () => {
  const f = await fixture(false); f.state.spending = { semantics: 'not-metered', digest: 'a'.repeat(64) }; f.budget(null);
  const pending = await f.app().propose(proposal);
  expect(pending).toMatchObject({ budgetSemantics: 'not-metered', proposal: { status: 'pending', binding: { admission: { budget: null } } } }); noRun(f);
  await f.decide(); const accepted = await f.app().propose(proposal);
  expect(accepted.proposal.status).toBe('accepted'); expect(accepted.run!.proposal).toEqual(accepted.proposal.binding);
  expect(await f.app().propose(proposal)).toEqual(accepted);
});
it('subscription selection never bypasses policy denial', async () => {
  const f = await fixture(false, 'deny'); f.state.spending = { semantics: 'not-metered', digest: 'a'.repeat(64) }; f.budget(null);
  await expect(f.app().propose(proposal)).rejects.toMatchObject({ code: 'POLICY_DENIED' }); noRun(f);
});
it('changed selected worker billing parks a previously approved non-metered proposal', async () => {
  const f = await fixture(false); f.state.spending = { semantics: 'not-metered', digest: 'a'.repeat(64) };
  await f.app().propose(proposal); await f.decide(); f.state.spending = { semantics: 'metered', digest: 'b'.repeat(64) };
  expect((await f.app().propose(proposal)).proposal).toMatchObject({ status: 'parked', reason: 'RUN_PROPOSAL_BASIS_STALE' }); noRun(f);
});
it('mixed/unknown selection still refuses missing API budget', async () => {
  const f = await fixture(); f.state.spending = { semantics: 'metered', digest: 'a'.repeat(64) }; f.budget(null);
  expect((await f.app().propose(proposal)).proposal).toMatchObject({ status: 'rejected', reason: 'RUN_PROPOSAL_BUDGET_MISSING' }); noRun(f);
});

it('non-metered proposal cannot admit an actual metered execution profile in the Run transaction', async () => {
  const f = await fixture(); f.state.spending = { semantics: 'not-metered', digest: 'a'.repeat(64) };
  const original = f.store.createRun.bind(f.store);
  const port = { loadRunReceipt: f.store.loadRunReceipt.bind(f.store), loadRunWorkspaceCustody: f.store.loadRunWorkspaceCustody.bind(f.store),
    createRun: async (...args: Parameters<typeof original>) => {
      const create = args[0];
      const execution = { ...create.execution, tasks: create.execution.tasks.map(row => ({ ...row,
        profile: { ...row.profile, parameters: { fixture: true } } })) };
      return original({ ...create, execution }, args[1], args[2]);
    } };
  expect((await f.app(f.proposals, port).propose(proposal)).proposal).toMatchObject({ status: 'parked', reason: 'RUN_PROPOSAL_BASIS_STALE' }); noRun(f);
});

// alpha.47 R4 (owner D7a + D2b): system order edges and a human's per-Run delivery intent ride the approved proposal.
const order = (id: string) => ({ ...proposal.graph.tasks[0]!, id, resources: [{ kind: 'erp.order', id: '42' }] });
const conflicting: RunProposal = { ...proposal, graph: { ...proposal.graph, schemaVersion: 5, tasks: [order('approve'), order('invoice')] } };
const intent = { target: { kind: 'git-ref', id: 'refs/heads/deckent/main' }, mode: 'enqueue-accepted' } as const;
it('D7a: the admitted Run carries the system order edge, the proposal keeps the authored graph and the sealed admission input binds the edge', async () => {
  const f = await fixture(), first = await f.app().propose(conflicting);
  expect(first.proposal.proposal.graph).toEqual(conflicting.graph);
  const run = await f.store.loadRun('s', 'r');
  expect(run!.graph.tasks[1]!.dependencies).toEqual([{ taskId: 'approve', startFrom: 'accepted-patch', origin: 'scope-conflict' }]);
  const { encodeCommandProjection } = await import('#domain/index.js');
  const sealed = f.audit.load('s', first.proposal.authority!.decision.eventId)!, admission = (graph: unknown) => sha256(encodeCommandProjection('run-admission:1',
    { schemaVersion: 1, commandId: 'propose', scopeId: 's', runId: 'r', graph, proposal: first.proposal.binding }));
  expect(sealed.event.subject).toMatchObject({ inputDigest: admission(run!.graph) });
  expect(admission(run!.graph)).not.toBe(admission(conflicting.graph)); // the order edge changes what the human's decision binds
  expect(await f.app().propose(conflicting)).toEqual(first); // replay meets the same ordered graph
});
it('D7a: an authored system edge is refused before any record', async () => {
  const f = await fixture(), task = order('invoice');
  const forged = { ...conflicting, graph: { ...conflicting.graph, tasks: [order('approve'), { ...task, dependencies: [{ taskId: 'approve', startFrom: 'accepted-patch', origin: 'scope-conflict' }] }] } } as RunProposal;
  await expect(f.app().propose(forged)).rejects.toMatchObject({ code: 'RUN_PROPOSAL_GRAPH_INVALID' }); noRun(f);
  expect(f.db.prepare('SELECT count(*) AS n FROM run_proposals').get()!.n).toBe(0);
});
it('D2b: a delivery intent is part of the digest, always asks the human on the card and binds the human proposer as grantor', async () => {
  const f = await fixture(true), { runProposalDigest } = await import('#engine/index.js');
  expect(runProposalDigest({ ...proposal, delivery: intent })).not.toBe(runProposalDigest(proposal));
  expect(runProposalDigest({ ...proposal, delivery: { ...intent, target: { ...intent.target, id: 'refs/heads/other' } } })).not.toBe(runProposalDigest({ ...proposal, delivery: intent }));
  const pending = await f.app().propose({ ...proposal, delivery: intent });
  // Standing low-risk admission would have created the Run at once; an intent never skips the human card.
  expect(pending.proposal).toMatchObject({ status: 'pending', binding: { delivery: { ...intent, grantedBy: proposal.proposer } } }); noRun(f);
  const card = await f.approval().inspect({ schemaVersion: 1, scopeId: 's', approvalId: pending.proposal.approval!.approvalId });
  expect(card!.request.summary).toContain('Delivery intent'); expect(card!.request.summary).toContain('refs/heads/deckent/main');
  await f.decide();
  const accepted = await f.app().propose({ ...proposal, delivery: intent });
  expect(accepted.proposal.status).toBe('accepted'); expect(accepted.run!.proposal).toMatchObject({ delivery: { ...intent, grantedBy: proposal.proposer } });
  expect((await f.store.loadRun('s', 'r'))!.authority!.approval).toBeDefined();
});
it('D2b: an MCP (AI) proposer can never obtain a delivery intent, even before any card', async () => {
  const f = await fixture(false), ref = mcpPrincipalRef(principal);
  f.state.principal = { ...principal, ...ref, id: 'mcp-proposer' };
  await expect(f.app().propose({ ...proposal, delivery: intent, proposer: { id: 'mcp-proposer', issuer: ref.issuer, subject: ref.subject } }))
    .rejects.toMatchObject({ code: 'DELIVERY_INTENT_NOT_ADMITTED' });
  noRun(f); expect(f.approvals.list('s', null, 10)).toEqual([]);
});
it('D2b: a stored binding whose intent differs from the approved proposal is corrupt', async () => {
  const f = await fixture(true); await f.app().propose({ ...proposal, delivery: intent });
  const { parseRunProposalRecord } = await import('#engine/index.js'), record = (await f.proposals.loadProposal('s', 'propose'))!;
  const code = (input: unknown) => { try { parseRunProposalRecord(input); return null; } catch (error) { return (error as DeckentError).code; } };
  expect(code(record)).toBeNull();
  expect(code({ ...record, binding: { ...record.binding, delivery: { ...record.binding.delivery!, grantedBy: { id: 'other', issuer: 'os', subject: '2' } } } })).toBe('RUN_PROPOSAL_CORRUPT');
  expect(code({ ...record, binding: { ...record.binding, delivery: undefined } })).toBe('RUN_PROPOSAL_CORRUPT');
  expect(code({ ...record, proposal: { ...record.proposal, delivery: undefined } })).toBe('RUN_PROPOSAL_CORRUPT');
});

// S8-1b (S8-DESIGN §5, AJAN-ORG S6, owner Q-S3): a standing-admission Run may use only a promoted (`active`) agent; a candidate agent makes the
// Run need its card. The selection runs at proposal time and is re-derived at admission: a standing-admitted Run whose active agent changed in
// between goes to the card path — never silently to no agent or to another agent.
const agentSeal = (agentId: string, standing: 'active' | 'candidate', revision = 1) => ({ schemaVersion: 1, agentId, revision, workClass: 'business', personaDigest: 'b'.repeat(64),
  skillSetDigest: 'c'.repeat(64), skills: [], standing, standingRevision: standing === 'active' ? 2 : 1, selection: { eligible: 1, position: 0, reason: standing === 'active' ? 'active-agent' : 'first-candidate' } });
it('S8-1b: the standing-admission clause — an active agent keeps standing admission, a candidate agent needs the card (pure validation)', () => {
  const base = validateRunProposal(proposal, registry(), null, 100, { semantics: 'not-metered', digest: 'd'.repeat(64) });
  expect(base.standingAdmission).toBe(true); expect(base).not.toHaveProperty('agents');
  const active = validateRunProposal(proposal, registry(), null, 100, { semantics: 'not-metered', digest: 'd'.repeat(64) }, undefined, new Map([['task', { agentId: 'a', revision: 1, standing: 'active' as const }]]));
  expect(active).toMatchObject({ standingAdmission: true, agents: [{ taskId: 'task', agentId: 'a', revision: 1, standing: 'active' }] });
  const candidate = validateRunProposal(proposal, registry(), null, 100, { semantics: 'not-metered', digest: 'd'.repeat(64) }, undefined, new Map([['task', { agentId: 'a', revision: 1, standing: 'candidate' as const }]]));
  expect(candidate.standingAdmission).toBe(false);
});
it('N15/S8-1b: a candidate agent on a standing-admission class makes the Run need its card; no Run before the person decides', async () => {
  const f = await fixture(true);
  f.state.agents = new Map([['task', { agentId: 'a', revision: 1, standing: 'candidate' }]]); f.state.sealed.set('task', agentSeal('a', 'candidate'));
  const first = await f.app().propose(proposal);
  expect(first.proposal).toMatchObject({ status: 'pending', binding: { admission: { standingAdmission: false, agents: [{ agentId: 'a', standing: 'candidate' }] } } });
  noRun(f);
  await f.decide();
  const accepted = await f.app().propose(proposal);
  expect(accepted.proposal.status).toBe('accepted');
  expect((await f.store.loadRun('s', 'r'))!.execution.tasks[0]!.agent).toMatchObject({ agentId: 'a', standing: 'candidate' });
});
it('S8-1b: a standing-admitted Run with the same active agent at admission is admitted without a card and seals that agent', async () => {
  const f = await fixture(true);
  f.state.agents = new Map([['task', { agentId: 'a', revision: 1, standing: 'active' }]]); f.state.sealed.set('task', agentSeal('a', 'active'));
  const first = await f.app().propose(proposal);
  expect(first.proposal.status).toBe('accepted'); expect(f.approvals.list('s', null, 10)).toEqual([]);
  expect((await f.store.loadRun('s', 'r'))!.execution.tasks[0]!.agent).toMatchObject({ agentId: 'a', standing: 'active' });
});
it.each([['demoted to candidate', () => agentSeal('a', 'candidate')], ['replaced by another active agent', () => agentSeal('b', 'active')],
  ['revised (a new revision)', () => agentSeal('a', 'active', 2)], ['gone (no agent)', () => null]])('N29: a standing-admitted Run whose active agent was %s before admission goes to the card path', async (_name, next) => {
  const f = await fixture(true);
  f.state.agents = new Map([['task', { agentId: 'a', revision: 1, standing: 'active' }]]);
  const seal = next(); if (seal) f.state.sealed.set('task', seal);
  const first = await f.app().propose(proposal);
  expect(first.proposal.status).toBe('pending'); noRun(f);
});
it('N29: a candidate promoted between proposal and admission proceeds with that agent on the card path (never parked as a stale basis)', async () => {
  const f = await fixture(true);
  f.state.agents = new Map([['task', { agentId: 'a', revision: 1, standing: 'candidate' }]]); f.state.sealed.set('task', agentSeal('a', 'active'));
  const first = await f.app().propose(proposal);
  expect(first.proposal.status).toBe('pending');
  // The proposal-time selection may move before the resubmission: the stable basis ignores it (the registry digest still binds the classes).
  f.state.agents = new Map([['task', { agentId: 'a', revision: 1, standing: 'active' }]]);
  await f.decide();
  const accepted = await f.app().propose(proposal);
  expect(accepted.proposal.status).toBe('accepted');
  expect((await f.store.loadRun('s', 'r'))!.execution.tasks[0]!.agent).toMatchObject({ agentId: 'a', standing: 'active' });
});

it('does not record a rejection when admission loses its reply after committing the Run', async () => {
  const f = await fixture();
  const original = f.store.createRun.bind(f.store);
  const port = { loadRunReceipt: f.store.loadRunReceipt.bind(f.store), loadRunWorkspaceCustody: f.store.loadRunWorkspaceCustody.bind(f.store),
    createRun: async (...args: Parameters<typeof original>) => { await original(...args); throw ErrorRegistry.createError('RUNTIME_SERVICE_RESPONSE_LIMIT'); } };
  await expect(f.app(f.proposals, port).propose(proposal)).rejects.toMatchObject({ code: 'RUNTIME_SERVICE_RESPONSE_LIMIT' });
  expect((await f.app().propose(proposal)).proposal.status).toBe('accepted');
  expect(f.db.prepare('SELECT count(*) AS n FROM runs').get()!.n).toBe(1);
});

it('replaces an unused yes when another work intent appears and accepts an explicit second job only once', async () => {
  const f = await fixture(false);
  const first = await f.app().propose(proposal);
  await f.decide();
  const prior = 'propose-work-' + 'd'.repeat(40);
  const turn = { schemaVersion: 1, turnId: 'interrupted', principalKey: 'prior', requestDigest: 'd'.repeat(64),
    claimedAtMs: 1, finishedAtMs: null, outcome: null, workIntent: { schemaVersion: 1, commandId: prior, language: 'en' } };
  const insert = (scopeId: string) => f.db.prepare("INSERT INTO agent_turns(scope_id,turn_id,principal_key,request_digest,state,record) VALUES(?,?,?,?, 'running',?)")
    .run(scopeId, turn.turnId, turn.principalKey, turn.requestDigest, JSON.stringify({ ...turn, scopeId }));
  insert('other');
  expect(f.proposals.previousWork('s', 'propose')).toEqual([]);
  insert('s');
  const next = await f.app().propose(proposal);
  expect(next.proposal.approval?.approvalId).not.toBe(first.proposal.approval!.approvalId);
  expect(next.proposal.status).toBe('pending');
  noRun(f);
  const card = f.approvals.findRunCreate('s', 'propose')!;
  expect(card.request.summary).toContain('a second job');
  expect(card.request.summary).not.toContain(prior); // No inspect grant for that Run.
  await f.approval().decide({ schemaVersion: 1, commandId: 'confirm-second', scopeId: 's', approvalId: card.request.approvalId,
    expectedRevision: card.revision, decision: 'allow', reason: 'A separate job is intended' });
  const accepted = await f.app().propose(proposal);
  expect(accepted.proposal.status).toBe('accepted');
  expect(await f.app().propose(proposal)).toEqual(accepted);
});

it('honors a requested card when the missing receipt arrives before the person answers', async () => {
  const f = await fixture(), id = workId(1);
  turn(f, id, 'stop');
  expect((await f.app().propose(proposal)).proposal.status).toBe('pending');
  const earlier = await f.app().propose({ ...proposal, commandId: id, proposalId: 'earlier', runId: 'earlier' });
  expect(earlier.proposal.status).toBe('accepted');
  expect(f.proposals.previousWork('s', id)).toEqual([]);
  await f.decide();
  const admitted = await f.app().propose(proposal);
  expect(admitted.proposal.status).toBe('accepted');
  expect(admitted.proposal.authority!.approval).toBeDefined();
  expect(await f.app().propose(proposal)).toEqual(admitted);
});

type ProposalFixture = Awaited<ReturnType<typeof fixture>>;
const workId = (n: number) => 'propose-work-' + String(n).padStart(40, '0');
function turn(f: ProposalFixture, commandId: string, finish: 'stop' | 'error' | 'cancelled') {
  const record = { schemaVersion: 1, scopeId: 's', turnId: commandId, principalKey: 'prior', requestDigest: 'e'.repeat(64),
    claimedAtMs: 1, finishedAtMs: 2, workIntent: { schemaVersion: 2, commands: [commandId], language: 'en' },
    outcome: { finish, note: null, rounds: 1, toolCalls: 1, answer: null, answerBytes: 0, appendedDigest: null } };
  f.db.prepare("INSERT INTO agent_turns(scope_id,turn_id,principal_key,request_digest,state,record) VALUES(?,?,?,?, 'finished',?)")
    .run('s', record.turnId, record.principalKey, record.requestDigest, JSON.stringify(record));
}
function planned(commandId: string, inputSummary: string): RunProposal {
  const digest = sha256(commandId);
  return { ...proposal, commandId, proposalId: commandId, runId: commandId, source: { ...modelSource, contribution: {
    schemaVersion: 1, template: { id: 'plan', version: 1, digest }, inputDigest: digest, contextDigest: digest, outputDigest: digest,
    requestDigest: digest, activationRevision: 1, bindingDigest: digest, inputSummary, outputSummary: 'task', usage: null } } };
}
it('admits 20 different consecutive jobs under standing permission without a card', async () => {
  const f = await fixture(true, 'allow', true);
  f.state.modelSource = true;
  for (let i = 1; i <= 20; i++) {
    const job = planned(workId(i), 'Purchase order ' + i);
    expect((await f.app().propose(job)).proposal.status, 'order ' + i).toBe('accepted');
    turn(f, job.commandId, 'stop');
  }
  expect(f.approvals.list('s', null, 25)).toEqual([]);
  expect(f.db.prepare('SELECT COUNT(*) AS n FROM runs').get()!.n).toBe(20);
});
for (const standing of [true, false]) {
  it.each([
    ['missing', 'error', false, true], ['finished', 'error', false, true], ['active', 'cancelled', false, true],
    ['finished', 'stop', true, true], ['active', 'stop', true, true], ['active', 'stop', false, false],
    ['finished', 'stop', false, false],
  ] as const)('standing=' + standing + ' previous %s, turn %s, equal summary %s, risk %s', async (state, finish, same, risk) => {
    const f = await fixture(true, 'allow', true), id = workId(1);
    f.state.modelSource = true;
    if (state !== 'missing') {
      const first = await f.app().propose(planned(id, 'Purchase 12'));
      if (state === 'finished') await f.store.cancelRun({ commandId: 'cancel', scopeId: 's', runId: id,
        expectedRevision: first.run!.revision, actor: proposal.proposer });
    }
    turn(f, id, finish);
    f.state.registry = registry(standing);
    const job = planned('propose', same ? 'Purchase 12' : 'Purchase 123');
    const next = await f.app().propose(job);
    expect(next.proposal.status).toBe(standing && !risk ? 'accepted' : 'pending');
    const summary = f.approvals.findRunCreate('s', job.commandId)?.request.summary ?? '';
    expect(summary.includes('a second job')).toBe(risk);
    expect(summary.includes(id)).toBe(risk || (!standing && state === 'active'));
    if (!risk && !standing && state === 'active') expect(summary.split('\n').filter(line => line.includes('still running'))).toHaveLength(1);
  });
}
it('only a witnessed yes acknowledges the shown commands and fresh uncertainty asks again', async () => {
  const f = await fixture(true, 'allow', true);
  turn(f, workId(1), 'error');
  turn(f, workId(2), 'cancelled');
  const pending = await f.app().propose(proposal);
  const card = f.approvals.load('s', pending.proposal.approval!.approvalId)!;
  expect(card.request.summary).toContain(workId(1));
  expect(card.request.summary).toContain(workId(2));
  await f.decide();
  expect((await f.app().propose(proposal)).proposal.status).toBe('accepted');
  const next = { ...proposal, commandId: 'next', proposalId: 'next', runId: 'next' };
  expect((await f.app().propose(next)).proposal.status).toBe('accepted');
  turn(f, workId(3), 'error');
  const again = await f.app().propose({ ...proposal, commandId: 'new', proposalId: 'new', runId: 'new' });
  const summary = f.approvals.load('s', again.proposal.approval!.approvalId)!.request.summary;
  expect(summary).toContain(workId(3));
  expect(summary).not.toContain(workId(1));
  expect(summary).not.toContain(workId(2));
});
it.each(['deny', 'expire', 'inspect'])('%s does not acknowledge missing work', async action => {
  const f = await fixture(true, 'allow', true);
  turn(f, workId(1), 'stop');
  const first = await f.app().propose(proposal);
  if (action === 'deny') await f.decide('deny');
  if (action === 'expire') f.state.now = first.proposal.approval!.expiresAt + 1;
  await f.inspect().inspect({ schemaVersion: 1, scopeId: 's', runId: 'r', commandId: 'propose' });
  if (action !== 'inspect') await f.app().propose(proposal);
  const next = await f.app().propose({ ...proposal, commandId: 'next', proposalId: 'next', runId: 'next' });
  expect(f.approvals.load('s', next.proposal.approval!.approvalId)!.request.summary).toContain(workId(1));
});
it('keeps interrupted work indexed when a turn is deleted or a running record claims stop', async () => {
  const f = await fixture(true, 'allow', true), id = workId(1);
  f.state.modelSource = true;
  await admit(f, planned(id, 'Purchase 12'), true, 'accepted', 'first');
  turn(f, id, 'error');
  expect.soft(() => f.db.prepare('DELETE FROM agent_turns WHERE turn_id=?').run(id)).toThrow();
  f.db.prepare("UPDATE agent_turns SET state='running',record=json_set(record,'$.finishedAtMs',NULL,'$.outcome.finish','stop') WHERE turn_id=?").run(id);
  expect(f.proposals.previousWork('s', 'c', 'Reordered')).toMatchObject([{ commandId: id, occurrence: ['proposal', 1] }]);
  f.db.prepare("UPDATE agent_turns SET record=json_remove(record,'$.workIntent') WHERE turn_id=?").run(id);
  await admit(f, planned('c', 'Reordered'), true, 'pending', 'no confirmed finish');
});

async function refuseMissing(f: ProposalFixture, id: string) {
  const refused = await f.app().propose({ ...proposal, commandId: id, proposalId: id, runId: id, source: modelSource });
  expect(refused.proposal.status).toBe('rejected');
}
it('a definite refusal resolves a missing receipt without a decision on the warning', async () => {
  const f = await fixture(), id = workId(1);
  turn(f, id, 'error');
  expect((await f.app().propose(proposal)).proposal.status).toBe('pending');
  await refuseMissing(f, id);
  expect((await f.app().propose({ ...proposal, commandId: 'next', proposalId: 'next', runId: 'next' })).proposal.status).toBe('accepted');
});
it.each([true, false])('an unconfirmed approval remains a separate risk until its receipt arrives (standing=%s)', async standing => {
  const f = await fixture(false, 'allow', true);
  await f.app().propose(proposal);
  await f.decide();
  f.state.registry = registry(standing);
  const next = await f.app().propose({ ...proposal, commandId: 'next', proposalId: 'next', runId: 'next' });
  const summary = f.approvals.load('s', next.proposal.approval!.approvalId)!.request.summary;
  expect(summary).toContain('outcome unknown');
  expect(summary).toContain('--command-id propose');
  f.state.registry = registry(false);
  expect((await f.app().propose(proposal)).proposal.status).toBe('accepted');
  f.state.registry = registry(true);
  expect((await f.app().propose({ ...proposal, commandId: 'later', proposalId: 'later', runId: 'later' })).proposal.status).toBe('accepted');
});
it('does not rely on an altered acknowledgement to permit a new job', async () => {
  const f = await fixture(true, 'allow', true);
  turn(f, workId(1), 'error');
  const result = await f.app().propose(proposal);
  await f.decide();
  await f.app().propose(proposal);
  f.db.prepare("UPDATE approvals SET snapshot=json_set(snapshot,'$.mac',?) WHERE approval_id=?")
    .run('0'.repeat(64), result.proposal.approval!.approvalId);
  await expect(f.app().propose({ ...proposal, commandId: 'next', proposalId: 'next', runId: 'next' }))
    .resolves.toMatchObject({ proposal: { status: 'rejected', reason: 'APPROVAL_INTEGRITY' }, run: null });
  expect(f.db.prepare('SELECT COUNT(*) AS n FROM runs').get()!.n).toBe(1);
});

for (const visibility of ['visible', 'hidden', 'overflow']) {
  for (const phase of ['open', 'decided', 'commit']) {
    it('requires a fresh card when risk grows at ' + phase + ' (' + visibility + ')', async () => {
      const f = await fixture(true, 'allow', visibility !== 'hidden');
      const count = visibility === 'overflow' ? 12 : 1;
      for (let i = 1; i <= count; i++) turn(f, workId(i), 'error');
      const first = (await f.app().propose(proposal)).proposal.approval!;
      const held = f.approvals.load('s', first.approvalId)!.request;
      expect(held.summary).toContain('a second job');
      if (visibility === 'hidden') expect(JSON.stringify(held)).not.toContain(workId(1));
      if (phase !== 'open') await f.decide();
      // Replace an omitted identity at constant count, leaving the visible lines unchanged.
      const change = async () => {
        if (visibility !== 'visible') {
          const omitted = Array.from({ length: count }, (_, i) => workId(i + 1)).find(id => !held.summary.includes(id))!;
          await refuseMissing(f, omitted);
        }
        turn(f, workId(50), 'error');
      };
      if (phase === 'commit') {
        const create = f.store.createRun.bind(f.store);
        f.store.createRun = async (...args) => { f.store.createRun = create; await change(); return create(...args); };
      } else await change();
      const again = await f.app().propose(proposal);
      expect(again.proposal.status).toBe('pending');
      expect(again.proposal.approval!.approvalId).not.toBe(first.approvalId);
      noRun(f);
      const fresh = f.approvals.findRunCreate('s', 'propose')!;
      await f.approval().decide({ schemaVersion: 1, commandId: 'fresh', scopeId: 's', approvalId: fresh.request.approvalId,
        expectedRevision: 0, decision: 'allow', reason: 'Reviewed the changed set' });
      expect((await f.app().propose(proposal)).proposal.status).toBe('accepted');
      const next = await f.app().propose({ ...proposal, commandId: 'next', proposalId: 'next', runId: 'next' });
      expect(next.proposal.status).toBe(visibility === 'visible' ? 'accepted' : 'pending');
    });
  }
}
it('requires a card before restart if the accepted turn failed to record its finish', async () => {
  const f = await fixture(true, 'allow', true), id = workId(1);
  f.state.modelSource = true;
  await f.app().propose(planned(id, 'Purchase 12'));
  turn(f, id, 'stop');
  f.db.exec("UPDATE agent_turns SET state='running',record=json_set(record,'$.outcome',NULL,'$.finishedAtMs',NULL)");
  const next = await f.app().propose(planned('propose', 'Buy twelve'));
  expect(next.proposal.status).toBe('pending');
  expect(f.approvals.findRunCreate('s', 'propose')!.request.summary).toContain('a second job');
});
it('retains a card when a strict subset of its hidden risks remains', async () => {
  const f = await fixture();
  turn(f, workId(1), 'error');
  turn(f, workId(2), 'error');
  await f.app().propose(proposal);
  await f.decide();
  await refuseMissing(f, workId(1));
  expect((await f.app().propose(proposal)).proposal.status).toBe('accepted');
});

it('a terminal transition keeps the approved occurrence even when its identity was hidden', async () => {
  const f = await fixture(), id = workId(1);
  f.state.modelSource = true;
  const first = await f.app().propose(planned(id, 'Order'));
  turn(f, id, 'error');
  const old = await f.app().propose(proposal);
  await f.decide();
  await f.store.cancelRun({ commandId: 'close', scopeId: 's', runId: id, expectedRevision: first.run!.revision, actor: proposal.proposer });
  const next = await f.app().propose(proposal);
  expect(next.proposal.status).toBe('accepted');
  expect(next.proposal.authority!.approval!.approvalId).toBe(old.proposal.approval!.approvalId);
});

// Advance the sample version at each boundary. The final check runs under the actual writer lock.
it.each(['missing', 'interrupted', 'same', 'active', 'finished'])('card race matrix for %s work', async kind => {
  for (const visibility of ['visible', 'hidden', 'overflow']) for (const phase of ['before', 'open', 'decided', 'commit']) {
    const f = await fixture(true, 'allow', visibility !== 'hidden'), id = workId(99), label = visibility + '/' + phase;
    f.state.modelSource = true;
    if (kind !== 'missing') {
      const job = await f.app().propose(planned(id, 'Buy 1'));
      if (kind === 'finished') await f.store.cancelRun({ commandId: 'close', scopeId: 's', runId: id,
        expectedRevision: job.run!.revision, actor: proposal.proposer });
    }
    turn(f, id, kind === 'interrupted' ? 'error' : 'stop');
    f.state.registry = registry(false);
    if (visibility === 'overflow') for (let i = 1; i <= 10; i++) turn(f, workId(i), 'error');
    const next = planned('propose', kind === 'same' ? 'Buy 1' : 'Buy 2');
    const read = f.proposals.previousWork.bind(f.proposals), write = f.store.createRun.bind(f.store);
    let reveal = phase === 'before';
    const unchanged = f.proposals.workUnchanged.bind(f.proposals);
    f.proposals.workUnchanged = scope => {
      const check = unchanged(scope), seen = reveal;
      return () => check() && reveal === seen;
    };
    f.proposals.previousWork = (...args) => {
      const rows = read(...args);
      return reveal ? rows : rows.filter(row => row.commandId !== id);
    };
    f.store.createRun = (input, workspace, check, resources, committed) => write(input, workspace, () => {
      if (phase === 'commit') reveal = true;
      check!();
    }, resources, committed);
    const first = await f.app().propose(next), initial = first.proposal.approval!.approvalId;
    if (phase === 'decided' || phase === 'commit') await f.decide();
    if (phase !== 'commit') reveal = true;
    const result = phase === 'before' ? first : await f.app().propose(next);
    const risk = !['active', 'finished'].includes(kind);
    const card = f.approvals.findRunCreate('s', 'propose')!;
    expect(card.request.approvalId !== initial, label).toBe(phase !== 'before' && risk);
    expect(result.proposal.status, label).toBe(risk || phase === 'open' || phase === 'before' ? 'pending' : 'accepted');
    expect(card.request.summary.includes('a second job'), label).toBe(risk || visibility === 'overflow');
    if (phase === 'before' && kind === 'active' && visibility === 'overflow') {
      expect(card.request.summary, label).toMatch(/still running/);
      expect(f.db.prepare('SELECT count(*) AS n FROM work_turns WHERE candidate=1').get()!.n).toBe(10);
    } else if (risk || phase === 'before') expect(card.request.summary.includes(id), label).toBe(visibility === 'visible' && kind !== 'finished');
    if (risk) expect(await f.store.loadRunReceipt('s', 'propose'), label).toBeNull();
  }
});

// Each prefix is a crash boundary. Atomic admission writes the Run and the receipt together.
// The oracle knows only the event log. It never reads stores, signatures or production risk IDs.
type Step = 'claim' | 'audit' | 'retire' | 'call' | 'intent' | 'plan' | 'open' | 'bind' | 'renew' | 'allow' | 'deny' | 'expire' | 'accept' | 'end'
  | 'stop' | 'cancelled' | 'error' | 'length' | 'lost' | 'restart' | 'other' | 'retry'
  | 'planB' | 'openB' | 'bindB' | 'allowB' | 'acceptB';
function needsCard(events: readonly Step[], same: boolean) {
  let risk = '', accepted = false, normal = false, shown = '';
  let second = false, onCard = '', sawSecond = false;
  for (const [index, event] of events.entries()) {
    switch (event) {
      case 'intent': case 'plan': risk = event + index; break;
      case 'open': case 'renew': sawSecond = second; break;
      case 'allow': risk = event + index; if (sawSecond) second = false; break;
      case 'bind': case 'deny': case 'expire': risk = ''; break;
      case 'accept': accepted = true; risk = 'purchase'; break;
      case 'stop': normal = true; break;
      case 'other': case 'planB': second = true; break;
      case 'openB': onCard = risk; break;
      case 'bindB': case 'acceptB': second = false; break;
      case 'allowB': shown = onCard; second = true; break;
    }
  }
  return second || (!!risk && shown !== risk && (!accepted || !normal || same));
}

const turnOptions = { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' } as const;
const purchase = (turnId: string) => {
  const commandId = agentTurnWorkCommand('s', turnId, 'purchase');
  return { ...planned(commandId, 'Order'), runId: brainRunId({ commandId, scopeId: 's' }) };
};
async function answer(f: ProposalFixture, id: string, decision: 'allow' | 'deny') {
  const card = f.approvals.findRunCreate('s', id)!;
  await f.approval().decide({ schemaVersion: 1, commandId: 'answer-' + card.request.approvalId, scopeId: 's',
    approvalId: card.request.approvalId, expectedRevision: card.revision, decision, reason: 'Separate order' });
}
it.each(['network-error', 'aborted', 'revoke', 'context', 'tool-limit', 'empty', 'length', 'stop'] as const)(
  'requires a card during the final write after %s', async ending => {
    const f = await fixture(true, 'allow', true), turns = await openSqliteAgentTurnStore(f.path, turnOptions);
    const job = purchase('a'), other = planned('b', 'Other'), signal = new AbortController().signal;
    const claim = { scopeId: 's', turnId: 'a', principalKey: 'owner', requestDigest: 'a'.repeat(64), claimedAtMs: 1 };
    f.state.modelSource = true;
    let probe: Promise<void> | undefined;
    async function duringWrite() {
      await admit(f, other, true, needsCard(['intent', 'accept'], false) ? 'pending' : 'accepted', ending);
      const summary = f.approvals.findRunCreate('s', 'b')!.request.summary;
      expect(summary).toContain(job.commandId);
      expect(summary).toContain('still running');
      expect(summary).toContain('a second job');
      await answer(f, 'b', 'allow');
      await admit(f, other, true, 'accepted', ending);
    }
    async function purchaseFirst() {
      await turns.recordWorkIntent('s', 'a', job.commandId, 'en');
      await admit(f, job, true, 'accepted', ending);
    }
    try {
      const result = await runDurableAgentTurn({
        claim, messages: [{ role: 'user', content: 'Order' }], tools: [], signal, emit() {},
        ...(ending !== 'context' && { nativeSession: { schemaVersion: 1, turnId: 'a', generation: 1, tools: [], approvalTtlMs: 1000 } }),
        async drained() { probe = duringWrite(); await probe; return true; },
      }, turns, {
        workCommand: () => ({ commandId: job.commandId, uncertain: false }),
        now: () => 3, describe: () => null, authorize: async () => 'deny', async execute() { throw new Error('unexpected call'); },
        measure: async ({ round }) => ({ promptTokens: round === 1 ? 10 : 9000, windowTokens: 8000, quality: 'provider-count' }),
        async invokeRound() {
          await purchaseFirst();
          return { status: 'responded', content: '', reasoning: '', finish: 'tool_calls', usage: null,
            toolCalls: [{ id: 'more', name: 'read', argumentsJson: '{}' }] };
        },
        async invokeAgent({ session, markToolLimitReached }) {
          await purchaseFirst();
          if (ending === 'revoke') await session.revoke();
          if (ending === 'tool-limit') markToolLimitReached();
          return { status: 'responded', content: ending === 'empty' ? '' : 'Order', reasoning: '', toolCalls: [], usage: null,
            finish: ending === 'length' ? 'length' : 'stop',
            ...(ending === 'network-error' || ending === 'aborted' ? { providerStop: ending } : {}) };
        },
      });
      expect(probe).toBeDefined();
      await probe;
      expect(signal.aborted).toBe(false);
      const finish = ending === 'stop' || ending === 'length' ? ending : ending === 'revoke' ? 'cancelled' : 'error';
      expect(result).toMatchObject({ finish, recorded: true, rounds: ending === 'context' ? 2 : 1 });
      await admit(f, planned('c', 'Order'), true, 'accepted', 'same acknowledged purchase after close');
    } finally { turns.close(); }
  });

async function cutProposal(f: ProposalFixture, job: RunProposal, boundary: 'plan' | 'audit' | 'open' | 'retire' | 'renew') {
  const stop = new Error(boundary), save = f.proposals.recordProposal, link = f.proposals.transitionProposal;
  const create = f.approvals.create, replace = f.approvals.supersedeRunCreate, find = f.approvals.findRunCreate;
  if (boundary === 'audit') f.approvals.create = () => { throw stop; };
  else if (boundary === 'retire') f.approvals.supersedeRunCreate = previous => {
    // A stopped process cannot reread the expired card through the broker's conflict handler.
    f.approvals.findRunCreate = () => { throw stop; };
    expect(previous.status).toBe('expired');
    throw stop;
  };
  else if (boundary === 'plan') f.proposals.recordProposal = async record => { await save.call(f.proposals, record); throw stop; };
  else f.proposals.transitionProposal = async () => { throw stop; };
  try { await expect(f.app().propose(job)).rejects.toBe(stop); }
  finally {
    f.proposals.recordProposal = save; f.proposals.transitionProposal = link;
    f.approvals.create = create; f.approvals.supersedeRunCreate = replace; f.approvals.findRunCreate = find;
  }
}
async function admit(f: ProposalFixture, job: RunProposal, standing: boolean, expected: string, label: string) {
  f.state.registry = registry(standing);
  const value = await f.app().propose(job);
  expect(value.proposal.status, label).toBe(expected);
  expect(!!await f.store.loadRunReceipt('s', job.commandId), label).toBe(expected === 'accepted');
  return value;
}
async function trace(events: Step[], same = false, visible = true) {
  const a = purchase('a'), b = planned('b', 'Other'), c = planned('c', same ? 'Order' : 'New');
  const label = events.join('/') + (same ? '/same' : '/different');
  let f = await fixture(false, 'allow', visible), turns = await openSqliteAgentTurnStore(f.path, turnOptions);
  const claim = (turnId: string) => turns.claim({ scopeId: 's', turnId, principalKey: 'owner', requestDigest: 'a'.repeat(64), claimedAtMs: 1 });
  const intent = async (turnId: string) => {
    await claim(turnId);
    await turns.recordWorkIntent('s', turnId, purchase(turnId).commandId, 'en');
  };
  try {
    f.state.modelSource = true;
    let initial = '';
    const end = async () => f.store.cancelRun({ scopeId: 's', runId: a.runId, commandId: 'done',
      expectedRevision: (await f.store.loadRun('s', a.runId))!.revision, actor: proposal.proposer });
    const finish = events.find(event => finishes.some(value => value === event));
    let remaining = events;
    if (finish) {
      const before = events.slice(0, events.indexOf(finish));
      expect(before, label).toEqual(before.includes('end') ? ['intent', 'accept', 'end'] : ['intent', 'accept']);
      const controller = new AbortController();
      if (finish === 'lost') f.db.exec("CREATE TRIGGER lose BEFORE UPDATE OF state ON agent_turns BEGIN SELECT RAISE(ABORT,'lost'); END");
      const result = await runDurableAgentTurn({
        claim: { scopeId: 's', turnId: 'a', principalKey: 'owner', requestDigest: 'a'.repeat(64), claimedAtMs: 1 },
        messages: [{ role: 'user', content: 'Order' }], tools: [], signal: controller.signal, emit() {}, drained: async () => true,
      }, turns, {
        workCommand: () => ({ commandId: a.commandId, uncertain: false }),
        now: () => 3, describe: () => null, authorize: async () => 'deny', async execute() { throw new Error('unexpected call'); },
        async invokeRound() {
          await turns.recordWorkIntent('s', 'a', a.commandId, 'en');
          await admit(f, a, true, 'accepted', label);
          if (before.includes('end')) await end();
          if (finish === 'cancelled') controller.abort();
          if (finish === 'error') return { status: 'failed', state: 'unknown' };
          return { status: 'responded', content: 'Order', reasoning: '', toolCalls: [], finish: finish === 'length' ? 'length' : 'stop', usage: null };
        },
      });
      expect(result, label).toMatchObject({ finish: finish === 'lost' ? 'stop' : finish, recorded: finish !== 'lost' });
      if (finish === 'lost') f.db.exec('DROP TRIGGER lose');
      remaining = events.slice(before.length + 1);
    }
    for (const event of remaining) {
      switch (event) {
        case 'restart':
          turns.close(); f.close();
          f = await fixture(false, 'allow', visible, f); f.state.modelSource = true;
          turns = await openSqliteAgentTurnStore(f.path, turnOptions);
          await turns.interruptRunning(10);
          break;
        case 'claim': await claim('a'); break;
        case 'intent': await intent('a'); break;
        case 'call': await turns.recordToolCall({ ...JSON.parse(legacyRows[0]!.call), turnId: 'a' }); break;
        case 'plan': case 'audit': case 'open': case 'retire': case 'renew':
          f.state.registry = registry(false);
          await cutProposal(f, a, event);
          if (event === 'retire') expect(f.approvals.load('s', initial)!.status).toBe('expired');
          if (event === 'renew') expect(f.approvals.findRunCreate('s', a.commandId)!.request.approvalId).not.toBe(initial);
          break;
        case 'bind': initial = (await admit(f, a, false, 'pending', label)).proposal.approval!.approvalId; break;
        case 'allow': case 'deny': await answer(f, a.commandId, event); break;
        case 'expire':
          f.state.now += 1001;
          await admit(f, a, false, 'parked', label);
          break;
        case 'accept': await admit(f, a, !events.includes('allow'), 'accepted', label); break;
        case 'end': await end(); break;
        case 'other': await intent('b'); break;
        case 'planB': case 'openB':
          f.state.registry = registry(false);
          await cutProposal(f, b, event === 'planB' ? 'plan' : 'open');
          break;
        case 'bindB': await admit(f, b, false, 'pending', label); break;
        case 'allowB':
          expect(f.approvals.findRunCreate('s', 'b')!.request.summary, label).toContain(a.commandId);
          await answer(f, 'b', 'allow');
          break;
        case 'acceptB': await admit(f, b, false, 'accepted', label); break;
        case 'retry': {
          const old = (await admit(f, b, false, 'pending', label)).proposal.approval!;
          await answer(f, 'b', 'allow');
          await intent('c');
          const next = await admit(f, b, false, 'pending', label);
          expect(next.proposal.approval!.approvalId).not.toBe(old.approvalId);
          return;
        }
        default: throw new Error('unexpected finish in ' + label);
      }
    }
    await admit(f, c, true, needsCard(events, same) ? 'pending' : 'accepted', label);
  } finally { turns.close(); f.close(); }
}

function prefixes(paths: Step[][]) {
  const cases = new Map<string, Step[]>();
  for (const path of paths) for (let cut = 0; cut <= path.length; cut++) {
    const before = path.slice(0, cut);
    cases.set(before.join(), before);
  }
  return [...cases.values()];
}
const finishes = ['stop', 'error', 'cancelled', 'length', 'lost'] as const;
// Bound: two earlier jobs and a fresh probe, at most ten preceding event groups.
const lifecycle: Step[] = ['intent', 'plan', 'open', 'bind'];
const cuts = prefixes([
  ['claim'], ['intent', 'plan', 'audit'], ['intent', 'accept', 'call'],
  ...finishes.flatMap((finish): Step[][] => [['intent', 'accept', finish, 'end'], ['intent', 'accept', 'end', finish]]),
  ...(['deny', 'expire', 'allow'] as const).map((decision): Step[] => [...lifecycle, decision, ...(decision === 'allow' ? ['accept' as const] : [])]),
]);
it('generated boundaries: all turn outcomes and equal or different requests', async () => {
  for (const path of cuts) for (const same of [false, true]) await trace(path, same);
});
it('generated boundaries: durable restart at each cut and seeded extra histories', async () => {
  for (const path of cuts) await trace([...path, 'restart']);
  let seed = 269;
  const next = (n: number) => (seed = seed * 16807 % 2147483647) % n;
  for (let i = 0; i < 12; i++) {
    const path = cuts[next(cuts.length)]!;
    await trace(next(2) ? [...path, 'restart'] : path, !!next(2), !!next(2));
  }
});
it('generated boundaries: immediate retry after a failed finish write', async () => {
  for (const end of [true, false]) await trace(end ? ['intent', 'accept', 'lost', 'end'] : ['intent', 'accept', 'lost']);
});
it('generated boundaries: a hidden change between decision and admission', async () => {
  for (const path of cuts.filter(p => p.length && needsCard(p, false))) await trace([...path, 'retry'], false, false);
});
const secondJob: Step[] = ['planB', 'openB', 'bindB', 'allowB', 'acceptB'];
it('generated boundaries: insert a witnessed second job between purchase writes', async () => {
  const path: Step[] = [...lifecycle, 'allow'];
  for (const cut of [1, 2]) for (let end = path.length; end >= cut; end--)
    await trace([...path.slice(0, cut), ...secondJob, ...path.slice(cut, end)]);
  for (const cut of [1, 2, 5]) for (const other of prefixes([secondJob]).slice(1, -1))
    await trace([...path.slice(0, cut), ...other, 'restart']);
});
it('generated boundaries: replacement decision before and after linking, across restart', async () => {
  for (const cut of prefixes([['other', 'retire']]).slice(1)) await trace([...lifecycle, ...cut, 'restart']);
  for (const linked of [false, true]) for (const restart of [true, false]) {
    const path: Step[] = [...lifecycle, 'other', 'renew'];
    if (linked) path.push('bind');
    if (restart) path.push('restart');
    await trace([...path, 'allow']);
    await trace(path);
    await trace([...path, 'deny']);
  }
});
it('generated boundaries: a seen purchase finishing is still the same purchase', async () => {
  for (const finish of finishes.slice(1)) await trace(['intent', 'accept', finish, ...secondJob, 'end']);
});

// Frozen from origin/main ff5ab340a, before the command derivation moved to the engine.
const legacyCommands: Record<string, string> = {
  error: 'propose-work-cce0b2cb616b228e0470cb5edfd218d2d604697e',
  stop: 'propose-work-ab98c3ec4b38adf144aa6e786f7b7db0eca8733d',
  running: 'propose-work-77eb8ba88605c7551331d6e8dca5c0a9ffa532cd',
};
// Exact rows from the v80 SQLite turn producer (bf9733dfc), including a still-open turn.
it('generated boundaries: old tool receipts survive both upgrade paths and restart', async () => {
  const stopped = legacyRows.find(row => JSON.parse(row.turn).outcome?.finish === 'stop')!;
  const cancelled = { ...stopped, call: JSON.stringify({ ...JSON.parse(stopped.call), status: 'cancelled' }) };
  for (const version of [80, 75]) for (const { turn, call } of [...legacyRows, cancelled]) for (const end of [true, false]) {
    const f = await fixture(), { turnId, outcome } = JSON.parse(turn), commandId = legacyCommands[turnId]!;
    const a = { ...planned(commandId, 'Order'), runId: brainRunId({ commandId, scopeId: 's' }) };
    f.state.modelSource = true;
    const first = await admit(f, a, true, 'accepted', turnId);
    if (end) await f.store.cancelRun({ commandId: 'done', scopeId: 's', runId: a.runId, expectedRevision: first.run!.revision, actor: proposal.proposer });
    f.db.exec(version === 80 ? DOWNGRADE_TO_V80_LEDGER_SQL : DOWNGRADE_TO_V75_LEDGER_SQL);
    f.db.prepare("INSERT INTO agent_turns VALUES('s',?,'owner',?,?,?)").run(turnId, JSON.parse(turn).requestDigest, outcome ? 'finished' : 'running', turn);
    f.db.prepare("INSERT INTO agent_turn_tool_calls VALUES('s',?,1,0,?)").run(turnId, call);
    f.db.exec('BEGIN IMMEDIATE'); migrateLedger(f.db, 'allow'); f.db.exec('COMMIT');
    const turns = await openSqliteAgentTurnStore(f.path, turnOptions);
    try { await turns.interruptRunning(10); } finally { turns.close(); }
    const normal = outcome?.finish === 'stop' && JSON.parse(call).status !== 'cancelled';
    f.db.prepare("UPDATE run_proposals SET record=record WHERE command_id=?").run(commandId);
    await admit(f, planned('c', 'Reordered'), true, normal ? 'accepted' : 'pending', version + '/' + turnId);
    f.close();
  }
});

it('verifies shown cards before resolving history and keeps all set reads outside the admission lock', async () => {
  const f = await fixture(true, 'allow', true);
  for (let i = 1; i <= 1000; i++) turn(f, workId(i), 'error');
  const first = await f.app().propose(proposal);
  await f.decide();
  const request = f.approvals.load('s', first.proposal.approval!.approvalId)!.request;
  if (request.schemaVersion !== 3 || !request.previousWork?.shown.length) throw new Error('missing witness');
  const shown = request.previousWork.shown.length;
  const read = f.proposals.previousWork.bind(f.proposals), members = f.approvals.workMembers.bind(f.approvals);
  const write = f.store.createRun.bind(f.store);
  let inside = false, checks = 0;
  f.proposals.previousWork = (...args) => { expect(inside).toBe(false); return read(...args); };
  f.approvals.workMembers = (...args) => { expect(inside).toBe(false); return members(...args); };
  f.store.createRun = (value, workspace, check, resources, committed) => write(value, workspace, () => {
    inside = true;
    try { checks++; check!(); } finally { inside = false; }
  }, resources, committed);
  await refuseMissing(f, workId(1000));
  await admit(f, proposal, true, 'accepted', 'strict subset');
  expect(checks).toBe(1);
  const next = await admit(f, { ...proposal, proposalId: 'next', commandId: 'next', runId: 'next' }, true, 'pending', 'remaining');
  const card = f.approvals.load('s', next.proposal.approval!.approvalId)!.request;
  if (card.schemaVersion !== 3) throw new Error('missing set');
  expect(members('s', card.previousWork!.digest)).toHaveLength(999 - shown);
});

it('rebuilds the missing-receipt warning from the approval on upgrade and clears it on acceptance', async () => {
  const f = await fixture(false, 'allow', true);
  await admit(f, proposal, false, 'pending', 'before upgrade');
  await f.decide();
  f.db.exec(DOWNGRADE_TO_V80_LEDGER_SQL);
  f.db.exec('BEGIN IMMEDIATE');
  migrateLedger(f.db, 'allow');
  f.db.exec('COMMIT');
  const next = await admit(f, { ...proposal, commandId: 'next', proposalId: 'next', runId: 'next' }, true, 'pending', 'after upgrade');
  expect(f.approvals.load('s', next.proposal.approval!.approvalId)!.request.summary).toContain('--command-id propose');
  await admit(f, proposal, false, 'accepted', 'receipt');
  await admit(f, { ...proposal, commandId: 'later', proposalId: 'later', runId: 'later' }, true, 'accepted', 'resolved');
});

const afterCommit = ['custody', 'receipt', 'audit', 'approval', 'proposal', 'finish'] as const;
const interruptions = ['committed', 'returned', 'writing'] as const;
type Cut = typeof interruptions[number] | 'undelivered' | 'unverified' | 'normal' | typeof afterCommit[number] | 'rejected' | 'denied' | 'unlinked' | 'unreadable' | 'missing' | 'unplanned' | 'parked';
async function chatCut(sameTurn: boolean, cut: Cut, fault: string) {
  const f = await fixture(false, 'allow', true), turns = await openSqliteAgentTurnStore(f.path, turnOptions);
  const job = purchase('a'), label = [sameTurn ? 'same' : 'separate', cut, fault].join('/');
  const denied = cut === 'denied' || cut === 'unlinked', before = cut === 'unplanned' || cut === 'parked', refused = denied || before || cut === 'rejected';
  const unknown = cut === 'missing' || cut === 'unreadable';
  const controller = new AbortController(), { signal } = controller, messages: string[] = [];
  const interrupted = interruptions.some(point => point === cut);
  const success = cut === 'normal' || cut === 'undelivered' || cut === 'unverified' || interrupted;
  const interrupt = () => controller.abort(fault);
  const verify = f.authority.verifyReplay, custody = f.store.loadRunWorkspaceCustody;
  const params = cut === 'parked' ? { phase: 'waiting-docker' } : { rule: 'TASK_KIND_NOT_REGISTERED', kinds: 'order', registered: 'purchase' };
  let committed = false, injected = false;
  function fail(): never {
    injected = true;
    throw fault === 'Error' ? new Error('lost response') : ErrorRegistry.createError(fault, { params });
  }
  async function plan() {
    if (cut === 'missing' || cut === 'unplanned') fail();
    if (cut === 'parked') return (await new RunIntentApplication(f.proposals, { verify: async () => principal }, { authorize: async () => {} }, { sample: () => ({ wallMs: 100, monotonicMs: 1 }) },
      async () => ({ id: 'setup', revision: 0, basis: 'a'.repeat(64), ready: false, reason: 'WORKER_SETUP_PENDING', params: { phase: 'waiting-docker' } }), async () => {})
      .preflight({ schemaVersion: 1, commandId: job.commandId, scopeId: 's', intent: 'Order' }))!;
    if (cut === 'rejected') return f.app().propose(job);
    if (cut === 'unlinked') await cutProposal(f, job, 'open');
    else await admit(f, job, false, 'pending', label);
    await answer(f, job.commandId, denied ? 'deny' : 'allow');
    if (denied) fail();
    f.state.session = async () => ({
      committed() { committed = true; if (cut === 'committed') interrupt(); if (cut === 'receipt') fail(); },
      async finish() { if (cut === 'finish') fail(); },
    });
    const load = f.proposals.loadProposal.bind(f.proposals), approval = f.approvals.load.bind(f.approvals);
    if (cut === 'proposal') f.proposals.loadProposal = (...args) => committed ? fail() : load(...args);
    if (cut === 'approval') f.approvals.load = (...args) => committed ? fail() : approval(...args);
    if (cut === 'audit') f.authority.verifyReplay = fail;
    if (cut === 'custody') f.store.loadRunWorkspaceCustody = fail;
    try {
      const result = await f.app().propose(job);
      if (cut === 'unreadable') {
        f.db.exec('ALTER TABLE run_receipts RENAME TO offline_receipts');
        fail();
      }
      return result;
    } finally { f.approvals.load = approval; f.proposals.loadProposal = load; }
  }
  try {
    f.state.modelSource = cut !== 'rejected';
    const chat = createAgentProposals({ projectRoot: f.root, options: {}, scopeId: 's', turnId: 'a', signal, locale: before ? 'tr' : 'en',
      peer: { pid: process.pid, uid: 1000, gid: 1000, assurance: 'linux-so-peercred' },
      views: async () => ({ cardLines: () => [], schemaChoices: () => [] }),
      emit(event) { if (event.kind === 'text') messages.push(event.text); },
      recordWorkIntent: (id, disposition, reason) => turns.recordWorkIntent('s', 'a', id, 'en', disposition, f.integrity, reason),
      sameTurn: sameTurn ? { callId: 'purchase', invocationId: 'invocation', chosenBrain: null,
        prepare: async () => ({ status: 'ok', text: 'prepared' }), finalize: plan, admit: plan } : null, plan });
    const tools = AI_PROPOSAL_TOOL_SPECS.filter(tool => tool.name === 'propose_work');
    const claim = { scopeId: 's', turnId: 'a', principalKey: 'owner', requestDigest: 'a'.repeat(64), claimedAtMs: 1 };
    let closing = false;
    const done: string[] = [];
    const input = { claim, messages: [{ role: 'user' as const, content: 'Order' }], tools, signal, ...(before && { language: 'tr' as const }),
      nativeSession: { schemaVersion: 1 as const, turnId: 'a', generation: 1, tools, approvalTtlMs: 1000 },
      ...(cut !== 'unverified' && { drained: async () => cut !== 'undelivered' }),
      emit(event: AgentTurnEvent) {
        if (event.kind === 'message' && event.message.role === 'assistant' && !event.message.toolCalls.length && cut === 'returned') interrupt();
        if (event.kind === 'done') done.push(event.finish);
      } };
    const ports: AgentTurnPorts = {
      now() { if (closing && cut === 'writing') interrupt(); return 3; },
      steer: { pending: () => [], join: () => false, close() { closing = true; return { joined: [], returned: [] }; } },
      serviceStopping: () => fault === 'shutdown' && signal.aborted,
      workCommand: chat.workCommand, describe: () => null, authorize: async () => 'allow',
      execute: (tool, args, _signal, id) => chat.apply(tool.name, args, id),
      invokeRound: async () => { throw new Error('unexpected round'); },
      async invokeAgent({ session }) {
        await session.propose({ id: 'purchase', name: 'propose_work', argumentsJson: '{"request":"Order"}' },
          { kind: 'codex-mcp', deckentCallId: 'purchase', callId: 'rpc', itemId: 'item' }, signal);
        if (!sameTurn && !success) return { status: 'failed', state: 'unknown' };
        return { status: 'responded', content: 'Purchase admitted', reasoning: '', toolCalls: [], finish: 'stop', usage: null };
      },
      ...(sameTurn && { finishPlanning: chat.finishSameTurn, planning: {
        active: true, normalClosed: true, pin: null, privateResult: () => null, beforeTool() {}, abandon() {},
        bindNativeSession() {}, bindDeliveryProjection() {}, preparationSettled() {}, preparationDelivered() {},
        nativeClosed() {}, terminalEnvelope: () => '', responseBody: (_pin, body) => body,
      } }),
    };
    const result = await runDurableAgentTurn(input, turns, ports);
    if (cut === 'unreadable') f.db.exec('ALTER TABLE offline_receipts RENAME TO run_receipts');
    expect(injected, label).toBe(!success && cut !== 'rejected' && cut !== 'parked');
    expect(committed, label).toBe(!refused && cut !== 'missing');
    if (success) {
      const finish = cut === 'normal' ? 'stop' : !interrupted || fault === 'shutdown' ? 'error' : 'cancelled';
      expect.soft(result.finish, label).toBe(finish);
      expect.soft(done, label).toEqual([finish]);
      expect(result.recorded, label).toBe(true);
      expect(result.answer, label).toBeTruthy();
      expect(result.note, label).toContain(job.commandId);
      if (cut === 'normal') expect(result.note, label).toBe(`The work was admitted. Follow it in /tasks. Command id: ${job.commandId}`);
      expect(await f.store.loadRunReceipt('s', job.commandId), label).toBeTruthy();
      expect.soft(await runDurableAgentTurn(input, turns, ports), label).toMatchObject({ replayed: true, finish, answer: result.answer });
    }
    f.authority.verifyReplay = verify;
    f.store.loadRunWorkspaceCustody = custody;
    f.state.session = undefined;
    f.state.modelSource = true;
    const expected = refused || cut === 'normal' ? 'accepted' : 'pending';
    await admit(f, planned('c', 'Reordered'), true, expected, label);
    const row = f.db.prepare("SELECT record FROM agent_turns WHERE turn_id='a'").get()!;
    expect(JSON.parse(String(row.record)).workIntent?.commands, label).toEqual(refused ? undefined : [job.commandId]);
    if (success) {
      if (expected === 'pending') expect(f.approvals.findRunCreate('s', 'c')!.request.summary, label).toContain(job.commandId);
      return;
    }
    expect(chat.workCommand(), label).toEqual(refused ? null : { commandId: job.commandId, uncertain: unknown, ...(!unknown && { recovered: true }) });
    if (before) {
      const reason = ErrorRegistry.createError(cut === 'parked' ? 'WORKER_SETUP_PENDING' : fault, { locale: 'tr', params }).message;
      expect(sameTurn ? result.note : messages.join(' '), label).toContain(reason);
      expect(messages.join(' ') + result.note, label).not.toMatch(/bilinmiyor|kontrol edin\. Komut/u);
    }
    if (!refused) {
      expect(messages.join(' '), label).toContain(unknown ? 'outcome is unknown' : '/tasks');
      expect(messages.join(' '), label).not.toContain('/do');
    }
  } finally { turns.close(); f.close(); }
}
it('generated chat cuts interrupt a successful purchase before return, after return and at the final write', async () => {
  for (const same of [true, false]) {
    for (const point of interruptions) for (const cause of ['disconnect', 'cancel', 'shutdown', 'timeout']) await chatCut(same, point, cause);
    for (const point of ['undelivered', 'unverified', 'normal'] as const) await chatCut(same, point, 'stream');
  }
}, 60_000);
it('generated chat cuts after commit preserve the purchase at every read, verification and session close', async () => {
  for (const same of [true, false]) for (const cut of afterCommit)
    for (const fault of ['ATTEMPT_STORE_BUSY', 'AUDIT_INTEGRITY', 'POLICY_DENIED', 'Error']) await chatCut(same, cut, fault);
}, 60_000);
it('generated chat cuts clear only proven refusals, including a denial before proposal linking', async () => {
  for (const same of [true, false]) for (const cut of ['rejected', 'denied', 'unlinked', 'missing', 'unreadable'] as const)
    await chatCut(same, cut, 'ATTEMPT_STORE_BUSY');
});
it('a refusal before admission gives its reason and leaves no previous job; a lost admission reply still warns', async () => {
  await chatCut(false, 'unplanned', 'RUN_ADMISSION_NOT_CONFIGURED');
  await chatCut(false, 'unplanned', 'RUN_PROPOSAL_BUDGET_MISSING');
  await chatCut(true, 'unplanned', 'BRAIN_GRAPH_INVALID');
  await chatCut(false, 'parked', 'none');
  await chatCut(false, 'missing', 'RUN_PROPOSAL_OUTCOME_UNKNOWN');
});
it('keeps the command when a denied card has a bad seal or conflicts with execution evidence', async () => {
  const f = await fixture(false), job = purchase('a'), turns = await openSqliteAgentTurnStore(f.path, turnOptions);
  f.state.modelSource = true;
  try {
    await turns.claim({ scopeId: 's', turnId: 'a', principalKey: 'owner', requestDigest: 'a'.repeat(64), claimedAtMs: 1 });
    await turns.recordWorkIntent('s', 'a', job.commandId, 'en');
    await cutProposal(f, job, 'open');
    await answer(f, job.commandId, 'deny');
    const reconcile = () => turns.recordWorkIntent('s', 'a', job.commandId, 'en', 'refused', f.integrity);
    const card = f.approvals.findRunCreate('s', job.commandId)!;
    const write = f.db.prepare('UPDATE approvals SET snapshot=? WHERE approval_id=?');
    write.run(JSON.stringify({ ...card, mac: '0'.repeat(64) }), card.request.approvalId);
    await expect(reconcile()).rejects.toMatchObject({ code: 'AGENT_TURN_UNAVAILABLE' });
    write.run(JSON.stringify(card), card.request.approvalId);
    f.db.prepare("INSERT INTO run_execution_intents VALUES('s',?,'owner','local-test','owner',100,?)").run(job.runId, job.commandId);
    expect(await reconcile()).toBe('unknown');
    expect(JSON.parse(String(f.db.prepare("SELECT record FROM agent_turns WHERE turn_id='a'").get()!.record)).workIntent.commands).toEqual([job.commandId]);
    await admit(f, planned('c', 'Reordered'), true, 'pending', 'contradictory admission');
  } finally { turns.close(); f.close(); }
});
