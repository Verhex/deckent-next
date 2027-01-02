import { reviewStep } from './review.js';
import { nextWorkerApproval } from './restart.js';
import { resetRunQuota, askRunQuota } from './quota.js';
import { counterSchema } from '#domain/core/primitives/index.js';
import { inspectTaskReadiness, blockingDependencyIds, type TaskProgress } from '#domain/core/task-graph/index.js';
import { checkedRun, hasLiveWork, parseRun, runSnapshotSchema, RunError, RUN_PARKS, type RunHoldSource, type RunSnapshot } from './contract.js';
import { heldRunState, readRunHold, runHoldOverlay } from './hold.js';
export type RunLifecycleTiming = Readonly<{ now: number; timeoutMs: number }>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type TaskDecisionReason = 'evaluation-unknown' | 'evaluation-not-ready' | 'worker-check-unknown';
/** A waiting task that ends without a person's accept (reject, expiry, operator close) fails; an unconfirmed worker check keeps its typed cause (266). */
const declined = (task: TaskProgress): TaskProgress => ({ ...task, decision: undefined, phase: 'failed',
  ...(task.decision?.exitEvidenceDeadline === undefined ? {} : { unreconciledExitDeadline: task.decision.exitEvidenceDeadline }),
  ...(task.decision?.reason === 'worker-check-unknown' ? { notAcceptedReason: 'worker-check-unknown' as const } : {}) });
/** Owner 266: what the ledger read for a person's accept of an unconfirmed worker check. Every field comes from the trusted write and the
 * ledger's own evaluation record, never from the caller: the attempt the person saw, who decided, and the host evidence of that attempt. */
export type TaskDecisionGate = Readonly<{ attemptId?: string | undefined; deciderClass?: string | undefined; aiActor: boolean; retainedPatch: boolean; modelVerified: boolean }>;
/** An accepted task whose record holds an uncertainty (model evidence unverified, or a person's accept of an unconfirmed worker check): every
 * surface reads it as accepted-unverified, never as a plain accept (254). */
export const acceptedUnverified = (task: Readonly<{ acceptedEvidence?: string | undefined; acceptedCause?: string | undefined }>) =>
  task.acceptedEvidence === 'model-unverified' || task.acceptedCause !== undefined;
/** The part of the gate the ledger reads from its own records for the bound attempt (never from the caller). */
export type TaskDecisionHostEvidence = Pick<TaskDecisionGate, 'retainedPatch' | 'modelVerified'>;
/** Owner 266: the accept of a task whose worker could not confirm its check (one reader for the broker, the ledger floor and the audit). */
export const acceptsUncheckedWork = (run: RunSnapshot, command: Readonly<{ action: string; taskId?: string | undefined }>) =>
  command.action === 'accept' && run.progress.find(task => task.taskId === command.taskId)?.decision?.reason === 'worker-check-unknown';
function deadlineAt(now: number, timeoutMs: number) {
  counterSchema.parse(now); counterSchema.positive().parse(timeoutMs);
  return counterSchema.parse(now + timeoutMs);
}
/** One pure owner of dependency closure and park/terminal classification. Never settles uncertain effects. */
export function reconcileRunLifecycle(input: unknown, now: number, timeoutMs: number): RunSnapshot {
  const run = parseRun(input); deadlineAt(now, timeoutMs);
  if (run.state.kind === 'terminal') return run;
  const progress = new Map(run.progress.map(task => [task.taskId, task]));
  let changed: boolean;
  do {
    changed = false;
    for (const task of run.graph.tasks) {
      const state = progress.get(task.id)!;
      if (state.phase !== 'pending') continue;
      const unavailable = blockingDependencyIds(task).map(id => progress.get(id)!).find(parent => ['failed', 'cancelled', 'skipped'].includes(parent.phase));
      if (!unavailable) continue;
      const skippedReason = unavailable.phase === 'skipped' ? unavailable.skippedReason! : unavailable.phase === 'cancelled' ? 'dependency-cancelled' : 'dependency-failed';
      progress.set(task.id, { ...state, phase: 'skipped', skippedReason }); changed = true;
    }
  } while (changed);
  // The release mark belongs to a waiting evaluation. Dropping it after that keeps finished Runs readable by the previous version.
  const tasks = run.progress.map(({ taskId }) => { const task = progress.get(taskId)!; return task.deferredExit && task.phase !== 'evaluating' ? { ...task, deferredExit: undefined } : task; });
  const readiness = inspectTaskReadiness(run.graph, { graphRevision: run.graph.revision, now, progress: tasks });
  const worker = nextWorkerApproval(run);
  let state: RunSnapshot['state'];
  if (tasks.every(task => task.phase === 'accepted')) state = { kind: 'terminal', outcome: 'completed', reason: 'completed' };
  else if (!run.cancelRequested && run.state.kind === 'parked' && RUN_PARKS.kept.has(run.state.reason)) state = run.state;
  else if (!run.cancelRequested && run.bindings.some(row => row.observedKind === 'quota-exhausted' && tasks.some(task => task.taskId === row.identity.taskId && task.phase === 'pending'))) {
    const waits = (run.quotaWaits ?? []).filter(wait => run.bindings.some(row => row.identity.attemptId === wait.identity.attemptId));
    state = { kind: 'parked', reason: 'quota-exhausted', since: Math.min(...waits.map(wait => wait.since)), deadline: Math.max(...waits.map(wait => wait.deadline)) };
  }
  else if (!run.cancelRequested && tasks.some(task => task.decision?.reason === 'needs-input')) {
    const decision = tasks.find(task => task.decision?.reason === 'needs-input')!.decision!;
    state = { kind: 'parked', reason: 'needs-input', since: decision.since, deadline: decision.deadline };
  }
  else if (!run.cancelRequested && worker) state = { kind: 'parked', reason: 'worker-approval-expired', since: worker.since, deadline: worker.deadline };
  else if (tasks.some(hasLiveWork) || readiness.some(task => ['ready', 'delayed'].includes(task.disposition))) state = { kind: 'running' };
  else if (run.cancelRequested && !tasks.some(task => task.phase === 'awaiting-decision')) state = { kind: 'terminal', outcome: tasks.some(task => task.phase === 'accepted') ? 'incomplete' : 'cancelled', reason: 'cancelled' };
  else {
    const waiting = tasks.find(task => task.phase === 'awaiting-decision');
    const reason = waiting ? waiting.decision!.reason === 'evaluation-not-ready' ? 'evaluation-not-ready' : 'awaiting-decision'
      : tasks.some(task => task.phase === 'failed' || task.skippedReason === 'dependency-failed') ? 'dependency-failed' : 'dependency-cancelled';
    state = run.state.kind === 'parked' ? { ...run.state, reason } : { kind: 'parked', reason, since: now, deadline: deadlineAt(now, timeoutMs) };
  }
  if (run.state.kind === 'parked' && run.state.operatorHold && state.kind !== 'terminal') {
    state = state.kind === 'parked' ? { ...state, operatorHold: run.state.operatorHold } : heldRunState(readRunHold(run.state)!, run.state.since, run.state.deadline);
  }
  return runSnapshotSchema.parse({ ...run, progress: tasks, state });
}
function incrementIfChanged(run: RunSnapshot, next: RunSnapshot) {
  return JSON.stringify(run) === JSON.stringify(next) ? run : runSnapshotSchema.parse({ ...next, revision: run.revision + 1 });
}
export function advanceRunLifecycle(input: unknown, expectedRevision: number, now: number, timeoutMs: number): RunSnapshot {
  const run = checkedRun(input, expectedRevision); deadlineAt(now, timeoutMs);
  if (run.state.kind === 'terminal') return run;
  const reset = resetRunQuota(run, now);
  if (reset) return reset;
  // S9: an expired quota wait asks a person; it never ends the Run. Every other park keeps its own deadline rule.
  const ask = askRunQuota(run, now);
  if (ask) return ask;
  if (run.workerApprovalWaits) {
    const due = new Set(run.workerApprovalWaits.filter(w => w.deadline <= now).map(w => w.source.taskId));
    const waits = run.workerApprovalWaits.filter(w => !due.has(w.source.taskId)).map(w =>
      w.renewal && (w.renewal.expiresAt <= now || (!w.restartGrant && w.renewal.revision !== run.revision))
        ? { ...w, status: 'awaiting-decision', invalidatedCard: w.restartGrant ? undefined : w.renewal.approvalId, renewal: undefined, restartGrant: undefined, invalidated: w.renewal.expiresAt <= now ? 'expired' : 'changed' } : w);
    const progress = run.progress.map(t => due.has(t.taskId) ? { ...t, phase: 'failed' } : t.decision && t.decision.deadline <= now ? declined(t) : t);
    const state = run.state.kind === 'parked' && run.state.reason === 'worker-approval-expired' && due.size ? { kind: 'running' } : run.state;
    let next = reconcileRunLifecycle({ ...run, state, workerApprovalWaits: waits.length ? waits : undefined, progress }, now, timeoutMs);
    if (due.size && !waits.length && !next.progress.some(t => t.decision || hasLiveWork(t)) && next.state.kind === 'parked' && next.state.reason === 'dependency-failed')
      next = runSnapshotSchema.parse({ ...next, state: { kind: 'terminal', outcome: next.progress.some(t => t.phase === 'accepted') ? 'incomplete' : 'failed', reason: 'park-timeout' } });
    return incrementIfChanged(run, next);
  }
  const expired = run.progress.some(task => task.decision && task.decision.deadline <= now);
  const progress = run.progress.map(task => {
    if (run.state.kind === 'parked' && RUN_PARKS.deadline.has(run.state.reason) && run.state.deadline <= now && task.phase === 'pending' && !task.unresolvedEffects) return { ...task, phase: 'cancelled' as const };
    if (!task.decision || (task.decision.deadline > now && !(run.state.kind === 'parked' && run.state.deadline <= now))) return task;
    return declined(task);
  });
  const dueHold = run.state.kind === 'parked' && RUN_PARKS.due.has(run.state.reason) && run.state.deadline <= now;
  const live = progress.some(hasLiveWork);
  let next = reconcileRunLifecycle({ ...run, progress, ...(dueHold && !live ? { state: { kind: 'running' } } : {}) }, now, timeoutMs);
  if ((run.state.kind === 'parked' && run.state.deadline <= now) || (expired && next.state.kind === 'parked')) {
    // A Run with live work or uncertain effects remains under execution/reconciliation custody.
    if (next.state.kind === 'parked' && !live) next = runSnapshotSchema.parse({ ...next, state: { kind: 'terminal', outcome: next.progress.some(task => task.phase === 'accepted') ? 'incomplete' : 'failed', reason: 'park-timeout' } });
  }
  return incrementIfChanged(run, next);
}
export const expireParkedRun = advanceRunLifecycle;
export function closeParkedRun(input: unknown, expectedRevision: number, now: number, timeoutMs: number): RunSnapshot {
  const run = checkedRun(input, expectedRevision); counterSchema.parse(now);
  if (run.state.kind !== 'parked') throw new RunError('RUN_NOT_PARKED');
  if (run.progress.some(hasLiveWork)) throw new RunError('RUN_DECISION_NOT_READY');
  const progress = run.progress.map(task => {
    if (task.phase === 'pending') return { ...task, phase: 'cancelled' as const };
    if (task.phase !== 'awaiting-decision') return task;
    return declined(task);
  });
  const next = reconcileRunLifecycle({ ...run, workerApprovalWaits: undefined, progress }, now, timeoutMs);
  return runSnapshotSchema.parse({ ...next, revision: run.revision + 1, state: { kind: 'terminal', outcome: next.progress.some(task => task.phase === 'accepted') ? 'incomplete' : 'failed', reason: 'operator-close' } });
}
export function resumeParkedRun(input: unknown, expectedRevision: number, now: number, timeoutMs: number): RunSnapshot {
  const run = checkedRun(input, expectedRevision);
  if (run.state.kind !== 'parked') throw new RunError('RUN_NOT_PARKED');
  if (run.state.operatorHold && run.state.deadline > now) {
    const state = { ...run.state }; delete state.operatorHold;
    return runSnapshotSchema.parse({ ...run, revision: run.revision + 1, state });
  }
  // Older releases could archive the last quota binding without clearing its question. Only an explicit resume
  // can reconcile that history, never a timer or a resume with a still-bound quota decision.
  const releasedAsk = run.state.reason === 'quota-ask' && !run.cancelRequested && !run.bindings.some(b => b.observedKind === 'quota-exhausted')
    && run.quotaWaits?.some(wait => wait.releasedAtMs !== undefined && run.previousBindings?.some(b => b.identity.attemptId === wait.identity.attemptId));
  if ((RUN_PARKS.resume.has(run.state.reason) || releasedAsk) && run.state.deadline > now) {
    return reconcileRunLifecycle({ ...run, revision: run.revision + 1, state: { kind: 'running' } }, now, timeoutMs);
  }
  // PRE-7: the operator fixed the environment. The refused attempts move aside, so the next turn reserves a NEW generation whose preflight runs again.
  if (run.state.reason === 'environment-not-ready' && run.state.deadline > now) {
    // REVISE 2693: a probe not proven gone still holds its slot; resume waits for its settlement.
    if (run.progress.some(task => task.phase === 'pending' && task.unresolvedEffects)) throw new RunError('RUN_DECISION_NOT_READY');
    const refused = run.bindings.filter(row => row.observedKind === 'launch-refused' && run.progress.some(task => task.taskId === row.identity.taskId && task.phase === 'pending'));
    return reconcileRunLifecycle({ ...run, revision: run.revision + 1, state: { kind: 'running' }, bindings: run.bindings.filter(row => !refused.includes(row)),
      previousBindings: [...run.previousBindings ?? [], ...refused] }, now, timeoutMs);
  }
  // Dependency/decision barriers survive resume; neither reset deadlines nor revive never-run work.
  return advanceRunLifecycle(run, expectedRevision, now, timeoutMs);
}
export function parkTaskAwaitingDecision(input: unknown, expectedRevision: number, taskId: string, reason: TaskDecisionReason, now: number, timeoutMs: number, evaluationId?: string, evidenceDigests?: readonly string[], exitEvidenceDeadline?: number): RunSnapshot {
  const run = checkedRun(input, expectedRevision); const task = run.progress.find(value => value.taskId === taskId);
  if (!task || task.phase !== 'evaluating' || task.unresolvedEffects || run.cancelRequested || run.state.kind === 'terminal') throw new RunError('RUN_DECISION_NOT_READY');
  const decision = { reason, ...(exitEvidenceDeadline === undefined ? {} : { exitEvidenceDeadline }), since: now, deadline: deadlineAt(now, timeoutMs), ...(evaluationId === undefined ? {} : { evaluationId }), ...(evidenceDigests ? { evidenceDigests } : {}) };
  return reconcileRunLifecycle({ ...run, revision: run.revision + 1, progress: run.progress.map(value => value === task ? { ...value, phase: 'awaiting-decision', decision } : value) }, now, timeoutMs);
}
/** Application must authorize a HUMAN principal and persist its immutable decision audit in the same transaction. Owner 266: the accept of an
 * unconfirmed worker check is a witnessed person's only (never an AI, a policy cell or a card), bound to the attempt whose retained patch was shown. */
export function resolveTaskDecision(input: unknown, expectedRevision: number, taskId: string, decision: 'accept' | 'reject', now: number, timeoutMs: number, gate?: TaskDecisionGate): RunSnapshot {
  const run = checkedRun(input, expectedRevision); const task = run.progress.find(value => value.taskId === taskId); deadlineAt(now, timeoutMs);
  if (!task || task.phase !== 'awaiting-decision' || !task.decision || task.unresolvedEffects || run.cancelRequested || run.state.kind === 'terminal') throw new RunError('RUN_DECISION_NOT_READY');
  if (task.decision.deadline <= now || (run.state.kind === 'parked' && run.state.deadline <= now)) throw new RunError('RUN_DECISION_EXPIRED');
  if (decision !== 'accept' && decision !== 'reject') throw new RunError('RUN_DECISION_NOT_READY');
  if (decision === 'accept' && (reviewStep(run.graph, taskId) || ['evaluation-not-ready', 'needs-input'].includes(task.decision.reason))) throw new RunError('RUN_DECISION_NOT_READY');
  const checkUnknown = decision === 'accept' && task.decision.reason === 'worker-check-unknown';
  if (checkUnknown && (!gate || gate.aiActor || gate.deciderClass !== 'human-tty')) throw new RunError('TASK_ACCEPT_PERSON_REQUIRED');
  const attemptId = run.bindings.find(value => value.identity.taskId === taskId)?.identity.attemptId;
  if ((checkUnknown || gate?.attemptId !== undefined) && gate?.attemptId !== attemptId) throw new RunError('RUN_DECISION_ATTEMPT_STALE');
  // Q8: no retained patch of that attempt, no host evidence to show, so no accept; reject and close stay open.
  if (checkUnknown && !gate!.retainedPatch) throw new RunError('RUN_DECISION_NOT_READY');
  const resolved: TaskProgress = decision !== 'accept' ? declined(task) : checkUnknown
    ? { ...task, decision: undefined, phase: 'accepted', acceptedEvidence: gate!.modelVerified ? 'verified' : 'model-unverified', acceptedCause: 'worker-check-unknown' }
    : { ...task, decision: undefined, phase: 'accepted', acceptedEvidence: 'model-unverified' };
  return reconcileRunLifecycle({ ...run, revision: run.revision + 1, progress: run.progress.map(value => value === task ? resolved : value) }, now, timeoutMs);
}

/** Stop new reservations without claiming that existing execution/effects stopped. S5b: one hold per Run; only a safety source (Nervous,
 * Auditor) may replace an operator hold, keeping its timing, so the public control can never replace or downgrade a safety hold. */
export function holdRun(input: unknown, expectedRevision: number, note: string, now: number, timeoutMs: number, source: RunHoldSource = 'operator'): RunSnapshot {
  const run = checkedRun(input, expectedRevision);
  if (run.cancelRequested || run.state.kind === 'terminal') throw new RunError('RUN_TERMINAL');
  const prior = readRunHold(run.state), hold = { note, source };
  if (prior && (prior.source !== 'operator' || source === 'operator')) throw new RunError('RUN_PARKED');
  const state = run.state.kind !== 'parked' ? heldRunState(hold, now, deadlineAt(now, timeoutMs))
    : run.state.reason === 'operator-hold' ? heldRunState(hold, run.state.since, run.state.deadline) : { ...run.state, ...runHoldOverlay(hold) };
  return runSnapshotSchema.parse({ ...run, revision: run.revision + 1, state });
}

/** An answer creates eligibility for a NEW attempt. The old attempt and its receipts remain immutable. */
export function answerTaskInput(input: unknown, expectedRevision: number, taskId: string, answer: string, now: number, timeoutMs: number): RunSnapshot {
  const run = checkedRun(input, expectedRevision), task = run.progress.find(value => value.taskId === taskId);
  const binding = run.bindings.find(value => value.identity.taskId === taskId);
  if (!task || task.phase !== 'awaiting-decision' || task.decision?.reason !== 'needs-input' || !binding
    || binding.observedKind !== 'exited' || task.unresolvedEffects || run.cancelRequested || run.state.kind === 'terminal') throw new RunError('RUN_DECISION_NOT_READY');
  if (task.decision.deadline <= now || (run.state.kind === 'parked' && run.state.deadline <= now)) throw new RunError('RUN_DECISION_EXPIRED');
  return reconcileRunLifecycle({ ...run, revision: run.revision + 1,
    state: run.state.kind === 'parked' && run.state.reason === 'operator-hold' ? run.state
      : run.state.kind === 'parked' && run.state.operatorHold ? heldRunState(readRunHold(run.state)!, run.state.since, run.state.deadline) : { kind: 'running' },
    previousBindings: [...run.previousBindings ?? [], binding],
    bindings: run.bindings.filter(value => value !== binding), progress: run.progress.map(value => value === task ? { ...value,
      phase: 'pending', decision: undefined, eligibility: { kind: 'immediate' }, inputAnswer: { schemaVersion: 1, source: binding.identity, question: task.decision!.question!, answer } } : value) }, now, timeoutMs);
}

/** A runtime failure stops new progression, never fabricates an exit or settles live custody. */
export function parkRunProgression(input: unknown, expectedRevision: number, failureCode: string, now: number, timeoutMs: number): RunSnapshot {
  const run = checkedRun(input, expectedRevision);
  if (run.cancelRequested || run.state.kind === 'terminal') throw new RunError('RUN_TERMINAL');
  if (run.state.kind === 'parked') throw new RunError('RUN_PARKED');
  return runSnapshotSchema.parse({ ...run, revision: run.revision + 1,
    state: { kind: 'parked', reason: 'progression-failed', failureCode, since: now, deadline: deadlineAt(now, timeoutMs) } });
}
