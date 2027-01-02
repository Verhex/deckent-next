import { workerCliFact } from '#engine/core/model-activation/index.js';
import { workerCliSchema, WORK_CLASS_LIMITS, workerAssignmentSkipSchema, NATIVE_CLI_WORKER_ADAPTER_ID, identitySchema, persistedInteger, readWorkerModelPin, workerModelPinSchema, workerFinalReportResultSchema, TASK_NOT_ACCEPTED_REASONS, type RunSnapshot, type WorkerFinalReportResult } from '#domain/index.js';
import { displayWorkText, redactSensitive, terminalSafeText } from '#platform/index.js';
import { z } from 'zod';
const text = z.string();
const safe = (value: string) => redactSensitive(terminalSafeText(value)), work = (value: string) => displayWorkText(terminalSafeText(value));
export const unchangedCommandId = (value: string) => identitySchema.safeParse(value).success && safe(value) === value;
const profileSchema = z.strictObject({ id: text, version: persistedInteger().positive() }).readonly();
const contextRefSchema = z.strictObject({ id: text, version: persistedInteger().positive(), sha256: text.regex(/^[a-f0-9]{64}$/) }).readonly();
/** Human read projections only. No prompt parsing, live catalog lookup, inferred business purpose or transition authority. */
/** `title`: the Brain-authored work-input title (M1, ≤240 bytes), present only when the task carries one; the strip and windows prefer it. */
export const taskBriefSchema = z.strictObject({ schemaVersion: z.literal(1), task: text.nullable(), title: text.optional(), scopePaths: z.array(text).readonly().nullable(),
  acceptance: text.nullable(), criteria: z.array(z.strictObject({ id: text, description: text, evaluator: profileSchema }).readonly()).readonly(),
  workerCli: workerCliSchema.optional(),
  cliSkips: z.strictObject({ subscription: z.boolean(), rows: z.array(workerAssignmentSkipSchema).max(WORK_CLASS_LIMITS.candidatesPerPolicy + WORK_CLASS_LIMITS.expandedCandidatesPerPolicy).readonly() }).readonly().optional(),
  profile: profileSchema.nullable(), model: workerModelPinSchema.nullable(), effort: text.nullable(), contextRefs: z.array(contextRefSchema).readonly(),
}).readonly();
export type TaskBrief = z.infer<typeof taskBriefSchema>;
export function recordedCliWarnings(facts: readonly (TaskBrief['workerCli'])[]) {
  return facts.flatMap(row => row?.source === 'recorded'
    ? [{ code: 'WORKER_CLI_VERSION_RECORDED' as const, taskId: row.taskId, cliVersion: row.cliVersion }] : []);
}
const briefEvaluationSchema = z.strictObject({ verdict: z.enum(['accepted', 'accepted-unverified', 'rejected', 'unknown', 'pending']).nullable(),
  reason: z.enum(TASK_NOT_ACCEPTED_REASONS).optional() }).readonly();
const deliveryReceiptFields = { state: z.enum(['integrating', 'integrated', 'delivering', 'delivered', 'adopting', 'adopted', 'rolling-back', 'rolled-back']),
  commit: text.nullable(), commandId: text.nullable().optional(), targetRef: text.nullable().optional() };
const deliveryModes = { schemaVersion: z.literal(2), application: z.enum(['working-tree', 'reference-only']) }; // Alpha.64 writes v2 when the Run's retained source proves its mode.
const deliveryReceipts = [z.strictObject(deliveryReceiptFields), z.strictObject({ ...deliveryReceiptFields, ...deliveryModes })] as const;
const history = { receipts: z.array(z.union(deliveryReceipts).readonly()).readonly().optional() };
const briefDeliverySchema = z.union([deliveryReceipts[0].extend(history), deliveryReceipts[1].extend(history)]).readonly();
/** Failed tests of a failed verification attempt, read from its retained output under the read-output decision: the true count and the first names only. */
const briefFailedTestsSchema = z.strictObject({ count: persistedInteger().nonnegative(), names: z.array(text).readonly(), truncated: z.boolean() }).readonly();
export const resultBriefSchema = z.strictObject({ schemaVersion: z.literal(1), attemptId: text.nullable(), claimLabel: z.literal('CLAIM'),
  report: workerFinalReportResultSchema.nullable(), evaluation: briefEvaluationSchema,
  preflight: z.enum(['version', 'failed']).optional(), secretRefusal: z.strictObject({ code: z.literal('WORKER_TREE_SECRET_REFUSED'), paths: text }).readonly().optional(),
  /** Run receipt, not proof this worker's patch landed. */ runDelivery: briefDeliverySchema.nullable(), openIssues: z.array(text).readonly().nullable(),
  verificationFor: identitySchema.optional(), failedTests: briefFailedTestsSchema.optional(), deliveryOutlook: z.enum(['none', 'patch-not-prepared', 'awaiting-delivery']).optional(),
  /** BeUser M-33 (additive; the outlook keeps its wire values): a person set this awaiting patch aside, or the set-aside records could not be read (typed code). */
  setAside: z.literal(true).optional(), /** The job has a delivery permit, so this accepted part is delivered while its Run has not ended, or ended without every part. */ beforeEnd: z.literal(true).optional(), dismissalUnread: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/u).optional(),
}).readonly();
export type ResultBrief = z.infer<typeof resultBriefSchema>;
export function projectTaskBrief(run: RunSnapshot, taskId: string): TaskBrief {
  const definition = run.graph.tasks.find(task => task.id === taskId)!, input = definition.workInput, execution = run.execution.tasks.find(task => task.taskId === taskId), profile = execution?.profile;
  const rows = execution?.assignment?.skipped.filter(row => row.reason === 'WORKER_MODEL_CLI_TOO_OLD' || row.reason === 'WORKER_IMAGE_REFRESHING');
  const delivery = (profile?.parameters as { nativeSubscription?: { promptDelivery?: { schemaVersion?: number; segments?: unknown[] } } } | undefined)?.nativeSubscription?.promptDelivery;
  const refs = delivery?.schemaVersion === 1 && Array.isArray(delivery.segments) ? delivery.segments.flatMap(segment => {
    const part = z.looseObject({ kind: z.literal('context'), ...contextRefSchema.unwrap().shape }).safeParse(segment);
    return part.success ? [{ id: safe(part.data.id), version: part.data.version, sha256: part.data.sha256 }] : [];
  }) : [];
  const pin = profile ? readWorkerModelPin(profile.parameters)?.pin : null;
  const model = pin ?? input?.model ?? null;
  return taskBriefSchema.parse({ schemaVersion: 1, task: input ? work(input.task) : null, ...(input?.title ? { title: work(input.title) } : {}), scopePaths: input?.scope.paths.map(safe) ?? null,
    acceptance: input ? work(input.acceptance) : null, criteria: run.graph.criterionDefinitions.filter(item => definition.acceptanceCriteria.includes(item.id))
      .map(item => ({ id: safe(item.id), description: work(item.description), evaluator: { id: safe(item.evaluator.id), version: item.evaluator.version } })),
    ...(execution && profile?.adapter.id === NATIVE_CLI_WORKER_ADAPTER_ID && { workerCli: workerCliFact(execution) }),
    ...(rows?.length && { cliSkips: { subscription: profile?.adapter.id === NATIVE_CLI_WORKER_ADAPTER_ID, rows } }),
    profile: profile ? { id: safe(profile.id), version: profile.version } : null,
    model: model ? { channelId: safe(model.channelId), modelId: safe(model.modelId), auxiliaryModelIds: model.auxiliaryModelIds.map(safe) } : null,
    effort: input?.effort ?? null, contextRefs: refs });
}
export function projectResultBrief(attemptId: string | null, evaluation: ResultBrief['evaluation'], report: WorkerFinalReportResult | null = null,
  runDelivery: ResultBrief['runDelivery'] = null, extra: Pick<ResultBrief, 'preflight' | 'secretRefusal' | 'verificationFor' | 'failedTests' | 'deliveryOutlook' | 'beforeEnd' | 'setAside' | 'dismissalUnread'> = {}): ResultBrief {
  const scrubField = (key: string, leaf: unknown): unknown => key === 'commandId' && typeof leaf === 'string' && !unchangedCommandId(leaf) ? '[REDACTED]' : scrub(leaf);
  const scrub = (value: unknown): unknown => typeof value === 'string' ? safe(value) : Array.isArray(value) ? value.map(scrub)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, leaf]) => [key, scrubField(key, leaf)])) : value;
  const claim = report ? workerFinalReportResultSchema.parse(scrub(report)) : null;
  return resultBriefSchema.parse({ schemaVersion: 1, attemptId, claimLabel: 'CLAIM', report: claim, evaluation,
    runDelivery: runDelivery ? scrub(runDelivery) : null, openIssues: claim?.status === 'reported' ? claim.report.openIssues : null,
    ...extra, ...(extra.failedTests ? { failedTests: scrub(extra.failedTests) } : {}) });
}
