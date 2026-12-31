import { createHash } from 'node:crypto';
import { targetQueueKey } from './queue-key.js';
import { assertCandidateEvidence, targetQueueRequestSchema, targetQueueRecordSchema, TargetQueueError, queueTerminal, queueNextState,
  encodeCommandProjection, isMcpPrincipal, queueApprover, queueTicketDeadline, queueRequeueBound, queueRequeueCause, sameAttemptIdentity, type TargetQueueRequest, type TargetQueueRecord, type TargetBinding, type VerifiedPrincipal } from '#domain/index.js';
import type { AuditStore } from '#engine/core/audit/index.js';

// Only the witnessed single-ticket path supplies a verified seal. An order never extends a previously issued card.
export interface OrderWindow { readonly commandId: string; readonly expiresAt: number; readonly ttlMs: number }
export function queueDeadline(record: TargetQueueRecord, order?: OrderWindow) {
  if (!order || order.commandId !== record.request.commandId || record.request.operation === 'rollback') return queueTicketDeadline(record);
  return record.verifyingSince === undefined ? order.expiresAt : Math.min(order.expiresAt, record.verifyingSince + order.ttlMs);
}
export interface TargetQueueBounds { readonly capacity: number; readonly perTarget: number; readonly activeTargets: number;
  readonly batchSize: number; readonly batchWindowMs: number; readonly leaseMs: number; readonly verificationTimeoutMs: number; readonly revalidations: number;
  /** D1a: automatic re-attempts per intent lineage after the target base advanced (config `targetQueue.reattempts`; absent = 0). */
  readonly reattempts?: number;
  /** D2b: service re-queues per delegated Attempt after a pre-effect stop (config `targetQueue.requeueMax`; absent = 0). */
  readonly requeueMax?: number }
/** All callback work is synchronous under the shared ledger transaction. No target/process/TTY I/O while holding the writer. */
export interface TargetQueueStore {
  /** One open ticket per delivery (`sameQueueDelivery` on one target): when it exists it is returned, under its own command id, and nothing is written. */
  enqueue(request: TargetQueueRequest, bounds: TargetQueueBounds, audit: (store: AuditStore, record: TargetQueueRecord) => void): TargetQueueRecord;
  load(scopeId: string, commandId: string): TargetQueueRecord | null;
  epoch(key: string): number;
  head(key: string): TargetQueueRecord | null;
  /** Atomically reserve only a contiguous queued prefix; another scope or policy cuts the batch. */
  reserve(first: TargetQueueRecord, owner: string, now: number, bounds: TargetQueueBounds, audit: TargetQueueAudit): readonly TargetQueueRecord[];
  /** Compare the whole observed prefix and commit every replacement and audit event together. */
  reschedule?(rows: readonly TargetQueueRecord[], replace: (row: TargetQueueRecord, epoch: number) => TargetQueueRecord, audit: TargetQueueAudit): void;
  list(scopeId: string, after: string | null, limit: number): readonly TargetQueueRecord[];
  ahead?(record: TargetQueueRecord, limit: number): readonly TargetQueueRecord[];
  change(previous: TargetQueueRecord, next: TargetQueueRecord, bounds: TargetQueueBounds, audit: (store: AuditStore, record: TargetQueueRecord) => void): TargetQueueRecord;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface TargetQueueAuthority {
  authorize(request: TargetQueueRequest, principal: VerifiedPrincipal, action: 'submit' | 'inspect' | 'cancel'): Promise<void>;
  /** Checks exact accepted Attempt/output, physical source binding and target protection before durable admission. */
  validate(request: TargetQueueRequest): Promise<void>;
}
export type TargetQueueAudit = (store: AuditStore, record: TargetQueueRecord) => void;
/** Service-owned admission, immutable scoped replay and CAS transitions. This scheduler never implements external effects. */
export class TargetQueueApplication {
  constructor(private readonly store: TargetQueueStore, private readonly authority: TargetQueueAuthority,
    private readonly bounds: TargetQueueBounds, private readonly audit: TargetQueueAudit) { assertTargetQueueBounds(bounds); }
  async submit(input: unknown, principal: VerifiedPrincipal): Promise<TargetQueueRecord> {
    const request = targetQueueRequestSchema.parse(input);
    await this.authority.authorize(request, principal, 'submit');
    if (request.reattempt || request.delegation || !sameActor(request.actor, principal) || !principal.scopeIds.includes(request.identity.scopeId)) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
    return this.admit(request);
  }
  /** D1a/D2b: the service enqueues a re-attempt only for the human whose intent ticket it continues: the source is that human's settled,
   * base-advanced ticket of the same target, the count is one more, and policy and validation run as that human (never MCP/workload). */
  async submitReattempt(input: unknown, principal: VerifiedPrincipal): Promise<TargetQueueRecord> {
    const request = targetQueueRequestSchema.parse(input), lineage = request.reattempt;
    const source = lineage ? this.store.load(request.identity.scopeId, lineage.sourceCommandId) : null;
    if (!lineage || !source || isMcpPrincipal(principal) || principal.assurance === 'workload-verified' || !sameActor(lineage.approvedBy, principal)
      || !sameActor(queueApprover(source.request), principal) || source.state !== 'settled' || source.outcome !== 'conflict-needs-reattempt'
      || source.reason !== 'PATCH_BASE_ADVANCED' || lineage.cause !== source.reason
      || source.key !== targetQueueKey(request.target) || !source.request.deliveryIntent || source.request.operation === 'rollback'
      || (source.request.reattempt?.intentCommandId ?? source.request.commandId) !== lineage.intentCommandId
      || lineage.count !== (source.request.reattempt?.count ?? 0) + 1 || !principal.scopeIds.includes(request.identity.scopeId)) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
    await this.authority.authorize(request, principal, 'submit');
    return this.admit(request);
  }
  /** D2b: the service submits, or re-queues, an accepted Attempt of a Run under its human-approved delivery intent, as the granting human
   * (never MCP/workload). `validate` proves the intent on the Run; a re-queue continues only the same Attempt's delegated ticket of the same
   * intent and target that stopped before any effect, one count more, within `queueRequeueBound` (`QUEUE_REQUEUE_EXHAUSTED`). */
  async submitDelegated(input: unknown, principal: VerifiedPrincipal): Promise<TargetQueueRecord> {
    const request = targetQueueRequestSchema.parse(input), delegation = request.delegation, requeue = delegation?.requeue;
    const source = requeue ? this.store.load(request.identity.scopeId, requeue.sourceCommandId) : null, origin = source?.request.delegation;
    if (!delegation || isMcpPrincipal(principal) || principal.assurance !== 'os-user' || !sameActor(delegation.grantedBy, principal) || !principal.scopeIds.includes(request.identity.scopeId)
      || (requeue && (!source || !origin || encodeCommandProjection('intent:1', origin.intentRef) !== encodeCommandProjection('intent:1', delegation.intentRef)
        || !sameActor(origin.grantedBy, delegation.grantedBy) || !sameAttemptIdentity(source.request.identity, request.identity) || source.key !== targetQueueKey(request.target)
        || requeue.cause !== queueRequeueCause(source) || requeue.count !== (origin.requeue?.count ?? 0) + 1))) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
    if (requeue && source && requeue.count > queueRequeueBound(source, this.bounds, id => this.store.load(request.identity.scopeId, id))) throw new TargetQueueError('QUEUE_REQUEUE_EXHAUSTED');
    await this.authority.authorize(request, principal, 'submit');
    return this.admit(request);
  }
  private async admit(request: TargetQueueRequest): Promise<TargetQueueRecord> {
    const previous = this.store.load(request.identity.scopeId, request.commandId);
    if (previous) {
      if (encodeCommandProjection('queue-request:1', previous.request) !== encodeCommandProjection('queue-request:1', request)) throw new TargetQueueError('QUEUE_CONFLICT');
      return previous;
    }
    await this.authority.validate(request);
    return this.store.enqueue(request, this.bounds, this.audit);
  }
  async inspect(scopeId: string, commandId: string, principal: VerifiedPrincipal): Promise<TargetQueueRecord | null> {
    if (!principal.scopeIds.includes(scopeId)) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
    const record = this.store.load(scopeId, commandId);
    if (record) await this.authority.authorize(record.request, principal, 'inspect');
    return record;
  }
  /** Ownership is a CAS of the eligible head. TTL never transfers ownership; recovery must fence physical effects first. */
  claim(record: TargetQueueRecord, ownerInstance: string, now: number, order?: OrderWindow): TargetQueueRecord {
    if (record.state !== 'queued' || record.ownerInstance !== null || queueDeadline(record, order) <= now) throw new TargetQueueError('QUEUE_CONFLICT');
    const head = this.store.head(record.key);
    if (!head || head.request.commandId !== record.request.commandId || head.request.identity.scopeId !== record.request.identity.scopeId)
      throw new TargetQueueError('QUEUE_TARGET_BUSY');
    return this.transition(record, { state: 'revalidating', ownerInstance, epoch: this.store.epoch(record.key) + 1, leaseDeadline: now + this.bounds.leaseMs });
  }
  reserve(record: TargetQueueRecord, ownerInstance: string, now: number): readonly TargetQueueRecord[] {
    if (!ownerInstance || record.state !== 'queued' || queueTicketDeadline(record) <= now) throw new TargetQueueError('QUEUE_CONFLICT');
    return this.store.reserve(record, ownerInstance, now, this.bounds, this.audit);
  }
  async initializeRollback(record: TargetQueueRecord, principal: VerifiedPrincipal, instanceId: string, now: () => number) {
    const original = record.request.sourceCommandId ? await this.inspect(record.request.identity.scopeId, record.request.sourceCommandId, principal) : null;
    if (!original?.candidate || !original.verification || original.request.operation === 'rollback' || original.state !== 'settled'
      || !['adopted', 're-prepared+adopted'].includes(original.outcome ?? '') || original.key !== record.key) throw new TargetQueueError('QUEUE_CONFLICT');
    const claimed = this.reserve(record, instanceId, now())[0]!;
    const verifying = this.transition(claimed, { state: 'verifying', candidate: original.candidate, effectCommandIds: [...original.effectCommandIds.slice(0, 4), record.request.commandId] });
    return this.transition(verifying, { state: 'awaiting-confirmation', verification: original.verification });
  }
  canBePassed(record: TargetQueueRecord) {
    return (record.schedule?.passed ?? 0) < Math.min(2, this.bounds.revalidations);
  }
  /** Only private, pre-effect work can be replaced. A probe has its own epoch and no prospective parent. */
  reschedule(rows: readonly TargetQueueRecord[], selected: TargetQueueRecord, role: 'probe' | 'first' | 'normal', owner: string, now: number, orders = new Map<TargetQueueRecord, OrderWindow>()) {
    const first = rows[0]!, order = orders.get(selected), pass = role === 'first', reset = role === 'normal';
    if (!this.store.reschedule || !rows.includes(selected) || !owner || first.state !== 'awaiting-confirmation' && !(reset && first.state === 'queued' && first.schedule?.role === 'first')
      || reset && (first !== selected || rows.slice(1).some(row => row.state !== 'queued' || row.schedule?.role !== 'first'))
      || !reset && (first === selected || !selected.request.delegation && !orders.has(selected) || first.schedule?.role === 'first')
      || pass && (selected.schedule?.role !== 'probe' || selected.state !== 'awaiting-confirmation' || selected.verification?.phase !== 'accepted'
        || !selected.candidate || selected.candidate.effectiveVersion !== first.candidate?.effectiveVersion)
      || rows.some(row => row.key !== first.key || row.batchDigest || row.request.operation === 'rollback'
        || !sameActor(queueApprover(row.request), queueApprover(first.request)) || row.request.identity.scopeId !== first.request.identity.scopeId
        || row.request.policyRevision !== first.request.policyRevision || !reset && queueDeadline(row, orders.get(row)) <= now
        || row.state !== 'queued' && (row.state !== 'awaiting-confirmation' || row.ownerInstance !== owner)
        || pass && !order && row.ordinal < selected.ordinal && !this.canBePassed(row)))
      throw new TargetQueueError('QUEUE_CONFLICT');
    this.store.reschedule(rows, (row, epoch) => {
      const revision = row.revision + 1;
      // Keep the unanswered prefix alive during the probe, including when its verification fails.
      const displaced = order && row.ordinal < selected.ordinal;
      if (displaced && role === 'probe') {
        const until = Math.min(order.expiresAt, now + Math.min(order.ttlMs, this.bounds.verificationTimeoutMs));
        return { ...row, revision, deferredDeadline: Math.max(queueTicketDeadline(row), until + order.ttlMs) };
      }
      if (pass && row === selected) return { ...row, revision, schedule: { ...row.schedule!, role } };
      const skipped = pass && row.ordinal < selected.ordinal, probe = role === 'probe' && row === selected;
      const affected = pass || reset || row.ordinal >= selected.ordinal;
      if (!affected || !reset && row.state === 'queued' && !skipped && !probe && !orders.has(row)) return row;
      const { verifyingSince: _since, ...prior } = row; void _since;
      return { ...prior, schemaVersion: 2, revision, ...(displaced && pass ? { deferredDeadline: order.expiresAt + order.ttlMs } : {}),
        candidate: null, verification: null, effectCommandIds: [],
        schedule: { generation: (row.schedule?.generation ?? 0) + 1, passed: (row.schedule?.passed ?? 0) + Number(skipped && !order), role: probe ? 'probe' : pass && orders.has(row) ? 'first' : 'normal' },
        state: probe ? 'revalidating' : 'queued', epoch: probe ? epoch : row.epoch, ownerInstance: probe ? owner : null, leaseDeadline: probe ? now + this.bounds.leaseMs : null };
    }, this.audit);
  }
  current(record: TargetQueueRecord): TargetQueueRecord {
    const current = this.store.load(record.request.identity.scopeId, record.request.commandId);
    if (!current) throw new TargetQueueError('QUEUE_CORRUPT');
    return current;
  }
  /** The new custodian may continue only the identical pre-effect ticket. No verification admission or effect is replayed. */
  resumeOrder(record: TargetQueueRecord, ownerInstance: string, now: number) {
    const next = targetQueueRecordSchema.parse({ ...record, revision: record.revision + 1, ownerInstance,
      epoch: this.store.epoch(record.key) + 1, leaseDeadline: now + this.bounds.leaseMs });
    return this.store.change(record, next, this.bounds, this.audit);
  }
  /** A new service holding ledger custody records a higher epoch. `batchDigest` is set by the same CAS that enters publishing/adopting, so
   * null proves no effect started. Verified tickets involved in a pass retain their turn. Other pre-effect tickets park and an interrupted recovery
   * leaves it unchanged rather than looking in flight (Astra 2609 F2-R). Only a started effect goes to reconciling, where Git is fenced. */
  recover(record: TargetQueueRecord, ownerInstance: string, now: number, probing = false): TargetQueueRecord {
    if (record.state === 'queued' || queueTerminal(record.state)) throw new TargetQueueError('QUEUE_CONFLICT');
    const owned = { ownerInstance, epoch: this.store.epoch(record.key) + 1, leaseDeadline: now + this.bounds.leaseMs };
    if ((record.schedule || probing) && record.state === 'awaiting-confirmation' && record.batchDigest === null)
      return this.store.change(record, { ...record, ...owned, revision: record.revision + 1 }, this.bounds, this.audit);
    if (record.batchDigest !== null) return this.transition(record, { state: 'reconciling', ...owned });
    const evidence = createHash('sha256').update(JSON.stringify({ preEffect: record.state, revision: record.revision, ...owned })).digest('hex');
    return this.transition(record, { state: 'parked', ...owned, ...(now >= queueTicketDeadline(record) ? { reason: 'QUEUE_DEADLINE_PASSED' } : {}), evidenceRefs: [...record.evidenceRefs, evidence] });
  }
  async list(scopeId: string, after: string | null, limit: number, principal: VerifiedPrincipal): Promise<readonly TargetQueueRecord[]> {
    if (!principal.scopeIds.includes(scopeId) || limit > this.bounds.capacity) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
    const records = this.store.list(scopeId, after, limit);
    for (const record of records) await this.authority.authorize(record.request, principal, 'inspect');
    return records;
  }
  async position(record: TargetQueueRecord, principal: VerifiedPrincipal): Promise<number | null> {
    if (!this.store.ahead || queueTerminal(record.state)) return null;
    const rows = this.store.ahead(record, this.bounds.perTarget);
    if (rows.length >= this.bounds.perTarget) return null;
    for (const row of rows) await this.authority.authorize(row.request, principal, 'inspect');
    return rows.length + 1;
  }
  transition(previous: TargetQueueRecord, fields: Partial<Pick<TargetQueueRecord, 'state' | 'ownerInstance' | 'epoch' | 'leaseDeadline' | 'candidate' | 'verification' | 'batchDigest' | 'effectCommandIds' | 'evidenceRefs' | 'outcome' | 'reason' | 'verifyingSince'>>): TargetQueueRecord {
    queueNextState(previous, fields.state ?? previous.state);
    const next = targetQueueRecordSchema.parse({ ...previous, ...fields, deferredDeadline: afterWait(previous, fields.verifyingSince), revision: previous.revision + 1 });
    assertQueueChange(previous, next);
    return this.store.change(previous, next, this.bounds, this.audit);
  }
  async cancel(record: TargetQueueRecord, principal: VerifiedPrincipal): Promise<TargetQueueRecord> {
    await this.authority.authorize(record.request, principal, 'cancel');
    if (!principal.scopeIds.includes(record.request.identity.scopeId)) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
    return this.transition(record, { state: 'cancelled' });
  }
}
/** Canonical identity helpers shared with the persistence adapter; no source-specific address syntax. */
export function newQueueRecord(request: TargetQueueRequest, ordinal: number): TargetQueueRecord {
  return targetQueueRecordSchema.parse({ schemaVersion: 1, request, key: targetQueueKey(request.target), ordinal, revision: 0, state: 'queued',
    ownerInstance: null, epoch: 0, leaseDeadline: null, candidate: null, verification: null, batchDigest: null, effectCommandIds: [], evidenceRefs: [], outcome: null });
}
// Once the displaced ticket starts its own check again it has at most its original lifetime.
function afterWait(record: TargetQueueRecord, since?: number) {
  if (record.deferredDeadline === undefined || since === undefined || record.state !== 'revalidating') return record.deferredDeadline;
  return Math.min(record.deferredDeadline, since + (record.request.deadline - record.request.submittedAt));
}
export function assertQueueChange(previous: TargetQueueRecord, next: TargetQueueRecord) {
  if (encodeCommandProjection('queue-request:1', previous.request) !== encodeCommandProjection('queue-request:1', next.request)
    || next.deferredDeadline !== afterWait(previous, next.verifyingSince)
    || JSON.stringify(previous.schedule) !== JSON.stringify(next.schedule) || previous.key !== next.key || previous.ordinal !== next.ordinal || next.revision !== previous.revision + 1 || queueTerminal(previous.state)
    || (previous.state !== 'revalidating' && next.verifyingSince !== previous.verifyingSince)) // the start of a verification never moves
    throw new TargetQueueError('QUEUE_CONFLICT');
  if (previous.state === next.state && ['revalidating', 'verifying', 'awaiting-confirmation'].includes(next.state)) {
    const { ownerInstance, epoch, leaseDeadline, revision } = next;
    if (!ownerInstance || !leaseDeadline || epoch <= previous.epoch || previous.batchDigest !== null
      || JSON.stringify(next) !== JSON.stringify({ ...previous, ownerInstance, epoch, leaseDeadline, revision })) throw new TargetQueueError('QUEUE_CONFLICT');
    return;
  }
  queueNextState(previous, next.state);
  // Astra 2609 F2-R, amended by BENIMSEME-DEPO-KIMLIGI: a started effect (batchDigest set) parks only with a typed reason and new evidence —
  // the executor's receipt that the adoption was observed not applied under the current generation and its journal intent released.
  if (previous.state === 'reconciling' && next.state === 'parked' && ((previous.batchDigest !== null && !next.reason) || next.evidenceRefs.length <= previous.evidenceRefs.length))
    throw new TargetQueueError('QUEUE_CONFLICT');
  if (previous.state === 'queued' && next.state === 'revalidating') {
    if (!next.ownerInstance || next.epoch <= previous.epoch || next.leaseDeadline === null) throw new TargetQueueError('QUEUE_CONFLICT');
  } else if ((next.state === 'parked' || next.state === 'reconciling') && next.ownerInstance && next.epoch > previous.epoch) {
    if (next.leaseDeadline === null) throw new TargetQueueError('QUEUE_CONFLICT');
  } else if (next.ownerInstance !== previous.ownerInstance || next.epoch !== previous.epoch || next.leaseDeadline !== previous.leaseDeadline) {
    throw new TargetQueueError('QUEUE_CONFLICT');
  }
  // Every effect-capable state carries its consented batch; recovery relies on batchDigest=null meaning no effect started.
  if ((next.state === 'publishing' || next.state === 'adopting') && !next.batchDigest) throw new TargetQueueError('QUEUE_CONFIRMATION_REQUIRED');
  if (next.state === 'publishing') {
    if (!next.candidate || !next.verification) throw new TargetQueueError('QUEUE_CONFIRMATION_REQUIRED');
    assertCandidateEvidence(next.candidate, next.verification);
  }
  if (next.state === 'settled' && (next.outcome === 'adopted' || next.outcome === 're-prepared+adopted')) {
    if (!next.evidenceRefs.length || !next.candidate || !next.verification) throw new TargetQueueError('QUEUE_RECOVERY_REQUIRED');
    assertCandidateEvidence(next.candidate, next.verification);
  }
}
const sameActor = (a: { id: string; issuer: string; subject: string }, b: { id: string; issuer: string; subject: string }) =>
  a.id === b.id && a.issuer === b.issuer && a.subject === b.subject;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export function sameQueueTarget(a: TargetBinding, b: TargetBinding): boolean { return targetQueueKey(a) === targetQueueKey(b); }

/** No implicit worker counts or mutable policy literals: the caller supplies the complete effective configuration. */
export function assertTargetQueueBounds(bounds: TargetQueueBounds): void {
  for (const key of ['capacity', 'perTarget', 'activeTargets', 'batchSize', 'batchWindowMs', 'leaseMs', 'verificationTimeoutMs', 'revalidations'] as const) {
    const value = bounds[key];
    if (!Number.isSafeInteger(value) || value < (key === 'revalidations' ? 0 : 1)) throw new TargetQueueError('QUEUE_CAPACITY');
  }
  if (bounds.batchSize > bounds.perTarget || bounds.perTarget > bounds.capacity || bounds.activeTargets > bounds.capacity)
    throw new TargetQueueError('QUEUE_CAPACITY');
}

export function decodeTargetQueueRow(row: Record<string, unknown>): TargetQueueRecord {
    let record: TargetQueueRecord;
    try { record = targetQueueRecordSchema.parse(JSON.parse(String(row.record))); } catch { throw new TargetQueueError('QUEUE_CORRUPT'); }
    if (record.key !== row.target_key || targetQueueKey(record.request.target) !== record.key || record.ordinal !== row.ordinal
      || record.revision !== row.revision || record.state !== row.state || record.request.identity.scopeId !== row.scope_id || record.request.commandId !== row.command_id)
      throw new TargetQueueError('QUEUE_CORRUPT');
    return record;
  }
