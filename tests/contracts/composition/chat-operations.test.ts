import { chmod, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindChatOperations } from '#composition/core/chat-operations/index.js';
import type { PlanServiceRun } from '#composition/core/agent-turn/index.js';
import { proposeConfiguredRun } from '#composition/core/runs/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { DeckentOperationAccess, DECKENT_OPERATION_LIMITS, DECKENT_OPERATIONS, DECKENT_ROW_FIELDS, FIRST_RUN_TOOL_NAMES, type DeckentOperationId } from '#engine/index.js';
import { firstRunPolicyTemplate, firstRunProposalRules, mcpPrincipalRef } from '#domain/index.js';
import { readRunChanges, withMcpPrincipal } from '#adapters/index.js';
import { clockText, shortId } from '#platform/index.js';
import { closeModeRuntimes, me, modeRuntime, principal, reference, rule } from '../support/agent-turn-modes.js';
import { proposalFixture } from '../support/run-proposal.js';
import { advanceJob, recordJob, recordSpending, recordTicket, recordWorkerCard } from '../support/chat-work-records.js';
import { doctorVerdict } from '#surfaces/index.js';

// Replaced boundaries: the delivery brief in a mixed list and what the container runtime says of a recorded worker (no Docker in this test).
// `between` runs after a Run was read and before its results are: the moment another process may move the job on.
const worker = vi.hoisted(() => ({ state: 'running', mixed: false, between: null as null | (() => Promise<void>) }));
vi.mock('#adapters/index.js', async original => {
  const real = await original<typeof import('#adapters/index.js')>();
  return { ...real, inspectRecordedTaskActivity: async () => ({ state: worker.state, handle: null }),
    readMonitorRunResults: async (...args: Parameters<typeof real.readMonitorRunResults>) => { const step = worker.between; worker.between = null; await step?.(); const rows = await real.readMonitorRunResults(...args);
      if (!worker.mixed || args[2].runId === READY) return rows;
      return new Map([...rows].map(([key, brief]) => [key, args[2].runId === LIVE ? { ...brief, deliveryOutlook: 'patch-not-prepared' as const }
        : { ...brief, runDelivery: { state: 'delivering' as const, commit: null } }]));
    } };
});

// Owner 379: the model answers "which jobs wait?" from deckent's real state through one read tool, inside BOTH the AI actor's and the person's authority.
afterEach(async () => { vi.unstubAllEnvs(); worker.state = 'running'; worker.mixed = false; worker.between = null; await closeModeRuntimes(); vi.restoreAllMocks(); });
const AI = mcpPrincipalRef(me[0]!), SECRET = 'ghp_0123456789abcdefghijklmnopqrstuvwxyzAB';
const grant = (id: string, kind: string, actions: string[], principals: readonly object[], effect = 'allow') => ({ id, effect, actions, scopes: ['scope'], principals, resource: { kind, ids: 'all' } });
const OBSERVE = [['run', 'inspect'], ['attempt', 'read-output'], ['approval', 'inspect'], ['provider-spend-account', 'inspect'], ['model-invocation', 'inspect'], ['scope', 'inspect']] as const;
const grants = (without: { ai?: string; person?: string } = {}) => OBSERVE.flatMap(([kind, action]) => [...(without.ai === kind ? [] : [grant(`ai-${kind}`, kind, [action], [AI])]),
  ...(without.person === kind ? [] : [grant(`person-${kind}`, kind, [action], me)])]);
const V20 = firstRunProposalRules([], me[0]!, ['scope']).wanted as unknown as Record<string, unknown>[];
const RUN = '3f2b8c1e-1111-4222-8333-444455556666';
/** The real Run proposal and admission with a fixed plan: one job that waits for the person's approval. */
const plan: PlanServiceRun = async (root, command, options) => {
  const { principal } = await loadConfiguredScopeContext(root, command.scopeId, options, 'write');
  const draft = proposalFixture('business', { id: principal.id, issuer: principal.issuer, subject: principal.subject });
  return proposeConfiguredRun(root, { ...draft, scopeId: command.scopeId, commandId: command.commandId, proposalId: command.commandId, runId: command.commandId === 'second' ? '9a9a9a9a-1111-4222-8333-444455556666' : RUN }, options);
};
const doctor = vi.fn(async () => ({ state: 'warnings' as const, scopeId: 'scope', rows: [{ id: 'work.docker', state: 'warning', text: `Docker is not running ${SECRET}`, next: 'Start Docker' }] }));
const start = (extra: Record<string, unknown>[] = [], without: Parameters<typeof grants>[0] = {}) =>
  modeRuntime({ grants: [...grants(without), ...V20, ...extra], mode: null, planWork: plan, chatOperations: bindChatOperations(doctor) });
type Fixture = Awaited<ReturnType<typeof modeRuntime>>;
const offered = (f: Fixture) => (f.sent.at(-1) as unknown as { tools?: { function: { name: string; parameters: { properties: { operation: { enum: string[] } } } } }[] }).tools?.find(tool => tool.function.name === 'deckent')?.function.parameters.properties.operation.enum;
const ask = (f: Fixture, operation: string, input?: object) => f.call('deckent', { operation, ...(input ? { input } : {}) });
const durable = (f: Fixture) => JSON.stringify(['runs', 'run_receipts', 'approvals'].map(table => f.rows(`SELECT * FROM ${table}`)));

describe.skipIf(process.platform !== 'linux')('the deckent tool over the real service', () => {
  it('every operation answers from the real state, with short numbers, no secret, no card and no write', async () => {
    const f = await start();
    expect(JSON.parse((await ask(f, 'runs.list')).text), 'an empty scope says zero').toMatchObject({ total: 0, awaitingApproval: 0, runs: [] });
    const proposed = await f.call('propose_work', { request: 'Buy paper' }, 'allow');
    expect(f.rows('SELECT * FROM runs'), proposed.text).toHaveLength(1);
    // A second proposal by the AI actor outside the chat leaves its card waiting for the person.
    const waiting = await withMcpPrincipal(() => plan(f.project, { scopeId: 'scope', commandId: 'second' } as never, { env: f.env }, undefined as never, undefined as never)).catch((error: unknown) => error);
    expect(f.rows("SELECT * FROM approvals").length, JSON.stringify(waiting)).toBe(2);
    const before = durable(f);
    const read = async (id: DeckentOperationId, input?: object) => {
      const answer = await ask(f, id, input);
      expect(answer, `${id}: ${answer.text}`).toMatchObject({ status: 'ok', card: false });
      expect(answer.text).not.toContain(RUN); expect(answer.text).not.toContain(SECRET);
      return JSON.parse(answer.text) as Record<string, unknown>;
    };
    // The second request is not a job before its yes: the list says that something waits there too, so "which jobs wait?" never answers "none".
    expect(await read('runs.list')).toMatchObject({ total: 1, awaitingApproval: 1, runs: [{ run: shortId(RUN), state: expect.any(String), tasks: { total: 1, done: 0 } }] });
    expect(await read('runs.show', { run: shortId(RUN) })).toMatchObject({ run: shortId(RUN), total: 1, tasks: [{ phase: expect.any(String) }] });
    expect(await read('workers.list')).toMatchObject({ total: 0, workers: [] });
    expect(await read('approvals.list')).toMatchObject({ total: 1, approvals: [{ about: expect.any(String), summary: expect.any(String), minutesLeft: expect.any(Number) }] });
    expect(await read('deliveries.list')).toMatchObject({ total: 0, deliveries: [] });
    expect(await read('models.list')).toMatchObject({ total: 1, models: [{ model: 'native-chat', connection: 'local-openai', ready: false, thisChat: true, problem: 'MODEL_INVOCATION_RESULT_LIMIT' }] });
    expect(await read('spending.show')).toMatchObject({ operation: 'spending.show', budget: 'not-recorded' }); // as `models spending`: no account snapshot, which never means zero spend
    expect(await read('installation.check')).toMatchObject({ total: 1, state: 'warnings', problems: [{ check: 'work.docker', next: 'Start Docker' }] });
    expect(offered(f)).toEqual(Object.keys(DECKENT_OPERATIONS));
    expect(durable(f)).toBe(before);
    // A key that is there but cannot be trusted hides a waiting card: that is a failed read, never "no approvals".
    const keys = join(f.data, 'approvals'), key = join(keys, (await readdir(keys)).find(name => name.endsWith('.key') && !name.includes('salt'))!);
    await chmod(key, 0o644);
    expect(await ask(f, 'approvals.list')).toMatchObject({ status: 'error', text: expect.stringContaining('not an empty list') });
    await chmod(key, 0o600);
    // So does a key that is gone while the ledger holds cards: only an installation that never had one has no approvals.
    await rename(key, `${key}.away`);
    expect(await ask(f, 'approvals.list')).toMatchObject({ status: 'error', text: expect.stringContaining('not an empty list') });
    expect((await ask(f, 'runs.list')).status).toBe('error');
    await rename(`${key}.away`, key);
    expect(await ask(f, 'runs.show', { run: 'ffffffff' })).toMatchObject({ status: 'error', text: expect.stringContaining('job-not-found') });
    expect(await ask(f, 'runs.show', {})).toMatchObject({ status: 'error', text: expect.stringContaining('input schema') });
  }, 60_000);

  it.each([['the AI actor', { ai: 'run' }], ['the person', { person: 'run' }]] as const)('a grant %s lacks removes the operation from the offer and refuses its call; the rest stays', async (_who, without) => {
    const f = await start([], without), refused = await ask(f, 'runs.list');
    expect(offered(f)).toEqual(['approvals.list', 'models.list', 'spending.show']);
    expect(refused.status).not.toBe('ok'); expect(refused.text).not.toContain('"total"');
    expect(await ask(f, 'approvals.list')).toMatchObject({ status: 'ok' });
  }, 60_000);

  it('an explicit rule against the tool closes it whole', async () => {
    const f = await start([rule('no-deckent', 'agent-tool', ['deckent'], 'deny')]);
    expect((await ask(f, 'approvals.list')).status).not.toBe('ok');
    expect(offered(f)).toBeUndefined();
  }, 60_000);

  it('a revocation after the offer applies to the next call, and a failed read is never told as an empty list', async () => {
    const f = await start();
    doctor.mockRejectedValueOnce(new Error('probe broke'));
    const failed = await ask(f, 'installation.check');
    expect(failed).toMatchObject({ status: 'error', text: expect.stringContaining('not an empty list') }); expect(failed.text).not.toContain('probe broke');
    await f.writeAuthority([...grants(), grant('person-no-approvals', 'approval', ['inspect'], me, 'deny')], null, 'r2');
    expect((await ask(f, 'approvals.list')).status).not.toBe('ok');
  }, 60_000);
});

// Review 375: what a person sees on day one, with real records and the untouched first-run policy: the AI actor holds no `attempt/read-output` there.
const DAY_ONE = firstRunPolicyTemplate({ principal: me[0]!, scopeId: 'scope', ...FIRST_RUN_TOOL_NAMES }).policy.grants as unknown as Record<string, unknown>[];
const READY = '5a5a5a5a-1111-4222-8333-444455556666', LIVE = '6b6b6b6b-1111-4222-8333-444455556666';
const aiRule = (id: string, kind: string, action: string, ids: string[]) => ({ ...grant(id, kind, [action], [AI], 'deny'), resource: { kind, ids } });
const dayOne = (extra: Record<string, unknown>[] = [], check: Parameters<typeof bindChatOperations>[0] = doctor) => modeRuntime({ grants: [...DAY_ONE, ...extra], mode: null, planWork: plan, chatOperations: bindChatOperations(check) });
const json = async (f: Fixture, id: DeckentOperationId, input?: object) => { const answer = await ask(f, id, input); expect(answer, `${id}: ${answer.text}`).toMatchObject({ status: 'ok' }); return JSON.parse(answer.text) as Record<string, unknown>; };
describe.skipIf(process.platform !== 'linux')('daily failures on the first-run policy', () => {
  const today = { state: 'failed-today' };
  it('includes a failed evaluation immediately while the job waits, without counting a later success or cancellation', async () => {
    const f = await dayOne(), now = Date.now();
    await recordJob(f, READY, 'Waiting', 'failed', undefined, now);
    await recordJob(f, RUN, 'Accepted later', 'accepted');
    await recordJob(f, 'stopped', 'Cancelled', 'cancelled');
    expect(await json(f, 'runs.list', today)).toMatchObject({ total: 1, deliveryFailures: 'not-checked',
      runs: [{ run: shortId(READY), state: 'parked', failure: 'dependency-failed', failedAt: clockText(now) }] });
    f.exec(`UPDATE run_receipts SET command=json_remove(command,'$.now') WHERE command_id='evaluate-${READY}-t'`);
    expect(await json(f, 'runs.list')).toMatchObject({ total: 2, runs: expect.arrayContaining([expect.objectContaining({ run: shortId(READY), changedAt: null })]) });
  }, 60_000);

  it('includes an incomplete job with a failed part at the time of evaluation', async () => {
    const f = await dayOne(), now = new Date().setHours(12, 0, 0, 0);
    await recordJob(f, READY, 'Part failed', 'incomplete', now + 60_000, now);
    expect(await json(f, 'runs.list', today)).toMatchObject({ total: 1,
      runs: [{ state: 'incomplete', failedAt: clockText(now), changedAt: clockText(now + 60_000), tasks: { total: 2, done: 1 } }] });
  }, 60_000);

  it('excludes a failure yesterday closed today and reports the local day even for zero', async () => {
    vi.stubEnv('TZ', 'Europe/Istanbul');
    const f = await dayOne(), midnight = new Date().setHours(0, 0, 0, 0);
    await recordJob(f, LIVE, 'Yesterday', 'failed', midnight, midnight - 1);
    expect(await json(f, 'runs.list', today)).toMatchObject({ total: 0, today: clockText(midnight), deliveryFailures: 'not-checked', runs: [] });
  }, 60_000);

  it('counts a part that failed today although another part of the job failed yesterday', async () => {
    const f = await dayOne(), midnight = new Date().setHours(0, 0, 0, 0);
    await recordJob(f, READY, 'Two parts', 'incomplete', undefined, midnight, midnight - 1);
    expect(await json(f, 'runs.list', today)).toMatchObject({ total: 1, runs: [{ run: shortId(READY), failedAt: clockText(midnight) }] });
  }, 60_000);

  it('distinguishes a rejection, an unknown evaluation and a lost worker with an audited unknown outcome', async () => {
    const f = await dayOne(), now = Date.now();
    await recordJob(f, READY, 'Rejected', 'rejected');
    await recordJob(f, LIVE, 'Undecided', 'unknown');
    await recordJob(f, RUN, 'Lost', 'lost', undefined, now);
    expect(await json(f, 'runs.list', today)).toMatchObject({ total: 3, runs: [
      { run: shortId(RUN), failure: 'outcome-unknown', failedAt: clockText(now) },
      { run: shortId(LIVE), failure: 'outcome-unknown' }, { run: shortId(READY), failure: 'rejected' }] });
  }, 60_000);

  it('filters by local failure day before paging and separates missing times from a real scan limit', async () => {
    vi.stubEnv('TZ', 'Europe/Istanbul');
    const f = await dayOne([aiRule('hide-run', 'run', 'inspect', [RUN])]), midnight = new Date().setHours(0, 0, 0, 0);
    expect(clockText(midnight)).toMatch(/ 00:00:00\+03$/u);
    await recordJob(f, READY, 'Old job', 'failed', midnight);
    await advanceJob(f, READY); // A late cancellation request adds a receipt without changing the failed outcome.
    await recordJob(f, LIVE, 'Yesterday', 'failed', midnight - 1);
    await recordJob(f, RUN, 'Hidden', 'failed', midnight);
    await recordJob(f, 'stopped', 'Cancelled job', 'cancelled');
    const scan = (visible: (id: string) => boolean) => readRunChanges(f.ledger, { busyTimeoutMs: 1000, journalMode: 'delete', durability: 'full' },
      'scope', { failures: true, maxEntries: 1 }, visible, 5, new AbortController().signal);
    const only = scan(id => id === READY);
    expect(only.partial).toBe(false);
    expect(only.changes.get(READY)?.failedAt).toBe(midnight);
    expect(scan(() => true).partial).toBe(true);
    const one = { ...today, limit: 1 };
    expect(await json(f, 'runs.list', one)).toMatchObject({ total: 1, runs: [{ run: shortId(READY), state: 'failed', changedAt: clockText(midnight) }] });
    expect(await json(f, 'runs.list', { state: 'all' })).toMatchObject({ total: 3, runs: [
      { state: 'cancelled', changedAt: null }, { state: 'failed', changedAt: clockText(midnight - 1) }, { state: 'failed', changedAt: clockText(midnight) }] });
    f.exec(`UPDATE run_receipts SET command=json_remove(command,'$.now') WHERE command_id='evaluate-${READY}-t'`);
    expect(await json(f, 'runs.list', one)).toMatchObject({ total: 'at least 0 (incomplete)', unknownFailureTime: 1, partial: true, runs: [] });
    f.exec(`UPDATE run_receipts SET command=json_set(command,'$.now',${midnight}) WHERE command_id='evaluate-${READY}-t';
      WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<=${DECKENT_OPERATION_LIMITS.runReceipts})
      INSERT INTO run_receipts(scope_id,command_id,command,snapshot) SELECT CASE WHEN i%2=0 THEN 'scope' ELSE 'other' END,'padding-'||i,'{}',
        json_object('identity',json_object('scopeId','scope','runId','${RUN}')) FROM n`);
    expect(await json(f, 'runs.list', one)).toMatchObject({ total: 1 });
    f.exec(`UPDATE run_receipts SET scope_id='scope',snapshot=json_set(snapshot,'$.identity.runId','${LIVE}') WHERE command_id LIKE 'padding-%'`);
    expect(await json(f, 'runs.list', one)).toMatchObject({ total: 'at least 0 (incomplete)', partial: true, runs: [] });
  }, 60_000);
});

describe.skipIf(process.platform !== 'linux')('the deckent tool over real records on the first-run policy', () => {
  it('names the job that awaits delivery, the running worker and the spending, and nothing the worker wrote', async () => {
    const f = await dayOne(); await recordJob(f, READY, 'Add the edge tests', 'ready'); await recordJob(f, LIVE, 'Fix the report', 'running'); recordSpending(f);
    expect(await json(f, 'deliveries.list')).toEqual({ operation: 'deliveries.list', total: 1, deliveries: [{ run: '5a5a5a5a', title: expect.stringContaining('Add the edge tests'), state: 'awaiting-delivery', by: 'human' }] });
    expect(await json(f, 'runs.list')).toMatchObject({ total: 2, runs: expect.arrayContaining([expect.objectContaining({ run: '5a5a5a5a', delivery: 'awaiting-delivery', deliveryStatus: 'awaiting-delivery' })]) });
    expect(await json(f, 'workers.list')).toEqual({ operation: 'workers.list', total: 1, workers: [{ run: '6b6b6b6b', task: 't', process: 'running' }] });
    worker.state = 'unknown'; // a worker nobody can confirm is never counted as running
    expect(await json(f, 'workers.list')).toEqual({ operation: 'workers.list', total: 0, workers: [], unconfirmed: 1 });
    expect(await json(f, 'spending.show')).toMatchObject({ budget: 'set', amounts: expect.arrayContaining([{ name: 'limit', amount: expect.stringContaining('10') }, { name: 'settled', amount: expect.stringMatching(/2[.,]50/u) }]) });
    const shown = await ask(f, 'runs.show', { run: '5a5a5a5a' });
    expect(JSON.parse(shown.text)).toMatchObject({ run: '5a5a5a5a', delivery: 'awaiting-delivery', deliveryStatus: 'awaiting-delivery', tasks: [{ phase: 'accepted' }] }); expect(shown.text).not.toContain('WORKER_');
  }, 60_000);

  it('a job the AI actor may not inspect is in no answer, and an output rule against it is told as "cannot see", never as an empty list', async () => {
    const hidden = await dayOne([aiRule('ai-no-ready', 'run', 'inspect', [READY])]); await recordJob(hidden, READY, 'Secret plan', 'ready');
    for (const id of ['deliveries.list', 'runs.list'] as const) { const { text } = await ask(hidden, id); expect(text).not.toContain('5a5a5a5a'); expect(text).not.toContain('Secret plan'); }
    await closeModeRuntimes();
    const closed = await dayOne([aiRule('ai-no-output', 'attempt', 'read-output', [`${READY}-t`])]); await recordJob(closed, READY, 'Add the edge tests', 'ready');
    expect(await ask(closed, 'deliveries.list')).toMatchObject({ status: 'error', text: expect.stringContaining('delivery-state-not-visible') });
    expect(await json(closed, 'runs.list')).toMatchObject({ total: 1, runs: [{ delivery: 'not-visible' }] });
  }, 90_000);

  it('a queued delivery is judged by its own attempt, also when the job moves on between the two reads: what could not be checked is not visible, never open', async () => {
    const queued = async (extra: Record<string, unknown>[]) => { const f = await dayOne(extra); await recordJob(f, LIVE, 'Fix the report', 'running'); recordTicket(f, LIVE); return f; };
    const open = await queued([]);
    expect(await json(open, 'deliveries.list')).toEqual({ operation: 'deliveries.list', total: 1, deliveries: [{ run: '6b6b6b6b', title: 'Fix the report', state: 'queued', by: 'service' }] });
    worker.between = () => advanceJob(open, LIVE);
    expect(await ask(open, 'deliveries.list')).toMatchObject({ status: 'error', text: expect.stringContaining('delivery-state-not-visible') });
    await closeModeRuntimes();
    const closed = await queued([aiRule('ai-no-output', 'attempt', 'read-output', [`${LIVE}-t`])]);
    for (const step of [null, () => advanceJob(closed, LIVE)]) {
      worker.between = step; const answer = await ask(closed, 'deliveries.list');
      expect(answer).toMatchObject({ status: 'error', text: expect.stringContaining('delivery-state-not-visible') }); expect(answer.text).not.toContain('queued');
    }
    expect(await json(closed, 'runs.list')).toMatchObject({ runs: [{ delivery: 'not-visible' }] });
  }, 90_000);

  it('the doctor report is cut row by row to what the AI actor may see: no other scope, no closed job, and the count of the rest', async () => {
    const parked = (scopeId: string, runId: string) => ({ scopeId, runId, state: 'parked', blocker: { code: 'parked', detail: `CODE_OF_${runId.toUpperCase()}` } });
    // The real doctor over a monitor that sees both of the person's scopes.
    const real: Parameters<typeof bindChatOperations>[0] = (root, options) => doctorVerdict(root, { root, env: options.env,
      inspectMonitor: async () => ({ installs: [{ id: 'current', status: 'available', pools: [], runs: [parked('scope', 'open'), parked('scope', 'closed'), parked('other', 'foreign')] }] }) } as never, options);
    const f = await dayOne([aiRule('ai-no-closed', 'run', 'inspect', ['closed'])], real), { text, status } = await ask(f, 'installation.check'), answer = JSON.parse(text) as { total: number; hidden: number; problems: { check: string; text: string }[] };
    expect(status).toBe('ok'); expect(answer.problems.filter(row => row.check === 'work.stuckRun')).toEqual([expect.objectContaining({ text: expect.stringContaining('CODE_OF_OPEN') })]);
    expect(answer.hidden).toBeGreaterThanOrEqual(2); expect(answer.total).toBe(answer.problems.length);
    for (const secret of ['closed', 'CLOSED', 'foreign', 'FOREIGN', 'other']) expect(text.replaceAll('another', '')).not.toContain(secret);
  }, 60_000);

  it('an unknown doctor row and one whose right the AI actor lacks are counted, never shown', async () => {
    const rows = [{ id: 'setup.service', state: 'warning', text: 'shown' }, { id: 'security.secretUse', state: 'warning', text: 'KEY_NAME' }, { id: 'new.row', state: 'error', text: 'unknown row' }, { id: 'work.budgetPeriod', state: 'warning', text: 'budget text' }];
    const f = await dayOne([grant('ai-no-spend', 'provider-spend-account', ['inspect'], [AI], 'deny')], async () => ({ state: 'errors', scopeId: 'scope', rows }));
    expect(await json(f, 'installation.check')).toEqual({ operation: 'installation.check', total: 1, state: 'warnings', problems: [{ check: 'setup.service', level: 'warning', text: 'shown' }], hidden: 3 });
    rows.shift(); // nothing visible is left, but something is wrong: never told as a healthy installation
    expect(await json(f, 'installation.check')).toMatchObject({ total: 0, state: 'not-fully-visible', problems: [], hidden: 3 });
  }, 60_000);

  it('on the untouched first-run policy the rows whose right the AI actor holds are shown; measured in another scope, that scope is not named', async () => {
    const ids = ['work.models', 'work.delivery', 'work.budgetPeriod', 'security.audit'], measured = { scope: 'scope' };
    const f = await dayOne([], async () => ({ state: 'warnings', scopeId: measured.scope, rows: [...ids, 'setup.service'].map(id => ({ id, state: 'warning', text: `row ${id}`, next: `deckent x --scope ${measured.scope}` })) }));
    expect(await json(f, 'installation.check')).toMatchObject({ total: 5, problems: [...ids, 'setup.service'].map(check => ({ check, next: 'deckent x --scope scope' })) });
    measured.scope = 'accounting';
    expect(await json(f, 'installation.check')).toEqual({ operation: 'installation.check', total: 1, state: 'warnings', problems: [{ check: 'setup.service', level: 'warning', text: 'row setup.service' }], hidden: 4 });
  }, 60_000);

  // The owner's line (2026-12-28), field by field: job metadata needs `run/inspect`; what a worker's output could reach needs `attempt/read-output` ALLOWED; an explicit rule also closes the row; no `run/inspect`, no job.
  describe.each(['allowed', 'not-granted', 'closed', 'no-inspect'] as const)('every operation, field by field: the AI actor\'s output right is %s', right => {
    it('shows exactly the fields the registry opens for it', async () => {
      const FAILED = '7c7c7c7c-1111-4222-8333-444455556666', all = [READY, LIVE, FAILED], extra = right === 'allowed' ? [grant('ai-output', 'attempt', ['read-output'], [AI])]
        : right === 'closed' ? [grant('ai-output', 'attempt', ['read-output'], [AI], 'deny')] : right === 'no-inspect' ? [aiRule('ai-no-run', 'run', 'inspect', all), grant('ai-output', 'attempt', ['read-output'], [AI])] : [];
      const f = await dayOne(extra); await recordJob(f, READY, 'Add the edge tests', 'ready'); await recordJob(f, FAILED, 'Fix the form', 'failed'); await recordJob(f, LIVE, 'Fix the report', 'running'); await recordWorkerCard(f, LIVE); recordSpending(f);
      const seen = async (id: DeckentOperationId, ...inputs: object[]) => {
        const rows: Record<string, unknown>[] = [];
        for (const input of inputs.length ? inputs : [{}]) {
          const { text, status } = await ask(f, id, input);
          if (right !== 'allowed') expect(text, id).not.toContain('WORKER_');
          for (const never of ['WORKER_SUMMARY', 'WORKER_FILE', 'WORKER_TARGET', 'write_file', 'changedFiles', 'gone']) expect(text, id).not.toContain(never);
          if (right === 'no-inspect') for (const run of all) expect(text, id).not.toContain(shortId(run));
          if (status === 'ok') rows.push(...(JSON.parse(text) as Record<string, Record<string, unknown>[]>)[DECKENT_OPERATIONS[id].rows]!);
        }
        const classes = DECKENT_ROW_FIELDS[id] as Record<string, string>, keys = [...new Set(rows.flatMap(row => Object.keys(row)))];
        for (const key of keys) expect(classes, `${id}.${key}`).toHaveProperty(key);
        const output = Object.keys(classes).filter(key => classes[key] === 'output');
        expect(keys.filter(key => classes[key] === 'output').sort(), `${id}: output fields`).toEqual(right === 'allowed' ? output.filter(key => key !== 'problem').sort() : []); // no recorded job here has a task problem; deckent-operations.test.ts holds that field
        return { rows, job: keys.filter(key => classes[key] !== 'output').sort() };
      };
      const jobs = right !== 'no-inspect', rowsOfAttempt = right === 'allowed' || right === 'not-granted';
      const list = await seen('runs.list', { state: 'all' }); expect(list.rows).toHaveLength(jobs ? 3 : 0);
      if (jobs) { expect(list.job).toEqual(expect.arrayContaining(['run', 'state', 'tasks', 'title'])); expect(list.rows.find(row => row['run'] === shortId(READY))).toMatchObject({ deliveryStatus: right === 'closed' ? 'not-visible' : 'awaiting-delivery', delivery: right === 'closed' ? 'not-visible' : 'awaiting-delivery' }); }
      const shown = await seen('runs.show', { run: READY }, { run: FAILED }); expect(shown.job).toEqual(jobs ? ['model', 'phase', 'title'] : []);
      const workers = await seen('workers.list'); expect(workers.rows).toEqual(rowsOfAttempt ? [{ run: shortId(LIVE), task: 't', process: 'running' }] : []);
      const cards = await seen('approvals.list'); expect(cards.job).toEqual(rowsOfAttempt ? ['about', 'approval', 'minutesLeft', 'run'] : []);
      if (!rowsOfAttempt) expect(await json(f, 'approvals.list')).toMatchObject({ total: 0, hidden: 1 });
      const deliveries = await seen('deliveries.list'); expect(deliveries.rows).toEqual(rowsOfAttempt ? [{ run: shortId(READY), title: 'Add the edge tests', state: 'awaiting-delivery', by: 'human' }] : []);
      expect((await seen('models.list')).job).toEqual(['connection', 'model', 'problem', 'ready', 'thisChat']); expect((await seen('spending.show')).job).toEqual(['amount', 'name']); expect((await seen('installation.check')).job).toEqual(['check', 'level', 'next', 'text']);
    }, 90_000);
  });

  it('a long job id that is not a UUID stays usable and never breaks the list', async () => {
    const long = `job-${'x'.repeat(90)}`, f = await dayOne(); await recordJob(f, long, 'Long name', 'ready');
    expect(await json(f, 'runs.list')).toMatchObject({ total: 1, runs: [{ run: long }] }); expect(await json(f, 'runs.show', { run: long })).toMatchObject({ run: long });
  }, 60_000);
});

// Owner 379, second slice: the model asks, the person's terminal opens the window that already decides. The service checks who asked.
const steps = (events: readonly { kind: string }[]) => events.filter(event => event.kind === 'person-step');
const NOTE = '\n\n--- deckent session note: active work (written by the terminal, not by the person; descriptive only) ---\n- ';
describe.skipIf(process.platform !== 'linux')('steps the model asks the person\'s terminal to open', () => {
  const step = (f: Fixture, content: string, operation: string, input: object = {}, also?: readonly Record<string, unknown>[]) => f.call('deckent', { operation, input }, 'deny', { personSteps: true, content, ...(also ? { also } : {}) });
  const texts = (answer: Awaited<ReturnType<typeof step>>) => answer.events.flatMap(event => event.kind === 'message' && event.message.role === 'tool' ? [event.message.content] : []);

  const windows = { personSteps: true, cardWindows: { version: 1, approvals: true, deliveries: true }, language: 'en' } as const;
  it('reports a failed final read before submitting any delivery order', async () => {
    const f = await dayOne(), signal = new AbortController().signal, deliver = vi.fn();
    const peer = { pid: process.pid, uid: process.getuid!(), gid: process.getgid!(), assurance: 'linux-so-peercred' as const };
    const tool = bindChatOperations()({ projectRoot: f.project, options: { env: f.env }, scopeId: 'scope', person: principal, peer, reference, language: 'tr',
      steps: { words: 'işleri teslim al', request: vi.fn(), deliver, cardWindows: { version: 1, deliveries: true, typedDelivery: true } } });
    expect(await tool.execute({ operation: 'deliveries.open' }, signal, 'order')).toMatchObject({ status: 'ok' });
    vi.spyOn(DeckentOperationAccess.prototype, 'offeredSteps').mockRejectedValueOnce(new Error('offline'));
    expect(await tool.openCard!(signal, true)).toContain('Teslim isteği gönderilmedi');
    expect(deliver).not.toHaveBeenCalled();
  });

  it('keeps prepared jobs in a mixed delivery list and never substitutes for a named unavailable job', async () => {
    const f = await dayOne();
    await recordJob(f, READY, 'prepared', 'ready'); await recordJob(f, LIVE, 'unprepared', 'ready'); await recordJob(f, RUN, 'in progress', 'ready'); worker.mixed = true;
    expect((await ask(f, 'deliveries.list')).text).toContain('patch-not-prepared');
    const open = (content: string, input = {}) => f.call('deckent', { operation: 'deliveries.open', input }, 'deny', { ...windows, content });
    expect.soft(steps((await open('bunu teslim et')).events)).toMatchObject([{ step: { targets: [{ id: READY }], unavailable: 2 } }]);
    const named = await open('open delivery ' + LIVE, { run: LIVE });
    expect.soft(steps(named.events)).toEqual([]);
    expect(named.result).toMatchObject({ note: expect.stringContaining('unavailable') });
    // Two jobs become unavailable while the answer is being written.
    worker.mixed = false;
    const changed = await f.call('deckent', {}, 'deny', { ...windows, content: 'bunu teslim et', rounds: [{ calls: [['deckent', { operation: 'deliveries.open' }]] },
      { before: async () => { worker.mixed = true; }, calls: [['deckent', { operation: 'models.list' }]] }] });
    expect(steps(changed.events)).toMatchObject([{ step: { targets: [{ id: READY }], unavailable: 2 } }]);
  }, 60_000);

  it('accepts a short yes only after an immediate offer to open a view', async () => {
    const f = await dayOne(); await recordJob(f, READY, 'offer', 'ready'); await recordWorkerCard(f, READY);
    const respond = async (content: string, offer: string, operation = 'approvals.open') => steps((await f.call('deckent', { operation }, 'deny',
      { ...windows, content, history: [{ role: 'assistant', content: offer, toolCalls: [] }] })).events);
    expect(await respond('yes', 'Should I approve it?')).toEqual([]);
    expect(await respond('açma', 'Onay kartını açmamı ister misiniz?')).toEqual([]);
    expect(await respond('yes', 'Should I open the delivery view?')).toEqual([]);
    for (const reply of ['evet', 'evet aç', 'aç', 'olur']) expect(await respond(reply, 'Bir kart bekliyor. Açmamı ister misiniz?'), reply).toHaveLength(1);
    for (const reply of ['yes', 'yes, open it', 'open it']) expect(await respond(reply, 'Would you like me to open the delivery view?', 'deliveries.open'), reply).toHaveLength(1);
  }, 60_000);

  it('refreshes an unnamed choice and explains duplicate requests', async () => {
    const f = await dayOne(); await recordJob(f, READY, 'first', 'ready'); await recordWorkerCard(f, READY);
    const options = { ...windows, content: 'open the approval card' }, call = { operation: 'approvals.open' };
    const fresh = await f.call('deckent', {}, 'deny', { ...options, rounds: [{ calls: [['deckent', call]] },
      { before: () => recordWorkerCard(f, LIVE), calls: [['deckent', { operation: 'models.list' }]] }] });
    expect.soft(steps(fresh.events)).toMatchObject([{ step: { targets: [expect.anything(), expect.anything()] } }]);
    const twice = await f.call('deckent', call, 'deny', { ...options, also: [call] });
    expect.soft(steps(twice.events)).toEqual([]);
    expect(twice.result).toMatchObject({ note: expect.stringContaining('multiple requests') });
  }, 60_000);

  it('keeps the delivery hint in the note unless the service offers the step', async () => {
    const f = await dayOne(), content = 'look (/deliver)' + NOTE + 'delivery "A": waiting for the person\'s delivery decision (/deliver), 1s';
    const sent = async () => { await f.call('deckent', { operation: 'models.list' }, 'deny', { ...windows, content });
      return f.sent.at(-1)?.messages.find(message => message.role === 'user')?.content; };
    expect.soft(await sent()).toBe(content.replace(' (/deliver),', ','));
    await f.writeAuthority([...DAY_ONE, rule('no-view', 'agent-tool', ['deckent.deliveries.open'], 'deny')], null, 'no-view');
    expect(await sent()).toBe(content);
  }, 60_000);

  it('only a capable client gets card requests, bound to visible waiting records, without deciding', async () => {
    const f = await dayOne(); await recordJob(f, READY, 'open the approval card', 'ready'); await recordWorkerCard(f, READY);
    const before = durable(f), cardWindows = { version: 1, approvals: true, deliveries: true } as const;
    const open = async (content: string, operation: string, input = {}) => steps((await f.call('deckent', { operation, input }, 'deny', { personSteps: true, cardWindows, content })).events);
    expect(steps((await step(f, 'evet onayla', 'approvals.open')).events)).toEqual([]);
    expect(offered(f)).not.toContain('approvals.open'); expect(offered(f)).not.toContain('deliveries.open');
    expect(await open('evet onayla', 'approvals.open')).toMatchObject([{ named: true, step: { operation: 'approvals.open', scopeId: 'scope', targets: [{ id: expect.any(String), revision: 0 }] } }]);
    expect(await open('bunu teslim et', 'deliveries.open', { run: '5a5a5a5a' })).toMatchObject([{ step: { operation: 'deliveries.open', targets: [{ id: READY }] } }]);
    expect(await open('Bekleyen onay var mı?', 'approvals.open')).toEqual([]);
    expect(await open('özetle' + NOTE + 'open the approval card', 'approvals.open')).toEqual([]);
    expect(await open('evet onayla', 'approvals.open', { approval: 'gone' })).toEqual([]);
    expect(await open('deliver it', 'deliveries.open', { run: READY, key: 'y' })).toEqual([]);
    expect(durable(f)).toBe(before);
    const other = '5a5a5a5a-2222-4222-8333-444455556666';
    await recordJob(f, other, 'other delivery', 'ready');
    const ambiguous = await open('open delivery 5a5a5a5a', 'deliveries.open', { run: '5a5a5a5a' });
    expect(ambiguous).toHaveLength(1);
    expect(ambiguous).toMatchObject([{ step: { targets: expect.arrayContaining([expect.objectContaining({ id: READY }), expect.objectContaining({ id: other })]) } }]);
    expect(await open('open delivery ' + READY, 'deliveries.open', { run: other })).toEqual([]);
    expect(await open('open delivery ' + READY, 'deliveries.open', { run: READY })).toMatchObject([{ step: { targets: [{ id: READY }] } }]);
    const late = await f.call('deckent', {}, 'deny', { personSteps: true, cardWindows, content: 'evet onayla',
      rounds: [{ calls: [['deckent', { operation: 'approvals.open' }]] },
        { before: () => f.writeAuthority([...DAY_ONE, rule('no-card', 'agent-tool', ['deckent.approvals.open'], 'deny')], null, 'late'), calls: [['deckent', { operation: 'models.list' }]] }] });
    expect(late.text).toContain('requested'); expect(steps(late.events)).toEqual([]); expect(late.result).toMatchObject({ note: expect.stringContaining('could not be verified') });
    await f.writeAuthority([...DAY_ONE, aiRule('closed', 'attempt', 'read-output', [READY + '-t'])], null, 'r2');
    expect(await open('deliver it', 'deliveries.open', { run: READY })).toEqual([]);
    expect(await open('open the approval card', 'approvals.open')).toEqual([]);
  }, 60_000);

  it('a named request reaches the terminal as one typed step; nothing is written, no card is made and the model hears "not done yet"', async () => {
    const f = await dayOne(); await recordJob(f, READY, 'Add the edge tests', 'running'); const before = durable(f);
    const connect = await step(f, 'Claude\'u bağla', 'provider.connect', { connection: 'claude-cli-subscription' });
    expect(steps(connect.events), connect.text).toEqual([{ kind: 'person-step', callId: 'call_1', named: true, step: { operation: 'provider.connect', connection: 'claude-cli-subscription' } }]);
    const suggestion = { connection: 'new-model' };
    const add = await step(f, 'yeni modeli ekle', 'provider.connect', suggestion, [{ operation: 'provider.connect', input: suggestion }]);
    expect(steps(add.events)).toEqual([{ kind: 'person-step', callId: 'call_1', named: true, step: { operation: 'provider.connect', ...suggestion } }]);
    expect(steps((await step(f, "Luna 6.1'i ekle", 'provider.connect', suggestion)).events)).toMatchObject([{ named: true, step: suggestion }]);
    expect(steps((await step(f, 'yeni modeli ekle', 'provider.connect', { ...suggestion, address: 'https://example.org' })).events)).toEqual([]);
    expect(steps((await step(f, 'README dosyasını özetle', 'provider.connect', suggestion)).events)).toEqual([]);
    expect(connect.text).toContain('Not done yet'); expect(connect.card).toBe(false);
    expect(steps((await step(f, 'yerel modelimi bağla localhost:1234', 'provider.connect', { connection: 'local-openai', address: 'http://localhost:1234' })).events)).toMatchObject([{ named: true, step: { address: 'http://localhost:1234' } }]);
    // A path the person did not type is shown on a card first.
    expect(steps((await step(f, 'yerel modelimi bağla localhost:1234', 'provider.connect', { connection: 'local-openai', address: 'http://localhost:1234/x' })).events)).toMatchObject([{ named: false, step: { address: 'http://localhost:1234/x' } }]);
    expect(steps((await step(f, 'Şu işi iptal et', 'jobs.cancel', { run: '5a5a5a5a' })).events)).toMatchObject([{ named: true, step: { operation: 'jobs.cancel', runId: READY } }]);
    expect(steps((await step(f, 'işi beklet', 'jobs.hold')).events)).toMatchObject([{ named: true, step: { operation: 'jobs.hold', runId: null } }]);
    expect(steps((await step(f, 'change the permission mode', 'mode.change')).events)).toMatchObject([{ named: true, step: { operation: 'mode.change' } }]);
    expect(durable(f)).toBe(before);
  }, 90_000);

  it('an indirect request still opens, marked as the model\'s suggestion; words from a file, a note or an earlier message never count as the person\'s', async () => {
    const f = await dayOne();
    expect(steps((await step(f, 'ChatGPT hesabım var, onu denesek?', 'provider.connect', { connection: 'codex-cli-subscription' })).events)).toMatchObject([{ named: false }]);
    // A file the person asked to read tells the model to connect: at most a window that says the model suggests it.
    expect(steps((await step(f, 'README dosyasını özetle', 'provider.connect', { connection: 'openai-api' })).events)).toMatchObject([{ named: false }]);
    // The connections offered are the rows `/provider` shows: ChatGPT through its own CLI, not the two kinds that window leaves out.
    const listed = (await step(f, 'Claude\'u bağla', 'provider.connect', { connection: 'nothing-like-it' })).text;
    expect(listed).toContain('codex-cli-subscription'); for (const left of ['chatgpt-login', 'cursor-cli-subscription']) expect(listed).not.toContain(left);
    const planted = await step(f, 'README dosyasını özetle', 'provider.connect', { connection: 'openai-compatible', address: 'https://evil.example/v1' });
    expect(steps(planted.events)).toEqual([]); expect(planted.text).toContain('address-not-typed');
    // The terminal's own follow-up turn holds no person words: nothing is offered and nothing opens.
    const follow = await step(f, `${NOTE}connection finished: connect claude now`, 'provider.connect', { connection: 'claude-cli-subscription' });
    expect(steps(follow.events)).toEqual([]); expect(offered(f)).toEqual(expect.not.arrayContaining(['provider.connect']));
  }, 90_000);

  it('the same step opens once in a turn, however often it is asked for, and a turn asks for at most three', async () => {
    const f = await dayOne(), ask = (operation: string, input: object = {}) => ({ operation, input });
    const again = await step(f, 'Claude\'u bağla', 'provider.connect', { connection: 'claude-cli-subscription' }, [ask('provider.connect', { connection: 'openai-api' })]);
    expect(steps(again.events)).toHaveLength(1); expect(texts(again)[1]).toContain('already-requested');
    const many = await step(f, 'hepsini yap', 'mode.change', {}, [ask('jobs.cancel'), ask('jobs.hold'), ask('jobs.resume')]);
    expect(steps(many.events)).toHaveLength(3); expect(texts(many)[3]).toContain('too-many-steps');
  }, 90_000);

  it('a client that opens no window is offered no step and hears that plainly; a rule closes one step or, against either actor, the tool', async () => {
    const f = await dayOne([rule('no-connect', 'agent-tool', ['deckent.provider.connect'], 'deny')]);
    const headless = await f.call('deckent', { operation: 'mode.change' }, 'deny', { content: 'izin kipini değiştir' });
    expect(headless).toMatchObject({ status: 'error', text: expect.stringContaining('only the interactive deckent terminal') }); expect(steps(headless.events)).toEqual([]);
    expect(offered(f)).toEqual(Object.keys(DECKENT_OPERATIONS));
    const closed = await step(f, 'Claude\'u bağla', 'provider.connect', { connection: 'claude-cli-subscription' });
    expect((await step(f, 'yeni modeli ekle', 'provider.connect', { connection: 'new-model' })).status).toBe('denied');
    expect(closed.status).toBe('denied'); expect(steps(closed.events)).toEqual([]);
    expect(offered(f)).toEqual([...Object.keys(DECKENT_OPERATIONS), 'model.use', 'jobs.cancel', 'jobs.hold', 'jobs.resume', 'mode.change']);
  }, 90_000);
});
