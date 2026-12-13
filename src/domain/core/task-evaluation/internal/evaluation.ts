import { z } from 'zod';
import { quotaExhaustedSchema } from '#domain/core/worker-event/index.js';
import { evaluationAcceptanceSchema, inspectAcceptanceConclusion } from './acceptance.js';
import { modelUsageEvidenceSchema, readLegacyModelUsageEvidence } from '#domain/core/provider-catalog/index.js';
import { CodedError, persistedString, identitySchema, counterSchema } from '#domain/core/primitives/index.js';
import { attemptIdentitySchema, sameAttemptIdentity } from '#domain/core/attempt/index.js';
import { safeParseRun, evaluationCriterionSchema, STALL_CAUSES } from '#domain/core/run/index.js';
import { workerModelPinSchema, workerProviderSchema, workerNeedsInputSchema, workerReportEvidenceSchema, workerReportHold, workerReportRefusal } from '#domain/core/worker-event/index.js';
const modelText = persistedString(z.string().min(1).max(256));
/**
 * Worker model evidence of a pinned native attempt (WORKER-CURRENCY-2, owner rule A 2026-09-30; Jev 933e43f2, 58ffe1c9). Recorded with the
 * evaluation; present exactly when the Run's frozen profile pins a model. The verdict is the host-sealed comparison of worker-reported usage
 * with the pin (not provider attestation); `absent` evidence means no sealed log. Tasks without a pin carry no field (bytes unchanged).
 */
const legacyTaskEvaluationModelSchema = z.strictObject({ provider: workerProviderSchema, requested: workerModelPinSchema,
  init: modelText.nullable(), usage: z.array(modelText).max(16).readonly().nullable(),
  // The two session-start-name verdicts (owner K1/K2 2026-10-22) appear only on records of a `session-start-name` provider, the two
  // client-reported verdicts (owner Q4 2026-10-23) only on records of a `client-reported` provider.
  verdict: z.enum(['verified', 'substituted', 'unverified', 'start-name-matched', 'provider-chosen', 'client-reported', 'client-reported-mismatch']),
  unexpected: z.array(modelText).max(17).readonly(), evidence: z.enum(['sealed', 'absent']) });
/** Additive evidence contract. Missing capability is migrated only while reading pre-stamping records. */
export const taskEvaluationModelSchema = legacyTaskEvaluationModelSchema.extend({ evidenceCapability: modelUsageEvidenceSchema.optional() }).transform(model =>
  Object.freeze({ ...model, evidenceCapability: model.evidenceCapability ?? readLegacyModelUsageEvidence(model.provider) }));
export type TaskEvaluationModel = z.infer<typeof taskEvaluationModelSchema>;
export const taskEvaluationSchema = z.strictObject({ schemaVersion: z.literal(1), evaluationId: identitySchema,
  workerApprovalExpiryDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  quota: z.strictObject({ signal: quotaExhaustedSchema, channelId: modelText, evidenceDigest: z.string().regex(/^[a-f0-9]{64}$/), maxResumes: counterSchema, maxWaitMs: counterSchema.positive().optional() }).optional(),
  workerExit: workerNeedsInputSchema.optional(), acceptance: evaluationAcceptanceSchema.optional(),
  identity: attemptIdentitySchema, graphRevision: counterSchema.positive(), attemptRevision: counterSchema.positive(),
  sharedNotes: z.strictObject({ digest: z.string().regex(/^[a-f0-9]{64}$/), count: counterSchema.positive() }).optional(),
  handoff: z.discriminatedUnion('status', [z.strictObject({ status: z.literal('valid'), digest: z.string().regex(/^[a-f0-9]{64}$/) }), z.strictObject({ status: z.literal('invalid'), code: z.enum(['HANDOFF_ARTIFACT_MISMATCH', 'HANDOFF_INVALID']) })]).optional(),
  criteria: z.array(evaluationCriterionSchema).min(1).readonly(),
  /** Host-verified retained patch, not the worker's changedFiles report. The frozen workInput owns no-change policy. */
  workspaceChange: z.strictObject({ schemaVersion: z.literal(1), patchDigest: z.string().regex(/^[a-f0-9]{64}$/), changedFiles: counterSchema }).readonly().optional(), model: taskEvaluationModelSchema.optional(),
  /** R5 (owner D5a): host-read report status of a work task's clean exit; absent on legacy records, needs-input, quota and other exits. */
  report: workerReportEvidenceSchema.optional(),
  /** R3 (owner D4a/D5a): the application proved this Attempt retryable (settled, workspace-only); the run owner retries or fails it. */
  stall: z.strictObject({ cause: z.enum(STALL_CAUSES), backoffMs: counterSchema }).readonly().optional(),
  evidenceDigests: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(4).readonly().optional(),
  returnEvidence: z.strictObject({ kind: z.enum(['output', 'model-seal', 'workspace-patch', 'criterion-evidence']), digest: z.string().regex(/^[a-f0-9]{64}$/) }).readonly().optional(),
}).readonly();
/** Acceptance consequence: an undeclared model fails the attempt; an attempt with session-event model usage without a sealed
 * 'verified' verdict is held; attempts without per-model evidence stay accepted by their criteria, visibly unverified.
 * Session-start-name evidence (owner K1/K2 2026-10-22): a matched start name or a provider-chosen entry is accepted by its criteria with the
 * verdict visible (neither claims per-model usage); a start name that maps to another model fails like any substitution; a missing or
 * unrecorded start name is held — the CLI reported evidence the catalog cannot place, so it is never silently accepted.
 * Client-reported evidence (owner Q4 2026-10-23, worker-forgeable): a client-reported name is accepted by its criteria with the label visible; a
 * differing name is held for a human (never a fail on a forgeable name); a missing name stays accepted-unverified, as before the capability. */
export function taskModelConclusion(model: TaskEvaluationModel | undefined): 'fail' | 'unknown' | null {
  if (!model) return null;
  if (model.verdict === 'substituted') return 'fail';
  if (model.verdict === 'client-reported-mismatch') return 'unknown';
  if (model.evidenceCapability === 'client-reported') return null;
  if (model.evidenceCapability === 'session-start-name') return model.verdict === 'unverified' ? 'unknown' : null;
  return model.evidenceCapability === 'session-events' && model.verdict !== 'verified' ? 'unknown' : null;
}
export type TaskEvaluation = z.infer<typeof taskEvaluationSchema>;
export class TaskEvaluationError extends CodedError {
  constructor(override readonly code: 'TASK_EVALUATION_INVALID' | 'TASK_EVALUATION_STALE' | 'TASK_EVALUATION_NOT_READY' | 'TASK_EVALUATION_CRITERIA' | 'TASK_EVALUATION_PROFILE_MISMATCH' | 'OPERATION_EVIDENCE_OTHER_RUN') {
    super(code); this.name = 'TaskEvaluationError';
  }
}
/** Pure evidence binding only: it neither authenticates a Brain nor verifies artifacts nor accepts a Task.
 * Application/store must establish provenance and fresh attempt/Run evidence before an atomic transition.
 */
export function inspectTaskEvaluation(runInput: unknown, input: unknown) {
  const run = safeParseRun(runInput); const parsed = taskEvaluationSchema.safeParse(input);
  if (!run.success || !parsed.success) throw new TaskEvaluationError('TASK_EVALUATION_INVALID');
  const evaluation = parsed.data; const binding = run.data.bindings.find(value => value.identity.taskId === evaluation.identity.taskId);
  if (!binding || !sameAttemptIdentity(binding.identity, evaluation.identity) || evaluation.graphRevision !== run.data.graph.revision
    || evaluation.attemptRevision !== binding.observedRevision) throw new TaskEvaluationError('TASK_EVALUATION_STALE');
  const task = run.data.graph.tasks.find(value => value.id === evaluation.identity.taskId)!;
  const progress = run.data.progress.find(value => value.taskId === task.id)!;
  if (progress.decision?.reason === 'needs-input') throw new TaskEvaluationError('TASK_EVALUATION_NOT_READY');
  const returned = progress.phase === 'awaiting-decision' && evaluation.returnEvidence;
  if (returned && (!progress.decision!.evidenceDigests || !evaluation.evidenceDigests?.includes(returned.digest) || progress.decision!.evidenceDigests.includes(returned.digest)
    || (returned.kind === 'model-seal' && (evaluation.model?.verdict !== 'verified' || evaluation.model.evidence !== 'sealed')))) throw new TaskEvaluationError('TASK_EVALUATION_NOT_READY');
  if (run.data.cancelRequested || (progress.phase !== 'evaluating' && !returned) || progress.unresolvedEffects || binding.observedKind !== 'exited'
    || run.data.state.kind === 'terminal') throw new TaskEvaluationError('TASK_EVALUATION_NOT_READY');
  if (evaluation.returnEvidence && progress.phase !== 'awaiting-decision') throw new TaskEvaluationError('TASK_EVALUATION_NOT_READY');
  const byId = new Map(evaluation.criteria.map(value => [value.criterionId, value]));
  if (byId.size !== evaluation.criteria.length || byId.size !== task.acceptanceCriteria.length
    || task.acceptanceCriteria.some(id => !byId.has(id))) throw new TaskEvaluationError('TASK_EVALUATION_CRITERIA');
  const criteria = task.acceptanceCriteria.map(id => { const value = byId.get(id)!; return { ...value, evidenceIds: [...value.evidenceIds].sort() }; });
  const normalized = taskEvaluationSchema.parse({ ...evaluation, criteria });
  const profileGate = inspectAcceptanceConclusion(run.data, normalized);
  const gate = taskModelConclusion(normalized.model);
  if ((!task.workInput && (normalized.workspaceChange || normalized.report)) || (normalized.workerExit && normalized.report)) throw new TaskEvaluationError('TASK_EVALUATION_INVALID');
  // A stall names its exact cause: silence carries no report or patch evidence; a report cause is the report's own refusal.
  const stall = normalized.stall;
  if (stall && (normalized.workerExit || normalized.quota || (stall.cause === 'inactivity' ? normalized.report || normalized.workspaceChange
    || criteria.some(value => value.verdict !== 'unknown') : !normalized.report || workerReportRefusal(normalized.report) !== stall.cause))) throw new TaskEvaluationError('TASK_EVALUATION_INVALID');
  const change = task.workInput ? normalized.workspaceChange ? normalized.workspaceChange.changedFiles > 0 || task.workInput.noChangeAllowed === true ? 'pass' : 'fail' : 'unknown' : 'pass';
  // R5 floor (owner D5a), independent of any bound work class: a work task's clean exit without a valid report fails, typed.
  const reported = normalized.report ? workerReportRefusal(normalized.report) : null;
  const conclusion: 'pass' | 'fail' | 'unknown' = normalized.workerExit ? gate === 'fail' ? 'fail' : 'unknown' : reported || gate === 'fail' || profileGate === 'fail' || change === 'fail' || criteria.some(value => value.verdict === 'fail') ? 'fail'
    : gate === 'unknown' || profileGate === 'unknown' || change === 'unknown' || criteria.some(value => value.verdict === 'unknown') || (normalized.report && workerReportHold(normalized.report)) ? 'unknown' : 'pass';
  // One owner for the typed cause; the report reason precedes no-change (an unfinished worker often also leaves no patch).
  const notAcceptedReason = conclusion !== 'fail' ? undefined : reported ?? (change === 'fail' ? 'no-change-produced' as const : undefined);
  // Owner 266: an unconfirmed worker check outranks every other unknown cause, so its stricter person-only floor is never bypassed.
  const decisionReason = conclusion === 'unknown' && normalized.report ? workerReportHold(normalized.report) : null;
  return Object.freeze({ evaluation: normalized, conclusion, ...(notAcceptedReason ? { notAcceptedReason } : {}), ...(decisionReason ? { decisionReason } : {}) });
}
