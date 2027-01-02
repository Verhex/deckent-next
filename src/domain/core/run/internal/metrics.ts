import { z } from 'zod';
import { persistedString, counterSchema, identitySchema } from '#domain/core/primitives/index.js';
import { exactModelIdSchema, modelUsageEvidenceSchema, workerEffortSchema } from '#domain/core/provider-catalog/index.js';
import { assignmentEffortSourceSchema, assignmentPolicyReferenceSchema } from './assignment.js';
/** DECKENT-METRICS is evidence metadata, never an acceptance command or a new state writer.
 * Each row is attributed to an exact scoped Attempt; a Run incomplete observation is explicitly distinguished from a Task result. */
const digestSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const measuredCostSchema = z.strictObject({ basis: z.literal('measured-tariff'),
  amountUsdNanos: persistedString(z.string().regex(/^(0|[1-9][0-9]*)$/).max(128)), tariffDigest: digestSchema,
}).readonly();
const common = {
  identity: z.strictObject({ scopeId: identitySchema, runId: identitySchema, taskId: identitySchema, attemptId: identitySchema }).readonly(),
  workClass: identitySchema.nullable(), policyRevision: identitySchema.nullable(),
  profileVersion: counterSchema.positive().nullable(), skillSetDigest: digestSchema.nullable(),
  model: z.strictObject({ channelId: identitySchema, modelId: exactModelIdSchema }).readonly().nullable(),
  durationMs: counterSchema.positive().nullable(), cost: measuredCostSchema.nullable(),
  attemptSequence: counterSchema.positive(),
  evidenceReferences: z.array(z.strictObject({ id: identitySchema, digest: digestSchema }).readonly()).max(1024).readonly(),
};
const consistent = (value: { workClass: string | null; policyRevision: string | null; evidenceReferences: readonly { id: string }[] }) =>
  (value.workClass === null) === (value.policyRevision === null) && new Set(value.evidenceReferences.map(row => row.id)).size === value.evidenceReferences.length;
const legacyMetricsSchema = z.strictObject({ schemaVersion: z.literal(1), ...common,
  outcome: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('task'), status: z.enum(['accepted', 'failed', 'awaiting-decision']) }),
    z.strictObject({ kind: z.literal('run'), status: z.literal('incomplete') }),
  ]).readonly(),
}).refine(consistent).readonly();
/** S8-1b (S8-DESIGN §4 fold B): why a failed task row failed, from the sealed evaluation, dispatch and lifecycle write only. The first three are
 * attributable to the worker/agent; every other value is its own bucket that no aggregation rule reads (a crash never counts against an agent). */
export const FAILURE_CAUSES = ['criteria-failed', 'worker-report-failed', 'human-rejected', 'infra', 'model', 'dependency', 'policy', 'operator', 'unattributed'] as const;
/** What the verdict rests on (law 1): the installed evaluators' evidence kinds plus a human decision; `unknown` for an unlisted evaluator. */
export const METRIC_EVIDENCE_KINDS = ['exit-code', 'human-decision', 'operation-record', 'harness-readback', 'independent-review', 'unknown'] as const;
const label = persistedString(z.string().min(1).max(64));
/** ATAMA-0 v2 (owner A1/A5, ASS1): effort, the worker-reported model with its evidence label (a report, never provider attestation),
 * container duration, evidence kinds, rubric score, human decisions and quota parks. One current row per (Task, Attempt, outcome kind)
 * is a ledger invariant; replay of a producer is byte-identical. */
const currentMetricsSchema = z.strictObject({ schemaVersion: z.literal(2), ...common,
  effort: workerEffortSchema.nullable(),
  actualModel: z.strictObject({ reported: persistedString(z.string().min(1).max(256)).nullable(), verdict: label, evidence: z.enum(['sealed', 'absent']),
    capability: modelUsageEvidenceSchema }).readonly().nullable(),
  outcome: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('task'), status: z.enum(['accepted', 'failed', 'awaiting-decision']), decision: z.enum(['system', 'human']) }),
    z.strictObject({ kind: z.literal('run'), status: z.literal('incomplete') }),
    z.strictObject({ kind: z.literal('quota-park'), channelId: persistedString(z.string().min(1).max(256)) }),
  ]).readonly(),
  evidenceKinds: z.array(z.enum(METRIC_EVIDENCE_KINDS)).max(METRIC_EVIDENCE_KINDS.length).readonly(),
  acceptanceScore: z.number().finite().min(0).max(1).nullable(),
  /** ATAMA-1: how the system chose this Attempt's worker (from the Run's sealed assignment); absent for a pinned model and on earlier rows. */
  assignment: z.strictObject({ candidatePolicy: assignmentPolicyReferenceSchema, candidateIndex: counterSchema,
    workClassRevision: identitySchema, catalogRevision: identitySchema, modelRevision: counterSchema.positive(), activationRevision: counterSchema.positive(),
    effortSource: assignmentEffortSourceSchema }).readonly().optional(),
  /** S8-1b: the agent revision of the Run's frozen task (never the live catalog); absent without an agent and on earlier rows. */
  agent: z.strictObject({ agentId: identitySchema, revision: counterSchema.positive() }).readonly().optional(),
  failureCause: z.enum(FAILURE_CAUSES).optional(),
}).refine(value => consistent(value) && (value.failureCause === undefined || (value.outcome.kind === 'task' && value.outcome.status === 'failed'))
  && (!value.evidenceKinds.includes('independent-review') || (value.evidenceKinds.length === 1 && value.outcome.kind === 'task'
    && value.outcome.status === 'accepted' && value.outcome.decision === 'system' && value.agent !== undefined
    && ['dispatch-output', 'reviewed-output'].every(id => value.evidenceReferences.some(ref => ref.id === id))))
  && new Set(value.evidenceKinds).size === value.evidenceKinds.length
  && value.evidenceKinds.every((kind, index) => index === 0 || value.evidenceKinds[index - 1]! < kind)).readonly();
export const deckentMetricsSchema = z.union([legacyMetricsSchema, currentMetricsSchema]);
export type DeckentMetrics = z.infer<typeof deckentMetricsSchema>;
export type CurrentDeckentMetrics = z.infer<typeof currentMetricsSchema>;
const measurementsSchema = z.strictObject({ startedAtMs: counterSchema.nullable().optional(), endedAtMs: counterSchema.nullable().optional(),
  cost: measuredCostSchema.nullable().optional(),
  /** A human decision row carries the duration its system row already measured; it is never combined with a clock interval. */
  carriedDurationMs: counterSchema.positive().nullable().optional(),
}).readonly();
export type DeckentMetricsMeasurements = z.infer<typeof measurementsSchema>;
/** No clock, tariff lookup or inferred acceptance here. Caller supplies canonical result/custody and pinned measurements.
 * Missing, equal or reversed clock intervals remain null; exact monetary zero requires an explicit measured-tariff record.
 * New rows are always v2; v1 rows stay readable and are never rewritten. */
export function deriveDeckentMetrics(input: Omit<CurrentDeckentMetrics, 'schemaVersion' | 'durationMs' | 'cost'>,
  measurements: DeckentMetricsMeasurements = {}): CurrentDeckentMetrics {
  const measured = measurementsSchema.parse(measurements);
  const { startedAtMs, endedAtMs } = measured;
  const durationMs = startedAtMs != null && endedAtMs != null && endedAtMs > startedAtMs ? endedAtMs - startedAtMs : measured.carriedDurationMs ?? null;
  return currentMetricsSchema.parse({ ...input, schemaVersion: 2, durationMs, cost: measured.cost ?? null,
    evidenceKinds: [...new Set(input.evidenceKinds)].sort(),
    evidenceReferences: [...input.evidenceReferences].sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0) });
}
