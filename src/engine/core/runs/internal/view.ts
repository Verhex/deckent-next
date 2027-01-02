import { targetQueueViewSchema } from '#engine/core/effect/index.js';
import { projectTaskBrief, projectResultBrief, taskBriefSchema, resultBriefSchema } from './brief.js';
import { handoffReceiptViewSchema, projectTaskHandoffs, type HandoffStartRecord } from '#engine/core/handoff-observation/index.js';
import { z } from 'zod';
import { taskQuotaHoldSchema, runPoolObservationSchema } from './pool-observation.js';
import { workCostReportSchema, runProposalBindingSchema, authorityAdmissionSchema, acceptanceViewSchema, deriveAcceptanceView, summarizeTaskGraph, taskGraphSummarySchema, taskDependencyIds, taskDefinitionSchema, taskProgressSchema, runStateSchema, branchDecisionSchema, identitySchema, counterSchema, safeParseRun, workerEffortSchema, workerTaskParameters, taskAgentSealSchema, RECOVERY_RUN_MODES, acceptedUnverified, taskExitEvidenceDeadline, runAwaitsExitReconciliation, runRepeatHold, runAwaitsOutcomeDecision } from '#domain/index.js';
import { RunStoreError } from './store.js';
import { workerTreeExclusionSchema, type WorkerTreeExclusionRecord } from '#engine/core/workspaces/index.js';
const { phase, unreconciledExitDeadline, notAcceptedReason, skippedReason, decision, acceptedEvidence, acceptedCause } = taskProgressSchema.unwrap().shape;
/** Public query contract. Storage schema changes must be mapped here, never spread into the API. */
export const runViewSchema = z.strictObject({
  workTextHidden: z.enum(['deck', 'project', 'main']).optional(), deliveryRefusal: identitySchema.optional(), deliveryStatus: z.enum(['none', 'awaiting-delivery', 'patch-not-prepared', 'delivered', 'partial', 'unknown', 'set-aside', 'rolled-back', 'not-visible', 'reference-only']).optional(),
  targetQueue: z.strictObject({ records: z.array(targetQueueViewSchema), truncated: z.boolean() }).optional(),
  costReport: workCostReportSchema.optional(), authority: authorityAdmissionSchema.optional(), proposal: runProposalBindingSchema.optional(),
  schemaVersion: z.literal(3), runId: identitySchema, scopeId: identitySchema, layoutRevision: identitySchema, registryRevision: identitySchema, pool: runPoolObservationSchema.optional(),
  /** PARALLEL-S3 (additive): DAG summary from the same domain projection the monitor uses; always set by `projectRunView`. */
  graphSummary: taskGraphSummarySchema.optional(), branch: branchDecisionSchema.unwrap().omit({ sourceGraph: true }).optional(),
  criteria: z.array(z.strictObject({ id: identitySchema, version: counterSchema.positive(), description: z.string(), evaluator: z.strictObject({ id: identitySchema, version: counterSchema.positive() }).readonly(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/) }).readonly()).readonly(),
  exitEvidenceWaits: z.array(z.strictObject({ taskId: identitySchema, attemptId: identitySchema, since: counterSchema, deadline: counterSchema }).readonly()).readonly().optional(),
  channelWaits: z.array(taskQuotaHoldSchema).readonly().optional(),
  workerApprovalWaits: z.array(z.strictObject({ taskId: identitySchema, attemptId: identitySchema, approvalId: identitySchema, since: counterSchema,
    deadline: counterSchema, status: z.enum(['authorized', 'awaiting-decision']), renewalId: identitySchema.optional(), expiresAt: counterSchema.optional(),
    validUntil: counterSchema.optional(), blocked: z.enum(['RUN_RESTART_EFFECT_SETTLED', 'RUN_RESTART_EFFECT_UNCERTAIN']).optional(), invalidated: z.enum(['expired', 'changed']).optional() }).readonly()).readonly().optional(),
  quotaWaits: z.array(taskQuotaHoldSchema.unwrap().extend({ retryLimitReached: z.boolean() }).strict().readonly()).readonly().optional(),
  /** f3 (additive) `recoveryMode`: the recovery mode the Run froze at admission; absent: none frozen (recovery off, or admitted before the switch). */
  revision: counterSchema, cancellationRequested: z.boolean(), state: runStateSchema, recoveryMode: z.enum(RECOVERY_RUN_MODES).optional(),
  tasks: z.array(z.strictObject({ taskBrief: taskBriefSchema.optional(), resultBrief: resultBriefSchema.optional(),
    custodyDisposition: z.enum(['hold-manual', 'released']).optional(), workerCustody: taskProgressSchema.unwrap().shape.workerCustody, acceptance: acceptanceViewSchema.optional(),
    id: identitySchema, kind: identitySchema, dependencies: z.array(identitySchema).readonly(), acceptanceCriteria: z.array(identitySchema).readonly(), handoffs: z.array(handoffReceiptViewSchema).readonly().optional(),
    /** S6 (owner 2026-10-15): hits the operator's `execution.secretGate` lists lifted for this task's attempt (path, rule, lifting entry; never a value). */
    configExclusions: z.strictObject({ count: counterSchema.positive(), entries: z.array(workerTreeExclusionSchema).readonly() }).readonly().optional(), inputs: taskDefinitionSchema.unwrap().shape.inputs,
    profile: z.strictObject({ id: identitySchema, version: counterSchema.positive() }).readonly(),
    phase, unreconciledExitDeadline, notAcceptedReason, skippedReason, decision, acceptedEvidence, acceptedCause,
    reasoningEffort: workerEffortSchema.optional(), agent: taskAgentSealSchema.unwrap().pick({ agentId: true, revision: true, workClass: true, standing: true, skills: true }).strict().readonly().optional(), // F2-11: the S8-1b seal's agent and pinned skills
    unresolvedEffects: z.boolean(), deferredExit: z.literal(true).optional(),
    cancellation: z.strictObject({ reason: z.enum(['prevented-before-launch', 'exited-under-cancellation']) }).readonly().optional(),
  }).readonly()).readonly(),
}).readonly();
export type RunView = z.infer<typeof runViewSchema>;
/** The one exit-evidence rule lives in the domain (pure; the CLI cold path loads it without the engine); these are its application-side names. */
export const taskExitDeadline = (task: RunView['tasks'][number]) => taskExitEvidenceDeadline(task);
export const needsExitReconciliation = (run: Pick<RunView, 'tasks'>) => runAwaitsExitReconciliation(run), needsOutcomeDecision = (run: RunView) => runAwaitsOutcomeDecision(run), repeatHold = (run: RunView) => runRepeatHold(run);
/** Read the task question that is open in this view. The lifecycle application validates the write. */
export function openTaskQuestion(run: RunView, taskId?: string): Readonly<{ taskId: string; question: string }> | null {
  const now = Date.now();
  if (run.cancellationRequested || run.state.kind === 'terminal' || (run.state.kind === 'parked' && run.state.deadline <= now)) return null;
  for (const task of run.tasks ?? []) {
    const decision = task.decision;
    if ((taskId === undefined || task.id === taskId) && task.phase === 'awaiting-decision'
      && decision?.reason === 'needs-input' && decision.question && decision.deadline > now) return { taskId: task.id, question: decision.question };
  }
  return null;
}
export function projectRunView(input: unknown, receipts: readonly HandoffStartRecord[] = [], evaluations: readonly Readonly<{ identity: { taskId: string } }>[] = [],
  exclusions: readonly WorkerTreeExclusionRecord[] = []): RunView {
  // The snapshot may already be committed. A projection failure is never invalid caller input.
  try { return snapshotView(input, receipts, evaluations, exclusions); }
  catch (error) { if (error instanceof z.ZodError) throw new RunStoreError('RUN_STORE_CORRUPT'); throw error; }
}
function snapshotView(input: unknown, receipts: readonly HandoffStartRecord[], evaluations: readonly Readonly<{ identity: { taskId: string } }>[],
  exclusions: readonly WorkerTreeExclusionRecord[]): RunView {
  const parsed = safeParseRun(input);
  if (!parsed.success) throw new RunStoreError('RUN_STORE_CORRUPT');
  const run = parsed.data; const progress = new Map(run.progress.map(task => [task.taskId, task]));
  return runViewSchema.parse({ schemaVersion: 3, runId: run.identity.runId, scopeId: run.identity.scopeId,
    ...(run.proposal ? { proposal: run.proposal } : {}),
    ...(run.authority ? { authority: run.authority } : {}),
    layoutRevision: run.identity.layoutRevision, ...(run.branch ? { branch: { schemaVersion: run.branch.schemaVersion, request: run.branch.request, selectedTaskId: run.branch.selectedTaskId, notSelectedTaskId: run.branch.notSelectedTaskId } } : {}), registryRevision: run.execution.registryRevision,
    criteria: run.graph.criterionDefinitions.map(criterion => ({ id: criterion.id, version: criterion.version, description: criterion.description, evaluator: criterion.evaluator, fingerprint: run.execution.criteria.find(entry => entry.criterionId === criterion.id)!.fingerprint })),
    ...(run.workerApprovalWaits ? { workerApprovalWaits: [...run.workerApprovalWaits].sort((a,b) => a.deadline - b.deadline || (a.source.taskId < b.source.taskId ? -1 : 1))
      .map(w => ({ taskId: w.source.taskId, attemptId: w.source.attemptId, approvalId: w.approvalId, since: w.since, deadline: w.deadline, status: w.status,
        ...(w.renewal ? { renewalId: w.renewal.approvalId, expiresAt: w.renewal.expiresAt } : {}), ...(w.restartGrant ? { validUntil: w.restartGrant.validUntil } : {}),
        ...(w.blocked ? { blocked: w.blocked } : {}), ...(w.invalidated ? { invalidated: w.invalidated } : {}) })) } : {}),
    ...(run.quotaWaits ? { quotaWaits: run.quotaWaits.filter(wait => wait.releasedAtMs === undefined && run.bindings.some(row => row.identity.attemptId === wait.identity.attemptId)).map(wait => ({ taskId: wait.identity.taskId, since: wait.since, deadline: wait.deadline, resetsAtMs: !wait.resetBoundExceeded && wait.quota.resetsAtMs !== null && wait.quota.resetsAtMs > wait.since ? wait.quota.resetsAtMs : null, retryLimitReached: run.quotaWaits!.filter(row => row.identity.taskId === wait.identity.taskId).length > wait.maxResumes })) } : {}), revision: run.revision, ...(run.execution.recovery ? { recoveryMode: run.execution.recovery.mode } : {}), cancellationRequested: run.cancelRequested, state: run.state, graphSummary: summarizeTaskGraph(run.graph, run.progress),
    tasks: run.graph.tasks.map(task => ({ acceptance: deriveAcceptanceView(run, task.id, evaluations.find(row => row.identity.taskId === task.id)), taskBrief: projectTaskBrief(run, task.id), resultBrief: projectResultBrief(run.bindings.find(binding => binding.identity.taskId === task.id)?.identity.attemptId ?? null,
      { verdict: progress.get(task.id)!.phase === 'accepted' ? acceptedUnverified(progress.get(task.id)!) ? 'accepted-unverified' : 'accepted' : null,
        ...(progress.get(task.id)!.notAcceptedReason ? { reason: progress.get(task.id)!.notAcceptedReason } : {}) }), id: task.id, kind: task.kind, dependencies: taskDependencyIds(task), acceptanceCriteria: [...task.acceptanceCriteria], ...(task.inputs ? { inputs: task.inputs } : {}),
      profile: { id: run.execution.tasks.find(entry => entry.taskId === task.id)!.profile.id, version: run.execution.tasks.find(entry => entry.taskId === task.id)!.profile.version },
      ...(() => {
        const subscription = (workerTaskParameters(run.execution.tasks.find(entry => entry.taskId === task.id)!.profile.parameters) as Record<string, unknown> | undefined)?.['nativeSubscription']; // a tokenless worker's task base
        const parsed = workerEffortSchema.safeParse(subscription && typeof subscription === 'object' && !Array.isArray(subscription) ? (subscription as Record<string, unknown>)['reasoningEffort'] : undefined);
        return parsed.success ? { reasoningEffort: parsed.data } : {};
      })(),
      ...(() => { const agent = run.execution.tasks.find(entry => entry.taskId === task.id)!.agent; return agent ? { agent: { agentId: agent.agentId, revision: agent.revision, workClass: agent.workClass, standing: agent.standing, skills: agent.skills } } : {}; })(),
      ...(progress.get(task.id)!.workerCustody ? { workerCustody: progress.get(task.id)!.workerCustody } : {}),
      ...(progress.get(task.id)!.phase === 'reconciling' ? { custodyDisposition: progress.get(task.id)!.workerCustody?.state === 'released' ? 'released' as const : 'hold-manual' as const } : {}),
      phase: progress.get(task.id)!.phase, ...(progress.get(task.id)!.phase === 'evaluating' && progress.get(task.id)!.deferredExit ? { deferredExit: true } : {}),
      ...(projectTaskHandoffs(run, task.id, receipts).length ? { handoffs: projectTaskHandoffs(run, task.id, receipts) } : {}),
      ...(() => { const record = exclusions.find(row => run.bindings.some(binding => binding.identity.taskId === task.id && binding.identity.attemptId === row.identity.attemptId));
        return record ? { configExclusions: { count: record.count, entries: record.entries } } : {}; })(),
      ...(progress.get(task.id)!.notAcceptedReason ? { notAcceptedReason: progress.get(task.id)!.notAcceptedReason } : {}),
      ...(progress.get(task.id)!.unreconciledExitDeadline === undefined ? {} : { unreconciledExitDeadline: progress.get(task.id)!.unreconciledExitDeadline }),
      ...(progress.get(task.id)!.skippedReason ? { skippedReason: progress.get(task.id)!.skippedReason } : {}),
      ...(progress.get(task.id)!.decision ? { decision: progress.get(task.id)!.decision } : {}),
      ...(progress.get(task.id)!.acceptedEvidence ? { acceptedEvidence: progress.get(task.id)!.acceptedEvidence } : {}), ...(progress.get(task.id)!.acceptedCause ? { acceptedCause: progress.get(task.id)!.acceptedCause } : {}), unresolvedEffects: progress.get(task.id)!.unresolvedEffects,
      ...(progress.get(task.id)!.phase === 'cancelled' ? { cancellation: { reason: run.bindings.find(binding => binding.identity.taskId === task.id)?.observedKind === 'exited' ? 'exited-under-cancellation' : 'prevented-before-launch' } } : {}) })),
  });
}
