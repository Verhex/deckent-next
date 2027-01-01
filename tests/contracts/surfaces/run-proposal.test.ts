import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { afterEach, expect, it } from 'vitest';
import { createMcpServer, type McpApplications } from '#surfaces/core/mcp/index.js';
import { brainProposalLines } from '#surfaces/core/run-planning/index.js';
import { runProposalDigest, type RunProposalResult, type RunView } from '#engine/index.js';
import { runStatusKey } from '#surfaces/core/cli-human/index.js';
import { runStateWord } from '#surfaces/core/cli-run/index.js';
import { runStateText } from '#surfaces/core/terminal-work/index.js';
import { workSurfaceLabels } from '#surfaces/core/work-labels/index.js';
import { answerOnCard } from '#surfaces/core/cli-approval/index.js';
import { ErrorRegistry } from '#platform/index.js';
import type { ApprovalRecord } from '#domain/index.js';
import { createWorklineLedgerPorts } from '../support/cli-ledger-ports.js';
import { runCommand } from '../../fixtures/cli-input.js';
import { proposalFixture } from '../support/run-proposal.js';
import { pendingBrainFixture } from '../support/brain-proposal.js';
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
const proposal = proposalFixture(), digest = runProposalDigest(proposal);
const receipt: RunProposalResult = { schemaVersion: 1, run: null, runtimeTotalSpendEnforced: false, budgetSemantics: 'admission-check-only',
  proposal: { schemaVersion: 1, proposal, digest, revision: 1, recordedAt: 100, status: 'pending', reason: 'RUN_APPROVAL_REQUIRED', authority: null,
    approval: { approvalId: 'a', expiresAt: 1000, decisionRecordId: 'decision' }, binding: { schemaVersion: 1, proposalId: proposal.proposalId, digest,
      requiredPermissions: [], budgetCeiling: proposal.budgetCeiling, admission: { registryRevision: 'registry', registryDigest: 'a'.repeat(64), standingAdmission: false,
        budget: { budgetId: 'scope-budget', budgetRevision: 1, checkpointDigest: 'b'.repeat(64), checkedAt: 100, remainingMinorUnits: 1000 } } } } };
it.skipIf(process.platform === 'win32')('[unsupported on Windows: CLI JSON file input (no O_NOFOLLOW)] CLI file/pipe and inspect pass the same typed application input and expose truthful EN/TR states', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-proposal-cli-')); cleanup.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, '.deckent')); await writeFile(join(root, '.deckent/config.json'), '{}');
  const file = join(root, 'proposal.json'); await writeFile(file, JSON.stringify(proposal));
  const calls: unknown[] = [], output: string[] = [];
  const context = { root, env: { HOME: join(root, 'home'), USERPROFILE: join(root, 'home') }, stdout: { write(text: string) { output.push(text); } },
    async proposeRun(_root: string, input: unknown) { calls.push(input); return receipt; },
    async inspectRunProposal(_root: string, input: unknown) { calls.push(input); return receipt; } };
  await runCommand(['run', 'propose', '--proposal', file, '--json'], context);
  expect(JSON.parse(output.pop()!)).toEqual(receipt); expect(calls.pop()).toEqual(proposal);
  await runCommand(['run', 'propose', '--proposal', '-', '--lang', 'tr'], { ...context, stdin: Readable.from([JSON.stringify(proposal)]) });
  const tr = output.pop()!; expect(tr).toContain('Onay bekliyor'); expect(tr).toContain('toplam iş harcaması henüz sınırlanmıyor'); expect(tr).toContain('MCP onay kararı veremez'); expect(tr).not.toContain('{approvalId}');
  await runCommand(['run', 'inspect-proposal', '--scope', 's', '--id', 'r', '--command-id', 'propose', '--lang', 'en'], context);
  expect(calls.pop()).toEqual({ schemaVersion: 1, scopeId: 's', runId: 'r', commandId: 'propose' });
  const en = output.pop()!;
  expect(en).toContain('no total Run spending limit is enforced');
  for (const line of [en, tr]) expect(line).toContain('1970-01-01T00:00:01.000Z');
  for (const status of ['recorded', 'accepted', 'rejected', 'parked'] as const) {
    await runCommand(['run', 'inspect-proposal', '--scope', 's', '--id', 'r', '--command-id', 'propose', '--json'],
      { ...context, inspectRunProposal: async () => ({ ...receipt, proposal: { ...receipt.proposal, status } }) });
    expect(JSON.parse(output.pop()!).proposal.status).toBe(status);
  }
  const before = calls.length;
  await expect(runCommand(['run', 'propose', '--proposal', file, '--approve'], context)).rejects.toMatchObject({ code: 'CLI_USAGE' });
  await expect(runCommand(['run', 'propose', '--proposal', file, '--proposal', file], context)).rejects.toMatchObject({ code: 'CLI_USAGE' });
  await writeFile(file, JSON.stringify({ ...proposal, standingAdmission: true }));
  // BeUser D-12: an unknown field is named (with --schema) before anything is sent.
  await expect(runCommand(['run', 'propose', '--proposal', file], context)).rejects.toMatchObject({ code: 'CLI_INPUT_FIELD_INVALID', params: { field: 'standingAdmission', problem: 'unknown' } });
  expect(calls).toHaveLength(before);
});
it('MCP wire submits and inspects the same contract, rejects forged fields and exposes no approval mutator', async () => {
  const calls: unknown[] = [];
  let response = receipt;
  const applications: McpApplications = { inspectRun: async () => ({}), inspectInventory: async () => ({}),
    planRun: async () => response, proposeRun: async input => { calls.push(input); return response; }, inspectRunProposal: async query => { calls.push(query); return response; } };
  const connect = async (responseMaxBytes: number, locale: 'en' | 'tr') => {
    const server = createMcpServer(applications, { maxConcurrentCalls: 2, responseMaxBytes }, locale);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair(); await server.connect(serverTransport);
    const client = new Client({ name: 'proposal-test', version: '1' }); await client.connect(clientTransport);
    cleanup.push(async () => { await client.close(); await server.close(); });
    return client;
  };
  const client = await connect(65536, 'tr');
  const tools = (await client.listTools()).tools;
  expect(tools.find(t => t.name === 'propose_run')!.annotations).toMatchObject({ readOnlyHint: false, idempotentHint: true });
  expect(tools.find(t => t.name === 'inspect_run_proposal')!.annotations).toMatchObject({ readOnlyHint: true });
  expect(tools.find(t => t.name === 'propose_run')!.description).toContain("iş yürürken de deckent'in o iş için yapacağı yeni ücretli model çağrılarını durdurur");
  expect((await client.callTool({ name: 'propose_run', arguments: proposal })).structuredContent).toEqual(receipt); expect(calls.pop()).toEqual(proposal);
  const query = { schemaVersion: 1, scopeId: 's', runId: 'r', commandId: 'propose' };
  expect((await client.callTool({ name: 'inspect_run_proposal', arguments: query })).structuredContent).toEqual(receipt); expect(calls.pop()).toEqual(query);
  expect(JSON.stringify(await client.callTool({ name: 'propose_run', arguments: { ...proposal, approved: true } }))).toContain('MCP_INPUT_INVALID');
  for (const name of ['decide_approval', 'approve_run_proposal']) {
    expect(tools.map(t => t.name)).not.toContain(name);
    expect(JSON.stringify(await client.callTool({ name, arguments: { ...query, decision: 'allow' } }))).toContain('MCP_TOOL_UNKNOWN');
  }
  expect(calls).toEqual([]);
  response = { ...receipt, budgetSemantics: 'not-metered', proposal: { ...receipt.proposal, binding: { ...receipt.proposal.binding,
    admission: { ...receipt.proposal.binding.admission!, budgetSemantics: 'not-metered', budget: null } } } };
  expect((await client.callTool({ name: 'propose_run', arguments: proposal })).structuredContent).toEqual(response);
  expect((await client.callTool({ name: 'inspect_run_proposal', arguments: query })).structuredContent).toEqual(response);
  response = { ...receipt, reasonParams: { preview: 'over-limit' },
    proposal: { ...receipt.proposal, status: 'rejected', reason: 'NATIVE_WORKER_PACKAGE_REVIEW_OVER_LIMIT', approval: null } };
  const bounded = await connect(768, 'en');
  for (const request of [
    { name: 'propose_run', arguments: proposal },
    { name: 'plan_run', arguments: { schemaVersion: 1, commandId: 'plan', scopeId: 's', intent: 'Review the package' } },
    { name: 'inspect_run_proposal', arguments: query },
  ]) {
    const result = await client.callTool(request);
    expect(result.structuredContent).toEqual(response);
    expect.soft(result.content, request.name).toContainEqual({ type: 'text', text: expect.stringContaining('yeniden kullanılabilir paket izni verebilir') });
    expect.soft(await bounded.callTool(request), request.name).toMatchObject({ isError: true, content: [{ type: 'text', text: JSON.stringify({
      schemaVersion: 1, code: 'NATIVE_WORKER_PACKAGE_REVIEW_OVER_LIMIT',
      message: 'The complete package review is too large for a per-Run approval. An authorized person may grant a reusable package allowance with deckent coding template --allow-dependencies --kind <kind> --scope <scope>. Without that allowance, the Run cannot start with this package list.',
    }) }] });
  }
});

it.each(['en', 'tr'] as const)('non-metered proposal and /do preview explicitly waive only money checks (%s)', async locale => {
  const value: RunProposalResult = { ...receipt, budgetSemantics: 'not-metered', proposal: { ...receipt.proposal, binding: { ...receipt.proposal.binding,
    admission: { ...receipt.proposal.binding.admission!, budgetSemantics: 'not-metered', budget: null } } } };
  const expected = locale === 'tr' ? 'İşçiler: abonelik veya ek ücret gerektirmeyen model — API bütçesi uygulanmaz' : 'Workers: subscription or local model — no extra cost; budget check does not apply';
  const output: string[] = [];
  await runCommand(['run', 'inspect-proposal', '--scope', 's', '--id', 'r', '--command-id', 'propose', '--lang', locale], {
    inspectRunProposal: async () => value, stdout: { write(text: string) { output.push(text); } } });
  expect(output.join('')).toContain(expected); expect(brainProposalLines(value, locale).join('\n')).toContain(expected);
  expect(output.join('')).not.toContain(locale === 'tr' ? 'kabul anında kontrol' : 'checked at admission');
});

it.each(['en', 'tr'] as const)('paid Brain cost stays distinct from non-metered workers in both proposal renderers (%s)', async locale => {
  const model = { ...receipt.proposal.proposal, budgetCeiling: { currency: 'USD', limitMinorUnits: 5000 }, source: { kind: 'model' as const,
    receipt: { commandId: 'plan', invocationId: 'inv', reference: { providerId: 'fixture-api', providerVersion: 1, modelId: 'fixture-model', modelVersion: 1 }, responseDigest: 'a'.repeat(64) } } };
  const value: RunProposalResult = { ...receipt, budgetSemantics: 'not-metered', proposal: { ...receipt.proposal, proposal: model },
    planningSpending: { class: 'metered', currency: 'USD', amountMinorUnits: 2, evidence: 'measured-tariff' } };
  const expected = locale === 'tr' ? '0,02 $' : '$0.02';
  const lines = brainProposalLines(value, locale).join('\n');
  expect(lines).toContain('fixture-api/fixture-model'); expect(lines).toContain(expected);
  expect(lines).toContain(locale === 'tr' ? 'ücretli API' : 'paid API'); expect(lines).toContain(locale === 'tr' ? 'İşçiler:' : 'Workers:');
  const out: string[] = [];
  await runCommand(['run', 'inspect-proposal', '--scope', 's', '--id', 'r', '--command-id', 'propose', '--lang', locale], {
    root: '/unused', inspectRunProposal: async () => value, stdout: { write(text: string) { out.push(text); } } });
  expect(out.join('')).toContain(expected); expect(out.join('')).toContain('fixture-api/fixture-model');
  const unknown = brainProposalLines({ ...value, planningSpending: { class: 'metered', currency: 'USD', amountMinorUnits: null, evidence: 'held' } }, locale).join('\n');
  expect(unknown).toContain(locale === 'tr' ? 'bilinmiyor (kesinleşmedi)' : 'unknown (unsettled)'); expect(unknown).not.toContain(expected);
  const upper = brainProposalLines({ ...value, planningSpending: { ...value.planningSpending!, evidence: 'measured-tariff-upper-bound' } }, locale).join('\n');
  expect(upper).toContain(locale === 'tr' ? 'üst sınır' : 'upper bound');
  const metered = brainProposalLines({ ...value, budgetSemantics: 'admission-check-only' }, locale).join('\n');
  expect(metered).toContain(locale === 'tr' ? '50,00 $' : '$50.00'); expect(metered).not.toContain('5000');
  // Only a job admitted with an enforced limit says so.
  const enforced = brainProposalLines({ ...value, budgetSemantics: 'run-ceiling' }, locale).join('\n'), claim = locale === 'tr' ? 'Bu tavan iş yürürken de geçerlidir' : 'This limit also holds while the job runs';
  expect(enforced).toContain(claim); expect(metered).not.toContain(claim);
});

it.each(['en', 'tr'] as const)('returned durable Run identity leads the summary even with a long paid planning projection (%s)', locale => {
  const pending = pendingBrainFixture(), run: NonNullable<RunProposalResult['run']> = {
    schemaVersion: 3, runId: 'r', scopeId: 's', revision: 1, cancellationRequested: false, state: { kind: 'running' }, tasks: [],
  };
  const accepted: RunProposalResult = { ...pending, run, proposal: { ...pending.proposal, status: 'accepted', reason: null, approval: null,
    proposal: { ...pending.proposal.proposal, source: { kind: 'model', receipt: { commandId: 'plan', invocationId: 'inv',
      reference: { providerId: 'fixture-api', providerVersion: 1, modelId: 'fixture-model', modelVersion: 1 }, responseDigest: 'a'.repeat(64) } } } },
    planningSpending: { class: 'metered', currency: 'USD', amountMinorUnits: 2, evidence: 'measured-tariff' } };
  const lines = brainProposalLines(accepted, locale);
  // F-W1: /do and a chat proposal admit a Run with one wording.
  expect(lines[0]).toBe(locale === 'en' ? 'Work started (Run r). Follow it in /tasks; the task outcome is decided when the worker finishes.' : 'İş r başladı. /tasks üzerinden takip edin; görevin sonucu işçi bitince belirlenir.');
  expect(lines.join('\n')).toContain('fixture-api/fixture-model');
  expect(brainProposalLines(pending, locale)[0]).not.toBe(lines[0]);
});

it.each(['en', 'tr'] as const)('shows subscription planning as plan usage without a monetary zero or API label (%s)', locale => {
  const value = pendingBrainFixture();
  const proposal = { ...value.proposal.proposal, source: { kind: 'model' as const, receipt: { commandId: 'plan', invocationId: 'inv',
    reference: { providerId: 'fixture', providerVersion: 1, modelId: 'plan-model', modelVersion: 1 }, responseDigest: 'a'.repeat(64) } } };
  const lines = brainProposalLines({ ...value, budgetSemantics: 'not-metered', proposal: { ...value.proposal, proposal },
    planningSpending: { class: 'not-metered', billingAxis: 'subscription', currency: null, amountMinorUnits: null, evidence: 'plan-usage' } }, locale).join('\n');
  expect(lines).toContain(locale === 'tr' ? 'abonelik planı' : 'subscription plan');
  expect(lines).toContain(locale === 'tr' ? 'plan kullanımı; parasal ücret yok' : 'plan usage; no monetary charge');
  expect(lines).not.toContain('$0'); expect(lines).not.toContain(locale === 'tr' ? 'ücretli API' : 'paid API');
});

it('BeUser DR3-02: a held pool is named on the card before y, the admitted Run is "accepted, starts when the pool is resumed", and every status word says waiting (EN/TR)', () => {
  const pool = { state: 'held', poolId: 'workers', hold: { changedBy: { issuer: 'host', subject: '1000' }, reason: 'team meeting' } };
  const before = brainProposalLines(receipt, 'tr', pool).join('\n');
  expect(before).toContain('Havuz workers bekletmede (host/1000: team meeting). Onaylarsanız iş oluşturulur ve bekler; yalnız havuz açılınca başlar (deckent pool resume --pool workers).');
  const run = { schemaVersion: 3, runId: 'r', scopeId: 's', state: { kind: 'running' }, tasks: [], pool: { poolId: 'workers', waiting: [{ taskId: 't', reason: { code: 'pool-held', poolId: 'workers' } }] } } as unknown as RunView;
  const after = brainProposalLines({ ...receipt, run }, 'en', pool).join('\n');
  expect(after).toContain('Run r was accepted, but pool workers is on hold'); expect(after).not.toContain('Work started');
  expect(brainProposalLines(receipt, 'en', { ...pool, state: 'open' }).join('\n')).not.toContain('on hold');
  expect(runStatusKey(run)).toBe('pool-held'); expect(runStatusKey({ ...run, pool: undefined } as unknown as RunView)).toBe('running');
  expect(runStateWord(run, 'tr')).toBe('bekliyor — havuz workers bekletmede (deckent pool status; açmak için: deckent pool resume --pool workers)');
  expect(runStateText(run, workSurfaceLabels('en').jobs!)).toBe('waiting — pool workers is on hold (deckent pool status; release: deckent pool resume --pool workers)');
});

it.each(['en', 'tr'] as const)('a yes on the CLI card or in /approvals sends the stored proposal and tells the outcome; a start that does not happen names what is left (%s)', async locale => {
  const actor = { id: 'owner', issuer: 'test', subject: 'owner' }, hex = 'a'.repeat(64);
  const record = { request: { schemaVersion: 3, approvalId: 'a', scopeId: 's', subject: { kind: 'run-create', runId: 'r', commandId: 'propose', inputDigest: hex, admissionDigest: hex, decisionRecordId: 'd' },
    requester: actor, actionDigest: hex, policyRevision: 'p', summary: 'Start the job', createdAt: 1, expiresAt: 4_000_000_000_000,
    facts: { risk: { source: 'effect-class', effectClass: 'write', authority: false }, reversibility: { kind: 'none' }, onExpiry: 'nothing-runs', requiredAssurance: 'peer-session' } },
  revision: 0, status: 'pending', decision: null, keyId: 'k', mac: hex } as unknown as ApprovalRecord;
  const sent: unknown[] = [];
  let answer: () => Partial<RunProposalResult['proposal']> = () => ({});
  const ports = {
    decideApproval: async (input: unknown) => { const { decision, commandId } = input as { decision: 'allow' | 'deny'; commandId: string };
      return { ...record, revision: 1, status: 'decided', decision: { schemaVersion: 4, commandId, decision, actor, sessionId: 'x', channel: 'local-cli', reason: 'r', decidedAt: 2,
        requestDigest: hex, commandDigest: hex, idempotencyKeyHash: hex, assurance: 'peer-session', deciderClass: 'human-tty' } }; },
    inspectRunProposal: async (_root: string, input: unknown) => { sent.push(input); return receipt; },
    proposeRun: async (_root: string, input: unknown) => { sent.push(input); return { ...receipt, proposal: { ...receipt.proposal, ...answer() } }; } };
  const ledger = createWorklineLedgerPorts({ root: '/unused', scopeId: 's', options: {}, locale, inspectWorkers: async () => { throw new Error(); }, inspectRun: async () => { throw new Error(); },
    listApprovals: async () => [record], decideApproval: ports.decideApproval, approvedWork: ports })!;
  const both = async (decision: 'once' | 'no') => [await answerOnCard(record, undefined, 's', { root: '/unused', ...ports } as never, async () => decision, locale),
    await (await ledger.decideApproval!({ approvalId: 'a', revision: 0 }, decision === 'once' ? 'allow' : 'deny')).startWork!().then(started => started?.text ?? null)];
  const id = locale === 'en' ? 'Command id: propose' : 'Komut kimliği: propose', failed = locale === 'en' ? 'The job did not start' : 'İş başlamadı';
  await both('no'); expect(sent).toEqual([]);
  answer = () => ({ status: 'accepted', approval: null, reason: null });
  for (const text of await both('once')) { expect(text).toContain('deckent run inspect --scope s --id r'); expect(text).not.toContain(failed); }
  expect(sent).toEqual([1, 2].flatMap(() => [{ schemaVersion: 1, scopeId: 's', runId: 'r', commandId: 'propose' }, proposal]));
  // A held pool: the job is accepted and waits, on both surfaces; it is not called started.
  Object.assign(ports, { inspectPoolHold: async () => ({ state: 'held', poolId: 'workers', hold: { changedBy: { issuer: 'os', subject: 'sam' }, reason: 'nightly' } }) });
  for (const text of await both('once')) { expect(text).toContain(locale === 'en' ? 'was accepted, but pool workers is on hold' : 'kabul edildi, ancak havuz workers bekletmede'); expect(text).not.toMatch(/has started|başladı/u); }
  Object.assign(ports, { inspectPoolHold: async () => { throw new Error('unread'); } });
  for (const text of await both('once')) expect(text).toContain('deckent run inspect --scope s --id r');
  for (const [next, shown] of [[() => ({}), id], [() => ({ status: 'rejected' as const, reason: 'RUN_PROPOSAL_BUDGET_MISSING', approval: null }), 'commandId'],
    [() => ({ status: 'parked' as const, reason: 'APPROVAL_STALE', approval: null }), 'commandId'],
    [() => { throw ErrorRegistry.createError('AI_RUN_SESSION_CAPACITY'); }, id]] as const) {
    answer = next; const [card, terminal] = await both('once'); expect(card).toContain(locale === 'en' ? 'Decision: ' : 'Karar: '); // the plain CLI says the recorded yes on its own line
    for (const text of [card, terminal]) { expect(text).toContain(failed); expect(text).toContain(shown); }
  }
  answer = () => { throw ErrorRegistry.createError('RUN_PROPOSAL_OUTCOME_UNKNOWN'); }; // The start may have happened: never "did not start".
  for (const text of await both('once')) { expect(text).toContain(id); expect(text).not.toContain(failed); }
});
