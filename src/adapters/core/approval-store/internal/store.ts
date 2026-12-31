import type { DatabaseSync } from 'node:sqlite';
import { approvalRecordSchema, approvalRenewalRefusal, approvalSubject, standingApprovalPrefix, standingDecision, ApprovalError, type ApprovalRecord } from '#domain/index.js';
import type { ApprovalStore, ApprovalReceipt, ApprovalSubjectKind, ApprovalSettlement, StandingStart } from '#engine/index.js';
import { CURRENT_LEDGER_VERSION, ledgerTransaction, openSqliteLedger, openSqliteLedgerReadOnly, requireLedgerVersion, sidecarFreeLedgerPath, sqliteFailure, type SqliteLedgerOptions } from '#adapters/core/sqlite-ledger/index.js';

/** Uses the shared ledger; callers may supply the current reservation transaction's connection. */
export class SqliteApprovalStore implements ApprovalStore {
  constructor(private readonly db: DatabaseSync, private readonly committed?: (record: ApprovalRecord, kind: 'create' | 'supersede' | 'transition' | 'standing') => void) {}
  private restart?: (db: DatabaseSync, record: ApprovalRecord) => void;
  onWorkerRestart(action: (db: DatabaseSync, record: ApprovalRecord) => void) { this.restart = action; }
  private decided?: (db: DatabaseSync, record: ApprovalRecord) => void;
  /** Runs inside the transaction that stores a decision and its receipt: what it throws keeps the request pending. */
  onDecision(action: (db: DatabaseSync, record: ApprovalRecord) => void) { this.decided = action; }
  private decode(input: unknown): ApprovalRecord {
    try { return approvalRecordSchema.parse(JSON.parse(String(input))); } catch { throw new ApprovalError('APPROVAL_INTEGRITY'); }
  }
  private transaction<T>(fn: () => T): T {
    return ledgerTransaction(this.db, fn, { join: true, failure: error => error });
  }
  private event(record: ApprovalRecord) {
    this.db.prepare('INSERT INTO approval_outbox(scope_id,approval_id,revision,snapshot) VALUES(?,?,?,?)')
      .run(record.request.scopeId, record.request.approvalId, record.revision, JSON.stringify(record));
  }
  load(scopeId: string, approvalId: string) {
    const row = this.db.prepare('SELECT snapshot,revision FROM approvals WHERE scope_id=? AND approval_id=?').get(scopeId, approvalId);
    if (!row) return null; const record = this.decode(row.snapshot);
    if (record.request.scopeId !== scopeId || record.request.approvalId !== approvalId || record.revision !== row.revision) throw new ApprovalError('APPROVAL_INTEGRITY');
    return record;
  }
  find(scopeId: string, runId: string, taskId: string, actionDigest: string) {
    const row = this.db.prepare("SELECT approval_id FROM approvals WHERE scope_id=? AND subject_kind='task' AND run_id=? AND task_id=? AND action_digest=? AND current=1")
      .get(scopeId, runId, taskId, actionDigest);
    if (!row) return null;
    const record = this.load(scopeId, String(row.approval_id)), subject = record && approvalSubject(record.request);
    if (!record || subject?.kind !== 'task' || subject.runId !== runId || subject.taskId !== taskId || record.request.actionDigest !== actionDigest) {
      throw new ApprovalError('APPROVAL_INTEGRITY');
    }
    return record;
  }
  /** The current record of a digest-keyed subject (tool call or operation): one current row per (scope, kind, digest) by the v38/v40/v48 indexes. */
  private findByDigest(kind: 'agent-tool-call' | 'operation' | 'config-change' | 'run-create' | 'worker-restart', scopeId: string, actionDigest: string) {
    const row = this.db.prepare('SELECT approval_id FROM approvals WHERE scope_id=? AND subject_kind=? AND action_digest=? AND current=1')
      .get(scopeId, kind, actionDigest);
    if (!row) return null;
    const record = this.load(scopeId, String(row.approval_id));
    if (!record || approvalSubject(record.request).kind !== kind || record.request.actionDigest !== actionDigest) throw new ApprovalError('APPROVAL_INTEGRITY');
    return record;
  }
  findToolCall(scopeId: string, actionDigest: string) { return this.findByDigest('agent-tool-call', scopeId, actionDigest); }
  findOperation(scopeId: string, actionDigest: string) { return this.findByDigest('operation', scopeId, actionDigest); }
  findConfigChange(scopeId: string, actionDigest: string) { return this.findByDigest('config-change', scopeId, actionDigest); }
  workMembers(scopeId: string, digest: string): readonly string[] {
    const row = this.db.prepare('SELECT members FROM work_sets WHERE scope_id=? AND digest=?').get(scopeId, digest);
    if (!row) throw new ApprovalError('APPROVAL_INTEGRITY');
    return JSON.parse(String(row.members));
  }
  private saveMembers(record: ApprovalRecord, members?: readonly string[]) {
    const r = record.request;
    if (r.schemaVersion !== 3 || !r.previousWork) return;
    if (!members) throw new ApprovalError('APPROVAL_INVALID');
    this.db.prepare('INSERT INTO work_sets VALUES(?,?,?) ON CONFLICT DO NOTHING').run(r.scopeId, r.previousWork.digest, JSON.stringify(members));
  }
  shownWork(scope: string, command: string, member: string) {
    const row = this.db.prepare('SELECT approval_id FROM work_shown WHERE scope_id=? AND member=? AND command_id<>? LIMIT 1')
      .get(scope, member, command);
    return row ? this.load(scope, String(row.approval_id)) : null;
  }
  findRunCreate(scopeId: string, commandId: string) {
    const row = this.db.prepare("SELECT approval_id FROM approvals WHERE scope_id=? AND subject_kind='run-create' AND json_extract(snapshot,'$.request.subject.commandId')=? AND current=1").get(scopeId, commandId);
    const record = row ? this.load(scopeId, String(row.approval_id)) : null, subject = record && approvalSubject(record.request);
    if (record && (subject?.kind !== 'run-create' || subject.commandId !== commandId)) throw new ApprovalError('APPROVAL_INTEGRITY');
    return record;
  }
  /** Proposals are recorded before requesting a card (v53); old cards carry no risk marker. */
  hasRunProposal(scopeId: string, commandId: string, runId: string): boolean {
    return this.db.prepare('SELECT 1 FROM run_proposals WHERE scope_id=? AND command_id=? AND run_id=?').get(scopeId, commandId, runId) !== undefined;
  }
  private columns(record: ApprovalRecord) {
    const subject = approvalSubject(record.request);
    return subject.kind === 'task' ? ['task', subject.runId, subject.taskId] as const : [subject.kind, null, null] as const;
  }
  list(scopeId: string, afterId: string | null, limit: number, excludeSubjects: readonly ApprovalSubjectKind[] = []) {
    if (!Number.isSafeInteger(limit) || limit < 1 || excludeSubjects.length > 8) throw new ApprovalError('APPROVAL_INVALID');
    // Excluded subject kinds are part of the page selection (Astra 2128): LIMIT counts visible records only.
    const excluded = excludeSubjects.length ? ` AND subject_kind NOT IN (${excludeSubjects.map(() => '?').join(',')})` : '';
    return this.db.prepare(`SELECT approval_id FROM approvals WHERE scope_id=? AND (? IS NULL OR approval_id>?)${excluded} ORDER BY approval_id LIMIT ?`)
      .all(scopeId, afterId, afterId, ...excludeSubjects, limit).map(row => this.load(scopeId, String(row.approval_id))!);
  }
  pendingToolCalls(after: { readonly scopeId: string; readonly approvalId: string } | null, limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new ApprovalError('APPROVAL_INVALID');
    // Status lives in the sealed snapshot; the caller verifies each record before acting on it.
    return this.db.prepare(`SELECT scope_id,approval_id FROM approvals WHERE subject_kind='agent-tool-call' AND current=1
      AND (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.status') END)='pending' AND (? IS NULL OR (scope_id,approval_id)>(?,?)) ORDER BY scope_id,approval_id LIMIT ?`)
      .all(after?.scopeId ?? null, after?.scopeId ?? null, after?.approvalId ?? null, limit)
      .map(row => Object.freeze({ scopeId: String(row.scope_id), approvalId: String(row.approval_id) }));
  }
  create(input: ApprovalRecord, members?: readonly string[]): ApprovalRecord {
    const record = approvalRecordSchema.parse(input);
    if (record.status !== 'pending') throw new ApprovalError('APPROVAL_INVALID');
    let fresh = false;
    const result = this.transaction(() => {
      const r = record.request, [kind, runId, taskId] = this.columns(record);
      const existing = kind === 'task' ? this.find(r.scopeId, runId!, taskId!, r.actionDigest) : this.findByDigest(kind, r.scopeId, r.actionDigest);
      if (existing) return existing;
      this.db.prepare('INSERT INTO approvals(scope_id,approval_id,subject_kind,run_id,task_id,action_digest,revision,snapshot) VALUES(?,?,?,?,?,?,?,?)')
        .run(r.scopeId, r.approvalId, kind, runId, taskId, r.actionDigest, record.revision, JSON.stringify(record));
      this.saveMembers(record, members); this.event(record); fresh = true; return record;
    });
    if (fresh) this.committed?.(result, 'create');
    return result;
  }
  receipt(scopeId: string, commandId: string): ApprovalReceipt | null {
    const row = this.db.prepare('SELECT operation,fingerprint,snapshot FROM approval_receipts WHERE scope_id=? AND command_id=?').get(scopeId, commandId);
    if (!row) return null; const record = this.decode(row.snapshot);
    const binding = row.operation === 'decide' ? record.decision : row.operation === 'renew' ? record.request.renewal : null;
    if (record.request.scopeId !== scopeId || binding?.commandId !== commandId || binding.commandDigest !== row.fingerprint) throw new ApprovalError('APPROVAL_INTEGRITY');
    return { operation: row.operation as 'decide' | 'renew', scopeId, commandId, fingerprint: String(row.fingerprint), record };
  }
  renew(previous: ApprovalRecord, next: ApprovalRecord, receipt: ApprovalReceipt): ApprovalRecord {
    approvalRecordSchema.parse(next);
    const refused = approvalRenewalRefusal(previous, next); if (refused) throw new ApprovalError(refused);
    return this.transaction(() => {
      const replay = this.receipt(receipt.scopeId, receipt.commandId);
      if (replay) {
        if (replay.operation !== 'renew' || replay.fingerprint !== receipt.fingerprint) throw new ApprovalError('APPROVAL_CONFLICT');
        return replay.record;
      }
      if (JSON.stringify(this.load(previous.request.scopeId, previous.request.approvalId)) !== JSON.stringify(previous)) throw new ApprovalError('APPROVAL_CONFLICT');
      const retired = this.db.prepare('UPDATE approvals SET current=0 WHERE scope_id=? AND approval_id=? AND current=1')
        .run(previous.request.scopeId, previous.request.approvalId);
      if (retired.changes !== 1) throw new ApprovalError('APPROVAL_CONFLICT');
      const r = next.request, [kind, runId, taskId] = this.columns(next);
      this.db.prepare('INSERT INTO approvals(scope_id,approval_id,subject_kind,run_id,task_id,action_digest,revision,snapshot) VALUES(?,?,?,?,?,?,?,?)')
        .run(r.scopeId, r.approvalId, kind, runId, taskId, r.actionDigest, next.revision, JSON.stringify(next));
      this.db.prepare('INSERT INTO approval_receipts(scope_id,command_id,operation,fingerprint,snapshot) VALUES(?,?,?,?,?)')
        .run(receipt.scopeId, receipt.commandId, 'renew', receipt.fingerprint, JSON.stringify(next));
      this.event(next); return next;
    });
  }
  supersedeRunCreate(previous: ApprovalRecord, next: ApprovalRecord, members?: readonly string[]): ApprovalRecord {
    approvalRecordSchema.parse(next);
    if (approvalSubject(previous.request).kind !== 'run-create' || approvalSubject(next.request).kind !== 'run-create' || next.status !== 'pending' || next.request.scopeId !== previous.request.scopeId
      || !(previous.status === 'expired' || (previous.status === 'decided' && previous.decision?.decision === 'allow'))) throw new ApprovalError('APPROVAL_CONFLICT');
    let fresh = false;
    const result = this.transaction(() => {
      if (JSON.stringify(this.load(previous.request.scopeId, previous.request.approvalId)) !== JSON.stringify(previous)) throw new ApprovalError('APPROVAL_CONFLICT');
      if (this.db.prepare('UPDATE approvals SET current=0 WHERE scope_id=? AND approval_id=? AND current=1').run(previous.request.scopeId, previous.request.approvalId).changes !== 1) throw new ApprovalError('APPROVAL_CONFLICT');
      const r = next.request, [kind, runId, taskId] = this.columns(next);
      this.db.prepare('INSERT INTO approvals(scope_id,approval_id,subject_kind,run_id,task_id,action_digest,revision,snapshot) VALUES(?,?,?,?,?,?,?,?)')
        .run(r.scopeId, r.approvalId, kind, runId, taskId, r.actionDigest, next.revision, JSON.stringify(next));
      this.saveMembers(next, members); this.event(next); fresh = true; return next;
    });
    if (fresh) this.committed?.(result, 'supersede');
    return result;
  }
  createStanding(pending: ApprovalRecord, decided: ApprovalRecord): ApprovalRecord {
    approvalRecordSchema.parse(pending); approvalRecordSchema.parse(decided);
    const r = pending.request, subject = approvalSubject(r);
    if (subject.kind !== 'run-create' || pending.status !== 'pending' || !standingDecision(decided.decision) || JSON.stringify(r) !== JSON.stringify(decided.request)) throw new ApprovalError('APPROVAL_INVALID');
    let fresh = false;
    const result = this.transaction(() => {
      const existing = this.findRunCreate(r.scopeId, subject.commandId); if (existing) return existing;
      this.db.prepare('INSERT INTO approvals(scope_id,approval_id,subject_kind,run_id,task_id,action_digest,revision,snapshot) VALUES(?,?,?,?,?,?,?,?)')
        .run(r.scopeId, r.approvalId, subject.kind, null, null, r.actionDigest, pending.revision, JSON.stringify(pending));
      // An update, as every other decision: the ledger marks the job as decided but not started only on that.
      this.db.prepare('UPDATE approvals SET revision=?,snapshot=? WHERE scope_id=? AND approval_id=?').run(decided.revision, JSON.stringify(decided), r.scopeId, r.approvalId);
      this.event(decided); fresh = true; return decided;
    });
    if (fresh) this.committed?.(result, 'standing');
    return result;
  }
  /** Owner 375: the committed Runs a standing permit started, read by the primary key its approvals share. A start whose Run never came is no job. */
  standingStarts(scopeId: string, permitId: string): readonly StandingStart[] {
    const prefix = standingApprovalPrefix(permitId);
    return this.db.prepare(`SELECT r.run_id,i.admitted_at,json_extract(r.snapshot,'$.state.kind') AS state FROM approvals a
      JOIN runs r ON r.scope_id=a.scope_id AND r.run_id=json_extract(a.snapshot,'$.request.subject.runId') AND json_extract(r.snapshot,'$.authority.approval.approvalId')=a.approval_id
      JOIN run_execution_intents i ON i.scope_id=r.scope_id AND i.run_id=r.run_id WHERE a.scope_id=? AND a.approval_id>? AND a.approval_id<? ORDER BY i.admitted_at,r.run_id`)
      .all(scopeId, prefix, `${prefix.slice(0, -1)};`).map(row => Object.freeze({ runId: String(row.run_id), admittedAt: Number(row.admitted_at), open: row.state !== 'terminal' }));
  }
  transition(previous: ApprovalRecord, next: ApprovalRecord, receipt?: ApprovalReceipt): ApprovalRecord {
    return this.transitionWithSettlement(previous, next, receipt).record;
  }
  transitionWithSettlement(previous: ApprovalRecord, next: ApprovalRecord, receipt?: ApprovalReceipt): ApprovalSettlement {
    approvalRecordSchema.parse(next);
    if (previous.status !== 'pending' || next.status === 'pending' || next.revision !== previous.revision + 1
      || JSON.stringify(previous.request) !== JSON.stringify(next.request)) throw new ApprovalError('APPROVAL_CONFLICT');
    let fresh = false;
    const result = this.transaction(() => {
      if (receipt) {
        const replay = this.receipt(receipt.scopeId, receipt.commandId);
        if (replay) {
          if (replay.operation !== (receipt.operation ?? 'decide') || replay.fingerprint !== receipt.fingerprint) throw new ApprovalError('APPROVAL_CONFLICT');
          return { record: replay.record, commit: 'replay' as const };
        }
      }
      const current = this.load(previous.request.scopeId, previous.request.approvalId);
      if (JSON.stringify(current) !== JSON.stringify(previous)) throw new ApprovalError('APPROVAL_CONFLICT');
      const updated = this.db.prepare('UPDATE approvals SET revision=?,snapshot=? WHERE scope_id=? AND approval_id=? AND revision=?')
        .run(next.revision, JSON.stringify(next), next.request.scopeId, next.request.approvalId, previous.revision);
      if (updated.changes !== 1) throw new ApprovalError('APPROVAL_CONFLICT');
      if (receipt) this.db.prepare('INSERT INTO approval_receipts(scope_id,command_id,operation,fingerprint,snapshot) VALUES(?,?,?,?,?)')
        .run(receipt.scopeId, receipt.commandId, receipt.operation ?? 'decide', receipt.fingerprint, JSON.stringify(next));
      if (next.request.schemaVersion === 4 && next.status === 'decided') {
        if (!receipt || !this.restart) throw new ApprovalError('APPROVAL_CONFLICT');
        this.restart(this.db, next);
      }
      if (next.status === 'decided') this.decided?.(this.db, next);
      this.event(next); fresh = true; return { record: next, commit: 'fresh' as const };
    });
    if (fresh) this.committed?.(result.record, 'transition');
    return result;
  }
}
export function openSqliteApprovalStore(path: string, options: SqliteLedgerOptions, migration: 'allow' | 'forbid' = 'forbid', committed?: ConstructorParameters<typeof SqliteApprovalStore>[1]) {
  const db = openSqliteLedger(path, options, migration);
  return { store: new SqliteApprovalStore(db, committed), close: () => db.close() };
}
/** A decision pre-check's view of the approvals: read-only, so no migration, journal mode, write lock or SQLite sidecar file; a ledger of another
 * version refuses as the write open does (`ATTEMPT_STORE_VERSION`) and a locked one maps as every ledger open does (`ATTEMPT_STORE_BUSY`). */
export function openReadOnlyApprovalStore(path: string, options: SqliteLedgerOptions) {
  const db = openSqliteLedgerReadOnly(sidecarFreeLedgerPath(path), options);
  try { requireLedgerVersion(db, CURRENT_LEDGER_VERSION); } catch (error) { db.close(); throw sqliteFailure(error); }
  return { store: new SqliteApprovalStore(db), close: () => db.close() };
}
