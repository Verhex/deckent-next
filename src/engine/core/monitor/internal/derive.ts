import { aggregateDelivery, deliverySummary, hasDeliveryReceipt, taskDeliveryOutlook } from './result.js';
import { reviewAllowsDelivery, sameAttemptIdentity } from '#domain/index.js';
import { workerBillingAxis } from '#engine/core/provider-spend/index.js';
import { runObservationSchema, runExecutionSlot, derivePoolWait, hasRunReservationRoom } from '#engine/core/runs/index.js';
import { RUN_OPEN_PHASES, acceptedUnverified, summarizeWorkCosts } from '#domain/index.js';
import { projectAttemptWorkCost, recommendRunWorkCosts } from '#engine/core/resource-observation/index.js';
import { projectTaskHandoffs } from '#engine/core/handoff-observation/index.js';
import { deriveAcceptanceView, inspectTaskReadiness, summarizeTaskGraph, taskDependencyIds, dependencyTaskId, excludeConflicting, isConflictEdge, type TaskReadiness, type WorkerModelView } from '#domain/index.js';
import { deriveWorkerStopReason, resolveWorkerUsage, type WorkerObservation } from '#engine/core/worker-observation/index.js';
import type { MonitorBlocker, MonitorBlockerCode, MonitorCloseReason, MonitorRun, MonitorRunState, MonitorTask } from './contract.js';
import type { MonitorLedgerApproval, MonitorLedgerAttempt, MonitorLedgerPool, MonitorLedgerRun } from './evidence.js';
/** BeUser M-33: how many dismissal records one scope's read looks at (newest first). */
export const MONITOR_DISMISSED_READ = 200;

/** Everything the pure derivation reads about one Run; `observedAt` is the snapshot's sampling time (host clock). */
export interface MonitorRunEvidence {
  readonly run: MonitorLedgerRun; readonly approvals: readonly MonitorLedgerApproval[]; readonly pool: MonitorLedgerPool | null;
  readonly workers: ReadonlyMap<string, WorkerObservation>; readonly observedAt: number;
  /** BeUser M-33: set-aside `scope\0run\0task` keys; such a task owes no delivery in the outlook. */
  readonly dismissed?: ReadonlySet<string>;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17).
 * The one blocker precedence (MONITOR-DATA): repair/human conditions outrank progress; equal codes keep graph order. `unknown` (no
 * evidence) sits above the progressing codes so missing evidence is never shown as healthy progress.
 */
export const MONITOR_BLOCKER_PRECEDENCE: readonly MonitorBlockerCode[] = Object.freeze(['parked', 'awaiting-decision', 'cancellation-pending', 'unresolved-effect', 'evaluation-unknown',
  'evaluation-not-ready', 'worker-stale-heartbeat', 'worker-silent', 'worker-exited-unevaluated', 'awaiting-approval', 'not-admitted', 'waiting-resource-slot', 'pool-held', 'waiting-pool-slot', 'waiting-execution-slot',
  'unknown', 'worker-running', 'waiting-scope-conflict', 'none', 'waiting-dependency']);
const STATE: Readonly<Record<MonitorBlockerCode, MonitorRunState>> = Object.freeze({ parked: 'parked', 'awaiting-decision': 'waiting', 'none': 'progressing', 'worker-running': 'progressing', 'worker-silent': 'progressing',
  'waiting-resource-slot': 'blocked', 'waiting-pool-slot': 'waiting', 'waiting-execution-slot': 'waiting', 'pool-held': 'waiting', 'awaiting-approval': 'waiting', 'cancellation-pending': 'waiting', 'worker-exited-unevaluated': 'waiting',
  'waiting-dependency': 'waiting', 'waiting-scope-conflict': 'waiting', 'worker-stale-heartbeat': 'blocked', 'evaluation-not-ready': 'blocked', 'evaluation-unknown': 'blocked',
  'unresolved-effect': 'blocked', 'not-admitted': 'blocked', 'unknown': 'blocked' });
/** PRE-7: the parked blocker's detail for an environment park: this prefix + the unmet requirement id (the view names it in words). */
export const MONITOR_ENVIRONMENT_DETAIL = 'environment-not-ready:' as const;
const blocker = (code: MonitorBlockerCode, taskId: string | null, sinceMs: number | null = null, detail: string | null = null): MonitorBlocker =>
  Object.freeze({ code, taskId, sinceMs, detail });
const readiness = (run: MonitorLedgerRun, now: number) => new Map(inspectTaskReadiness(run.snapshot.graph,
  { graphRevision: run.snapshot.graph.revision, now, progress: run.snapshot.progress }).map(entry => [entry.taskId, entry]));
const attemptOf = (run: MonitorLedgerRun, taskId: string) => {
  const binding = run.snapshot.bindings.find(value => value.identity.taskId === taskId);
  return binding ? run.attempts.find(value => value.attemptId === binding.identity.attemptId && value.generation === binding.identity.generation) ?? null : null;
};
/** The proven end of an attempt: its sealed worker log, else the host-observed exit; never the launch grant. */
const endOf = (attempt: MonitorLedgerAttempt | null | undefined) => attempt?.sealedAtMs ?? attempt?.observedEndAtMs ?? null;
/** Last heartbeat time proven by the sidecar: the sampling time minus its measured age; null without an age. */
const heartbeatAt = (worker: WorkerObservation | undefined, observedAt: number) => {
  const age = worker?.files?.heartbeat.ageMs; return typeof age === 'number' ? observedAt - age : null;
};

function sample(e: MonitorRunEvidence, taskId: string, attempt: MonitorLedgerAttempt | null, worker?: WorkerObservation) {
  const grantedAtMs = attempt?.dispatch?.grantedAtMs ?? null;
  const warnAfterMs = e.run.snapshot.execution.tasks.find(row => row.taskId === taskId)?.stall?.warnAfterMs ?? null;
  const files = worker?.files;
  const receivedAt = files?.activity?.receivedAt ?? attempt?.signal?.receivedAt ?? null;
  // The sidecar samples its own clock after the monitor starts collecting evidence.
  const future = (receivedAt !== null && receivedAt > e.observedAt) || (grantedAtMs !== null && grantedAtMs > e.observedAt);
  const freshness = files?.heartbeat.freshness ?? (future ? 'future' : attempt?.signal?.freshness ?? 'unknown');
  const heard = grantedAtMs === null ? null : Math.max(grantedAtMs, receivedAt ?? grantedAtMs);
  const silent = freshness === 'fresh' && heard !== null && warnAfterMs !== null && !attempt?.dispatch?.terminal
    && worker?.process !== 'exited' && worker?.process !== 'missing' ? e.observedAt - heard >= warnAfterMs : null;
  return { grantedAtMs, warnAfterMs, receivedAt, freshness, silent };
}
function observeRun(e: MonitorRunEvidence) {
  if (e.run.observationUnavailable) return undefined;
  const { snapshot, attempts, previousAttempts } = e.run, { state } = snapshot;
  const rows = (current: boolean, entries: readonly MonitorLedgerAttempt[]) => {
    const bindings = current ? snapshot.bindings : snapshot.previousBindings ?? [];
    const byId = new Map(entries.map(entry => [entry.attemptId, entry]));
    return bindings.map(({ identity, observedKind }) => {
      const found = byId.get(identity.attemptId);
      const attempt = found?.generation === identity.generation ? found : null;
      const terminal = attempt?.dispatch?.terminal, prevented = attempt?.dispatch?.launch === 'prevented-before-launch'
        || (current && !attempt?.dispatch && !!attempt && observedKind === null
          && snapshot.progress.some(row => row.taskId === identity.taskId && row.phase === 'cancelled'));
      const worker = current ? e.workers.get(identity.attemptId) : undefined;
      const matched = worker?.identity && sameAttemptIdentity(worker.identity, identity) ? worker : undefined;
      const reservedAtMs = attempt?.reservedAtMs ?? null;
      return { identity, current, reservedAtMs, slot: runExecutionSlot(snapshot, identity, reservedAtMs),
        delivery: snapshot.cancelRequested ? attempt?.delivery ?? null : null, terminalRecorded: !!terminal, prevented,
        stopReason: deriveWorkerStopReason(terminal?.failureCode, terminal?.interruptCause, prevented),
        ...sample(e, identity.taskId, attempt, matched) };
    });
  };
  const result = runObservationSchema.safeParse({ schemaVersion: 1, scopeId: snapshot.identity.scopeId, runId: snapshot.identity.runId,
    revision: snapshot.revision, observedAt: e.observedAt, stopReason: deriveWorkerStopReason(state.kind === 'parked' ? state.failureCode : null),
    attempts: [...rows(true, attempts), ...(previousAttempts ? rows(false, previousAttempts) : [])] });
  return result.success ? result.data : undefined;
}
function channelBlocker(taskId: string, e: MonitorRunEvidence): MonitorBlocker | null {
  const wait = e.run.quotaHolds?.find(row => row.taskId === taskId && row.deadline > e.observedAt);
  return wait ? { ...blocker('pool-held', taskId, wait.since, wait.resetsAtMs === null ? 'quota-reset-unknown' : 'quota-exhausted'), deadlineMs: wait.deadline } : null;
}
function boundBlocker(taskId: string, phase: string, attempt: MonitorLedgerAttempt | null, worker: WorkerObservation | undefined, e: MonitorRunEvidence): MonitorBlocker {
  const dispatch = attempt?.dispatch ?? null, terminal = dispatch?.terminal ?? null;
  if (phase === 'evaluating') {
    if (attempt?.evaluationObserved) return blocker('evaluation-unknown', taskId);
    if (!terminal) return blocker('evaluation-not-ready', taskId, null, 'terminal-missing');
    if (dispatch?.exitEvidenceWait) return { ...blocker('worker-exited-unevaluated', taskId, dispatch.exitEvidenceWait.since, 'worker-exit-details-missing'), deadlineMs: dispatch.exitEvidenceWait.deadline };
    if (terminal.interrupted === true) return blocker('evaluation-not-ready', taskId, endOf(attempt), terminal.interruptCause === 'inactivity'
      ? deriveWorkerStopReason(terminal.failureCode, terminal.interruptCause) === 'read-call-unanswered' ? 'NATIVE_WORKER_READ_CALL_UNANSWERED' : 'WORKER_INACTIVITY_STOPPED' : 'interrupted');
    if (!dispatch?.outputRecorded) return blocker('evaluation-not-ready', taskId, endOf(attempt), 'output-missing');
    // A work task whose dispatch holds no retained patch yet: the evaluation's patch preparation has not run or failed (its failure is reported to its caller, not recorded in the ledger).
    const work = e.run.snapshot.graph.tasks.find(value => value.id === taskId)?.workInput !== undefined;
    return blocker('worker-exited-unevaluated', taskId, endOf(attempt), work && dispatch.patchRecorded === false ? 'patch-missing' : null);
  }
  if (!attempt) return blocker('unknown', taskId, null, 'attempt-missing');
  // Reserved automatic work without dispatch awaits execution; this is derived ledger evidence, not a measured service-gate wait.
  if (!dispatch && channelBlocker(taskId, e)) return channelBlocker(taskId, e)!;
  if (!dispatch) return e.run.admitted === false ? blocker('not-admitted', taskId, e.run.createdAtMs)
    : blocker(e.run.admitted === true ? 'waiting-execution-slot' : 'none', taskId, attempt.reservedAtMs, 'dispatch-pending');
  if (dispatch.launch === 'pending') return blocker('none', taskId, attempt.reservedAtMs, 'launch-pending');
  if (dispatch.launch === 'prevented-before-launch') return blocker('cancellation-pending', taskId);
  if (terminal) return blocker('worker-exited-unevaluated', taskId, endOf(attempt), 'projection-pending');
  if (!worker) return blocker('unknown', taskId, null, 'worker-unobserved');
  // Observed without sidecars (output denied by policy, observation unavailable): no heartbeat was read, so neither running nor stale.
  if (!worker.files) return blocker('unknown', taskId, null, worker.diagnostics[0] ?? 'sidecars-missing');
  // The heartbeat is sampled by its reader, possibly just after the monitor took its start time.
  const { freshness } = worker.files.heartbeat;
  const { silent, receivedAt } = sample(e, taskId, attempt, worker);
  if (freshness === 'fresh' && !['exited', 'missing'].includes(worker.process)) {
    // R3 warn: a running worker whose last host-received event (or its start) is older than the Run's frozen warn bound. Model traffic is
    // not visible here, so this can warn while the watchdog still counts the worker active; only the watchdog stops it.
    if (silent) return blocker('worker-silent', taskId, Math.max(dispatch.grantedAtMs!, receivedAt ?? 0), 'no-worker-events');
    return blocker('worker-running', taskId, dispatch.grantedAtMs, worker.files.activity?.phase ?? null);
  }
  // L14 #6: a heartbeat not read yet (unknown) or dated ahead of the reader (future) is not evidence of silence; only a stale one, or a gone
  // process, is. The same split as the human state (worker-stale-heartbeat only for 'stale').
  if ((freshness === 'unknown' || freshness === 'future') && !['exited', 'missing'].includes(worker.process)) return blocker('unknown', taskId, null, 'heartbeat-' + freshness);
  return blocker('worker-stale-heartbeat', taskId, heartbeatAt(worker, e.observedAt), freshness === 'fresh' ? 'process-' + worker.process : freshness);
}
function pendingBlocker(task: TaskReadiness, e: MonitorRunEvidence, conflicting: ReadonlySet<string> = new Set()): MonitorBlocker {
  if (task.disposition === 'ready' && channelBlocker(task.taskId, e)) return channelBlocker(task.taskId, e)!;
  const id = task.taskId;
  // D7a: waiting only on system scope-conflict order edges, or ready but held back by in-flight work on the same resource.
  const edges = e.run.snapshot.graph.tasks.find(row => row.id === id)!.dependencies.filter(isConflictEdge).map(dependencyTaskId);
  if (task.disposition === 'waiting' && task.dependencies.every(dependency => edges.includes(dependency))) return blocker('waiting-scope-conflict', id, null, task.dependencies[0] ?? null);
  if (task.disposition === 'ready' && conflicting.has(id)) return blocker('waiting-scope-conflict', id);
  if (task.disposition === 'waiting' || task.disposition === 'blocked') return blocker('waiting-dependency', id, null, task.dependencies[0] ?? null);
  if (task.disposition === 'delayed') return blocker('none', id, null, 'not-before');
  const approval = e.approvals.find(value => value.subjectKind === 'task' && value.runId === e.run.snapshot.identity.runId && value.taskId === id
    && value.scopeId === e.run.snapshot.identity.scopeId && (value.status === undefined || value.status === 'pending') && value.expiresAtMs > e.observedAt);
  if (approval) return blocker('awaiting-approval', id, approval.createdAtMs, approval.approvalId);
  if (e.run.admitted === false) return blocker('not-admitted', id, e.run.createdAtMs);
  const resource = e.run.workerWaits?.find(row => row.taskId === id);
  if (resource) {
    const reason = blocker('waiting-resource-slot', id, null, resource.stopped ? resource.loginCommand ?? 'worker-stopped' : null), pool = e.pool;
    if (!pool) return reason;
    const effectiveCapacity = { executionSlots: pool.executionSlots, inFlightSlots: pool.inFlightSlots };
    return { ...reason, pool: { code: 'waiting-resource-slot', ...(resource.stopped ? { stopped: true, loginCommand: resource.loginCommand } : {}), poolId: pool.poolId, sinceMs: null, capacity: pool.capacity ?? effectiveCapacity,
      effectiveCapacity, occupancy: { execution: pool.execution, inFlight: pool.inFlight } } };
  }
  if (e.run.capacity && !hasRunReservationRoom(e.run.snapshot, e.run.capacity)) return blocker('none', id, null, 'run-capacity');
  const pool = e.pool;
  const effective = pool ? { executionSlots: pool.executionSlots, inFlightSlots: pool.inFlightSlots } : null;
  const wait = pool && effective ? derivePoolWait(pool.poolId, pool.capacity ?? effective, effective, { execution: pool.execution, inFlight: pool.inFlight }, pool.hold) : null;
  if (wait) return { ...blocker(wait.code, id, wait.sinceMs, pool!.poolId), pool: wait };
  return blocker('none', id, null, 'reservation-pending');
}
/** One blocker per non-terminal Run (null when every task is terminal), chosen by `MONITOR_BLOCKER_PRECEDENCE`. */
export function deriveRunBlocker(e: MonitorRunEvidence): MonitorBlocker | null {
  return selectBlocker(e, false);
}
function selectBlocker(e: MonitorRunEvidence, scoped: boolean): MonitorBlocker | null {
  const snapshot = e.run.snapshot;
  if (snapshot.state.kind === 'terminal') return null;
  if (snapshot.state.kind === 'parked' && snapshot.state.reason === 'evaluation-not-ready') {
    const task = snapshot.progress.find(row => row.decision?.exitEvidenceDeadline !== undefined);
    if (task) return { ...blocker('parked', task.taskId, task.decision!.since, 'worker-exit-reconciliation'), deadlineMs: task.decision!.deadline };
  }
  if (snapshot.state.kind === 'parked') return { ...blocker('parked', null, snapshot.state.since, snapshot.state.reason === 'quota-ask' ? 'quota-ask' : snapshot.state.reason === 'quota-exhausted' ? (snapshot.quotaWaits ?? []).some(wait => (snapshot.quotaWaits ?? []).filter(row => row.identity.taskId === wait.identity.taskId).length > wait.maxResumes) ? 'quota-retry-limit' : (snapshot.quotaWaits ?? []).some(wait => wait.resetBoundExceeded || wait.quota.resetsAtMs === null || wait.quota.resetsAtMs <= wait.since) ? 'quota-reset-unknown' : 'quota-exhausted' : snapshot.state.reason === 'environment-not-ready' ? MONITOR_ENVIRONMENT_DETAIL + snapshot.state.failureCode : snapshot.state.reason === 'operator-hold' && snapshot.state.holdSource === 'nervous' && snapshot.state.note ? snapshot.state.note : snapshot.state.failureCode ?? (snapshot.state.reason === 'dependency-failed' && snapshot.progress.some(task => task.notAcceptedReason === 'worker-stalled') ? 'TASK_STALL_RETRY_EXHAUSTED' : snapshot.state.reason)), ...(snapshot.state.reason === 'quota-ask' ? {} : { deadlineMs: snapshot.state.deadline }) };
  if (!snapshot.progress.some(task => RUN_OPEN_PHASES.has(task.phase))) return null;
  if (snapshot.cancelRequested) return blocker('cancellation-pending', null);
  const candidates = taskBlockers(e);
  // Without installation occupancy, a ready reservation may be held by the pool.
  // Preserve higher-priority evidence, but do not claim either progress or a blockage.
  if (scoped && !e.pool && candidates.some(value => value.detail === 'reservation-pending')
    && candidates.every(value => MONITOR_BLOCKER_PRECEDENCE.indexOf(value.code) > MONITOR_BLOCKER_PRECEDENCE.indexOf('waiting-pool-slot'))) {
    return blocker('unknown', null);
  }
  const rank = (value: MonitorBlocker) => MONITOR_BLOCKER_PRECEDENCE.indexOf(value.code);
  return candidates.reduce((best, value) => rank(value) < rank(best) ? value : best);
}
export function taskBlockers(e: MonitorRunEvidence): MonitorBlocker[] {
  const snapshot = e.run.snapshot;
  const ready = readiness(e.run, e.observedAt); const candidates: MonitorBlocker[] = [];
  const conflicting = new Set(excludeConflicting(snapshot.graph, snapshot.progress, snapshot.graph.tasks.map(task => task.id).filter(id => ready.get(id)?.disposition === 'ready')));
  for (const definition of snapshot.graph.tasks) {
    const task = snapshot.progress.find(value => value.taskId === definition.id)!;
    const attempt = attemptOf(e.run, task.taskId);
    if (task.unresolvedEffects || task.phase === 'reconciling') candidates.push(blocker('unresolved-effect', task.taskId, null, attempt?.observedKind ?? null));
    else if (task.phase === 'active' || task.phase === 'evaluating') candidates.push(boundBlocker(task.taskId, task.phase, attempt, attempt ? e.workers.get(attempt.attemptId) : undefined, e));
    else if (task.phase === 'awaiting-decision') candidates.push({ ...blocker('awaiting-decision', task.taskId, task.decision!.since, task.decision!.exitEvidenceDeadline !== undefined ? 'worker-exit-reconciliation' : task.decision!.reason), deadlineMs: task.decision!.deadline });
    else if (task.phase === 'pending') candidates.push(pendingBlocker(ready.get(task.taskId)!, e, conflicting));
  }
  return candidates;
}
/** Terminal Runs by their task outcomes (failed › cancelled › accepted); otherwise the blocker's state, where a dependency that can no
 * longer be accepted (failed/cancelled) blocks instead of waits. */
export function deriveRunState(e: MonitorRunEvidence, current: MonitorBlocker | null): MonitorRunState {
  const state = e.run.snapshot.state;
  if (state.kind === 'parked') return 'parked';
  if (state.kind === 'terminal') return state.outcome === 'completed' ? 'accepted' : state.outcome;
  const phases = e.run.snapshot.progress.map(task => task.phase);
  if (!current) return phases.includes('failed') ? 'failed' : phases.includes('cancelled') ? 'cancelled' : 'accepted';
  if (current.code === 'waiting-dependency' && current.taskId && readiness(e.run, e.observedAt).get(current.taskId)?.disposition === 'blocked') return 'blocked';
  if (current.code === 'waiting-resource-slot' && !current.detail) return 'waiting';
  return STATE[current.code];
}
// A cancellation can outrank unresolved effects. Preserve the independent evidence even when the primary blocker changes.
export function summarizeMonitorRun(e: MonitorRunEvidence, { scoped = false } = {}) {
  const { identity, revision, progress, workerApprovalWaits } = e.run.snapshot;
  const current = selectBlocker(e, scoped), blocker = current?.code ?? null;
  const state = scoped && blocker === 'unknown' ? 'unknown' as const : deriveRunState(e, current);
  const unresolvedEffects = progress.some(task => task.unresolvedEffects || task.phase === 'reconciling');
  const attention = unresolvedEffects || state === 'blocked' || state === 'parked' || state === 'failed' || state === 'incomplete'
    || blocker === 'awaiting-approval' || progress.some(task => task.phase === 'awaiting-decision')
    || !!workerApprovalWaits?.some(wait => wait.status === 'awaiting-decision');
  return { runId: identity.runId, revision, state, blocker, unresolvedEffects, attention };
}
/** How the process closed (never a verdict); null while it still runs or when no terminal record exists. A cancelled observation wins over the exit it caused. */
function closeReasonOf(attempt: MonitorLedgerAttempt): MonitorCloseReason | null {
  const terminal = attempt.dispatch?.terminal ?? null; if (!terminal) return null;
  if (attempt.observedKind === 'cancelled') return 'cancelled';
  if (terminal.interrupted === true) return 'interrupted';
  // A recorded exit carries no `signal` key (exit code XOR signal, strict schema): only a present signal name closes as a signal.
  if (terminal.signal !== undefined && terminal.signal !== null) return 'signal';
  return terminal.exitCode === 0 ? 'exit-ok' : 'exit-error';
}
/**
 * M2: what an accepted Run without any integration/delivery/adoption receipt owes its delivery. Only tasks that carry work input deliver a patch:
 * one whose dispatch recorded no retained patch is `patch-not-prepared` (the preparation failure itself is not recorded in the ledger, so no cause is claimed),
 * else a nonempty retained patch awaits delivery; no such task means nothing to deliver. Unknown evidence (an older reader without the patch record) yields no outlook.
 */
function deliveryOf(e: MonitorRunEvidence, state: MonitorRunState): Pick<MonitorRun, 'deliveryOutlook' | 'deliverySetAside' | 'deliveryPending' | 'deliveryStatus'> {
  if (state !== 'accepted') return {};
  const { snapshot, deliveryReceipts, delivery } = e.run;
  if (e.run.deliveryOutputPermitted === false) return { deliveryStatus: 'not-visible' };
  if (snapshot.execution.verificationFor || e.run.queueVerificationFor) return { deliveryStatus: 'none' };
  if (!deliveryReceipts && delivery && hasDeliveryReceipt(delivery)) return { deliveryStatus: deliverySummary([{ runDelivery: delivery }]) };
  const { scopeId, runId } = snapshot.identity;
  const parts = snapshot.graph.tasks.flatMap(task => {
    if (snapshot.progress.find(value => value.taskId === task.id)?.phase !== 'accepted' || !reviewAllowsDelivery(snapshot, task.id)) return [];
    const identity = snapshot.bindings.find(binding => binding.identity.taskId === task.id)?.identity;
    const receipt = deliveryReceipts ? aggregateDelivery(deliveryReceipts.filter(value => identity && value.identity && sameAttemptIdentity(value.identity, identity))) : delivery ?? null;
    const attempt = attemptOf(e.run, task.id);
    const changedFiles = e.run.evaluations?.find(row => row.identity.taskId === task.id)?.workspaceChange?.changedFiles ?? attempt?.content?.patch?.fileCount ?? undefined; // the accepted measure: an empty patch may put a start's change back
    const deliveryOutlook = taskDeliveryOutlook(!!task.workInput, receipt, attempt?.dispatch?.patchRecorded, changedFiles);
    const aside = deliveryOutlook === 'awaiting-delivery' && e.dismissed?.has(`${scopeId}\0${runId}\0${task.id}`);
    return [{ runDelivery: receipt, deliveryOutlook, ...(aside ? { setAside: true as const } : {}) }];
  });
  const ready = parts.filter(part => part.deliveryOutlook === 'awaiting-delivery');
  const outlook = parts.some(part => part.deliveryOutlook === 'patch-not-prepared') ? 'patch-not-prepared'
    : ready.length ? 'awaiting-delivery' : parts.some(part => !part.deliveryOutlook && !hasDeliveryReceipt(part.runDelivery)) ? undefined : 'none';
  return { deliveryStatus: deliverySummary(parts), ...(outlook ? { deliveryOutlook: outlook } : {}),
    ...(ready.length ? { deliveryPending: ready.some(part => !part.setAside && (!part.runDelivery || ['integrated', 'rolled-back'].includes(part.runDelivery.state))) } : {}),
    ...(outlook === 'awaiting-delivery' && ready.every(part => part.setAside) ? { deliverySetAside: true } : {}) };
}
/** The model a worker ran: the sealed usage, else its init, else the requested pin (named honestly: a pin is what was asked for). */
const modelName = (view: WorkerModelView | null | undefined) => view ? view.usage?.[0] ?? view.init ?? view.requested.modelId : null;
function verdict(phase: string, attempt: MonitorLedgerAttempt | null, reason?: string): MonitorTask['evaluation']['verdict'] {
  if (phase === 'accepted') return 'accepted';
  if (phase === 'failed') return attempt?.evaluationObserved ? 'rejected' : null;
  if (phase === 'awaiting-decision') return reason === 'evaluation-not-ready' ? 'pending' : 'unknown';
  if (phase === 'evaluating') return attempt?.evaluationObserved ? 'unknown' : 'pending';
  return null;
}
/** The surface value of one Run: tasks with their bound attempt joined to its worker observation, one blocker, state and latest proof. */
export function projectMonitorRun(e: MonitorRunEvidence): MonitorRun {
  const snapshot = e.run.snapshot; const phaseCounts: Record<string, number> = {}; const times: number[] = [];
  const push = (...values: (number | null | undefined)[]) => { for (const value of values) if (typeof value === 'number') times.push(value); };
  push(e.run.createdAtMs);
  const ready = readiness(e.run, e.observedAt);
  const tasks = snapshot.graph.tasks.map((definition): MonitorTask => {
    const progress = snapshot.progress.find(value => value.taskId === definition.id)!; const attempt = attemptOf(e.run, definition.id);
    const worker = attempt ? e.workers.get(attempt.attemptId) : undefined; const profile = snapshot.execution.tasks.find(value => value.taskId === definition.id)?.profile;
    phaseCounts[progress.phase] = (phaseCounts[progress.phase] ?? 0) + 1;
    push(attempt?.reservedAtMs, attempt?.dispatch?.grantedAtMs, endOf(attempt), heartbeatAt(worker, e.observedAt), worker?.files?.activity?.receivedAt);
    const wait = progress.phase === 'pending' ? pendingBlocker(ready.get(definition.id)!, e).pool : undefined;
    const reconciliation = progress.decision?.exitEvidenceDeadline ?? progress.unreconciledExitDeadline;
    const provider = worker && worker.provider !== 'unknown' ? worker.provider : attempt?.provider ?? null;
    return Object.freeze({ ...(progress.unresolvedEffects ? { unresolvedEffects: true as const } : {}),
      ...(progress.phase === 'evaluating' && progress.deferredExit ? { deferredExit: true as const } : {}),
      billingAxis: profile ? workerBillingAxis(profile) : null, ...(progress.phase === 'reconciling' ? { custodyDisposition: progress.workerCustody?.state === 'released' ? 'released' as const : 'hold-manual' as const } : {}), acceptance: deriveAcceptanceView(snapshot, definition.id, e.run.evaluations?.find(row => row.identity.taskId === definition.id)), taskId: definition.id, kind: definition.kind, phase: progress.phase, ...(wait ? { waiting: wait } : {}), profile: profile ? { id: profile.id, version: profile.version } : null,
      ...(reconciliation !== undefined ? { exitEvidence: { state: 'reconciliation-required' as const, deadline: reconciliation } }
        : progress.phase === 'evaluating' && !snapshot.cancelRequested && attempt?.dispatch?.exitEvidenceWait
          ? { exitEvidence: { state: 'waiting' as const, deadline: attempt.dispatch.exitEvidenceWait.deadline } } : {}),
      ...(progress.decision ? { decision: { reason: progress.decision.reason, ...(progress.decision.question ? { question: progress.decision.question } : {}), sinceMs: progress.decision.since, deadlineMs: progress.decision.deadline } } : {}),
      attempts: attempt ? 1 : 0, dependencies: taskDependencyIds(definition),
      ...(attempt?.handoffStart ? { handoffs: projectTaskHandoffs(snapshot, definition.id, [attempt.handoffStart]) } : {}),
      ...(attempt?.treeExclusions ? { configExclusions: { count: attempt.treeExclusions.count, entries: attempt.treeExclusions.entries } } : {}), evaluation: { verdict: reconciliation !== undefined ? 'unknown' : acceptedUnverified(progress) ? 'accepted-unverified' : verdict(progress.phase, attempt, progress.decision?.reason), observedAtMs: null, ...(progress.notAcceptedReason ? { reason: progress.notAcceptedReason } : {}) },
      lastAttempt: attempt ? Object.freeze({ ...(attempt.dispatch?.terminal?.container ? { container: attempt.dispatch.terminal.container } : {}), attemptId: attempt.attemptId, generation: attempt.generation, launch: attempt.dispatch?.launch ?? null,
        exitCode: attempt.dispatch?.terminal?.exitCode ?? null, startedAtMs: attempt.dispatch?.grantedAtMs ?? null, endedAtMs: endOf(attempt),
        endedAtSource: attempt.sealedAtMs !== null ? 'sealed' as const : endOf(attempt) !== null ? 'observed' as const : null,
        workerPhase: worker?.files?.activity?.phase ?? null, heartbeatAgeMs: worker?.files?.heartbeat.ageMs ?? null, provider,
        model: modelName(worker?.model ?? attempt.model), firstFailure: attempt.firstFailure ?? null, ...(attempt.recentEvents ? { recentEvents: attempt.recentEvents } : {}),
        ...(attempt.diagnostics ? { diagnostics: attempt.diagnostics } : {}),
        ...(closeReasonOf(attempt) ? { closeReason: closeReasonOf(attempt) } : {}),
        ...(attempt.content?.usage?.turns != null ? { turns: attempt.content.usage.turns } : {}),
        ...(attempt.content?.usage && attempt.content.usage.outcome !== 'running' ? { sessionOutcome: attempt.content.usage.outcome } : {}),
        ...(attempt.failedTests ? { failedTests: attempt.failedTests } : {}) }) : null });
  });
  const current = deriveRunBlocker(e);
  // Proven finish of a terminal Run: every bound attempt has a proven end (sealed or host-observed); the latest of them.
  const ends = snapshot.bindings.map(binding => endOf(e.run.attempts.find(value => value.attemptId === binding.identity.attemptId)));
  const finishedAtMs = !current && ends.length && ends.every(value => value !== null) ? Math.max(...ends as number[]) : null;
  const state = deriveRunState(e, current);
  const costAttempts = snapshot.bindings.flatMap(binding => {
    const worker = e.workers.get(binding.identity.attemptId), dispatch = attemptOf(e.run, binding.identity.taskId)?.dispatch;
    if (!worker?.resources) return [];
    try { return [projectAttemptWorkCost(snapshot, binding.identity, worker.resources,
      dispatch ? { request: { identity: binding.identity }, terminal: dispatch.terminal } : null,
      e.run.costMetrics?.find(row => row.identity.attemptId === binding.identity.attemptId && row.outcome.kind === 'task'),
      e.run.evaluations?.find(row => row.identity.taskId === binding.identity.taskId), resolveWorkerUsage(worker))]; } catch { return []; }
  });
  const costReport = [...e.workers.values()].some(worker => worker.resources) ? summarizeWorkCosts({ scopeId: snapshot.identity.scopeId, runId: snapshot.identity.runId,
    runRevision: snapshot.revision, observedAtMs: e.observedAt, attempts: costAttempts, withheld: snapshot.bindings.length - costAttempts.length }) : undefined;
  const observation = observeRun(e);
  return Object.freeze({ scopeId: snapshot.identity.scopeId, runId: snapshot.identity.runId, revision: snapshot.revision, state,
    ...(observation ? { observation } : {}),
    ...(costReport ? { costReport: e.run.costComparison ? recommendRunWorkCosts(costReport, e.run.costComparison.registry, e.run.costComparison.policy) : costReport } : {}),
    ...(snapshot.authority ? { authority: snapshot.authority } : {}),
    phaseCounts: Object.freeze(phaseCounts), graphSummary: summarizeTaskGraph(snapshot.graph, snapshot.progress), tasks: Object.freeze(tasks), blocker: current, cancellationRequested: snapshot.cancelRequested,
    lastActivityMs: times.length ? Math.max(...times) : null, createdAtMs: e.run.createdAtMs, finishedAtMs, delivery: e.run.delivery ?? null, ...deliveryOf(e, state) });
}
/**
 * BeUser M-33: one inspected Run's projection and which of its tasks a person set aside (task ids from `dismissed`, the latest-record rule): a pending patch still needs
 * its own dismissal check when another task has no patch; the outlook keeps its value. A failed read sets nothing aside and returns its typed code.
 */
export async function projectRunWithDismissals(e: MonitorRunEvidence, dismissed?: (limit: number) => Promise<ReadonlySet<string>>) {
  const projected = projectMonitorRun(e), awaiting = projected.deliveryPending || projected.deliveryOutlook === 'awaiting-delivery' || !!e.run.snapshot.proposal?.permit; // a permit's part is delivered before its Run ends
  let aside: ReadonlySet<string> = new Set(), unread: string | undefined;
  if (dismissed && awaiting) try { aside = await dismissed(MONITOR_DISMISSED_READ); } catch (error) { const code = (error as { code?: unknown } | null)?.code; unread = typeof code === 'string' ? code : 'AUDIT_UNAVAILABLE'; }
  const { scopeId, runId } = e.run.snapshot.identity;
  const keys = new Set([...aside].map(id => `${scopeId}\0${runId}\0${id}`));
  return { projected: aside.size ? { ...projected, ...deliveryOf({ ...e, dismissed: keys }, projected.state) } : projected, setAside: (taskId: string) => awaiting && aside.has(taskId), ...(unread && awaiting ? { unread } : {}) };
}
/** BeUser DR2-05: the current project's newest Runs that still owe delivery or adoption (awaiting and not set aside, or delivered and not adopted), at most the dismissal read bound. */
export const openDeliveryRuns = (snapshot: Readonly<{ installs: readonly Readonly<{ id: string; runs: readonly MonitorRun[] }>[] }>) => (snapshot.installs.find(install => install.id === 'current')?.runs ?? [])
  .filter(run => (run.deliveryOutlook === 'awaiting-delivery' && !run.deliverySetAside) || run.delivery?.state === 'delivered').slice(0, MONITOR_DISMISSED_READ).map(run => ({ scopeId: run.scopeId, runId: run.runId }));
