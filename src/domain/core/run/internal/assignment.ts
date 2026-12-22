import { z } from 'zod';
import { counterSchema, identitySchema } from '#domain/core/primitives/index.js';
import { exactModelIdSchema, REASONING_EFFORTS } from '#domain/core/provider-catalog/index.js';
import limits from './work-class-limits.json' with { type: 'json' };
/** Why a candidate was skipped: an admission refusal, an image refresh warning or the tier/role refusal (M3).
 * Bounded identifier; never free text. */
const reasonSchema = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/);
export const assignmentPolicyReferenceSchema = z.strictObject({ id: identitySchema, version: counterSchema.positive() }).readonly();
export const assignmentEffortSourceSchema = z.enum(['candidate', 'catalog', 'cli-default']);
const skip = z.strictObject({ index: counterSchema, channelId: identitySchema, modelId: exactModelIdSchema, reason: reasonSchema });
const legacySkip = skip.readonly();
const versionReason = z.enum(['WORKER_MODEL_CLI_TOO_OLD', 'WORKER_IMAGE_REFRESHING']);
export const workerCliSourceSchema = z.enum(['measured', 'recorded']);
const cliVersion = z.string().max(128).regex(/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/u).nullable();
export const workerCliSchema = z.strictObject({ taskId: identitySchema, cliVersion, source: workerCliSourceSchema.nullable() })
  .refine(row => row.source !== 'measured' || row.cliVersion !== null).readonly();
const versionSkip = skip.extend({ reason: versionReason, minCliVersion: z.string().max(64).regex(/^\d+\.\d+\.\d+$/u),
  cliVersion, source: workerCliSourceSchema })
  .refine(row => row.source === 'recorded' || row.cliVersion !== null).readonly();
export const workerAssignmentSkipSchema = z.union([legacySkip, versionSkip]);
/**
 * ATAMA-1 seal (owner ASS1, A1, A5): how the system chose a task's worker when the work input left the model open. Frozen with the Run next to
 * the compiled profile, whose pin stays the execution truth; this record is the audit of the choice: the WorkClass and its policy revision, the
 * candidate list (id, version) and the 0-based index taken, every earlier candidate with the reason it was skipped, and the catalog facts the
 * choice read (model row revision, its catalog revision, the scope's activation revision). `effort.source`: where the requested level came
 * from — the candidate's deviation, the catalog's vendor default, or none (the CLI's own default).
 */
const sealShape = { workClass: identitySchema, workClassRevision: identitySchema,
  candidatePolicy: assignmentPolicyReferenceSchema,
  candidateIndex: counterSchema, channelId: identitySchema, modelId: exactModelIdSchema,
  catalogRevision: identitySchema, modelRevision: counterSchema.positive(), activationRevision: counterSchema.positive(),
  effort: z.strictObject({ level: z.enum(REASONING_EFFORTS).nullable(), source: assignmentEffortSourceSchema }).readonly() };
const exactSealSchema = z.strictObject({ schemaVersion: z.literal(1), ...sealShape,
  skipped: z.array(legacySkip).max(limits.candidatesPerPolicy).readonly(),
}).refine(value => value.candidateIndex < limits.candidatesPerPolicy && value.skipped.length === value.candidateIndex
  && value.skipped.every((row, index) => row.index === index)).readonly();
/**
 * M3 seal v2: the choice was reached through a candidate SELECTOR (or after one). `candidateIndex` is the declared entry's position in the
 * list; `skipped` is every model tried before the choice, in order, each naming the entry it came from (an exact entry or one selector's
 * expansion, so one entry may skip several models). `selector` is present when the chosen entry is a selector: the tier/role registry
 * revision it read, how many models it expanded to, the chosen model's position in that expansion and the SHA-256 of the canonical
 * expansion (selector, registry revision, ordered exact ids), so the choice is auditable without the live registry. A choice that never
 * met a selector keeps the v1 seal, byte-identical to alpha.54.
 */
const expanded = z.strictObject({ schemaVersion: z.literal(2), ...sealShape,
  selector: z.strictObject({ roleRevision: identitySchema, expanded: counterSchema.positive().max(limits.expandedCandidatesPerPolicy), position: counterSchema,
    expansionDigest: z.string().regex(/^[a-f0-9]{64}$/) }).refine(value => value.position < value.expanded).readonly().optional(),
  skipped: z.array(legacySkip).max(limits.candidatesPerPolicy + limits.expandedCandidatesPerPolicy).readonly(),
});
const ordered = (value: Omit<z.infer<typeof expanded>, 'schemaVersion'>) => value.candidateIndex < limits.candidatesPerPolicy
  && value.skipped.every((row, index) => row.index <= value.candidateIndex && (index === 0 || value.skipped[index - 1]!.index <= row.index))
  && value.skipped.filter(row => row.index === value.candidateIndex).length === (value.selector?.position ?? 0);
const selectorSealSchema = expanded.refine(ordered).readonly();
/** v3 preserves expansion order, including exact choices, and carries every CLI comparison on its own skipped row. */
const versionSealSchema = expanded.extend({ schemaVersion: z.literal(3), skipped: z.array(workerAssignmentSkipSchema)
  .max(limits.candidatesPerPolicy + limits.expandedCandidatesPerPolicy).readonly() })
  .refine(value => ordered(value) && value.skipped.some(row => 'source' in row)
    && value.skipped.every(row => !versionReason.safeParse(row.reason).success || 'source' in row)).readonly();
export const workerAssignmentSchema = z.union([exactSealSchema, selectorSealSchema, versionSealSchema]);
export type WorkerAssignment = z.infer<typeof workerAssignmentSchema>;
export type WorkerAssignmentSkip = z.infer<typeof workerAssignmentSkipSchema>;
