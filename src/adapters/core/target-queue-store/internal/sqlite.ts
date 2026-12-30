import type { DatabaseSync } from 'node:sqlite';
import { encodeCommandProjection, targetQueueRequestSchema, targetQueueRecordSchema, queueDelegationSchema, queueTicketDeadline, sameQueueDelivery, TargetQueueError,
  type TargetQueueRequest, type TargetQueueRecord } from '#domain/index.js';
import { targetQueueKey, decodeTargetQueueRow, assertTargetQueueBounds, newQueueRecord, assertQueueChange, type TargetQueueStore, type TargetQueueBounds, type TargetQueueAudit } from '#engine/index.js';
import { SqliteAuditStore } from '#adapters/core/audit-store/index.js';
import { ledgerTransaction, EFFECT_OPEN_STATE_SQL } from '#adapters/core/sqlite-ledger/index.js';
const open = "state NOT IN('settled','cancelled','expired','parked')";
const priority = "CASE WHEN json_valid(record) AND json_extract(record,'$.schedule.role')='first' THEN 0 ELSE 1 END";
/** Short ledger transactions only; audit and queue CAS commit together. The service owns this writer, never the public client. */
export class SqliteTargetQueue implements TargetQueueStore {
  constructor(private readonly db: DatabaseSync) {}
  private transaction<T>(work: () => T): T {
    return ledgerTransaction(this.db, work, { unknown: () => new TargetQueueError('QUEUE_RECOVERY_REQUIRED'), failure: error => error });
  }
  load(scopeId: string, commandId: string): TargetQueueRecord | null {
    const row = this.db.prepare('SELECT * FROM target_queue WHERE scope_id=? AND command_id=?').get(scopeId, commandId);
    return row ? decodeTargetQueueRow(row) : null;
  }
  forVerification(scopeId: string, runId: string): TargetQueueRecord | null {
    const rows = this.db.prepare("SELECT * FROM target_queue WHERE scope_id=? AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.effectCommandIds[3]') END)=? LIMIT 2").all(scopeId, runId);
    if (rows.length > 1) throw new TargetQueueError('QUEUE_CORRUPT');
    return rows[0] ? decodeTargetQueueRow(rows[0]) : null;
  }
  pending(limit: number, after: Readonly<{ key: string; ordinal: number }> | null = null): readonly TargetQueueRecord[] {
    return this.db.prepare(`SELECT * FROM target_queue WHERE ${open} AND (target_key,${priority},ordinal) > (?,coalesce(
      (SELECT ${priority} FROM target_queue WHERE target_key=? AND ordinal=?),1),?) ORDER BY target_key,${priority},ordinal LIMIT ?`)
      .all(after?.key ?? '', after?.key ?? '', after?.ordinal ?? 0, after?.ordinal ?? 0, limit).map(decodeTargetQueueRow);
  }
  epoch(key: string): number { return Number(this.db.prepare("SELECT coalesce(max((CASE WHEN json_valid(record) THEN json_extract(record,'$.epoch') END)),0) AS n FROM target_queue WHERE target_key=?").get(key)?.n); }
  head(key: string): TargetQueueRecord | null {
    const row = this.db.prepare(`SELECT * FROM target_queue WHERE target_key=? AND ${open} ORDER BY ${priority},ordinal LIMIT 1`).get(key);
    return row ? decodeTargetQueueRow(row) : null;
  }
  list(scopeId: string, after: string | null, limit: number): readonly TargetQueueRecord[] {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new TargetQueueError('QUEUE_CONFLICT');
    return this.db.prepare('SELECT * FROM target_queue WHERE scope_id=? AND command_id>? ORDER BY command_id LIMIT ?')
      .all(scopeId, after ?? '', limit).map(row => decodeTargetQueueRow(row));
  }
  forRun(scopeId: string, runId: string, limit: number): readonly TargetQueueRecord[] {
    return this.db.prepare("SELECT * FROM target_queue WHERE scope_id=? AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.request.identity.runId') END)=? ORDER BY command_id LIMIT ?")
      .all(scopeId, runId, limit).map(decodeTargetQueueRow);
  }
  /** D1a work list: base-advanced tickets under delivery intent submitted after `since`, whose re-attempt ticket does not exist yet. */
  reattemptable(since: number, limit: number): readonly TargetQueueRecord[] {
    return this.db.prepare(`SELECT * FROM target_queue t WHERE state='settled' AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.outcome') END)='conflict-needs-reattempt' AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.reason') END)='PATCH_BASE_ADVANCED'
      AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.request.deliveryIntent') END) IS NOT NULL AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.request.submittedAt') END)>? AND NOT EXISTS (SELECT 1 FROM target_queue s
      WHERE s.scope_id=t.scope_id AND (CASE WHEN json_valid(s.record) THEN json_extract(s.record,'$.request.reattempt.sourceCommandId') END)=t.command_id) ORDER BY target_key,ordinal LIMIT ?`).all(since, limit).map(decodeTargetQueueRow);
  }
  /** D2b work list: Runs whose approved proposal carries a delivery intent or (owner 373) a job permit, newest first, with the granting human (a pass per
   * lease). A permit's human is read from the Run's approval row only to pick who the pass acts as; the sealed grant is verified before anything is queued. */
  intentRuns(limit: number) {
    // Owner 375: a start under a standing limit names the person who drew it, not the system that applied it.
    const who = (field: string) => `coalesce(json_extract(a.snapshot,'$.decision.grantedBy.${field}'),json_extract(a.snapshot,'$.decision.actor.${field}'))`;
    const permitActor = `(SELECT json_object('id',${who('id')},'issuer',${who('issuer')},'subject',${who('subject')})
      FROM approvals a WHERE a.scope_id=runs.scope_id AND a.approval_id=json_extract(runs.snapshot,'$.authority.approval.approvalId') AND json_extract(a.snapshot,'$.decision.actor.id') IS NOT NULL)`;
    return this.db.prepare(`SELECT scope_id,run_id,granted FROM (SELECT rowid AS ordinal,scope_id,run_id,CASE WHEN json_extract(snapshot,'$.proposal.delivery') IS NOT NULL
      THEN json_extract(snapshot,'$.proposal.delivery.grantedBy') ELSE ${permitActor} END AS granted FROM runs
      WHERE json_extract(snapshot,'$.proposal.delivery') IS NOT NULL OR json_extract(snapshot,'$.proposal.permit') IS NOT NULL) WHERE granted IS NOT NULL ORDER BY ordinal DESC LIMIT ?`)
      .all(limit).map(row => ({ scopeId: String(row.scope_id), runId: String(row.run_id), grantedBy: queueDelegationSchema.unwrap().shape.grantedBy.parse(JSON.parse(String(row.granted))) }));
  }
  ahead(record: TargetQueueRecord, limit: number): readonly TargetQueueRecord[] {
    return this.db.prepare(`SELECT * FROM target_queue WHERE scope_id=? AND target_key=? AND (${priority},ordinal)<(?,?) AND ${open} ORDER BY ${priority},ordinal LIMIT ?`)
      .all(record.request.identity.scopeId, record.key, record.schedule?.role === 'first' ? 0 : 1, record.ordinal, limit).map(decodeTargetQueueRow);
  }
  private retain(record: TargetQueueRecord, audit: TargetQueueAudit): TargetQueueRecord {
    audit(new SqliteAuditStore(this.db), record);
    this.db.prepare('INSERT INTO target_queue_events(scope_id,command_id,revision,record) VALUES(?,?,?,?)')
      .run(record.request.identity.scopeId, record.request.commandId, record.revision, JSON.stringify(record));
    return record;
  }
  reschedule(rows: readonly TargetQueueRecord[], replace: (row: TargetQueueRecord, epoch: number) => TargetQueueRecord, audit: TargetQueueAudit): void {
    this.transaction(() => {
      const key = rows[0]!.key, epoch = this.epoch(key) + 1;
      const current = this.db.prepare(`SELECT * FROM target_queue WHERE target_key=? AND ${open} ORDER BY ${priority},ordinal LIMIT ?`).all(key, rows.length);
      if (JSON.stringify(current.map(decodeTargetQueueRow)) !== JSON.stringify(rows)) throw new TargetQueueError('QUEUE_CONFLICT');
      for (const row of rows) {
        const next = replace(row, epoch);
        if (next !== row) this.write(row, targetQueueRecordSchema.parse(next), audit);
      }
    });
  }
  private write(before: TargetQueueRecord, next: TargetQueueRecord, audit: TargetQueueAudit) {
    if (this.db.prepare('UPDATE target_queue SET revision=?,state=?,record=? WHERE scope_id=? AND command_id=? AND record=?')
      .run(next.revision, next.state, JSON.stringify(next), before.request.identity.scopeId, before.request.commandId, JSON.stringify(before)).changes !== 1)
      throw new TargetQueueError('QUEUE_CONFLICT');
    return this.retain(next, audit);
  }
  reserve(first: TargetQueueRecord, owner: string, now: number, bounds: TargetQueueBounds, audit: TargetQueueAudit): readonly TargetQueueRecord[] {
    assertTargetQueueBounds(bounds);
    return this.transaction(() => {
      const head = this.head(first.key);
      if (!head || JSON.stringify(head) !== JSON.stringify(first) || head.state !== 'queued') throw new TargetQueueError('QUEUE_TARGET_BUSY');
      if (Number(this.db.prepare(`SELECT count(DISTINCT target_key) AS n FROM target_queue WHERE ${open} AND state!='queued'`).get()?.n) >= bounds.activeTargets)
        throw new TargetQueueError('QUEUE_CAPACITY');
      const epoch = this.epoch(first.key) + 1, records: TargetQueueRecord[] = [];
      for (const row of this.db.prepare(`SELECT * FROM target_queue WHERE target_key=? AND ${open} ORDER BY ordinal LIMIT ?`).all(first.key, bounds.batchSize)) {
        const before = decodeTargetQueueRow(row);
        if (before.request.operation !== first.request.operation || before.state !== 'queued' || before.request.identity.scopeId !== first.request.identity.scopeId || before.request.policyRevision !== first.request.policyRevision
          || JSON.stringify(before.request.actor) !== JSON.stringify(first.request.actor) || queueTicketDeadline(before) <= now) break;
        const next = targetQueueRecordSchema.parse({ ...before, revision: before.revision + 1, state: 'revalidating', ownerInstance: owner, epoch, leaseDeadline: now + bounds.leaseMs });
        assertQueueChange(before, next);
        records.push(this.write(before, next, audit));
      }
      if (!records.length) throw new TargetQueueError('QUEUE_EXPIRED');
      return records;
    });
  }
  enqueue(input: TargetQueueRequest, bounds: TargetQueueBounds, audit: TargetQueueAudit): TargetQueueRecord {
    assertTargetQueueBounds(bounds);
    const request = targetQueueRequestSchema.parse(input), scopeId = request.identity.scopeId;
    return this.transaction(() => {
      const existing = this.load(scopeId, request.commandId);
      if (existing) {
        if (encodeCommandProjection('queue-request:1', existing.request) !== encodeCommandProjection('queue-request:1', request)) throw new TargetQueueError('QUEUE_CONFLICT');
        return existing;
      }
      const key = targetQueueKey(request.target);
      // Two terminals, or the service and a person: the ticket that is already open is the delivery. A service re-attempt keeps its own lineage record.
      const same = request.reattempt ? undefined : this.db.prepare(`SELECT * FROM target_queue WHERE scope_id=? AND target_key=? AND ${open} ORDER BY ordinal`).all(scopeId, key).map(decodeTargetQueueRow).find(row => sameQueueDelivery(row.request, request));
      if (same) { if (same.request.replacesCommandId !== request.replacesCommandId) throw new TargetQueueError('QUEUE_CONFLICT'); return same; }
      const all = Number(this.db.prepare(`SELECT count(*) AS n FROM target_queue WHERE ${open}`).get()?.n);
      const count = Number(this.db.prepare(`SELECT count(*) AS n FROM target_queue WHERE target_key=? AND ${open}`).get(key)?.n);
      if (all >= bounds.capacity || count >= bounds.perTarget) throw new TargetQueueError('QUEUE_CAPACITY');
      // Historical records have no proven source binding: conservatively hold matching addresses for explicit reconciliation.
      if (this.db.prepare('SELECT 1 FROM workspace_adoptions WHERE target_ref=? AND settled=0 LIMIT 1').get(request.target.target.id)
        || this.db.prepare(`SELECT 1 FROM effect_intents WHERE target_kind=? AND target_id=? AND ${EFFECT_OPEN_STATE_SQL} LIMIT 1`)
          .get(request.target.target.kind, request.target.target.id)) throw new TargetQueueError('QUEUE_RECOVERY_REQUIRED');
      const ordinal = Number(this.db.prepare('SELECT coalesce(max(ordinal),0)+1 AS n FROM target_queue WHERE target_key=?').get(key)?.n);
      const initial = newQueueRecord(request, ordinal), retry = request.delegation?.requeue;
      const passed = retry && this.load(scopeId, retry.sourceCommandId)?.schedule?.passed;
      const record = !passed ? initial : targetQueueRecordSchema.parse({ ...initial, schemaVersion: 2, schedule: { passed, generation: 1, role: 'normal' } });
      this.db.prepare('INSERT INTO target_queue(scope_id,command_id,target_key,ordinal,revision,state,record) VALUES(?,?,?,?,?,?,?)')
        .run(scopeId, request.commandId, key, ordinal, record.revision, record.state, JSON.stringify(record));
      return this.retain(record, audit);
    });
  }
  change(before: TargetQueueRecord, after: TargetQueueRecord, bounds: TargetQueueBounds, audit: TargetQueueAudit): TargetQueueRecord {
    const previous = targetQueueRecordSchema.parse(before), next = targetQueueRecordSchema.parse(after);
    assertQueueChange(previous, next);
    return this.transaction(() => {
      const head = this.head(previous.key);
      if (previous.state === 'queued' && next.state === 'revalidating' && (!head || head.ordinal !== previous.ordinal)) throw new TargetQueueError('QUEUE_TARGET_BUSY');
      if (previous.state === 'queued' && next.state === 'revalidating' && Number(this.db.prepare(`SELECT count(DISTINCT target_key) AS n FROM target_queue WHERE ${open} AND state!='queued'`).get()?.n) >= bounds.activeTargets) throw new TargetQueueError('QUEUE_CAPACITY');
      if ((next.state === 'publishing' || next.state === 'adopting') && head?.ordinal !== previous.ordinal) throw new TargetQueueError('QUEUE_TARGET_BUSY');
      return this.write(previous, next, audit);
    });
  }
}
