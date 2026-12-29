import { reconcileRunLifecycle, type RunLifecycleTiming } from './lifecycle.js';
import { z } from 'zod';
import { counterSchema } from '#domain/core/primitives/index.js';
import { attemptIdentitySchema, attemptSnapshotSchema, sameAttemptIdentity } from '#domain/core/attempt/index.js';
import { validateTaskGraph, inspectTaskReadiness, type TaskProgress } from '#domain/core/task-graph/index.js';
import { checkedRun, runIdentitySchema, runSnapshotSchema, RunError, RUN_LIVE_PHASES } from './contract.js';
export function createRun(identityInput: unknown, graphInput: unknown, nowInput: unknown, execution: unknown, branch?: unknown) {
  const identity = runIdentitySchema.parse(identityInput); const graph = validateTaskGraph(graphInput); counterSchema.parse(nowInput);
  return runSnapshotSchema.parse({ schemaVersion: 4, state: { kind: 'running' }, identity, revision: 0, graph, execution, ...(branch === undefined ? {} : { branch }), cancelRequested: false, bindings: [],
    progress: graph.tasks.map(task => ({ taskId: task.id, phase: 'pending', unresolvedEffects: false, eligibility: { kind: 'immediate' } })) });
}
/** Admission transition only. Application/store must atomically reserve capacity and create these
 * attempts with the Run revision. A domain result alone never grants supervisor dispatch.
 */
export function reserveRunTasks(input: unknown, expectedRevision: number, identitiesInput: unknown, nowInput: unknown, verified?: ReadonlySet<string>) {
  const run = checkedRun(input, expectedRevision); if (run.cancelRequested) throw new RunError('RUN_CANCEL_REQUESTED');
  if (run.state.kind === 'parked') throw new RunError('RUN_PARKED');
  if (run.state.kind === 'terminal') throw new RunError('RUN_TERMINAL');
  const identities = z.array(attemptIdentitySchema).min(1).parse(identitiesInput); const now = counterSchema.parse(nowInput);
  const ready = new Set(inspectTaskReadiness(run.graph, { graphRevision: run.graph.revision, progress: run.progress, now }).filter(task => task.disposition === 'ready').map(task => task.taskId));
  const selected = new Set<string>(); const attempts = new Set([...run.bindings, ...(run.previousBindings ?? [])].map(binding => binding.identity.attemptId));
  for (const id of identities) {
    const previous = (run.previousBindings ?? []).filter(row => row.identity.taskId === id.taskId).at(-1);
    if (previous && (id.generation !== previous.identity.generation + 1 || attempts.has(id.attemptId))) throw new RunError('RUN_ATTEMPT_CONFLICT');
    if (previous?.restartRequired) {
      const wait = run.workerApprovalWaits?.find(w => w.source.taskId === id.taskId);
      if (!wait?.restartGrant || !wait.renewal || !verified?.has(wait.renewal.actionDigest) || now < wait.restartGrant.decidedAt
        || now >= wait.restartGrant.validUntil || id.generation !== wait.renewal.generation) throw new RunError('RUN_DECISION_NOT_READY');
    }
    const answer = run.progress.find(task => task.taskId === id.taskId)?.inputAnswer;
    if (answer && !previous && (id.generation !== answer.source.generation + 1 || id.attemptId === answer.source.attemptId)) throw new RunError('RUN_ATTEMPT_CONFLICT');
    if (id.runId !== run.identity.runId || id.scopeId !== run.identity.scopeId || id.layoutRevision !== run.identity.layoutRevision || attempts.has(id.attemptId) || selected.has(id.taskId) || run.bindings.some(binding => binding.identity.taskId === id.taskId)) throw new RunError('RUN_ATTEMPT_CONFLICT');
    if (!ready.has(id.taskId)) throw new RunError('RUN_TASK_NOT_READY');
    selected.add(id.taskId); attempts.add(id.attemptId);
  }
  const remaining = run.workerApprovalWaits?.filter(w => !selected.has(w.source.taskId));
  return runSnapshotSchema.parse({ ...run, revision: run.revision + 1, ...(run.workerApprovalWaits ? { workerApprovalWaits: remaining?.length ? remaining : undefined } : {}),
    progress: run.progress.map(task => selected.has(task.taskId) ? { ...task, deferredExit: undefined, phase: 'active' } : task),
    bindings: [...run.bindings, ...identities.map(identity => {
      const wait = run.workerApprovalWaits?.find(w => w.source.taskId === identity.taskId);
      return { identity, observedRevision: null, observedKind: null, ...(wait ? { restartReceipt: wait } : {}) };
    })] });
}
/** Attempt evidence that fails its task without a process exit: only a typed refusal before any launch (`handoff-refused`,
 * `launch-refused`). A granted launch never closes this way: without exit evidence its effects are unknown and stay held. */
const CLOSING_KINDS: ReadonlySet<string> = new Set(['handoff-refused', 'launch-refused']);
export function closesAttemptWithoutExit(kind: string | null | undefined): boolean { return kind !== null && kind !== undefined && CLOSING_KINDS.has(kind); }
/** Only consumes authoritative attempt evidence; process exit is evaluation input, never acceptance.
 * Unknown effects remain held until a separate reconciler establishes their disposition.
 */
export function observeRunAttempt(input: unknown, expectedRevision: number, attemptInput: unknown) { return projectRunAttempt(input, expectedRevision, attemptInput, false); }
/** `environmentFails`: only the timed closure (`observeRunAttemptClosure`) may fail an environment-refused task, and only on a cancelled Run. */
export function projectRunAttempt(input: unknown, expectedRevision: number, attemptInput: unknown, environmentFails: boolean) {
  const run = checkedRun(input, expectedRevision); const attempt = attemptSnapshotSchema.parse(attemptInput);
  const result = attempt.lastObservation?.result;
  if (result?.kind === 'launch-refused' && result.requirement !== undefined && !environmentFails) throw new RunError('RUN_ATTEMPT_CONFLICT');
  const binding = run.bindings.find(value => value.identity.taskId === attempt.identity.taskId);
  // REVISE 2695: an attempt under probe custody is observed only through its environment answer (observeRunAttemptClosure).
  if (!binding || !sameAttemptIdentity(binding.identity, attempt.identity) || binding.probes) throw new RunError('RUN_ATTEMPT_CONFLICT');
  const observation = attempt.lastObservation;
  if (!observation || (binding.observedRevision !== null && attempt.revision <= binding.observedRevision)) throw new RunError('RUN_OBSERVATION_STALE');
  if ((binding.observedKind === 'exited' || binding.observedKind === 'cancelled' || closesAttemptWithoutExit(binding.observedKind)) && observation.result.kind !== binding.observedKind) throw new RunError('RUN_ATTEMPT_CONFLICT');
  const progress = run.progress.map(task => {
    if (task.taskId !== attempt.identity.taskId) return task;
    if (!RUN_LIVE_PHASES.has(task.phase)) throw new RunError('RUN_ATTEMPT_CONFLICT');
    const closing = closesAttemptWithoutExit(observation.result.kind);
    // Pre-launch refusals follow no observation. Unknown or unresolved effects never close here.
    if (closing && (task.phase !== 'active' || task.unresolvedEffects || binding.observedKind !== null)) throw new RunError('RUN_ATTEMPT_CONFLICT');
    const uncertain = task.unresolvedEffects || observation.result.kind === 'unknown' || observation.result.kind === 'cancelled';
    const phase: TaskProgress['phase'] = closing ? 'failed' : uncertain ? 'reconciling' : observation.result.kind === 'exited' ? 'evaluating' : 'active';
    return { ...task, phase, unresolvedEffects: uncertain };
  });
  return runSnapshotSchema.parse({ ...run, revision: run.revision + 1, progress,
    bindings: run.bindings.map(value => value === binding ? { ...value, observedRevision: attempt.revision, observedKind: observation.result.kind } : value) });
}
/** Cancellation intent. Tasks that were never reserved have no attempt or effect, so they close as cancelled in the same
 * transition; bound attempts are settled separately from their evidence. Re-requesting closes pending tasks left by older revisions.
 */
export function requestRunCancellation(input: unknown, expectedRevision: number, timing: RunLifecycleTiming) {
  const run = checkedRun(input, expectedRevision);
  const bound = new Set(run.bindings.map(binding => binding.identity.taskId));
  const pendingCanClose = (taskId: string) => !bound.has(taskId) || run.bindings.some(binding => binding.identity.taskId === taskId && ['quota-exhausted', 'launch-refused'].includes(binding.observedKind ?? ''));
  // REVISE 2693: a pending task with an unresolved effect (an uncertain probe) keeps its slot until its settlement closes it.
  const unreserved = run.progress.some(task => (task.phase === 'pending' && !task.unresolvedEffects && pendingCanClose(task.taskId)) || task.phase === 'awaiting-decision');
  if (run.cancelRequested && !unreserved) return run;
  return reconcileRunLifecycle({ ...run, revision: run.revision + 1, cancelRequested: true, workerApprovalWaits: undefined,
    progress: run.progress.map(task => {
      if (task.phase !== 'awaiting-decision' && !(task.phase === 'pending' && !task.unresolvedEffects && pendingCanClose(task.taskId))) return task;
      return { ...task, decision: undefined, phase: 'cancelled' };
    }) }, timing.now, timing.timeoutMs);
}
