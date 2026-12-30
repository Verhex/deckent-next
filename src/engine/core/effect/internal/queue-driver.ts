import { isCodedError } from '#platform/index.js';
import type { QueuePermit } from './permit-execution.js';
import { queueApprover, QUEUE_AHEAD_REMOVED, QUEUE_BASE_MOVED, TargetQueueError, queueTerminal, type TargetQueueRecord, type CandidateBinding, type VerifiedPrincipal, type CandidateEvidence } from '#domain/index.js';
import type { TargetQueueApplication, TargetQueueBounds } from './target-queue.js';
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
  /** A service turn prepares a standalone candidate. Only the live terminal request for that candidate
   * may promote it, under the same target lock as its delivery. */
  async pass(rows: readonly TargetQueueRecord[], permit: QueuePermit, principal: VerifiedPrincipal, policy: string, requested?: TargetQueueRecord) {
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
    if (rows.length < 2 || head.request.policyRevision !== policy || !rows.some(row => row.request.delegation)
      || rows.some(row => row.request.operation === 'rollback' || row.batchDigest)) return;
    if ((head.schedule?.passed ?? 0) >= this.bounds.revalidations || await eligible(head) !== false) return;
    const canProbe = async (row: TargetQueueRecord) => {
      try { return await (this.preparation.canProbe?.(row) ?? permit.carries(row)); }
      catch { return false; } // A failed preview cannot authorize this part or block the next one.
    };
    const active = rows.filter(row => row.state !== 'queued');
    for (const row of rows.slice(1, this.bounds.perTarget)) {
      const { request } = row;
      if (request.identity.scopeId !== scope || request.policyRevision !== policy || request.deadline <= this.now()
        || JSON.stringify(queueApprover(request)) !== JSON.stringify(queueApprover(head.request))) return;
      if (row.schedule?.role === 'probe' && (row.state === 'verifying' || row.state === 'revalidating')) { if (!requested) await this.advance([row]); return; }
      if (row.state !== 'queued' && row.state !== 'awaiting-confirmation') return;
      if (request.delegation) {
        const ready = row.state === 'queued' ? await canProbe(row) : await eligible(row);
        if (ready === null) return;
        if (ready) {
          const promote = row.schedule?.role === 'probe';
          if (promote ? row !== requested : requested !== undefined) return;
          if (active.some(item => item.state !== 'awaiting-confirmation') || request.submittedAt + this.bounds.batchWindowMs > this.now()) return;
          const prefix = rows.slice(0, Math.max(rows.indexOf(active.at(-1)!), rows.indexOf(row)) + 1);
          if (promote && row.candidate?.effectiveVersion !== head.candidate?.effectiveVersion
            || this.version !== null && (head.candidate?.effectiveVersion !== this.version || await this.moved())) return;
          this.app.reschedule(prefix, row, promote ? 'first' : 'probe', this.owner, this.now());
          if (!promote) return;
          // Release a refused promotion before the next card opens. Never touch a started effect.
          return () => {
            const current = this.app.current(row);
            if (current.state === 'awaiting-confirmation' && current.schedule?.role === 'first')
              this.app.reschedule([current], current, 'normal', this.owner, this.now());
          };
        }
      }
      if ((row.schedule?.passed ?? 0) >= this.bounds.revalidations) return;
    }
  }
  async advance(input: readonly TargetQueueRecord[]): Promise<void> {
    const first = input[0]; if (!first) return;
    let records = input;
    if (first.state === 'queued' && first.request.operation === 'rollback') return;
    if (first.state === 'queued') {
      if (this.now() >= first.request.deadline) { this.app.transition(first, { state: 'expired' }); return; }
      if (this.now() < first.request.submittedAt + this.bounds.batchWindowMs) return;
      records = this.app.reserve(first, this.owner, this.now());
    }
    if (records[0]?.ownerInstance !== this.owner) throw new TargetQueueError('QUEUE_RECOVERY_REQUIRED');
    let previous: TargetQueueRecord | null = null, standing = this.version;
    for (let record of records) {
      const waited = standing !== null && record.state === 'awaiting-confirmation';
      if (waited) record = this.app.current(record); // a yes may have ended it since the turn read the queue
      if (record.epoch !== records[0]!.epoch || record.ownerInstance !== this.owner || queueTerminal(record.state)) break;
      if (record.state === 'reconciling' || record.state === 'publishing' || record.state === 'adopting') return;
      if (this.now() >= record.request.deadline) {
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

/** One holder per target key. A service turn skips a held key; a human request waits for the bounded service turn holding its key instead of
 * being refused for the service's own housekeeping (PR #97 CI: a consented execute met the batch-window turn). It waits for the open terminal's own `permit` request too, which repeats by itself. A second request stays BUSY; a person's no (`drop`) waits for every holder. */
export function targetKeyLock() {
  const held = new Map<string, { by: 'turn' | 'permit' | 'request' | 'drop'; released: Promise<void> }>();
  const lock = async <T>(key: string, work: () => Promise<T>, by: 'turn' | 'permit' | 'request' | 'drop' = 'turn'): Promise<T> => {
    for (let holder = held.get(key); holder && (by === 'drop' || by === 'request' && holder.by !== 'request' || by === 'permit' && holder.by === 'turn'); holder = held.get(key)) await holder.released;
    if (held.has(key)) throw new TargetQueueError('QUEUE_TARGET_BUSY');
    let release!: () => void; held.set(key, { by, released: new Promise<void>(resolve => { release = resolve; }) });
    try { return await work(); } finally { held.delete(key); release(); }
  };
  return { held: held as ReadonlyMap<string, unknown>, lock };
}
