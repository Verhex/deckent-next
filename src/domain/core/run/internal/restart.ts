import { sameAttemptIdentity, type WorkerApprovalExpiry } from '#domain/core/attempt/index.js';
import { checkedRun, RunError, type RunSnapshot, type WorkerApprovalWait } from './contract.js';
import { reconcileRunLifecycle } from './lifecycle.js';

export function nextWorkerApproval(run: RunSnapshot) {
  return run.workerApprovalWaits?.filter(w => w.status === 'awaiting-decision')
    .sort((a, b) => a.deadline - b.deadline || (a.source.taskId < b.source.taskId ? -1 : 1))[0];
}

export function parkWorkerApproval(input: unknown, revision: number, proof: WorkerApprovalExpiry, proofDigest: string, now: number, timeoutMs: number) {
  const run = checkedRun(input, revision), source = proof.identity;
  const binding = run.bindings.find(b => sameAttemptIdentity(b.identity, source));
  const task = run.progress.find(t => t.taskId === source.taskId);
  // Late proof may replace only the same observer timeout, without renewing the person's decision window.
  const late = task?.phase === 'awaiting-decision' && task.decision?.exitEvidenceDeadline !== undefined
    && task.decision.since <= now && now < task.decision.deadline && (run.state.kind !== 'parked' || now < run.state.deadline);
  if (run.cancelRequested || run.state.kind === 'terminal' || binding?.observedKind !== 'exited' || !task || (task.phase !== 'evaluating' && !late) || task.unresolvedEffects
    || proof.enteredEffect !== false || proof.observedAt > now) throw new RunError('RUN_DECISION_NOT_READY');
  const wait: WorkerApprovalWait = { schemaVersion: 1, source, proofDigest, approvalId: proof.approvalId, operationKey: proof.operationKey,
    since: now, deadline: task.decision?.deadline ?? now + timeoutMs, status: 'awaiting-decision' };
  return reconcileRunLifecycle({ ...run, revision: revision + 1, workerApprovalWaits: [...run.workerApprovalWaits ?? [], wait],
    previousBindings: [...run.previousBindings ?? [], { ...binding, restartRequired: proofDigest }], bindings: run.bindings.filter(b => b !== binding),
    progress: run.progress.map(t => t === task ? { ...t, decision: undefined, phase: 'pending' } : t) }, now, timeoutMs);
}

export function updateWorkerApproval(run: RunSnapshot, wait: WorkerApprovalWait, replacement: WorkerApprovalWait | null, now: number, timeoutMs: number) {
  if (!run.workerApprovalWaits?.includes(wait) || run.cancelRequested || now < wait.since || now >= wait.deadline) throw new RunError('RUN_DECISION_EXPIRED');
  const waits = run.workerApprovalWaits.flatMap(w => w !== wait ? [w] : replacement ? [replacement] : []);
  return reconcileRunLifecycle({ ...run, revision: run.revision + 1, workerApprovalWaits: waits.length ? waits : undefined,
    progress: run.progress.map(t => !replacement && t.taskId === wait.source.taskId ? { ...t, phase: 'failed', notAcceptedReason: 'worker-restart-denied' } : t) }, now, timeoutMs);
}
