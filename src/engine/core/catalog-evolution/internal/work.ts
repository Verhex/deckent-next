import type { CatalogEvolutionRow } from './contract.js';
import { RunPolicyAuthorization, PolicyAuthorizationError } from '#engine/core/policy/index.js';
import { reviewForAuthor, reviewStep, delegationWithin, evaluatePolicy, isRunInspectionRefusal, policyResources, type ApprovalRecord, type Policy, type VerifiedPrincipal, acceptedUnverified, sameAttemptIdentity, type RunSnapshot } from '#domain/index.js';
import { aggregateDelivery, deriveRunBlocker, taskBlockers, taskDeliveryStatus, type MonitorLedgerApproval, type MonitorLedgerRun } from '#engine/core/monitor/index.js';
import { projectTaskBrief } from '#engine/core/runs/index.js';

export interface WorkAccess {
  run(runId: string): boolean;
  output(attemptId: string): boolean;
  wholeScope: boolean;
  allOutputs: boolean;
  allowedRuns: readonly string[] | null;
  started?(ref: string): boolean;
  rollback?(input: unknown, eventId: string, scopeId: string): Readonly<{ runId: string; taskId: string; attemptId: string; deliveryCommandId: string }> | null;
  workTitle?(text: string): string;
  approvals?(input: unknown): ApprovalRecord | null;
}
export async function catalogWorkAccess(policy: Policy, scopeId: string, principal: VerifiedPrincipal): Promise<WorkAccess> {
  const access = await new RunPolicyAuthorization({ load: async () => policy }).inspectionSet(scopeId, principal).catch((error: unknown) => {
    if (error instanceof PolicyAuthorizationError && isRunInspectionRefusal(error.code)) return { allowByDefault: false, exceptions: [] };
    throw error;
  });
  const exceptions = new Set(access.exceptions), kind = policyResources.attempt.kind;
  const all = delegationWithin(policy, principal, [{ id: 'collection-read', effect: 'allow', scopes: [scopeId], actions: ['read-output'], resource: { kind, ids: 'all' } }]).ok;
  return { allOutputs: all, allowedRuns: access.allowByDefault ? null : access.exceptions, wholeScope: access.allowByDefault && !exceptions.size && all, run: id => access.allowByDefault !== exceptions.has(id),
    output: id => all || evaluatePolicy(policy, { principal, scopeId, action: 'read-output', resource: { kind, id } }).decision === 'allow' };
}
type Binding = RunSnapshot['bindings'][number];
type Receipts = NonNullable<MonitorLedgerRun['deliveryReceipts']>;
export type WorkResult = Readonly<{ ran: boolean; reviewCompleted?: boolean; revisionRequested?: boolean; rolledBack?: true; verified: boolean; delivered: boolean; workClass: string | null }>;

/** An accepted task can still lack verification. Never inherit a sibling's delivery or a previous attempt's receipt. */
export function workResult(snapshot: RunSnapshot | undefined, taskId: string, binding: Binding | undefined, receipts: Receipts, metric?: CatalogEvolutionRow['metric']): WorkResult {
  const task = snapshot?.progress.find(row => row.taskId === taskId);
  const runDelivery = binding ? aggregateDelivery(receipts.filter(row => row.identity && sameAttemptIdentity(binding.identity, row.identity))) : null;
  const ran = binding?.observedKind === 'exited' || binding?.observedKind === 'started' || binding?.observedKind === 'quota-exhausted';
  const frozen = snapshot?.execution.tasks.find(row => row.taskId === task?.taskId);
  const definition = snapshot?.graph.tasks.find(row => row.id === task?.taskId);
  const workClass = metric?.workClass ?? frozen?.agent?.workClass ?? frozen?.assignment?.workClass ?? frozen?.acceptance?.workClass ?? definition?.workClass ?? definition?.workInput?.workClass ?? definition?.kind ?? null;
  const confirmed = metric?.schemaVersion === 2 && metric.outcome.kind === 'task' && metric.outcome.status === 'accepted' && metric.evidenceKinds.some(kind => kind !== 'unknown');
  const delivery = taskDeliveryStatus({ runDelivery });
  const result = { ran, workClass, delivered: task?.phase === 'accepted' && delivery === 'delivered', ...(delivery === 'rolled-back' && { rolledBack: true as const }) };
  const accepted = confirmed && ran && task?.phase === 'accepted' && !task.unresolvedEffects && !acceptedUnverified(task);
  if (snapshot && reviewStep(snapshot.graph, taskId)) {
    // Closing the job ends the wait. It does not retract the evaluator's output-bound request.
    const has = (id: string) => metric?.evidenceReferences.some(ref => ref.id === id);
    const bound = binding?.observedKind === 'exited' && metric?.schemaVersion === 2 && metric.outcome.kind === 'task'
      && has('dispatch-output') && has('reviewed-output') && (!definition?.workInput || has('reviewed-patch'));
    const revisionRequested = !!(bound && has('revision-reason') && has('reviewed-content'));
    const reviewCompleted = revisionRequested || !!(bound && accepted && metric.evidenceKinds.includes('independent-review'));
    return { ...result, verified: false, reviewCompleted, revisionRequested };
  }
  const reviewer = snapshot && reviewForAuthor(snapshot.graph, taskId);
  return { ...result, verified: accepted && (!reviewer || snapshot?.progress.find(row => row.taskId === reviewer.id)?.phase === 'accepted') };
}

/** The monitor owns waiting reasons. Keep only status metadata, never an approval id, worker output or a private hold note. */
export function agentWork(run: MonitorLedgerRun, access: WorkAccess, now: number, metrics: readonly CatalogEvolutionRow[], approvals: readonly MonitorLedgerApproval[], approvalsComplete: boolean, metricsComplete = true) {
  const { snapshot } = run, evidence = { run, observedAt: now, workers: new Map(), pool: null, approvals };
  const held = snapshot.state.kind === 'parked' || snapshot.cancelRequested ? deriveRunBlocker(evidence) : null;
  const waits = new Map(taskBlockers(evidence).map(row => [row.taskId, row]));
  const visible = (id: string) => {
    const binding = snapshot.bindings.find(row => row.identity.taskId === id);
    return !binding || access.output(binding.identity.attemptId);
  };
  let order = 0;
  return snapshot.graph.tasks.flatMap(task => {
    const binding = snapshot.bindings.find(row => row.identity.taskId === task.id);
    if (!visible(task.id)) return [];
    const execution = snapshot.execution.tasks.find(row => row.taskId === task.id)!, agent = execution.agent;
    const progress = snapshot.progress.find(row => row.taskId === task.id)!;
    const wait = waits.get(task.id);
    // The recorded phase is available here, live worker observations are not.
    const blocker = wait && held ? held : wait?.code === 'unknown' && wait.detail === 'worker-unobserved' ? null : wait;
    const uncertain = !approvalsComplete && progress.phase === 'pending' && (blocker?.detail === 'reservation-pending' || blocker?.detail === 'run-capacity' || blocker?.code === 'not-admitted');
    const brief = projectTaskBrief(snapshot, task.id), title = brief.title ?? brief.task;
    const dependency = blocker?.code === 'waiting-dependency' && blocker.detail && visible(blocker.detail) ? blocker.detail : null;
    const metric = metrics.find(row => row.metric.outcome.kind === 'task' && row.metric.identity.taskId === task.id && row.metric.identity.attemptId === binding?.identity.attemptId && row.metric.attemptSequence === binding.identity.generation)?.metric;
    const result = workResult(snapshot, task.id, binding, run.deliveryReceipts ?? [], metric);
    return [{ runId: snapshot.identity.runId, taskId: task.id, title: title ? (access.workTitle?.(title) ?? title).slice(0, 240) : null,
      kind: task.kind, ...(result.reviewCompleted !== undefined && { review: true as const }),
      order: ++order, phase: progress.phase,
      agent: agent ? { agentId: agent.agentId, revision: agent.revision, name: agent.name ?? agent.agentId, ...agent.selection } : null,
      wait: uncertain ? { code: 'unknown' as const, detail: 'approval-unavailable' as const, deadlineMs: null, dependency: null }
        : blocker ? { dependency, code: blocker.code, deadlineMs: blocker.deadlineMs ?? null, detail: snapshot.state.kind === 'parked' ? snapshot.state.reason
        : blocker.code === 'none' || blocker.code === 'pool-held' ? blocker.detail : progress.decision?.reason ?? null } : null,
      ...result,
      // Past the metric window an absent record says nothing about verification.
      verificationRead: metric !== undefined || metricsComplete }];
  });
}
export type AgentWork = ReturnType<typeof agentWork>[number];
