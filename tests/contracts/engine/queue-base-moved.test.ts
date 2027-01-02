import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { SqliteTargetQueue } from '#adapters/core/target-queue-store/index.js';
import { migrateLedger } from '#adapters/core/sqlite-ledger/index.js';
import { projectTargetQueue, createTargetQueueService, RUNTIME_SERVICE_SCHEMA_VERSION, stepRunDelivery, TargetQueueApplication, type QueueServiceContext, type TargetQueueView } from '#engine/index.js';
import { queueRequeueBound } from '#domain/index.js';
import type { RunSnapshot, TargetQueueRecord, TargetQueueRequest } from '#domain/index.js';

// CI 2026-12-27: a ticket prepared before somebody moved the target kept waiting for a yes that could only be refused, and every ticket behind it waited too.
// The real queue, ledger and service turn; the target is a business record with a version, no Git and no test suite.
const human = { id: 'human', issuer: 'os', subject: '1000', assurance: 'os-user', scopeIds: ['s'] } as const, grantedBy = { id: 'human', issuer: 'os', subject: '1000' };
const binding = { schemaVersion: 1, installationId: 'i', adapter: { id: 'business-adapter', version: 1 }, resourceBinding: 'a'.repeat(64), target: { kind: 'record', id: 'order-42' } } as const;
const identity = (taskId: string) => ({ scopeId: 's', runId: 'r', taskId, attemptId: `${taskId}-1`, generation: 1, layoutRevision: 'l' });
const digest = (text: string) => Buffer.from(text.padEnd(32, '.')).toString('hex').slice(0, 64);
const dbs: DatabaseSync[] = []; afterEach(() => { vi.restoreAllMocks(); for (const db of dbs.splice(0)) db.close(); });

function fixture(tasks: readonly string[], options: { delegated?: boolean; revalidations?: number; requeueMax?: number; observed?: boolean; ttlMs?: number } = {}) {
  const db = new DatabaseSync(':memory:'); dbs.push(db); migrateLedger(db, 'allow'); const queue = new SqliteTargetQueue(db);
  const bounds = { capacity: 32, perTarget: 32, activeTargets: 2, batchSize: 8, batchWindowMs: 1, leaseMs: 1000, verificationTimeoutMs: 60_000, revalidations: options.revalidations ?? 2, reattempts: 0, requeueMax: options.requeueMax ?? 2 };
  const app = new TargetQueueApplication(queue, { async authorize() {}, async validate() {} }, bounds, () => {});
  const state = { version: 'V0', conflicts: new Set<string>(), broken: false, during: null as string | null, pending: new Set<string>(), failed: new Set<string>() };
  let observed = state.version;
  const context: QueueServiceContext = { principal: human, document: { revision: 'p' }, config: { targetQueue: { capacity: 32, ttlMs: options.ttlMs ?? 600_000 } }, queue, bounds, app,
    target: { async binding() { return binding; }, ...(options.observed === false ? {} : { version: () => observed = state.version, moved: async () => state.version !== observed }),
      async describe() { return { schemaVersion: 1, labelKey: 'queue.git.target', basisKey: 'queue.git.basis', versionKey: 'queue.git.version', prepareActionKey: 'queue.git.prepare' }; } },
    accepted: async () => ({ acceptedRevision: 3, outputDigest: 'c'.repeat(64) }), async describeCandidate() { return { changes: [] }; } };
  const run = { identity: { runId: 'r', scopeId: 's', layoutRevision: 'l' }, state: { kind: 'terminal' }, authority: { approval: { approvalId: 'card' } },
    proposal: { proposalId: 'plan', digest: 'd'.repeat(64), delivery: { target: binding.target, mode: 'enqueue-accepted', grantedBy } },
    progress: tasks.map(taskId => ({ taskId, phase: 'accepted' })), bindings: tasks.map(taskId => ({ identity: identity(taskId), observedKind: 'exited' })), graph: { schemaVersion: 1, tasks: tasks.map(id => ({ id, acceptanceCriteria: [] })) }, execution: { tasks: tasks.map(taskId => ({ taskId })) } } as unknown as RunSnapshot;
  const pass = () => stepRunDelivery({ requeueMax: bounds.requeueMax, revalidations: bounds.revalidations, policyRevision: 'p', ttlMs: options.ttlMs ?? 600_000, now: Date.now, forRun: (scopeId, runId) => queue.forRun(scopeId, runId, 32), binding: async () => binding,
    accepted: context.accepted, submit: (request: TargetQueueRequest) => app.submitDelegated(request, human) }, run);
  const preparation = { effectIds: () => ['x1', 'x2', 'x3', 'x4'], async admitVerification() {},
    async prepare(record: TargetQueueRecord, previous: TargetQueueRecord | null) {
      const { taskId } = record.request.identity, from = previous?.candidate?.candidateVersion ?? state.version; if (state.conflicts.has(taskId)) throw Object.assign(new Error('x'), { code: 'PATCH_BASE_ADVANCED' });
      if (state.during) { state.version = state.during; state.during = null; throw Object.assign(new Error('x'), { code: 'PATCH_CONFLICT' }); }
      if (state.broken) throw Object.assign(new Error('x'), { code: 'PATCH_CONFLICT' });
      return { schemaVersion: 1, target: binding, identity: record.request.identity, sourceBinding: 'd'.repeat(64), outputDigest: 'c'.repeat(64), observedVersion: state.version, effectiveVersion: from, candidateVersion: `${from}+${taskId}`,
        candidateDigest: digest(`${from}+${taskId}`), custodyReceipt: 'f'.repeat(64), criteria: ['1'.repeat(64)], profileFingerprint: '2'.repeat(64), replacesCommandId: null } as const; },
    async evidence(record: TargetQueueRecord) { const { target: _target, outputDigest: _output, observedVersion: _observed, effectiveVersion: _effective, replacesCommandId: _replaces, ...c } = record.candidate!; void _target; void _output; void _observed; void _effective; void _replaces;
      return { ...c, evidenceReceipt: '3'.repeat(64), phase: (state.pending.has(record.request.identity.taskId) ? 'pending' : state.failed.has(record.request.identity.taskId) ? 'failed' : 'accepted') as 'accepted' }; } };
  const make = () => createTargetQueueService({ instanceId: 'service', config: { targetQueue: { capacity: 32, candidateSlots: 2, batchWindowMs: 1 } }, withScope: async (_scope, _peer, _read, work) => work(context), snapshot: async () => queue.pending(32),
    withActor: async (_subject, work) => work(), effects: async () => { throw new Error('no-effect-without-cards'); }, preparation: async () => preparation, isMcp: () => false, record: async () => {}, captureProcess: async () => null,
    ...(options.delegated === false ? {} : { intents: async () => [{ scopeId: 's', runId: 'r', grantedBy }], deliver: pass }) });
  let service = make(); /** A service that holds nothing of the last one in memory. */ const renew = () => service = make();
  const turn = async (times = 1) => { for (let n = 0; n < times; n++) { await new Promise(resolve => setTimeout(resolve, 4)); await service.tick(); } };
  const call = <T>(operation: string, input: unknown) => service.execute({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: operation, operation, input, delivery: { maxResultBytes: 1 << 16 } } as never, { pid: 42, uid: 1000 }, 1 << 17) as Promise<T>;
  const enqueue = (commandId: string, taskId: string) => call<TargetQueueView>('enqueueTargetQueue', { schemaVersion: 1, commandId, identity: identity(taskId), target: binding.target });
  const inspect = async (commandId: string) => (await call<{ record: TargetQueueView }>('inspectTargetQueue', { schemaVersion: 1, scopeId: 's', commandId })).record;
  const rows = (taskId?: string) => [...queue.forRun('s', 'r', 32)].filter(row => !taskId || row.request.identity.taskId === taskId).sort((a, b) => a.ordinal - b.ordinal);
  return { db, renew, state, app, queue, turn, enqueue, inspect, rows, live: (taskId: string) => rows(taskId).find(row => row.state === 'awaiting-confirmation') };
}

describe('a waiting ticket whose target moved', () => {
  it('leaves with everything prepared on it, and each is prepared again on the target as it is; the part that no longer fits ends as a conflict and the next goes on', async () => {
    const f = fixture(['t', 'u']); await f.turn(3); expect(f.rows().map(row => [row.state, row.candidate?.effectiveVersion])).toEqual([['awaiting-confirmation', 'V0'], ['awaiting-confirmation', 'V0+t']]);
    await f.turn(5); expect(f.rows()).toHaveLength(2); // nothing moved: nothing is prepared again
    f.state.version = 'V1'; f.state.conflicts.add('t'); await f.turn(8);
    expect(f.rows('t').map(row => [row.state, row.outcome, row.reason ?? null])).toEqual([['parked', null, 'QUEUE_BASE_MOVED'], ['settled', 'conflict-needs-reattempt', 'DELIVERY_REATTEMPT_EXHAUSTED']]);
    expect(f.rows('u')[0]).toMatchObject({ state: 'parked', reason: 'QUEUE_BASE_MOVED' }); expect(f.live('u')?.candidate?.effectiveVersion).toBe('V1');
  });
  it('a move while a part is being prepared takes it back too; a conflict on a target that stands still stays a refusal', async () => {
    const f = fixture(['t']); f.state.during = 'V1'; await f.turn(6); expect(f.rows().map(row => [row.state, row.reason ?? null])).toEqual([['parked', 'QUEUE_BASE_MOVED'], ['awaiting-confirmation', null]]); expect(f.live('t')?.candidate?.effectiveVersion).toBe('V1');
    const still = fixture(['t']); still.state.broken = true; await still.turn(5); expect(still.rows().map(row => [row.state, row.outcome, row.reason])).toEqual([['settled', 'stale-refused', 'PATCH_CONFLICT']]);
  });
  it('one move does not use up the re-queues, and a target that keeps moving still ends with its person', async () => {
    const f = fixture(['t']); await f.turn(3);
    let moves = 0; for (; f.live('t') && moves < 20; moves++) { f.state.version = `V${moves + 1}`; await f.turn(4); }
    expect(moves).toBe(5); expect(f.rows('t').map(row => row.request.delegation?.requeue?.count ?? 0)).toEqual([0, 1, 2, 3, 4]); // requeueMax 2 and at most `revalidations` 2 more
    const last = await f.inspect(f.rows('t').at(-1)!.request.commandId); expect(last).toMatchObject({ state: 'parked', reason: 'QUEUE_REQUEUE_EXHAUSTED', responsibility: 'human' });
    const once = fixture(['t']); await once.turn(3); once.state.version = 'V1'; await once.turn(4); // then two stops of another kind, as after a no to the part before it
    for (let n = 0; n < 2; n++) { once.app.transition(once.live('t')!, { state: 'parked' }); await once.turn(4); } expect(once.live('t')).toBeDefined();
    once.app.transition(once.live('t')!, { state: 'parked' }); await once.turn(4); expect(once.live('t')).toBeUndefined();
  });
  it('requeueMax 0 stays never, and the next ticket still goes on', async () => {
    const f = fixture(['t'], { requeueMax: 0 }); await f.turn(3); f.state.version = 'V1'; await f.turn(4); expect(f.rows().map(row => row.state)).toEqual(['parked']);
  });
  it('a person\'s own ticket is taken back with its reason and not made again; the one they prepare next stands on the moved target, beside none of the service', async () => {
    const f = fixture(['t'], { delegated: false }); await f.enqueue('mine', 't'); await f.turn(3); f.state.version = 'V1'; await f.turn(4);
    expect(await f.inspect('mine')).toMatchObject({ state: 'parked', reason: 'QUEUE_BASE_MOVED', nextAction: 'prepare-current', responsibility: 'human' }); expect(f.rows()).toHaveLength(1);
    await f.enqueue('again', 't'); await f.turn(3); expect(f.live('t')).toMatchObject({ request: { commandId: 'again' }, candidate: { effectiveVersion: 'V1' } });
    const both = fixture(['t']); await both.turn(3); both.app.transition(both.live('t')!, { state: 'parked' }); await both.enqueue('mine', 't'); await both.turn(5); expect(both.rows().map(row => row.state)).toEqual(['parked', 'awaiting-confirmation']);
  });
  it('a ticket whose effect started, or whose target was not observed, is never touched', async () => {
    const f = fixture(['t', 'u']); await f.turn(3); f.app.transition(f.live('t')!, { state: 'publishing', batchDigest: '9'.repeat(64) }); f.state.version = 'V1'; await f.turn(4);
    expect(f.rows().map(row => row.state)).toEqual(['publishing', 'awaiting-confirmation']);
    const blind = fixture(['t'], { observed: false }); await blind.turn(3); blind.state.version = 'V1'; await blind.turn(4); expect(blind.rows().map(row => row.state)).toEqual(['awaiting-confirmation']);
  });
  it('a waiting way back is judged by the version it takes back', async () => {
    const f = fixture(['t'], { delegated: false }); await f.enqueue('mine', 't'); await f.turn(3); const ticket = f.live('t')!; f.state.version = 'V0+t';
    f.app.transition(f.app.transition(f.app.transition(ticket, { state: 'publishing', batchDigest: '9'.repeat(64) }), { state: 'adopting' }), { state: 'settled', outcome: 'adopted', evidenceRefs: ['8'.repeat(64)] });
    const { deliveryIntent: _i, ...request } = ticket.request; void _i; await f.app.submit({ ...request, operation: 'rollback', commandId: 'back', sourceCommandId: 'mine', submittedAt: Date.now(), deadline: Date.now() + 60_000 }, human);
    await f.turn(4); expect(f.queue.load('s', 'back')?.state).toBe('awaiting-confirmation'); f.state.version = 'V9'; await f.turn(2); expect(f.queue.load('s', 'back')).toMatchObject({ state: 'parked', reason: 'QUEUE_BASE_MOVED' });
  });
  it('damaged lineage records end the walk and leave the delivery to its person', async () => {
    const row = (commandId: string, sourceCommandId: string, count: number) => ({ state: 'parked', reason: 'QUEUE_BASE_MOVED', request: { commandId, delegation: { requeue: { sourceCommandId, count } } } }) as unknown as TargetQueueRecord;
    const bound = (...rows: TargetQueueRecord[]) => { let reads = 0; const max = queueRequeueBound(rows[0]!, { requeueMax: 2, revalidations: 9 }, id => { if (++reads > 9) throw new Error('walks on'); return rows.find(item => item.request.commandId === id); }); return [max, reads]; };
    expect(bound(row('a', 'b', 2), row('b', 'a', 1))).toEqual([0, 2]); expect(bound(row('a', 'a', 1))).toEqual([0, 1]); expect(bound(row('a', 'gone', 1))).toEqual([3, 1]);
    const f = fixture(['t']); await f.turn(3); f.state.version = 'V1'; await f.turn(1); const { request, ...stopped } = f.rows('t')[0]!, { commandId, delegation } = request;
    const damaged: TargetQueueRecord = { ...stopped, request: { ...request, delegation: { ...delegation!, requeue: { sourceCommandId: commandId, count: 1, cause: 'parked' } } } };
    expect(projectTargetQueue(damaged, { schemaVersion: 1, labelKey: 'queue.git.target', basisKey: 'queue.git.basis', versionKey: 'queue.git.version', prepareActionKey: 'queue.git.prepare' }, Date.now(), null, undefined, queueRequeueBound(damaged, { requeueMax: 2, revalidations: 2 }, () => damaged))).toMatchObject({ reason: 'QUEUE_REQUEUE_EXHAUSTED', nextAction: 'prepare-current', responsibility: 'human' });
  });
});

// Walk f936cfc (k3): a person's ticket that had waited longer than the bound behind another part stopped, without a reason, the moment its verification began.
describe('how long a verification may take', () => {
  const clock = () => { const real = Date.now.bind(Date); let skew = 0; vi.spyOn(Date, 'now').mockImplementation(() => real() + skew); return (ms: number) => { skew += ms; }; };
  it('counts from the start of the verification: a ticket that waited longer behind another part is verified when its turn comes', async () => {
    const later = clock(), f = fixture(['t'], { requeueMax: 0 }); await f.turn(3); await f.enqueue('mine', 'u'); await f.turn(2); expect(f.queue.load('s', 'mine')?.state).toBe('queued');
    f.state.pending.add('u'); later(90_000); f.app.transition(f.live('t')!, { state: 'parked' }); await f.turn(3); expect(f.queue.load('s', 'mine')?.state).toBe('verifying');
    later(50_000); await f.turn(1); f.state.pending.clear(); await f.turn(1); expect(f.queue.load('s', 'mine')?.state).toBe('awaiting-confirmation');
  });
  it('a verification that really takes too long stops with its reason, also under a new service; the ticket behind it says why it stopped too, and neither adds a re-queue', async () => {
    const later = clock(), f = fixture(['none'], { delegated: false }); f.state.pending.add('t'); await f.enqueue('mine', 't'); await f.enqueue('next', 'u'); await f.turn(3);
    later(50_000); f.renew(); await f.turn(1); expect(f.queue.load('s', 'mine')?.state).toBe('verifying'); later(11_000); f.renew(); await f.turn(1);
    expect(await f.inspect('mine')).toMatchObject({ state: 'parked', reason: 'QUEUE_VERIFICATION_TIMED_OUT', nextAction: 'prepare-current', responsibility: 'human' });
    expect(await f.inspect('next')).toMatchObject({ state: 'parked', reason: 'QUEUE_AHEAD_REMOVED', nextAction: 'prepare-current', responsibility: 'human' });
    for (const id of ['mine', 'next']) expect(queueRequeueBound(f.queue.load('s', id)!, { requeueMax: 2, revalidations: 2 }, () => null)).toBe(2);
  });
  it.each(['refused', 'failed'] as const)('a ticket behind one that was %s says that the one ahead left, and its person prepares it again', async how => {
    const f = fixture(['none'], { delegated: false }); if (how === 'refused') f.state.broken = true; else f.state.failed.add('t'); await f.enqueue('mine', 't'); await f.enqueue('next', 'u'); await f.turn(3);
    expect(f.queue.load('s', 'mine')?.state).toBe('settled'); expect(await f.inspect('next')).toMatchObject({ state: 'parked', reason: 'QUEUE_AHEAD_REMOVED', nextAction: 'prepare-current', responsibility: 'human' });
  });
  it('a verifying ticket from before this version is read and keeps the old count; the start of a verification never moves', async () => {
    const later = clock(), f = fixture(['none'], { delegated: false }); f.state.pending.add('t'); await f.enqueue('mine', 't'); later(30_000); await f.turn(3); const now = f.queue.load('s', 'mine')!;
    expect(() => f.app.transition(now, { state: 'awaiting-confirmation', verifyingSince: Date.now() })).toThrow('QUEUE_CONFLICT');
    f.db.prepare("UPDATE target_queue SET record=json_remove(record,'$.verifyingSince') WHERE command_id='mine'").run(); expect(f.queue.load('s', 'mine')).not.toHaveProperty('verifyingSince');
    later(20_000); await f.turn(1); expect(f.queue.load('s', 'mine')?.state).toBe('verifying'); later(11_000); await f.turn(1); expect(f.queue.load('s', 'mine')).toMatchObject({ state: 'parked', reason: 'QUEUE_VERIFICATION_TIMED_OUT' });
  });
  it('the request\'s own deadline still ends it first, and says so', async () => {
    const later = clock(), f = fixture(['none'], { delegated: false, ttlMs: 40_000 }); f.state.pending.add('t'); await f.enqueue('mine', 't'); await f.turn(3); later(41_000); await f.turn(1);
    expect(await f.inspect('mine')).toMatchObject({ state: 'parked', reason: 'QUEUE_DEADLINE_PASSED', nextAction: 'prepare-current', responsibility: 'human' });
  });
  it('the service still makes its own ticket again as often as before, then leaves it to its person', async () => {
    const later = clock(), f = fixture(['t']); f.state.pending.add('t'); for (let n = 0; n < 6; n++) { await f.turn(4); later(61_000); } await f.turn(2);
    expect(f.rows('t').map(row => [row.state, row.reason, row.request.delegation?.requeue?.count ?? 0])).toEqual([0, 1, 2].map(count => ['parked', 'QUEUE_VERIFICATION_TIMED_OUT', count]));
  });
});
