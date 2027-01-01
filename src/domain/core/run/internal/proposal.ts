import { z } from 'zod';
import { identitySchema, counterSchema } from '#domain/core/primitives/index.js';
import { clientCommandIdSchema } from '#domain/core/primitives/index.js';
import { modelReferenceSchema } from '#domain/core/provider-catalog/index.js';
import { providerSpendBudgetSchema } from '#domain/core/provider-spend/index.js';
import { taskGraphSchema, taskResourceSchema } from '#domain/core/task-graph/index.js';
import { brainContributionSchema } from './brain.js';
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const proposalActorSchema = z.strictObject({ id: identitySchema, issuer: identitySchema, subject: identitySchema }).readonly();
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). D2b (owner 2026-10-18): a human's per-Run delivery intent, approved with the Run. One Run, one target (the queue's target ref shape);
 * `enqueue-accepted` lets the service submit the Run's accepted Attempts to that target, re-queue a parked/expired ticket by typed cause
 * and start the bounded re-attempt. Publish/adopt remain the human's terminal cards. Additive and optional within proposal v1. */
export const runDeliveryIntentSchema = z.strictObject({ target: taskResourceSchema, mode: z.literal('enqueue-accepted') }).readonly();
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type RunDeliveryIntent = z.infer<typeof runDeliveryIntentSchema>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const proposalPermissionSchema = z.strictObject({ kind: identitySchema, action: identitySchema, resourceId: identitySchema }).readonly();
/** Attribution is checked against the authenticated principal; a model receipt reference never grants authority. */
export const runProposalSchema = z.strictObject({ schemaVersion: z.literal(1), commandId: clientCommandIdSchema,
  proposalId: identitySchema, scopeId: identitySchema, runId: identitySchema, graph: taskGraphSchema,
  budgetCeiling: z.strictObject(providerSpendBudgetSchema.unwrap().shape).pick({ currency: true, limitMinorUnits: true }).readonly(),
  requiredPermissions: z.array(proposalPermissionSchema).max(256).readonly(),
  proposer: proposalActorSchema,
  delivery: runDeliveryIntentSchema.optional(),
  source: z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('human') }),
    z.strictObject({ kind: z.literal('model'), receipt: z.strictObject({ commandId: clientCommandIdSchema, invocationId: identitySchema,
      reference: modelReferenceSchema, responseDigest: digest }).readonly(), contribution: brainContributionSchema.optional() })]).readonly(),
}).readonly();
export type RunProposal = z.infer<typeof runProposalSchema>;
export type ProposalPermission = z.infer<typeof proposalPermissionSchema>;
/** What Run admission evaluates for a proposal, derived by the system from the validated graph and never from a proposer's list (live
 * 2026-10-18: a model's invented entries refused its plan). One `task/execute` per task: the only per-task gate whose resource is known now.
 * Run create is the create decision itself; reserve, attempt execute, pool and work-target use keep their own gates at the real action. */
export function deriveProposalPermissions(graph: RunProposal['graph']): readonly ProposalPermission[] {
  return Object.freeze(graph.tasks.map(task => Object.freeze({ kind: 'task', action: 'execute', resourceId: task.id })));
}
const permissionKey = (row: ProposalPermission) => JSON.stringify([row.kind, row.action, row.resourceId]);
/** The proposer's entries outside the derived set, each shown once: advisory on the card, never evaluated as a requirement and never a grant. */
export function advisoryProposalPermissions(declared: readonly ProposalPermission[], graph: RunProposal['graph']): readonly ProposalPermission[] {
  const seen = new Set(deriveProposalPermissions(graph).map(permissionKey));
  return Object.freeze(declared.filter(row => { const key = permissionKey(row); if (seen.has(key)) return false; seen.add(key); return true; }));
}
/** Kind/action rows a proposal entry may name: the policy vocabulary plus the registry's declared proposal permissions. */
export type ProposalPermissionCatalog = readonly Readonly<{ kind: string; actions: readonly string[] }>[];
export const isRecognisedProposalPermission = (row: ProposalPermission, catalog: ProposalPermissionCatalog): boolean =>
  catalog.some(entry => entry.kind === row.kind && entry.actions.includes(row.action));
/** Owner 373 (2026-12-25): the limits of a Run's work permit, composed by the system (never by a proposer) and sealed in the Run-create card a person
 * answers. It covers this Run's own `tasks`, of the sealed `workClasses` only (owner 375), onto one registered target, under one exact rule, until `expiresAt`; the grantor is read from the
 * consumed approval, never stored here. A union so another delivery target can add its own member. Absent = every delivery asks. */
export const runWorkPermitSchema = z.discriminatedUnion('kind', [z.strictObject({ schemaVersion: z.literal(1), kind: z.literal('target-queue'),
  target: taskResourceSchema, tasks: z.array(identitySchema).min(1).max(256).readonly(), workClasses: z.array(identitySchema).min(1).max(16).readonly(),
  /** Every class that had to be covered: the parts' own and the registered ones of their task kinds. A setting that stops covering one stops the permit. */ requiredClasses: z.array(identitySchema).min(1).max(16).readonly(),
  maxFiles: counterSchema.positive(), maxLines: counterSchema.positive(), maxBytes: counterSchema.positive(),
  /** Base-advanced re-attempts of one part, as the setting said when the card was made; a later setting can lower it, never raise it. */ reattempts: counterSchema,
  /** How many always-ask patterns the person had added when the card was made (absent = none); the card says it. */ addedPlaces: counterSchema.positive().optional(),
  rule: z.strictObject({ id: identitySchema, version: counterSchema.positive(), digest }).readonly(), expiresAt: counterSchema.positive(),
  /** The installation's permit epoch when the card was made; a restore from a backup ends it. Absent = made by an older version: every delivery asks. */ epoch: digest.optional() }).readonly()]);
export type RunWorkPermit = z.infer<typeof runWorkPermitSchema>;
/** Trusted deterministic admission basis, retained by the Run and its sealed decision. Never accepted by run create ingress. */
export const runProposalBindingSchema = z.strictObject({ schemaVersion: z.literal(1), proposalId: identitySchema, digest,
  budgetCeiling: runProposalSchema.unwrap().shape.budgetCeiling,
  requiredPermissions: z.array(proposalPermissionSchema).max(256).readonly(),
  /** The approved intent and the human who granted it (the verified human proposer); the service acts as that human's service principal. */
  delivery: runDeliveryIntentSchema.unwrap().extend({ grantedBy: proposalActorSchema }).strict().readonly().optional(),
  permit: runWorkPermitSchema.optional(),
  /** Owner 373: why the turned-on setting gave this job no permit, for its card. `paths`, `target` = the card cannot show every covered path, or the target's name, whole. */
  permitOmitted: z.enum(['paths', 'target']).optional(),
  /** Owner 375: who stood behind the proposal when it was first recorded, from the service's own reading of the calling process, never from the
   * proposal. Only written while start permits are on; absent = not known, so the start asks. */
  origin: z.enum(['person-witnessed', 'marked-automation', 'no-person-witness']).optional(),
  admission: z.strictObject({ registryRevision: identitySchema, registryDigest: digest, standingAdmission: z.boolean(),
    /** S8-1b: the agents the system selected when the proposal was recorded (re-derived at admission; a changed active agent needs the card). */
    agents: z.array(z.strictObject({ taskId: identitySchema, agentId: identitySchema, revision: counterSchema.positive(), standing: z.enum(['active', 'candidate']) }).readonly()).max(256).readonly().optional(),
    /** `run-ceiling`: the approved limit also stops new paid calls while the job runs. `admission-check-only`: an older card, which said it does not. */
    budgetSemantics: z.enum(['run-ceiling', 'admission-check-only', 'not-metered']).optional(), spendingDigest: digest.optional(),
    budget: z.strictObject({ budgetId: identitySchema, budgetRevision: counterSchema.positive(), checkpointDigest: digest,
      remainingMinorUnits: counterSchema, checkedAt: counterSchema, source: z.literal('configured').optional() }).readonly().nullable(),
  }).refine(value => (value.budgetSemantics === 'not-metered') === (value.budget === null)).readonly().nullable(),
}).readonly();
export type RunProposalBinding = z.infer<typeof runProposalBindingSchema>;
