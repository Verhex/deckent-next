import { isCodedError } from '#platform/index.js';
import type { QueuePermit } from './permit-execution.js';
import { queueApprover, QUEUE_AHEAD_REMOVED, QUEUE_BASE_MOVED, TargetQueueError, queueTerminal, type TargetQueueRecord, type CandidateBinding, type VerifiedPrincipal, type CandidateEvidence } from '#domain/index.js';
import { queueDeadline, type OrderWindow, type TargetQueueApplication, type TargetQueueBounds } from './target-queue.js';
import { reasonOf } from './batch-execution.js';
export interface TargetQueuePreparation {
  /** Check coverage and the accepted starts on the live target before spending a verification slot. */
  canProbe?(record: TargetQueueRecord): Promise<boolean>;
  /** Trusted producer checks source, accepted Task and live target, then prepares on the preceding verified candidate. */
  prepare(record: TargetQueueRecord, predecessor: TargetQueueRecord | null): Promise<CandidateBinding>;
  admitVerification(record: TargetQueueRecord): Promise<void>;
  evidence(record: TargetQueueRecord): Promise<CandidateEvidence>;
  effectIds(record: TargetQueueRecord): readonly string[];
  /** OTONOM-TESLIM shadow: advice-only evaluation of the revision that just reached awaiting-confirmation (actor `system`). Never an authority
   * input; a failure never blocks or alters the queue and is kept on the driver for diagnosis. */
  shadow?(record: TargetQueueRecord): Promise<void>;
}
/** One target's bounded service turn. Waiting on verification/human input never holds a worker or request slot. */
export class TargetQueueDriver {
  constructor(private readonly app: TargetQueueApplication, private readonly bounds: TargetQueueBounds,
    private readonly preparation: TargetQueuePreparation, private readonly owner: string, private readonly now: () => number,
    /** The target's version as observed for this turn, under its lock; null = not observed, so no waiting ticket is judged by it. */ private readonly version: string | null = null,
    /** Reads the target once more after a preparation conflict or before a change of order. */ private readonly moved: () => Promise<boolean> = async () => false) {}
  /** The first shadow failure of this turn (diagnosis only; the queue already moved on). */
  shadowFailure: unknown = null;
  /** Under the target lock, keep ordered tickets out of a speculative batch and give a recorded answer precedence. */
  async turn(rows: readonly TargetQueueRecord[], permit: QueuePermit | undefined, principal: VerifiedPrincipal, policy: string,
    ttlMs: number, answered: () => boolean, deliver: (row: TargetQueueRecord) => Promise<unknown>) {
    const first = rows[0]!, order = permit?.ordered?.(first, principal);
    const priority = first.schedule?.role === 'first';
    if (!order && first.state === 'queued' && priority) { this.release(rows); return; }
    const single = !!order || first.state === 'queued' && rows.slice(1, this.bounds.batchSize).some(row => permit?.ordered?.(row, principal));
    await this.advance(rows, order ? { ...order, ttlMs } : undefined, single);
    if (!permit || answered()) return;
    if (!order) return this.pass(rows, permit, principal, policy, undefined, { ttlMs, deliver });
    const current = this.app.current(first);
    try { if (current.state === 'awaiting-confirmation') await deliver(current); }
    finally { if (priority) this.release(rows); }
  }
  /** Give back every unused place in a failed turn. An uncertain effect keeps the front until reconciliation. */
  private release(rows: readonly TargetQueueRecord[]) {
    const current = this.app.current(rows[0]!);
    if (current.schedule?.role !== 'first' || current.batchDigest || !['awaiting-confirmation', 'queued', 'parked', 'settled', 'expired', 'cancelled'].includes(current.state)) return;
    const unused = queueTerminal(current.state) ? [] : [current];
    for (const row of rows.slice(1)) {
      const next = this.app.current(row);
      if (next.schedule?.role !== 'first' || next.state !== 'queued') break;
      unused.push(next);
    }
    if (unused.length) this.app.reschedule(unused, unused[0]!, 'normal', this.owner, this.now());
  }
  /** A permit needs a live request. A sealed order is already bound to the exact tickets by its person. */
  async pass(rows: readonly TargetQueueRecord[], permit: QueuePermit, principal: VerifiedPrincipal, policy: string, requested?: TargetQueueRecord,
    sentence?: { ttlMs: number; deliver(row: TargetQueueRecord): Promise<unknown> }) {
    const head = rows[0]!, scope = head.request.identity.scopeId;
    if (head.state !== 'awaiting-confirmation' || head.ownerInstance !== this.owner || !principal.scopeIds.includes(scope)
      || this.app.current(head).revision !== head.revision || head.batchDigest) return;
    const eligible = async (row: TargetQueueRecord) => {
      if (!row.request.delegation) return false;
      try { await permit.assert(row, principal); return true; }
      catch (error) {
        if (!isCodedError(error, 'WORK_PERMIT_HOLD')) throw error;
        return ['unreadable', 'job-stopped', 'grant-invalid'].includes(String(error.params?.['reason'])) ? null : false;
      }
    };
    if (head.schedule?.role === 'first') {
      // A crash can leave a promotion without its delivery. Never renew priority on a service turn.
      if (this.now() >= (head.leaseDeadline ?? 0) || await eligible(head) !== true) this.app.reschedule([head], head, 'normal', this.owner, this.now());
      return;
    }
    if (rows.length < 2 || head.request.policyRevision !== policy
      || rows.some(row => row.request.operation === 'rollback' || row.batchDigest)) return;
    if (await eligible(head) !== false) return;
    let permitPass = this.app.canBePassed(head);
    const canProbe = async (row: TargetQueueRecord) => {
      try { return await (this.preparation.canProbe?.(row) ?? permit.carries(row)); }
      catch { return false; } // A failed preview cannot authorize this part or block the next one.
    };
    const window = (row: TargetQueueRecord) => {
      const seal = sentence && permit.ordered?.(row, principal);
      return seal && { ...seal, ttlMs: sentence!.ttlMs };
    };
    const independent = async ({ request, key }: TargetQueueRecord) => {
      if (!permit.checkOrder || !permit.sentence || permit.declinedDelivery?.(request.identity, key, request.outputDigest) !== false) return false;
      try {
        const { run } = await permit.checkOrder(request.identity, principal, request.target.target.id, policy, []);
        const task = run.graph.tasks.find(item => item.id === request.identity.taskId);
        return !!task && !task.dependencies.some(edge => typeof edge !== 'string' && edge.startFrom === 'accepted-patch');
      } catch { return false; }
    };
    const active = rows.filter(row => row.state !== 'queued');
    for (const row of rows.slice(1, this.bounds.perTarget)) {
      const { request } = row, order = window(row);
      if (request.identity.scopeId !== scope || request.policyRevision !== policy || queueDeadline(row, order ?? undefined) <= this.now()
        || JSON.stringify(queueApprover(request)) !== JSON.stringify(queueApprover(head.request))) return;
      if (row.schedule?.role === 'probe' && (row.state === 'verifying' || row.state === 'revalidating')) { if (!requested) await this.advance([row], order ?? undefined); return; }
      if (row.state !== 'queued' && row.state !== 'awaiting-confirmation') return;
      if (order || permitPass && request.delegation) {
        const ready = order ? await independent(row) : row.state === 'queued' ? await canProbe(row) : await eligible(row);
        if (ready === null) return;
        if (ready) {
          const promote = row.schedule?.role === 'probe';
          if (promote && !order ? row !== requested : requested !== undefined) return;
          if (active.some(item => item.state !== 'awaiting-confirmation') || request.submittedAt + this.bounds.batchWindowMs > this.now()) return;
          // One contiguous order displaces the unanswered card once. Each successor still claims and verifies alone.
          const orders = new Map<TargetQueueRecord, OrderWindow>();
          if (order) orders.set(row, order);
          if (order && promote) for (const next of rows.slice(rows.indexOf(row) + 1, this.bounds.batchSize + rows.indexOf(row))) {
            const seal = window(next);
            if (!seal || seal.orderDigest !== order.orderDigest || next.state !== 'queued' || !await independent(next)) break;
            orders.set(next, seal);
          }
          const prefix = rows.slice(0, Math.max(rows.indexOf(active.at(-1)!) + 1, rows.indexOf(row) + Math.max(1, orders.size)));
          if (promote && row.candidate?.effectiveVersion !== head.candidate?.effectiveVersion
            || this.version !== null && (head.candidate?.effectiveVersion !== this.version || await this.moved())) return;
          this.app.reschedule(prefix, row, promote ? 'first' : 'probe', this.owner, this.now(), orders);
          if (!promote) return;
          if (!order) return () => this.release([row]);
          try { await sentence!.deliver(this.app.current(row)); } finally { this.release([...orders.keys()]); }
          return;
        }
      }
      permitPass &&= this.app.canBePassed(row);
    }
  }
  async advance(input: readonly TargetQueueRecord[], order?: OrderWindow, single = !!order): Promise<void> {
    const first = input[0]; if (!first) return;
    let records = single ? [first] : input;
    if (first.state === 'queued' && first.request.operation === 'rollback') return;
    if (first.state === 'queued') {
      if (this.now() >= queueDeadline(first, order)) { this.app.transition(first, { state: 'expired' }); return; }
      if (this.now() < first.request.submittedAt + this.bounds.batchWindowMs) return;
      // A check that fails must not remove unrelated orders behind this one.
      records = single ? [this.app.claim(first, this.owner, this.now(), order)] : this.app.reserve(first, this.owner, this.now());
    }
    if (records[0]?.ownerInstance !== this.owner) throw new TargetQueueError('QUEUE_RECOVERY_REQUIRED');
    let previous: TargetQueueRecord | null = null, standing = this.version;
    for (let record of records) {
      const waited = standing !== null && record.state === 'awaiting-confirmation';
      if (waited) record = this.app.current(record); // a yes may have ended it since the turn read the queue
      if (record.epoch !== records[0]!.epoch || record.ownerInstance !== this.owner || queueTerminal(record.state)) break;
      if (record.state === 'reconciling' || record.state === 'publishing' || record.state === 'adopting') return;
      // The seal bounds the entire wait. The ticket's own clock starts with its durable verification, also after restart.
      if (this.now() >= queueDeadline(record, order)) {
        this.parkSuffix(records, record.ordinal, 'QUEUE_DEADLINE_PASSED'); return;
      }
      // The same comparison a yes is checked with: a ticket prepared on another version can only be refused, and until it leaves nothing behind it moves.
      if (waited && standing !== (record.request.operation === 'rollback' ? record.candidate?.candidateVersion : record.candidate?.effectiveVersion)) {
        // A human answer won during a probe. Its independent candidate now needs the adopted base.
        if (record.schedule?.role === 'probe') this.app.reschedule([record], record, 'normal', this.owner, this.now());
        else this.parkSuffix(records, record.ordinal, QUEUE_BASE_MOVED);
        return;
      }
      if (record.state === 'revalidating') {
        let candidate: CandidateBinding;
        try { candidate = await this.preparation.prepare(record, previous); }
        catch (error) {
          // Every refusal keeps its typed code on the ticket (view and audit); an untyped failure gets the preparation code, never null.
          const refused = reasonOf(error) ?? 'QUEUE_PREPARATION_REFUSED';
          // The target moved while this one was prepared: nothing is wrong with the delivery, so it is prepared again like a waiting ticket.
          if (refused === 'PATCH_CONFLICT' && this.version !== null && await this.moved()) { this.parkSuffix(records, record.ordinal, QUEUE_BASE_MOVED); return; }
          // D1a: a base-advanced ticket under delivery intent whose lineage already used the bound ends typed, owned by a human (no new attempt).
          const reason = refused === 'PATCH_BASE_ADVANCED' && record.request.deliveryIntent && (record.request.reattempt?.count ?? 0) >= (this.bounds.reattempts ?? 0)
            ? 'DELIVERY_REATTEMPT_EXHAUSTED' : refused;
          const outcome = refused === 'PATCH_BASE_ADVANCED' ? 'conflict-needs-reattempt' : reason === 'QUEUE_AUTHORITY_REQUIRED' ? 'target-protected' : 'stale-refused';
          this.app.transition(record, { state: 'settled', outcome, reason }); this.parkSuffix(records, record.ordinal + 1); return;
        }
        record = this.app.transition(record, { state: 'verifying', verifyingSince: this.now(), candidate, effectCommandIds: [...this.preparation.effectIds(record)] });
        // The immutable candidate is durable BEFORE a verification Run can acquire it. Interrupted admission is not silently repeated:
        // a failed admission parks the ticket with its typed code (view and audit), instead of waiting silently for the verification timeout.
        try { await this.preparation.admitVerification(record); }
        catch (error) {
          this.app.transition(record, { state: 'parked', reason: reasonOf(error) ?? 'QUEUE_VERIFICATION_NOT_ADMITTED' });
          this.parkSuffix(records, record.ordinal + 1); return;
        }
      }
      if (record.state === 'verifying') {
        const proof = await this.preparation.evidence(record);
        if (proof.phase === 'pending' || proof.phase === 'unknown') {
          // Counted from the ticket's own record, so neither its wait in the queue nor a new service changes it; the deadline above still ends it first.
          if (this.now() >= (record.verifyingSince ?? record.request.submittedAt) + this.bounds.verificationTimeoutMs) this.parkSuffix(records, record.ordinal, 'QUEUE_VERIFICATION_TIMED_OUT');
          return;
        }
        if (proof.phase !== 'accepted') {
          this.app.transition(record, { state: 'settled', outcome: 'verification-failed', verification: proof });
          this.parkSuffix(records, record.ordinal + 1); return;
        }
        record = this.app.transition(record, { state: 'awaiting-confirmation', verification: proof });
        try { await this.preparation.shadow?.(record); } catch (error) { this.shadowFailure ??= error; }
      }
      if (record.state !== 'awaiting-confirmation') return;
      previous = record; if (standing !== null) standing = record.candidate!.candidateVersion;
    }
  }
  /** `reason` is why the ticket at `ordinal` stops; those behind it stop because it left, except on a moved target, which stops each of them itself. */
  private parkSuffix(records: readonly TargetQueueRecord[], ordinal: number, reason: string = QUEUE_AHEAD_REMOVED) {
    for (const before of records) {
      const record = this.app.current(before);
      if (record.ordinal >= ordinal && ['revalidating', 'verifying', 'awaiting-confirmation'].includes(record.state)) this.app.transition(record, { state: 'parked', reason: record.ordinal === ordinal || reason === QUEUE_BASE_MOVED ? reason : QUEUE_AHEAD_REMOVED });
    }
  }
}
