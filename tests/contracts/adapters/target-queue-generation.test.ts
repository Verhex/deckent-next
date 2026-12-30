import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { GitQueueTarget, type GitWorkspaceOptions } from '#adapters/index.js';
import { SqliteTargetQueue } from '#adapters/core/target-queue-store/index.js';
import { migrateLedger } from '#adapters/core/sqlite-ledger/index.js';
import { createTargetQueueService, targetQueueKey, RUNTIME_SERVICE_SCHEMA_VERSION, TargetQueueApplication, GitQueueTargetApplication, adoptionRepositoryIdentity,
  queueGenerationRef, type QueueServiceContext, type TargetBatchEffects, type TargetBatchExecution, type TargetQueuePreparation, type TargetQueueView } from '#engine/index.js';
import { renderQueueExecution, renderQueueStatus } from '#surfaces/core/effect-confirmation/index.js';
import { queueCommand, renderQueueList } from '#surfaces/core/delivery-queue/index.js';
import { candidateBindingSchema, candidateEvidenceSchema, type TargetQueueRecord } from '#domain/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { queueConfigRefusal } from '#surfaces/core/delivery-port/index.js';
import { ErrorRegistry, clearConfigCache } from '#platform/index.js';
import { homeEnv } from '../support/host-platform.js';

// Astra 2607 F1/F2 at the real boundary: a real Git target repository with the shipped generation producer (GitQueueTarget) and a
// file-backed ledger that survives a service restart. Preparation and verification are ports here (their Git/Run proofs live elsewhere);
// what is measured is which writes the queue service itself makes to the target, and whether ownership survives a restart.
const exec = promisify(execFile), roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const TARGET = 'refs/heads/integration', SCOPE = 's';
const principal = { id: 'human', issuer: 'os', subject: '1000', assurance: 'os-user', scopeIds: [SCOPE] } as const;
const bounds = { capacity: 8, perTarget: 4, activeTargets: 2, batchSize: 2, batchWindowMs: 1, leaseMs: 60_000, verificationTimeoutMs: 60_000, revalidations: 2 };
/** The local peer, read when a service runs (Linux only), never at collection: Windows has no process.getuid. */
const peer = () => ({ pid: process.pid, uid: process.getuid!() });
const delivery = { maxResultBytes: 65_536 };
const identity = (n: number) => ({ scopeId: SCOPE, runId: `r${n}`, taskId: 't', attemptId: `a${n}`, generation: 1, layoutRevision: 'l' });

/** The shipped `task integration-queue-inspect` ticket text of one service view (its queue client stands in). */
async function ticketText(view: TargetQueueView, locale: 'en' | 'tr') {
  const root = mkdtempSync(join(tmpdir(), 'deckent-queue-ticket-')); mkdirSync(join(root, '.deckent')); writeFileSync(join(root, '.deckent', 'config.json'), '{}'); clearConfigCache();
  roots.push(root); const output: string[] = [];
  await queueCommand(['task', 'integration-queue-inspect', '--scope', SCOPE, '--command-id', view.commandId, '--lang', locale], { root, env: homeEnv(join(root, 'home')),
    stdout: { write: (text: string) => { output.push(text); } }, stderr: { write() {} }, deliveryQueue: { inspectTargetQueue: async () => ({ schemaVersion: 1, record: view }) } } as never);
  return output.join('');
}
/** K09 R13: q4 read again after its confirmation while its publication's observation is inconclusive (reconciling, PATCH_BASE_ADVANCED, no
 * outcome). The reconciler keeps the step; while r4's exit is pending or unknown the reason states only the fact, and a settled Run keeps the
 * ordinary sentence. Status line, list and ticket text, in both languages. */
async function verifyUnsettledReread(call: (operation: string, input: unknown) => Promise<unknown>, exits: Map<string, 'pending' | 'unknown'>) {
  const fact = { en: 'The delivery base changed. Deckent does not merge your branch.', tr: 'Teslim tabanı değişti. Deckent dalınızı başka bir dalla birleştirmez.' };
  const ordinary = { en: 'The delivery base changed. Check the patch on the current base and prepare a new candidate. If the changes conflict, produce a new patch. Deckent does not merge your branch.',
    tr: 'Teslim tabanı değişti. Yamayı güncel tabanda kontrol edip yeni bir aday hazırlayın. Değişiklikler çakışırsa yeni bir yama üretin. Deckent dalınızı başka bir dalla birleştirmez.' };
  const prepare = { en: /new candidate|new patch/iu, tr: /yeni (bir )?aday|yeni (bir )?yama/iu }, step = { en: /Do not rerun|deckent run inspect/u, tr: /Yeniden çalıştırmayın|deckent run inspect/u };
  exits.delete('r3'); // q3's own held line stays out of the list
  for (const exit of ['pending', 'unknown', undefined] as const) {
    if (exit) exits.set('r4', exit); else exits.delete('r4');
    const view = (await call('inspectTargetQueue', { schemaVersion: 1, scopeId: SCOPE, commandId: 'q4' }) as { record: TargetQueueView }).record;
    const page = await call('listTargetQueue', { schemaVersion: 1, scopeId: SCOPE, after: null, limit: 8 }) as { records: TargetQueueView[] };
    expect.soft(view).toMatchObject({ state: 'reconciling', outcome: null, reason: 'PATCH_BASE_ADVANCED', nextAction: 'watch-reconciliation', responsibility: 'reconciler' });
    if (exit) expect.soft(view.exitReconciliation).toBe(exit); else expect.soft(view).not.toHaveProperty('exitReconciliation');
    for (const locale of ['en', 'tr'] as const) for (const text of [renderQueueStatus(view, locale), renderQueueList(page, SCOPE, 8, locale), await ticketText(view, locale)]) {
      expect.soft(text).not.toMatch(step[locale]);
      if (!exit) { expect.soft(text).toContain(ordinary[locale]); continue; }
      expect.soft(text).toContain(fact[locale]); expect.soft(text).not.toMatch(prepare[locale]);
    }
  }
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-queue-generation-')); roots.push(root);
  const sourceRoot = join(root, 'target'), workspaceRoot = join(root, 'workspaces'), ledger = join(root, 'ledger.sqlite');
  await mkdir(sourceRoot, { mode: 0o700 }); await mkdir(workspaceRoot, { mode: 0o700 });
  const git = async (...args: string[]) => (await exec('/usr/bin/git', ['-C', sourceRoot, ...args])).stdout.trim();
  await git('init', '-q'); await git('config', 'user.email', 'test@example.invalid'); await git('config', 'user.name', 'Test'); await git('config', 'gc.auto', '0');
  await writeFile(join(sourceRoot, 'note.txt'), 'base\n'); await git('add', '.'); await git('commit', '-qm', 'base');
  const base = await git('rev-parse', 'HEAD'); await git('branch', 'integration', base);
  const options: GitWorkspaceOptions = { sourceRoot, workspaceRoot, gitExecutable: '/usr/bin/git', timeoutMs: 10_000, outputBytes: 65_536, baseRef: TARGET };
  const gitTarget = new GitQueueTarget(options, 'installation', 'registered', [TARGET], []);
  /** A commit whose parent is `parent`, made before any measurement (stands for a privately prepared candidate's objects). */
  const commit = async (parent: string, name: string) => git('commit-tree', `${parent}^{tree}`, '-p', parent, '-m', name);
  /** Every reference with its value, the object store, HEAD and the checkout: equal values mean the queue wrote nothing to the target. */
  const target = async () => ({ refs: await git('for-each-ref', '--format=%(refname) %(objectname)'), objects: await git('count-objects', '-v'),
    head: await git('rev-parse', 'HEAD'), status: await git('status', '--porcelain'), tip: await git('rev-parse', TARGET) });
  const generation = async () => {
    const rows = await git('for-each-ref', '--format=%(objectname)', 'refs/deckent/queue-generations/');
    return rows ? JSON.parse(await git('cat-file', 'blob', rows)) as { owner: string; epoch: number } : null;
  };
  const db0 = new DatabaseSync(ledger); migrateLedger(db0, 'allow'); db0.close();
  /** Candidate per ticket: version and Git commit are the same value, so the effect stubs move real refs to real objects. */
  const candidates = new Map<string, string>(), conflicts = new Set<string>();
  /** What re-preparation throws for each ticket (none: prepared). */
  const refusals = new Map<string, Error>();
  const ttl = { ms: 60_000 };
  /** What the effect lookup observes for a reconciling ticket, and how often the service asked. */
  const reconciliation: { calls: number; result: 'unknown' | 'not-applied' } = { calls: 0, result: 'unknown' };
  /** What verification admission throws for each ticket (none: admitted). */
  const admission = new Map<string, Error>();
  /** K09 R10: tickets whose adoption is proven not applied, and each Run's worker exit-evidence state as the composition would read it. */
  const adoptRefusals = new Map<string, string>(), exits = new Map<string, 'pending' | 'unknown'>();
  /** One service process: its own instance id and ledger connection, like a restart of the runtime service. */
  /** `failAudit` makes the audit of the first write entering that state fail inside its ledger transaction (an audit/storage error). */
  const service = (instanceId: string, failAudit?: { state: TargetQueueRecord['state'] }, windowMs = 1) => {
    const db = new DatabaseSync(ledger), queue = new SqliteTargetQueue(db);
    const app = new TargetQueueApplication(queue, { async authorize() {}, async validate() {} }, bounds, (_store, written) => {
      if (failAudit && written.state === failAudit.state) { failAudit = undefined; throw new Error('audit-storage-failure'); } });
    const context = (): QueueServiceContext => ({ principal, document: { revision: 'p' }, config: { targetQueue: { capacity: 8, ttlMs: ttl.ms } }, queue, bounds, app,
      target: { binding: ref => gitTarget.resolveTarget(ref), describe: () => gitTarget.describe() },
      async accepted() { return { acceptedRevision: 1, outputDigest: 'c'.repeat(64) }; }, async describeCandidate() { return { changes: ['note.txt'] }; },
      async exitReconciliation(run) { return exits.get(run.runId); } });
    const preparation: TargetQueuePreparation = {
      async prepare(record, predecessor) {
        if (conflicts.has(record.request.commandId)) throw Object.assign(new Error('overlap'), { code: 'PATCH_BASE_ADVANCED' });
        const refusal = refusals.get(record.request.commandId); if (refusal) throw refusal;
        const from = predecessor?.candidate?.candidateVersion ?? await git('rev-parse', TARGET), to = candidates.get(record.request.commandId)!;
        return candidateBindingSchema.parse({ schemaVersion: 1, target: record.request.target, identity: record.request.identity, sourceBinding: 'b'.repeat(64),
          outputDigest: record.request.outputDigest, observedVersion: from, effectiveVersion: from, candidateVersion: to, candidateDigest: 'd'.repeat(64),
          custodyReceipt: 'e'.repeat(64), criteria: ['f'.repeat(64)], profileFingerprint: 'a'.repeat(64), replacesCommandId: null });
      },
      async admitVerification(record) { const error = admission.get(record.request.commandId); if (error) throw error; },
      async evidence(record) {
        const c = record.candidate!;
        return candidateEvidenceSchema.parse({ schemaVersion: 1, identity: record.request.identity, sourceBinding: c.sourceBinding, candidateVersion: c.candidateVersion,
          candidateDigest: c.candidateDigest, custodyReceipt: c.custodyReceipt, criteria: c.criteria, profileFingerprint: c.profileFingerprint, evidenceReceipt: 'f'.repeat(64), phase: 'accepted' });
      },
      effectIds: record => [`publish-${record.request.commandId}`, `adopt-${record.request.commandId}`],
    };
    const fenced = (fence: string) => JSON.parse(fence) as { ref: string; value: string };
    // The shipped adapters verify the generation in the same ref transaction as their write; these stand-ins do exactly that.
    const effects: TargetBatchEffects = {
      fence: async (binding, owner, epoch) => JSON.stringify(await gitTarget.fence(targetQueueKey(binding), owner, epoch)),
      async validate() {},
      async publish(record, fence) {
        const { ref, value } = fenced(fence);
        await runTransaction(`verify ${ref} ${value}\ncreate refs/deckent/deliveries/${record.request.commandId} ${record.candidate!.candidateVersion}\n`);
        return { state: 'settled', evidenceRefs: ['1'.repeat(64)] };
      },
      async adopt(record, fence) {
        const refusal = adoptRefusals.get(record.request.commandId); if (refusal) throw ErrorRegistry.createError(refusal);
        const { ref, value } = fenced(fence);
        await runTransaction(`verify ${ref} ${value}\nupdate ${TARGET} ${record.candidate!.candidateVersion} ${record.candidate!.effectiveVersion}\n`);
        return { state: 'settled', evidenceRefs: ['2'.repeat(64)] };
      },
      async lookup() { reconciliation.calls++; return { state: reconciliation.result }; },
      async release() { return reconciliation.result === 'not-applied' ? { state: 'refused', evidenceRefs: ['3'.repeat(64)] } : { state: 'unknown' }; },
    };
    // Owner 373: a permit that answers yes; its own conditions are proved in tests/contracts/engine/work-permit.test.ts.
    const sealed: string[] = [], permitted = { carries: async () => false, setAside: () => false, cardRows: async (rows: readonly TargetQueueRecord[]) => rows, async assert() { return null; }, async asked() {}, async declined() {}, async carried() { return null; }, async decide(value: TargetQueueRecord) { sealed.push(value.request.commandId); } };
    const instance = createTargetQueueService({ instanceId, config: { targetQueue: { capacity: 8, candidateSlots: 2, batchWindowMs: windowMs } },
      async withScope(_scope, _peer, _read, work) { return work(context()); }, snapshot: async () => queue.pending(8), withActor: async (_record, work) => work(),
      effects: async () => effects, preparation: async () => preparation, captureProcess: async () => ({ processStart: 'start', terminal: 'tty' }), permit: async () => permitted,
      isMcp: () => false, record: async () => {} });
    const call = (operation: string, input: unknown) => instance.execute({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'rpc', operation, input, delivery } as never, peer(), 131_072);
    const enqueue = (commandId: string, n: number) => call('enqueueTargetQueue', { schemaVersion: 1, commandId, identity: identity(n), target: { kind: 'git-ref', id: TARGET } });
    const challenge = async (commandId: string, operation: 'publish' | 'adopt', publishDigest?: string) =>
      await call('challengeTargetQueue', { schemaVersion: 1, scopeId: SCOPE, commandId, operation, ...(publishDigest ? { publishDigest } : {}) }) as { digest: string; capability: string };
    const answer = (consent: { digest: string; capability: string }, value: 'allow' | 'decline') =>
      call('answerTargetQueue', { schemaVersion: 1, scopeId: SCOPE, digest: consent.digest, capability: consent.capability, answer: value });
    /** The two cards (publication, then adoption of the same frozen prefix), both allowed, then the execution. */
    const confirm = async (commandId: string) => {
      const publish = await challenge(commandId, 'publish'); await answer(publish, 'allow');
      const adopt = await challenge(commandId, 'adopt', publish.digest); await answer(adopt, 'allow');
      return call('executeTargetQueue', { schemaVersion: 1, scopeId: SCOPE, commandId, publishDigest: publish.digest, adoptDigest: adopt.digest });
    };
    const record = (commandId: string) => queue.load(SCOPE, commandId) as TargetQueueRecord;
    /** Ticks until the batch window has passed and the ticket left `queued`. */
    const advance = async () => { await new Promise(resolve => setTimeout(resolve, 5)); await instance.tick(); };
    return { instance, app, sealed, queue, call, enqueue, challenge, answer, confirm, record, advance, close: () => db.close() };
  };
  const runTransaction = async (body: string) => new Promise<void>((resolve, reject) => {
    const child = execFile('/usr/bin/git', ['-C', sourceRoot, 'update-ref', '--stdin'], error => error ? reject(error) : resolve());
    child.stdin!.end(`start\noption no-deref\n${body}prepare\ncommit\n`);
  });
  return { git, base, commit, target, generation, service, candidates, conflicts, refusals, ttl, gitTarget, reconciliation, sourceRoot, options, admission, adoptRefusals, exits };
}

describe.skipIf(process.platform !== 'linux')('queue generation fence: no target write before consent, durable ownership across restart (Astra 2607 F1/F2)', () => {
  it('a conflicting first activation, a declined batch and an expired ticket leave every ref, object, HEAD and checkout untouched', async () => {
    const f = await fixture(), s = f.service('service-a');
    try {
      const before = await f.target();
      // First activation of this target: no generation exists yet. The item overlaps the target's drift and settles as a reattempt.
      f.conflicts.add('q1');
      expect(await s.enqueue('q1', 1)).toMatchObject({ state: 'queued' });
      expect(await f.target()).toEqual(before);
      await s.advance();
      expect(s.record('q1')).toMatchObject({ state: 'settled', outcome: 'conflict-needs-reattempt', reason: 'PATCH_BASE_ADVANCED' });
      expect(await f.target()).toEqual(before); expect(await f.generation()).toBeNull();

      // A verified candidate reaches the publication card; the human declines it. The execution that follows has no consent.
      f.candidates.set('q2', await f.commit(f.base, 'candidate-2'));
      const prepared = await f.target();
      f.ttl.ms = 1_500;
      expect(await s.enqueue('q2', 2)).toMatchObject({ state: 'queued' });
      await s.advance();
      expect(s.record('q2').state).toBe('awaiting-confirmation');
      const publish = await s.challenge('q2', 'publish');
      await expect(s.answer(publish, 'decline')).rejects.toMatchObject({ code: 'DELIVERY_CONFIRMATION_DECLINED' });
      await expect(s.call('executeTargetQueue', { schemaVersion: 1, scopeId: SCOPE, commandId: 'q2', publishDigest: publish.digest, adoptDigest: publish.digest }))
        .rejects.toMatchObject({ code: 'QUEUE_CONFIRMATION_REQUIRED' });
      expect(await f.target()).toEqual(prepared); expect(await f.generation()).toBeNull();

      // Unanswered until its deadline: the ticket parks, still without a target write.
      await new Promise(resolve => setTimeout(resolve, Math.max(0, s.record('q2').request.deadline - Date.now()) + 10));
      await s.instance.tick();
      expect(s.record('q2').state).toBe('parked');
      expect(await f.target()).toEqual(prepared); expect(await f.generation()).toBeNull();
    } finally { s.close(); }
  });

  it('owner 373: a delivery under a permit writes only its own target, delivery and generation refs; every other ref, HEAD and the checkout stay', async () => {
    const f = await fixture(), s = f.service('service-a');
    try {
      const own = (refs: string) => refs.split('\n').filter(row => !row.startsWith(`${TARGET} `) && !row.startsWith('refs/deckent/')), before = await f.target(), to = await f.commit(f.base, 'part');
      f.candidates.set('p1', to); await s.enqueue('p1', 1); await s.advance(); expect(s.record('p1').state).toBe('awaiting-confirmation');
      expect(await s.call('executeTargetQueue', { schemaVersion: 1, scopeId: SCOPE, commandId: 'p1', permit: true })).toMatchObject({ settledPrefix: 1, items: [{ commandId: 'p1', state: 'settled' }] });
      const after = await f.target(); expect(after.tip).toBe(to); expect(s.sealed).toEqual(['p1']);
      expect({ head: after.head, status: after.status, refs: own(after.refs) }).toEqual({ head: before.head, status: before.status, refs: own(before.refs) });
    } finally { s.close(); }
  });

  it('a restart between enqueue and reservation still delivers; a restart on an emptied target moves ownership forward, never sideways', async () => {
    const f = await fixture();
    f.candidates.set('q1', await f.commit(f.base, 'candidate-1'));
    const a = f.service('service-a');
    try { expect(await a.enqueue('q1', 1)).toMatchObject({ state: 'queued' }); } finally { a.close(); }

    // Restart before the ticket was reserved: the new instance recovers nothing to fence, reserves the durable epoch and executes it.
    const b = f.service('service-b');
    try {
      expect(await b.instance.recover()).toEqual([]);
      await b.advance();
      expect(b.record('q1')).toMatchObject({ state: 'awaiting-confirmation', ownerInstance: 'service-b', epoch: 1 });
      expect(await b.confirm('q1')).toMatchObject({ settledPrefix: 1 });
      expect(b.record('q1')).toMatchObject({ state: 'settled', outcome: 'adopted' });
      expect(await f.git('rev-parse', TARGET)).toBe(f.candidates.get('q1'));
      expect(await f.generation()).toMatchObject({ owner: 'service-b', epoch: 1 });
    } finally { b.close(); }

    // Every ticket is terminal; a new instance admits the next one and takes the next epoch, past the previous owner's.
    f.candidates.set('q2', await f.commit(f.candidates.get('q1')!, 'candidate-2'));
    const c = f.service('service-c');
    try {
      expect(await c.instance.recover()).toEqual([]);
      expect(await c.enqueue('q2', 2)).toMatchObject({ state: 'queued' });
      await c.advance();
      expect(c.record('q2')).toMatchObject({ state: 'awaiting-confirmation', ownerInstance: 'service-c', epoch: 2 });
      expect(await c.confirm('q2')).toMatchObject({ settledPrefix: 1 });
      expect(await f.git('rev-parse', TARGET)).toBe(f.candidates.get('q2'));
      expect(await f.generation()).toMatchObject({ owner: 'service-c', epoch: 2 });
      // The stale-writer guard is unchanged: the previous owner's epoch, or another owner at the same epoch, is refused.
      const key = targetQueueKey(c.record('q2').request.target);
      await expect(f.gitTarget.fence(key, 'service-b', 1)).rejects.toMatchObject({ code: 'QUEUE_CONFLICT' });
      await expect(f.gitTarget.fence(key, 'service-b', 2)).rejects.toMatchObject({ code: 'QUEUE_CONFLICT' });
      // K09 R10: the real confirm reply of a ticket whose adoption failed with a new-attempt reason, while another task of its Run awaits exit
      // reconciliation, carries that state and the Run beside the reason; the batch result then names the reconcile step, never a new attempt.
      f.candidates.set('q3', await f.commit(f.candidates.get('q2')!, 'candidate-3')); f.adoptRefusals.set('q3', 'ADOPTION_NOT_APPLIED'); f.exits.set('r3', 'pending');
      expect(await c.enqueue('q3', 3)).toMatchObject({ state: 'queued' }); await c.advance();
      const result = await c.confirm('q3') as TargetBatchExecution;
      expect(result.items).toEqual([expect.objectContaining({ commandId: 'q3', reason: 'ADOPTION_NOT_APPLIED', exitReconciliation: 'pending', identity: { scopeId: SCOPE, runId: 'r3' } })]);
      for (const [locale, step, repeat] of [['en', 'Do not rerun', /new attempt/iu], ['tr', 'Yeniden çalıştırmayın', /yeni (bir )?deneme/iu]] as const) {
        expect.soft(renderQueueExecution(result, locale)).toContain(step); expect.soft(renderQueueExecution(result, locale)).not.toMatch(repeat);
      }
      // K09 R12: a base move before adoption (PATCH_BASE_ADVANCED, fact-only sentence) carries the same state: the result asks for no new candidate or patch
      // (q3's publication is first proven not applied, which parks it and frees the target). K09 R13: q4's own observation stays inconclusive.
      f.reconciliation.result = 'not-applied'; await c.advance(); f.reconciliation.result = 'unknown'; f.candidates.set('q4', await f.commit(f.candidates.get('q2')!, 'candidate-4')); f.adoptRefusals.set('q4', 'PATCH_BASE_ADVANCED'); f.exits.set('r4', 'pending');
      expect(await c.enqueue('q4', 4)).toMatchObject({ state: 'queued' }); await c.advance();
      const moved = await c.confirm('q4') as TargetBatchExecution, fact = { en: 'The delivery base changed. Deckent does not merge your branch.', tr: 'Teslim tabanı değişti. Deckent dalınızı başka bir dalla birleştirmez.' };
      expect.soft(moved.items).toEqual([expect.objectContaining({ commandId: 'q4', reason: 'PATCH_BASE_ADVANCED', exitReconciliation: 'pending', identity: { scopeId: SCOPE, runId: 'r4' } })]);
      for (const [locale, prepare] of [['en', /new candidate|new patch/iu], ['tr', /yeni (bir )?aday|yeni (bir )?yama/iu]] as const) {
        expect.soft(renderQueueExecution(moved, locale)).toContain(fact[locale]); expect.soft(renderQueueExecution(moved, locale)).not.toMatch(prepare); }
      await verifyUnsettledReread(c.call, f.exits); // K09 R13: the same ticket read again while its observation is unsettled
    } finally { c.close(); }
  });

  it('startup parks pre-consent work by durable ownership alone and physically fences only work whose effect may be in flight', async () => {
    const f = await fixture();
    f.candidates.set('q1', await f.commit(f.base, 'candidate-1'));
    const a = f.service('service-a');
    let quiet: Awaited<ReturnType<typeof f.target>>;
    try {
      await a.enqueue('q1', 1); await a.advance();
      expect(a.record('q1').state).toBe('awaiting-confirmation');
      quiet = await f.target();
    } finally { a.close(); }
    const b = f.service('service-b');
    try {
      expect(await b.instance.recover()).toEqual([]);
      expect(b.record('q1')).toMatchObject({ state: 'parked', ownerInstance: 'service-b', epoch: 2 });
      expect(await f.target()).toEqual(quiet); expect(await f.generation()).toBeNull();

      // A publication that was consented and started, then lost with its process: the restart must advance the physical fence.
      f.candidates.set('q2', await f.commit(f.base, 'candidate-2'));
      await b.enqueue('q2', 2); await b.advance();
      const waiting = b.record('q2');
      expect(waiting).toMatchObject({ state: 'awaiting-confirmation', ownerInstance: 'service-b', epoch: 3 });
      b.app.transition(waiting, { state: 'publishing', batchDigest: '9'.repeat(64) });
    } finally { b.close(); }
    const c = f.service('service-c');
    try {
      expect(await c.instance.recover()).toEqual([]);
      expect(c.record('q2')).toMatchObject({ state: 'reconciling', ownerInstance: 'service-c', epoch: 4 });
      expect(await f.generation()).toMatchObject({ owner: 'service-c', epoch: 4 });
    } finally { c.close(); }
  });

  it('an interrupted recovery leaves pre-consent work unchanged or safely parkable, never an effect in flight (Astra 2609 F2-R)', async () => {
    const f = await fixture();
    f.candidates.set('q1', await f.commit(f.base, 'candidate-1')); f.candidates.set('q2', await f.commit(f.base, 'candidate-2'));
    const a = f.service('service-a');
    let quiet: Awaited<ReturnType<typeof f.target>>;
    try {
      await a.enqueue('q1', 1); await a.advance();
      expect(a.record('q1')).toMatchObject({ state: 'awaiting-confirmation', ownerInstance: 'service-a', epoch: 1, batchDigest: null });
      quiet = await f.target();
    } finally { a.close(); }
    // Recovery's park write fails in its ledger transaction (audit/storage error). Nothing about that ticket may have been committed.
    const b = f.service('service-b', { state: 'parked' });
    try {
      const failures = await b.instance.recover();
      expect(failures).toHaveLength(1);
      expect(b.record('q1')).toMatchObject({ state: 'awaiting-confirmation', ownerInstance: 'service-a', epoch: 1 });
      expect(await f.target()).toEqual(quiet); expect(await f.generation()).toBeNull();
    } finally { b.close(); }
    // The ledger is reopened and recovery runs again: the ticket parks under the new owner, still without any target write.
    const c = f.service('service-c');
    try {
      expect(await c.instance.recover()).toEqual([]);
      expect(c.record('q1')).toMatchObject({ state: 'parked', ownerInstance: 'service-c', epoch: 2, batchDigest: null });
      expect(await f.target()).toEqual(quiet); expect(await f.generation()).toBeNull();
    } finally { c.close(); }
  });

  it('a ticket an earlier recovery left reconciling before its park committed is parked from the ledger, not fenced (Astra 2609 F2-R)', async () => {
    const f = await fixture();
    f.candidates.set('q2', await f.commit(f.base, 'candidate-2'));
    const c = f.service('service-c');
    let quiet: Awaited<ReturnType<typeof f.target>>;
    try {
      // The process died between the two commits of the previous recovery: ownership is durable, the park is not. No effect started.
      await c.enqueue('q2', 2); await c.advance();
      const waiting = c.record('q2');
      expect(waiting).toMatchObject({ state: 'awaiting-confirmation', ownerInstance: 'service-c', epoch: 1, batchDigest: null });
      c.app.transition(waiting, { state: 'reconciling', ownerInstance: 'service-c', epoch: 2, leaseDeadline: Date.now() + 60_000 });
      quiet = await f.target();
    } finally { c.close(); }
    const d = f.service('service-d');
    try {
      expect(await d.instance.recover()).toEqual([]);
      expect(await f.target()).toEqual(quiet); expect(await f.generation()).toBeNull();
      expect(d.record('q2')).toMatchObject({ state: 'parked', ownerInstance: 'service-d', epoch: 3, batchDigest: null });
      expect(await f.target()).toEqual(quiet); expect(await f.generation()).toBeNull();
      // An effect-capable state can never be entered without its consented batch, so null keeps meaning "no effect started".
      f.candidates.set('q3', await f.commit(f.base, 'candidate-3')); await d.enqueue('q3', 3); await d.advance();
      const pending = d.record('q3');
      expect(pending.state).toBe('awaiting-confirmation');
      expect(() => d.app.transition(pending, { state: 'adopting' })).toThrow('QUEUE_CONFIRMATION_REQUIRED');
      expect(d.record('q3')).toEqual(pending);
    } finally { d.close(); }
  });
});

describe.skipIf(process.platform !== 'linux')('queue reconciliation after a started effect (BENIMSEME-DEPO-KIMLIGI)', () => {
  it('a reconciling head is reconciled periodically with bounded backoff, and parks only with a typed reason and new evidence (BENIMSEME-DEPO-KIMLIGI)', async () => {
    const f = await fixture();
    f.candidates.set('q1', await f.commit(f.base, 'candidate-1'));
    const s = f.service('service-a', undefined, 200);
    try {
      await s.enqueue('q1', 1); await s.advance();
      const started = s.app.transition(s.record('q1'), { state: 'publishing', batchDigest: '9'.repeat(64) });
      const reconciling = s.app.transition(started, { state: 'reconciling' });
      // F2-R amended: a started effect never parks without a typed reason, nor without new evidence.
      expect(() => s.app.transition(reconciling, { state: 'parked', evidenceRefs: ['4'.repeat(64)] })).toThrow('QUEUE_CONFLICT');
      expect(() => s.app.transition(reconciling, { state: 'parked', reason: 'ADOPTION_NOT_APPLIED' })).toThrow('QUEUE_CONFLICT');
      expect(s.record('q1')).toEqual(reconciling);
      // Not only at start: tick reconciles the head, then waits out its backoff before asking again.
      await s.instance.tick(); expect(f.reconciliation.calls).toBe(1);
      await s.instance.tick(); expect(f.reconciliation.calls).toBe(1);
      await new Promise(resolve => setTimeout(resolve, 450)); await s.instance.tick(); expect(f.reconciliation.calls).toBe(2);
      expect(s.record('q1').state).toBe('reconciling');
      // The effect is observed not applied: the ticket parks for a new attempt with the release receipt and a typed reason.
      f.reconciliation.result = 'not-applied';
      await new Promise(resolve => setTimeout(resolve, 850)); await s.instance.tick();
      expect(s.record('q1')).toMatchObject({ state: 'parked', reason: 'ADOPTION_NOT_APPLIED', evidenceRefs: ['3'.repeat(64)] });
      expect(await f.target()).toMatchObject({ tip: f.base });
    } finally { s.close(); }
  });
});

describe.skipIf(process.platform !== 'linux')('verification admission failure is a typed, visible outcome', () => {
  it('a refused admission parks the ticket with its typed code and its suffix; an untyped failure gets the admission code; nothing is written', async () => {
    const f = await fixture();
    for (const ticket of ['q1', 'q2', 'q3']) f.candidates.set(ticket, await f.commit(f.base, `candidate-${ticket}`));
    f.admission.set('q1', Object.assign(new Error('workspace refused'), { code: 'CANDIDATE_MISMATCH' }));
    const s = f.service('service-a', undefined, 50);
    try {
      const quiet = await f.target();
      await s.enqueue('q1', 1); await s.enqueue('q2', 2);
      await new Promise(resolve => setTimeout(resolve, 60)); await s.instance.tick();
      // Not a silent `verifying` with a candidate and no Run until the timeout: parked at once, with the reason on the ticket and its view.
      expect(s.record('q1')).toMatchObject({ state: 'parked', reason: 'CANDIDATE_MISMATCH' });
      expect(s.record('q1').candidate).not.toBeNull();
      expect(s.record('q2').state).toBe('parked');
      const view = await s.call('inspectTargetQueue', { schemaVersion: 1, scopeId: SCOPE, commandId: 'q1' }) as { record: { reason: string; nextAction: string } };
      expect(view.record).toMatchObject({ reason: 'CANDIDATE_MISMATCH', nextAction: 'prepare-current' });
      f.admission.set('q3', new Error('provider unavailable'));
      await s.enqueue('q3', 3); await new Promise(resolve => setTimeout(resolve, 60)); await s.instance.tick();
      expect(s.record('q3')).toMatchObject({ state: 'parked', reason: 'QUEUE_VERIFICATION_NOT_ADMITTED' });
      expect(await f.target()).toEqual(quiet); expect(await f.generation()).toBeNull();
    } finally { s.close(); }
  });
});

// DOGFOOD-50 friction 14: a re-preparation refusal settled as `stale-refused` with `reason: null`, so the cause was only found by hand.
describe.skipIf(process.platform !== 'linux')('re-preparation refusals keep their typed code on the ticket', () => {
  it('a typed refusal settles stale-refused with its code on the ticket and view; an untyped failure gets the preparation code; nothing is written', async () => {
    const f = await fixture();
    for (const ticket of ['q1', 'q2']) f.candidates.set(ticket, await f.commit(f.base, `candidate-${ticket}`));
    f.refusals.set('q1', Object.assign(new Error('unsafe history'), { code: 'PATCH_UNSAFE' }));
    f.refusals.set('q2', new Error('preparation crashed'));
    const s = f.service('service-a', undefined, 50);
    try {
      const quiet = await f.target();
      await s.enqueue('q1', 1); await new Promise(resolve => setTimeout(resolve, 60)); await s.instance.tick();
      expect(s.record('q1')).toMatchObject({ state: 'settled', outcome: 'stale-refused', reason: 'PATCH_UNSAFE' });
      const view = await s.call('inspectTargetQueue', { schemaVersion: 1, scopeId: SCOPE, commandId: 'q1' }) as { record: { reason: string; nextAction: string } };
      expect(view.record).toMatchObject({ reason: 'PATCH_UNSAFE', nextAction: 'prepare-current' });
      await s.enqueue('q2', 2); await new Promise(resolve => setTimeout(resolve, 60)); await s.instance.tick();
      expect(s.record('q2')).toMatchObject({ state: 'settled', outcome: 'stale-refused', reason: 'QUEUE_PREPARATION_REFUSED' });
      expect(await f.target()).toEqual(quiet); expect(await f.generation()).toBeNull();
    } finally { s.close(); }
  });
});

// WSL2 renumbers block devices after a restart: a queue identity that hashed st_dev changed under every queued ticket (QUEUE_CONFLICT).
describe.skipIf(process.platform !== 'linux')('queue target identity is the adoption repository identity (no device number)', () => {
  it('the binding is the realpath+inode repository identity and stays the same when only the device number changes', async () => {
    const f = await fixture();
    const path = await realpath(await f.git('rev-parse', '--path-format=absolute', '--git-common-dir')), { ino: inode, dev } = await stat(path);
    const binding = await f.gitTarget.resolveTarget({ kind: 'git-ref', id: TARGET });
    expect(binding.resourceBinding).toBe(adoptionRepositoryIdentity({ path, inode }));
    // The same repository observed under two device numbers (before and after a WSL2 restart) is one queue.
    const run = (args: string[], input = '') => new Promise<string>((resolve, reject) => {
      const child = execFile('/usr/bin/git', ['-C', f.sourceRoot, ...args], (error, stdout) => error ? reject(error) : resolve(stdout.trim()));
      // A git command that never reads stdin may exit first; the write then fails with EPIPE, which is not a test outcome.
      child.stdin!.on('error', () => {}); child.stdin!.end(input);
    });
    const observed = (device: number) => new GitQueueTargetApplication(f.options, 'installation', 'registered', [TARGET], [],
      { custody: async () => {}, run, common: async () => ({ path, inode, device }) as { path: string; inode: number } }).binding(TARGET);
    const [before, after] = [await observed(dev), await observed(dev + 31)];
    expect(after).toEqual(before); expect(targetQueueKey(after)).toBe(targetQueueKey(binding));
  });

  it('a generation written under the pre-change identity is refused until the operator removes it; then the queue takes the new identity', async () => {
    const f = await fixture();
    const path = await realpath(await f.git('rev-parse', '--path-format=absolute', '--git-common-dir')), { ino: inode, dev: device } = await stat(path);
    const binding = await f.gitTarget.resolveTarget({ kind: 'git-ref', id: TARGET });
    const legacy = targetQueueKey({ ...binding, resourceBinding: createHash('sha256').update(JSON.stringify({ path, device, inode })).digest('hex') });
    expect(legacy).not.toBe(targetQueueKey(binding));
    const ref = queueGenerationRef(TARGET), blob = await new Promise<string>((resolve, reject) => {
      const child = execFile('/usr/bin/git', ['-C', f.sourceRoot, 'hash-object', '-w', '--stdin'], (error, stdout) => error ? reject(error) : resolve(stdout.trim()));
      child.stdin!.end(JSON.stringify({ schemaVersion: 1, key: legacy, owner: 'service-a', epoch: 1 }) + '\n');
    });
    await f.git('update-ref', ref, blob);
    // The key check is not weakened: a generation of another queue identity is never taken over silently.
    await expect(f.gitTarget.fence(targetQueueKey(binding), 'service-a', 2)).rejects.toMatchObject({ code: 'QUEUE_CONFLICT' });
    const revoked = new GitQueueTarget(f.options, 'installation', 'registered', [], []);
    await expect(revoked.fence(legacy, 'service-a', 2)).rejects.toMatchObject({ code: 'QUEUE_AUTHORITY_REQUIRED', params: { reason: 'not-allowed' } });
    await expect(revoked.fence(targetQueueKey(binding), 'service-a', 2, 'recover')).rejects.toMatchObject({ code: 'QUEUE_CONFLICT' });
    await expect(revoked.fence(legacy, 'service-b', 1, 'recover')).rejects.toMatchObject({ code: 'QUEUE_CONFLICT' });
    expect(await f.generation()).toMatchObject({ owner: 'service-a', epoch: 1 });
    // Upgrade step (queue terminal on that target): delete the generation once; the next fence writes the new identity.
    await f.git('update-ref', '-d', ref, blob);
    await f.gitTarget.fence(targetQueueKey(binding), 'service-b', 1);
    expect(await f.generation()).toMatchObject({ key: targetQueueKey(binding), owner: 'service-b', epoch: 1 });
    await revoked.fence(targetQueueKey(binding), 'service-c', 2, 'recover');
    await expect(revoked.fence(targetQueueKey(binding), 'service-b', 1, 'recover')).rejects.toMatchObject({ code: 'QUEUE_CONFLICT' });
    expect(await f.generation()).toMatchObject({ owner: 'service-c', epoch: 2 });
  });
});

describe.skipIf(process.platform !== 'linux')('queue target-branch refusal names its rule (BeUser DR2-06)', () => {
  it('the checked-out default branch is refused with its rule and next step in EN/TR; configuration alone already names main before anything is queued', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-queue-branch-')); roots.push(root);
    const sourceRoot = join(root, 'target'), workspaceRoot = join(root, 'workspaces'); await mkdir(sourceRoot, { mode: 0o700 }); await mkdir(workspaceRoot, { mode: 0o700 });
    const git = async (...args: string[]) => (await exec('/usr/bin/git', ['-C', sourceRoot, ...args])).stdout.trim();
    await git('init', '-q', '-b', 'main'); await git('config', 'user.email', 'test@example.invalid'); await git('config', 'user.name', 'Test');
    await writeFile(join(sourceRoot, 'note.txt'), 'base\n'); await git('add', '.'); await git('commit', '-qm', 'base');
    const options: GitWorkspaceOptions = { gitExecutable: '/usr/bin/git', timeoutMs: 10_000, outputBytes: 65_536, sourceRoot: await realpath(sourceRoot), workspaceRoot: await realpath(workspaceRoot), baseRef: 'refs/heads/main' };
    const refused = await new GitQueueTarget(options, 'install', 'target', ['refs/heads/main'], []).binding('refs/heads/main').then(() => null, (error: unknown) => error);
    expect(refused).toMatchObject({ code: 'QUEUE_AUTHORITY_REQUIRED', params: { reason: 'protected', ref: 'refs/heads/main' } });
    const shown = queryFailure(refused);
    expect(shown.message).toBe('The delivery queue cannot use refs/heads/main as its target branch.'); expect(shown.suggestion).toContain('create a separate branch (for example refs/heads/deckent/queue)');
    expect(ErrorRegistry.createError('QUEUE_AUTHORITY_REQUIRED', { params: { reason: 'protected', ref: 'refs/heads/main' }, locale: 'tr' }).message).toBe('Teslim kuyruğu refs/heads/main dalını hedef dal olarak kullanamaz.');
    expect(queueConfigRefusal({ workTargets: { targets: [{ baseRef: 'refs/heads/main' }] }, adoption: { targets: [], protectedTargets: [] } })).toMatchObject({ code: 'QUEUE_AUTHORITY_REQUIRED' });
    expect(queueConfigRefusal({ workTargets: { targets: [{ baseRef: 'refs/heads/deckent/queue' }] }, adoption: { targets: ['refs/heads/deckent/queue'], protectedTargets: [] } })).toBeNull();
    expect(ErrorRegistry.createError('QUEUE_AUTHORITY_REQUIRED').message).toContain('verified controlling terminal'); // other uses keep the session wording
  });
});
