import { QUEUE_AHEAD_REMOVED, QUEUE_BASE_MOVED, TargetQueueError, queueTerminal, type TargetQueueRecord, type CandidateBinding, type CandidateEvidence } from '#domain/index.js';
import { queueDeadline, type OrderWindow, type TargetQueueApplication, type TargetQueueBounds } from './target-queue.js';
import { reasonOf } from './batch-execution.js';
export interface TargetQueuePreparation {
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
    /** Reads the target once more, only after a preparation met a conflict. */ private readonly moved: () => Promise<boolean> = async () => false) {}
  /** The first shadow failure of this turn (diagnosis only; the queue already moved on). */
  shadowFailure: unknown = null;
  async advance(input: readonly TargetQueueRecord[], order?: OrderWindow): Promise<void> {
    const single = !!order;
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
        this.parkSuffix(records, record.ordinal, QUEUE_BASE_MOVED); return;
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
