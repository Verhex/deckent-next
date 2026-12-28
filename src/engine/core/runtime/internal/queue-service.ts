import { createHash } from 'node:crypto';
import { ErrorRegistry } from '#platform/index.js';
import { TargetQueueError, encodeCommandProjection, targetQueueRequestSchema, queueApprover, queueRequeueBound, queueRequeueCause, type TargetQueueRecord, type TargetBinding, type TargetDisplay, type VerifiedPrincipal, type AttemptIdentity, type EffectTargetRef } from '#domain/index.js';
import { targetQueueKey, TargetQueueDriver, TargetBatchConfirmation, TargetBatchExecutor, prepareTargetBatch, targetBatchDigest, projectTargetQueue, queueNeedsExitState, queueRollbackSchema, queueEnqueueSchema, queueQuerySchema, queueListSchema, queueChallengeSchema, queueChallengeRequestSchema, queueAnswerSchema, queueExecuteSchema,
  type BatchPeer, type BatchTerminalWitness, type TargetBatch, type TargetBatchEffects, type TargetQueueApplication, type TargetQueueBounds, type TargetQueueStore, type TargetQueuePreparation,
  type QueueReattemptView, type QueueExitReconciliation, type TargetBatchExecution, type QueuePermit, askForPart, assertCardRows, assertShown, type ShownCard, cardCarries, cardRows, deliverUnderPermit, deliveryParts, dropDeclined, dropRepeated, dropSetAside, dropTicket, recordAsked, waitingAnswer } from '#engine/core/effect/index.js';
import type { PacedWait } from '#engine/core/idle-pace/index.js';
import { runtimeServiceResultCapacity, type RuntimeServiceRequest } from './service-protocol.js';
const queueDigest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export interface QueueServiceContext {
  readonly principal: VerifiedPrincipal; readonly document: { readonly revision: string };
  readonly config: { readonly targetQueue: { readonly capacity: number; readonly ttlMs: number } };
  readonly target: { binding(target: EffectTargetRef): Promise<TargetBinding>; describe(): Promise<TargetDisplay>; /** The target a delivery goes to now; absent = not known. */ current?(): Promise<TargetBinding>; /** The target's version as observed when this context opened (no further read); null or absent = not observed. */ version?(target: EffectTargetRef): string | null; /** Reads it again: whether it changed since. */ moved?(): Promise<boolean> };
  readonly queue: TargetQueueStore; readonly bounds: TargetQueueBounds; readonly app: TargetQueueApplication;
  accepted(identity: AttemptIdentity): Promise<{ acceptedRevision: number; outputDigest: string }>;
  describeCandidate(record: TargetQueueRecord): Promise<{ readonly changes: readonly string[] }>;
  /** K09 R9: the ticket Run's exit-evidence state, read only for a repeat-work reason; absent = none missing. */
  exitReconciliation?(identity: AttemptIdentity): Promise<QueueExitReconciliation | undefined>;
}
interface QueueServicePeer { readonly pid: number; readonly uid: number }
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface QueueServicePorts<C extends QueueServiceContext, Peer extends QueueServicePeer> {
  readonly instanceId: string; readonly config: { readonly targetQueue: { readonly capacity: number; readonly candidateSlots: number; readonly batchWindowMs: number; readonly leaseMs?: number } };
  withScope<T>(scopeId: string, peer: Peer | undefined, readOnly: boolean, work: (context: C) => Promise<T>): Promise<T>;
  snapshot(): Promise<readonly TargetQueueRecord[]>;
  /** Runs `work` as the ticket's approving human (or the given human, for a Run under delivery intent). */
  withActor<T>(subject: TargetQueueRecord | QueueHuman, work: () => Promise<T>): Promise<T>;
  effects(context: C, peer: Peer | undefined, consent: (operation: TargetBatch['operation'], last?: true) => Promise<void>): Promise<TargetBatchEffects>;
  preparation(context: C): Promise<TargetQueuePreparation>;
  captureProcess(pid: number, uid: number): Promise<BatchTerminalWitness | null>;
  isMcp(peer: Peer): boolean;
  record(peer: BatchPeer, digest: string, operation: TargetBatch['operation'], answer: 'allow' | 'decline'): Promise<void>;
  /** What waits for this person, read without a write of any kind; absent = nothing is said. */ waiting?(scopeId: string, peer: Peer): Promise<Parameters<typeof waitingAnswer>[0]>; /** Owner 373: the job-permit check of this context; absent = every delivery asks. */ permit?(context: C): Promise<QueuePermit>; /** Whether the system delivered a settled ticket under the permit (the view says so). */ permitted?(context: C, record: TargetQueueRecord): Promise<boolean>; /** For the view only: the permit under which this stopped ticket would be made again has ended. */ permitEnded?(context: C, record: TargetQueueRecord): Promise<boolean>;
  /** D1a/D2b: settled base-advanced tickets under a human's delivery intent still inside the re-attempt window, without a successor. */
  reattempts?(): Promise<readonly TargetQueueRecord[]>;
  /** One bounded re-attempt step as the delegating human (`act`), or its read-only state for the queue view. */
  reattempt?(context: C, record: TargetQueueRecord, act: boolean): Promise<QueueReattemptView | null>;
  /** D2b: Runs whose human-approved proposal carries a delivery intent (bounded, newest first), with the granting human. */
  intents?(): Promise<readonly Readonly<{ scopeId: string; runId: string; grantedBy: QueueHuman }>[]>;
  /** One bounded pass over such a Run as its granting human (submit accepted Attempts, re-queue pre-effect stops). */
  deliver?(context: C, run: Readonly<{ scopeId: string; runId: string }>): Promise<unknown>;
}
type QueueHuman = Readonly<{ id: string; issuer: string; subject: string }>;
/** Reconciliation never holds consent: it observes, settles a completed effect or releases a provably unapplied one, and never re-runs a write. */
async function reconcileQueueRecord<C extends QueueServiceContext, Peer extends QueueServicePeer>(ports: QueueServicePorts<C, Peer>, c: C, record: TargetQueueRecord) {
  const refuse = async () => { throw new TargetQueueError('QUEUE_CONFIRMATION_REQUIRED'); };
  return new TargetBatchExecutor(c.app, c.queue, await ports.effects(c, undefined, refuse), { assert: refuse }, Date.now).reconcile(record);
}
/** One holder per target key. A service turn skips a held key; a human request waits for the bounded service turn holding its key instead of
 * being refused for the service's own housekeeping (PR #97 CI: a consented execute met the batch-window turn). It waits for the open terminal's own `permit` request too, which repeats by itself. A second request stays BUSY; a person's no (`drop`) waits for every holder. */
function targetKeyLock() {
  const held = new Map<string, { by: 'turn' | 'permit' | 'request' | 'drop'; released: Promise<void> }>();
  const lock = async <T>(key: string, work: () => Promise<T>, by: 'turn' | 'permit' | 'request' | 'drop' = 'turn'): Promise<T> => {
    for (let holder = held.get(key); holder && (by === 'drop' || by === 'request' && holder.by !== 'request' || by === 'permit' && holder.by === 'turn'); holder = held.get(key)) await holder.released;
    if (held.has(key)) throw new TargetQueueError('QUEUE_TARGET_BUSY');
    let release!: () => void; held.set(key, { by, released: new Promise<void>(resolve => { release = resolve; }) });
    try { return await work(); } finally { held.delete(key); release(); }
  };
  return { held: held as ReadonlyMap<string, unknown>, lock };
}
/** D1a/D2b: one bounded step per base-advanced ticket under intent per turn; waiting ones back off like a reconciling head (existing bounds).
 * The last step's result stays in memory for the view (last known): a pending Run-create card or a typed admission refusal is not durable. */
function reattemptScheduler<C extends QueueServiceContext, Peer extends QueueServicePeer>(ports: QueueServicePorts<C, Peer>) {
  const { targetQueue } = ports.config, backoff = new Map<string, { at: number; delay: number }>(), last = new Map<string, QueueReattemptView>();
  let scanAt = 0; // the work list reads settled rows (no partial index covers them): at most one read per lease, not per batch window
  const key = (record: TargetQueueRecord) => `${record.request.identity.scopeId}:${record.request.commandId}`;
  return {
    /** A Run not yet admitted shows the service's last step (base not moved, card pending, typed refusal); every later fact is durable. */
    async view(c: C, record: TargetQueueRecord) {
      const observed = await ports.reattempt?.(c, record, false) ?? undefined, previous = last.get(key(record));
      return observed?.state === 'waiting-base' && previous && ['awaiting-approval', 'refused'].includes(previous.state) ? previous : observed;
    },
    /** A re-attempt waits for a target outside the ledger. */ pending: () => backoff.size + last.size > 0,
    /** The next read of the work list; a ticket whose window ends before it is never tried again. */ dueInMs: () => Math.max(0, scanAt - Date.now()),
    async turn(): Promise<unknown> {
      if (Date.now() < scanAt) return null;
      scanAt = Date.now() + (targetQueue.leaseMs ?? targetQueue.batchWindowMs);
      const scanned = new Set<string>(); let failure: unknown = null;
      for (const record of await ports.reattempts?.() ?? []) {
        const id = key(record), due = backoff.get(id); scanned.add(id); if (due && due.at > Date.now()) continue;
        let result: QueueReattemptView | null = null;
        try { result = await ports.withActor(record, () => ports.withScope(record.request.identity.scopeId, undefined, false, c => ports.reattempt!(c, record, true))); }
        catch (error) { failure ??= error; }
        const delay = Math.min(Math.max(due?.delay ?? 0, targetQueue.batchWindowMs) * 2, targetQueue.leaseMs ?? targetQueue.batchWindowMs);
        if (result) last.set(id, result); else last.delete(id);
        if (result?.state === 'enqueued') backoff.delete(id); else backoff.set(id, { at: Date.now() + delay, delay });
      }
      for (const id of new Set([...last.keys(), ...backoff.keys()])) if (!scanned.has(id)) { last.delete(id); backoff.delete(id); }
      // D2b: the same scan submits accepted Attempts of Runs under a delivery intent as their granting human; one failing Run never stops the rest.
      for (const ref of ports.deliver ? await ports.intents?.() ?? [] : []) {
        try { await ports.withActor(ref.grantedBy, () => ports.withScope(ref.scopeId, undefined, false, c => ports.deliver!(c, ref))); } catch (error) { failure ??= error; }
      }
      return failure;
    },
  };
}
/** OTONOM-TESLIM shadow: a failed advice record is reported after every queue step of the turn ran; it never blocked or altered a ticket. */
const shadowDiagnosis = (cause: unknown) => cause ? ErrorRegistry.createError('AUTONOMY_SHADOW_NOT_RECORDED', { cause }) : null;
// K09 R9-R13: guidance that would repeat the work, or a reason with a fact-only sentence (`queueNeedsExitState`), carries its Run's exit-evidence
// state, read only then (a failed read is 'unknown', never the repeat advice).
const queueExitOf = async (c: QueueServiceContext, identity: AttemptIdentity) => c.exitReconciliation?.(identity).catch(() => 'unknown' as const);
/** A ticket's view; when its plain view needs its Run's exit-evidence state (`queueNeedsExitState`), projected again with it. */
async function projectQueueView(c: QueueServiceContext, ...input: Parameters<typeof projectTargetQueue>) {
  const plain = projectTargetQueue(...input);
  if (!queueNeedsExitState(plain)) return plain;
  const [record, display, observedAt, position, live, requeueMax] = input;
  return projectTargetQueue(record, display, observedAt, position, live, requeueMax, await queueExitOf(c, record.request.identity));
}
/** The same state beside each confirmed batch item whose reason repeats the work or has a fact-only sentence (K09 R12), with the item's Run (the
 * item itself names only its ticket). */
async function withQueueExitStates(c: QueueServiceContext, scopeId: string, execution: TargetBatchExecution): Promise<TargetBatchExecution> {
  return { ...execution, items: await Promise.all(execution.items.map(async item => {
    if (!queueNeedsExitState(item)) return item;
    const identity = (await c.app.inspect(scopeId, item.commandId, c.principal))?.request.identity, exit = identity && await queueExitOf(c, identity);
    return identity && exit ? { ...item, exitReconciliation: exit, identity: { scopeId: identity.scopeId, runId: identity.runId } } : item; })) };
}
/** Service lifecycle, admission and batch authority; native custody, persistence and effect owners remain explicit ports. */
export function createTargetQueueService<C extends QueueServiceContext, Peer extends QueueServicePeer>(ports: QueueServicePorts<C, Peer>) {
  const { config, instanceId } = ports;
  const { held, lock } = targetKeyLock(), parts = deliveryParts(config.targetQueue.leaseMs ?? config.targetQueue.batchWindowMs), challenges = new Map<string, ShownCard & { peer: string; guard?: () => Promise<void> }>(), declined = new Set<string>();
  const confirmation = new TargetBatchConfirmation({
    capture: peer => ports.captureProcess(peer.peerPid, Number(peer.principal.subject)),
    sessionActive: async peer => await ports.captureProcess(peer.peerPid, Number(peer.principal.subject)) !== null,
    async record(peer, digest, operation, answer) { await ports.record(peer, digest, operation, answer); if (answer === 'decline') declined.add(digest); },
  }, config.targetQueue.capacity, Date.now, () => performance.now());
  const initializeRollback = async (c: C, record: TargetQueueRecord) => {
    const original = record.request.sourceCommandId ? await c.app.inspect(record.request.identity.scopeId, record.request.sourceCommandId, c.principal) : null;
    if (!original?.candidate || !original.verification || original.request.operation === 'rollback' || original.state !== 'settled'
      || !['adopted', 're-prepared+adopted'].includes(original.outcome ?? '') || original.key !== record.key) throw new TargetQueueError('QUEUE_CONFLICT');
    const claimed = c.app.reserve(record, instanceId, Date.now())[0]!;
    const verifying = c.app.transition(claimed, { state: 'verifying', candidate: original.candidate, effectCommandIds: [...original.effectCommandIds.slice(0, 4), record.request.commandId] });
    return c.app.transition(verifying, { state: 'awaiting-confirmation', verification: original.verification });
  };
  const reconcile = (c: C, record: TargetQueueRecord) => reconcileQueueRecord(ports, c, record);
  /** Per-key retry time of a reconciling head: doubles from the batch window up to the lease (existing bounds; no new literal policy). */
  const backoff = new Map<string, { at: number; delay: number }>(), reattempts = reattemptScheduler(ports);
  const service = {
    async run(signal: AbortSignal, wait: PacedWait, onError: (error: unknown) => Promise<void>) {
      while (!signal.aborted) { let failed = false; try { await service.tick(); } catch (error) { failed = true; await onError(error); }
        await wait(config.targetQueue.batchWindowMs, signal, failed || backoff.size > 0 || reattempts.pending(), reattempts.dueInMs()); }
    },
    async recover() {
      const failures: unknown[] = [];
      for (const record of await ports.snapshot()) if (record.state !== 'queued') try { await ports.withActor(record, () => ports.withScope(record.request.identity.scopeId, undefined, false, async c => {
        // Ownership and the park decision are one ledger transition; a ticket whose effect never started is parked without a target write.
        const recovered = c.app.recover(record, instanceId, Date.now());
        if (recovered.state === 'parked') return;
        // A consented effect may still be in flight: reconcile() advances the physical generation before its exact lookup.
        await reconcile(c, recovered);
      })); } catch (error) { failures.push(error); }
      return failures;
    },
    async tick() {
      const grouped = new Map<string, TargetQueueRecord[]>();
      for (const record of await ports.snapshot()) { const rows = grouped.get(record.key) ?? []; rows.push(record); grouped.set(record.key, rows); }
      const targets = [...grouped.entries()]; let failure: unknown = null, shadowFailure: unknown = null;
      for (let offset = 0; offset < targets.length; offset += config.targetQueue.candidateSlots) { const results = await Promise.allSettled(targets.slice(offset, offset + config.targetQueue.candidateSlots).map(async ([key, records]) => {
        if (held.has(key)) return;
        if (records[0]?.state === 'reconciling') {
          const due = backoff.get(key); if (due && due.at > Date.now()) return;
          let state: TargetQueueRecord['state'] = 'reconciling', cap = config.targetQueue.batchWindowMs;
          try { await lock(key, () => ports.withActor(records[0]!, () => ports.withScope(records[0]!.request.identity.scopeId, undefined, false, async c => {
            cap = Math.max(cap, c.bounds.leaseMs); state = (await reconcile(c, records[0]!)).state; }))); }
          finally {
            const delay = Math.min(Math.max(due?.delay ?? 0, config.targetQueue.batchWindowMs) * 2, cap);
            if (state === 'reconciling') backoff.set(key, { at: Date.now() + delay, delay }); else backoff.delete(key);
          }
          return;
        }
        await lock(key, () => ports.withActor(records[0]!, () => ports.withScope(records[0]!.request.identity.scopeId, undefined, false, async c => {
          if (records[0]?.request.operation === 'rollback' && records[0].state === 'queued') { await initializeRollback(c, records[0]); return; }
          if (await dropSetAside(await ports.permit?.(c), c, records).catch((error: unknown) => { failure ??= error; return false; }) || await dropRepeated(c, records).catch((error: unknown) => { failure ??= error; return false; })) return; /* the rest moves on the next turn */ const driver = new TargetQueueDriver(c.app, c.bounds, await ports.preparation(c), instanceId, Date.now, c.target.version?.(records[0]!.request.target.target) ?? null, c.target.moved?.bind(c.target)); try { await driver.advance(records); } finally { shadowFailure ??= driver.shadowFailure; }
        })));
      })); const failed = results.find(result => result.status === 'rejected'); if (failed?.status === 'rejected') failure = failed.reason; }
      // The scan runs every turn, even when a target's turn failed: one failing key never pauses every re-attempt.
      const scanFailure = await reattempts.turn(); failure ??= scanFailure ?? shadowDiagnosis(shadowFailure);
      if (failure) throw failure;
    },
    async execute(request: RuntimeServiceRequest, peer: Peer, responseMaxBytes: number) {
      if (!request.delivery) throw ErrorRegistry.createError('RUNTIME_SERVICE_TRANSPORT');
      // DESIGN §6: the AI channel reads (inspect/list) only. Submission, rollback, consent and execution are human CLI/Terminal acts. Amended by
      // owner D2b (2026-10-18): under a human's explicit per-Run delivery intent the service itself enqueues one bounded re-attempt (tick above),
      // as that human's service principal with the delegation recorded; its two cards stay human terminal acts.
      if (ports.isMcp(peer) && request.operation !== 'inspectTargetQueue' && request.operation !== 'listTargetQueue') throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
      const readOnly = request.operation === 'inspectTargetQueue' || request.operation === 'listTargetQueue';
      const input = request.operation === 'enqueueTargetQueueRollback' ? queueRollbackSchema.parse(request.input) : request.operation === 'enqueueTargetQueue' ? queueEnqueueSchema.parse(request.input) : request.operation === 'listTargetQueue' ? queueListSchema.parse(request.input)
        : request.operation === 'challengeTargetQueue' ? queueChallengeRequestSchema.parse(request.input) : request.operation === 'answerTargetQueue' ? queueAnswerSchema.parse(request.input)
        : request.operation === 'executeTargetQueue' ? queueExecuteSchema.parse(request.input) : queueQuerySchema.parse(request.input);
      const scopeId = 'identity' in input ? input.identity.scopeId : input.scopeId;
      const fits = <T>(result: T): T => { if (Buffer.byteLength(JSON.stringify(result)) > runtimeServiceResultCapacity(request.requestId, responseMaxBytes, request.delivery!.maxResultBytes)) throw ErrorRegistry.createError('RUNTIME_SERVICE_RESPONSE_LIMIT'); return result; };
      if ('ask' in input && input.ask === 'waiting') { if (!await ports.captureProcess(peer.pid, peer.uid)) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED'); return fits(waitingAnswer(await ports.waiting?.(scopeId, peer) ?? [])); } // a terminal repeats it by itself: its witness first, and then nothing is opened for a write
      return ports.withScope(scopeId, peer, readOnly, async c => {
        const display = await c.target.describe(), view = async (record: TargetQueueRecord) => { const ended = !!record.request.delegation && queueRequeueCause(record) !== null && await ports.permitEnded?.(c, record) === true, shown = await projectQueueView(c, record, display, Date.now(), await c.app.position(record, c.principal),
          record.request.deliveryIntent && record.outcome === 'conflict-needs-reattempt' ? await reattempts.view(c, record) : undefined, ended || c.bounds.requeueMax === undefined ? undefined : queueRequeueBound(record, c.bounds, id => c.queue.load(scopeId, id))); return ended ? { ...shown, responsibility: 'human' as const } : shown.delegation && await ports.permitted?.(c, record) ? { ...shown, delegation: { ...shown.delegation, permit: true as const } } : shown; };
        return fits(await (async () => {
          if (request.operation === 'enqueueTargetQueueRollback') {
            const command = queueRollbackSchema.parse(input), original = await c.app.inspect(scopeId, command.sourceCommandId, c.principal), payloadDigest = queueDigest(command);
            if (!original) throw new TargetQueueError('QUEUE_CONFLICT');
            let record = await c.app.inspect(scopeId, command.commandId, c.principal);
            if (record && (record.request.payloadDigest !== payloadDigest || record.request.actor.id !== c.principal.id)) throw new TargetQueueError('QUEUE_CONFLICT');
            if (!record) {
              if (c.queue.head(original.key)) throw new TargetQueueError('QUEUE_TARGET_BUSY');
              const now = Date.now();
              const { deliveryIntent: _intent, reattempt: _lineage, delegation: _delegation, ...source } = original.request; void _intent; void _lineage; void _delegation; // a rollback is the human's own act
              record = await c.app.submit({ ...source, operation: 'rollback', sourceCommandId: command.sourceCommandId, commandId: command.commandId,
                actor: { id: c.principal.id, issuer: c.principal.issuer, subject: c.principal.subject }, payloadDigest, policyRevision: c.document.revision, submittedAt: now, deadline: now + c.config.targetQueue.ttlMs }, c.principal);
            }
            if (record.state === 'queued') record = await initializeRollback(c, record);
            return view(record);
          }
          if (request.operation === 'enqueueTargetQueue') {
            const command = queueEnqueueSchema.parse(input), payloadDigest = queueDigest(command), existing = await c.app.inspect(scopeId, command.commandId, c.principal);
            if (existing) {
              if (existing.request.payloadDigest !== payloadDigest || JSON.stringify(existing.request.actor) !== JSON.stringify({ id: c.principal.id, issuer: c.principal.issuer, subject: c.principal.subject })) throw new TargetQueueError('QUEUE_CONFLICT');
              if (existing.state === 'verifying' && existing.candidate) { await c.app.submit(existing.request, c.principal); await (await ports.preparation(c)).admitVerification(existing); }
              return view(existing);
            }
            const accepted = await c.accepted(command.identity);
            const now = Date.now(), target = await c.target.binding(command.target);
            const admitted = await c.app.submit(targetQueueRequestSchema.parse({ schemaVersion: 1, commandId: command.commandId, identity: command.identity, target,
              actor: { id: c.principal.id, issuer: c.principal.issuer, subject: c.principal.subject }, payloadDigest, policyRevision: c.document.revision, ...(command.replacesCommandId ? { replacesCommandId: command.replacesCommandId } : {}),
              ...(command.deliveryIntent ? { deliveryIntent: command.deliveryIntent } : {}),
              outputDigest: accepted.outputDigest, acceptedRevision: accepted.acceptedRevision, submittedAt: now, deadline: now + c.config.targetQueue.ttlMs }), c.principal);
            // No physical generation here (Astra 2607 F1/F2): a queued ticket has no durable owner or epoch yet. The generation is
            // written only with an owner/epoch the ledger recorded first (reservation, recovery), by the consented execution or recovery.
            return view(admitted);
          }
          if (request.operation === 'listTargetQueue') { const query = queueListSchema.parse(input); return { schemaVersion: 1, records: await Promise.all((await c.app.list(scopeId, query.after, query.limit, c.principal)).map(view)) }; }
          if (request.operation === 'inspectTargetQueue') { const query = queueQuerySchema.parse(input), record = await c.app.inspect(scopeId, query.commandId, c.principal); return { schemaVersion: 1, record: record ? await view(record) : null }; }
          if (ports.isMcp(peer)) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
          const witness = await ports.captureProcess(peer.pid, peer.uid); if (!witness) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
          const batchPeer: BatchPeer = { scopeId, sessionId: `${witness.processStart}:${witness.terminal}`, principal: { issuer: c.principal.issuer, subject: c.principal.subject }, peerPid: peer.pid, channel: 'terminal' };
          const peerKey = encodeCommandProjection('batch-peer:1', batchPeer);
          for (const [digest, entry] of challenges) if (entry.batch.expiresAt <= Date.now()) challenges.delete(digest);
          if (request.operation === 'answerTargetQueue') {
            const answer = queueAnswerSchema.parse(input), entry = challenges.get(answer.digest);
            if (!entry || entry.peer !== peerKey) throw new TargetQueueError('QUEUE_CONFIRMATION_REQUIRED');
            entry.guard = await confirmation.answer(batchPeer, entry.batch, answer.capability, answer.answer).catch(async (error: unknown) => { if (declined.delete(answer.digest)) await dropDeclined(await ports.permit?.(c), c, entry.batch, ports.snapshot, (key, work) => lock(key, work, 'drop')); throw error; }); return { schemaVersion: 1, digest: answer.digest, allowed: true };
          }
          if ('ask' in input) return parts.ask(input, async preparing => askForPart(await ports.permit?.(c), input, c, { preparing, target: async () => { try { return c.target.current ? targetQueueKey(await c.target.current()) : null; } catch { return null; } }, reattempt: record => reattempts.view(c, record), pending: ports.snapshot, drop: record => lock(record.key, async () => dropTicket(c, record, await ports.snapshot()), 'drop') })); // before any card of one part
          const query = queueQuerySchema.parse({ schemaVersion: 1, scopeId, commandId: 'commandId' in input ? input.commandId : '' }), first = await c.app.inspect(scopeId, query.commandId, c.principal); if (!first) throw new TargetQueueError('QUEUE_CONFLICT');
          return lock(first.key, async () => {
            if (request.operation === 'challengeTargetQueue') {
              const command = queueChallengeSchema.parse(input), publish = command.publishDigest ? challenges.get(command.publishDigest) : undefined;
              const batch = publish && publish.peer === peerKey && publish.batch.operation === 'publish' ? { ...publish.batch, operation: command.operation }
                : command.operation === 'adopt' ? null : prepareTargetBatch(await cardRows(await ports.permit?.(c), (await ports.snapshot()).filter(row => row.key === first.key), command.operation, c.bounds.batchSize), command.operation, c.bounds, Date.now(), Date.now() + c.config.targetQueue.ttlMs);
              if (!batch || batch.items[0]?.commandId !== first.request.commandId || batch.items.some(row => row.scopeId !== scopeId)) throw new TargetQueueError('QUEUE_CONFLICT');
              const capability = await confirmation.challenge(batchPeer, batch), digest = targetBatchDigest(batch);
              if (challenges.size >= c.config.targetQueue.capacity && !challenges.has(digest)) throw new TargetQueueError('QUEUE_CAPACITY');
              if (batch.operation === 'publish') await recordAsked(await ports.permit?.(c), batch, c); /* a person's terminal, before its card can be shown */
              const carries = await Promise.all(batch.items.map(async item => cardCarries(await ports.permit?.(c), c.queue.load(item.scopeId, item.commandId)!, batch.operation))); challenges.set(digest, { batch, peer: peerKey, carries });
              const items = await Promise.all(batch.items.map(async (item, index) => { const record = c.queue.load(item.scopeId, item.commandId)!; await c.app.inspect(scopeId, item.commandId, c.principal);
                const { changes } = await c.describeCandidate(record); return { commandId: item.commandId, from: item.from, to: item.to, candidateDigest: item.candidateDigest, verificationReceipt: item.verificationReceipt, changes, ...carries[index] }; }));
              return { schemaVersion: 1, digest, capability, operation: batch.operation, expiresAt: batch.expiresAt, target: batch.target.target, display, items };
            }
            const command = queueExecuteSchema.parse(input);
            if ('rollbackDigest' in command) {
              const rollback = challenges.get(command.rollbackDigest);
              if (!rollback?.guard || rollback.peer !== peerKey || rollback.batch.operation !== 'rollback' || rollback.batch.items[0]?.commandId !== command.commandId) throw new TargetQueueError('QUEUE_CONFIRMATION_REQUIRED');
              challenges.delete(command.rollbackDigest);
              return withQueueExitStates(c, scopeId, await new TargetBatchExecutor(c.app, c.queue, await ports.effects(c, peer, async () => rollback.guard!()), { assert: async () => rollback.guard!() }, Date.now).rollback(rollback.batch));
            }
            if ('permit' in command) return withQueueExitStates(c, scopeId, await parts.deliver(first.request.identity, async begin => deliverUnderPermit(await ports.permit?.(c), { begin, context: c, scopeId, commandId: command.commandId, pending: (await ports.snapshot()).filter(row => row.key === first.key),
              witness, live: () => ports.captureProcess(peer.pid, peer.uid), effects: consent => ports.effects(c, peer, consent) }))); // owner 373: a sealed job permit answers instead of a card; no confirmation answer is written
            const publish = challenges.get(command.publishDigest), adopt = challenges.get(command.adoptDigest);
            if (!publish?.guard || !adopt?.guard || publish.peer !== peerKey || adopt.peer !== peerKey || publish.batch.items[0]?.commandId !== command.commandId) throw new TargetQueueError('QUEUE_CONFIRMATION_REQUIRED');
            await assertCardRows(await ports.permit?.(c), c, publish.batch); challenges.delete(command.publishDigest); challenges.delete(command.adoptDigest);
            const consent = async (operation: TargetBatch['operation'], last?: true) => { const shown = operation === 'publish' ? publish : adopt; if (!last) await shown.guard!(); await assertShown(await ports.permit?.(c), c, shown); };
            return withQueueExitStates(c, scopeId, await new TargetBatchExecutor(c.app, c.queue, await ports.effects(c, peer, consent), { assert: batch => consent(batch.operation) }, Date.now).execute(publish.batch, adopt.batch));
          }, 'permit' in input ? 'permit' : 'request');
        })());
      });
    },
  };
  return service;
}

/** Background work keeps the admitted actor; an MCP request is never prepared under the owner's identity. A service re-attempt ticket runs as
 * the human who delegated it (its actor is that human's service principal, provenance only). */
export function selectQueueActor(subject: TargetQueueRecord | QueueHuman, read: (channel: 'mcp' | undefined) => { id: string; issuer: string; subject: string }): 'mcp' | undefined {
  for (const channel of [undefined, 'mcp'] as const) { const current = read(channel), actor = 'request' in subject ? queueApprover(subject.request) : subject;
    if (current.id === actor.id && current.issuer === actor.issuer && current.subject === actor.subject) return channel; }
  throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
}
