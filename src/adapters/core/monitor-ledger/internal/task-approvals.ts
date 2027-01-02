import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { ApprovalError, type ApprovalRecord, approvalSubject } from '#domain/index.js';
import type { MonitorLedgerApproval } from '#engine/index.js';

type Verify = (input: unknown) => ApprovalRecord | null;
type Failures = { approvals: number };

/** Keep the seal, indexed identity and pending-state checks identical across read surfaces. */
function pendingRecord(item: Record<string, SQLOutputValue>, scopeId: string, verify: Verify, unreadable: Failures, taskRun?: string) {
  try {
    const record = verify(JSON.parse(String(item.snapshot)));
    if (!record) throw new ApprovalError('APPROVAL_INTEGRITY');
    const { request, status, revision } = record, subject = approvalSubject(request);
    const matches = taskRun === undefined ? subject.kind === 'run-create' && item.run_id === null && item.task_id === null
      : subject.kind === 'task' && subject.runId === taskRun && subject.taskId === item.task_id;
    if (!matches || revision !== item.revision || request.actionDigest !== item.action_digest || request.scopeId !== scopeId || request.approvalId !== item.approval_id)
      throw new ApprovalError('APPROVAL_INTEGRITY');
    if (status === 'pending') return { subject, request };
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof ApprovalError && error.code === 'APPROVAL_INTEGRITY')) throw error;
    unreadable.approvals++;
  }
}

export function taskApprovalReader(db: DatabaseSync, scopeId: string, verify: false | Verify, unreadable: Failures) {
  const pending = verify && db.prepare(`SELECT approval_id,task_id,revision,action_digest,snapshot FROM approvals WHERE scope_id=? AND run_id=? AND current=1 AND subject_kind='task'`);
  return function readApprovals(runId: string) {
    const approvals: MonitorLedgerApproval[] = [];
    if (verify && pending) for (const item of pending.iterate(scopeId, runId)) {
      const row = pendingRecord(item, scopeId, verify, unreadable, runId);
      if (row?.subject.kind !== 'task') continue;
      const { request, subject } = row;
      approvals.push({ scopeId, runId, taskId: subject.taskId, subjectKind: subject.kind, approvalId: request.approvalId, createdAtMs: request.createdAt, expiresAtMs: request.expiresAt, summary: '' });
    }
    return approvals;
  };
}

/** A plan precedes its Run. Only the sealed subject names it, never the free-text summary. */
export function* pendingPlans(db: DatabaseSync, scopeId: string, verify: Verify, unreadable: Failures, now: number) {
  const pending = db.prepare(`SELECT approval_id,run_id,task_id,revision,action_digest,snapshot FROM approvals INDEXED BY approvals_pending
    WHERE subject_kind='run-create' AND scope_id=? AND current=1 AND (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.status') END)='pending' ORDER BY approval_id`);
  for (const item of pending.iterate(scopeId)) {
    const row = pendingRecord(item, scopeId, verify, unreadable);
    yield row?.subject.kind === 'run-create' && row.request.expiresAt > now ? row.subject.runId : null;
  }
}
