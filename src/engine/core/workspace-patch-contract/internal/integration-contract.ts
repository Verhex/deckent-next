import { persistedString, clientCommandIdSchema, attemptIdentitySchema, identitySchema } from '#domain/index.js';
import { z } from 'zod';
import { artifactReceiptSchema } from '#capabilities/index.js';
import type { PatchFile, WorkspacePatch } from './contract.js';
export const integrationCommandSchema = z.strictObject({ schemaVersion: z.literal(1), commandId: clientCommandIdSchema,
  identity: attemptIdentitySchema, replacesCommandId: identitySchema.optional(), proposal: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{20}$/) }).readonly();
export type IntegrationCommand = z.infer<typeof integrationCommandSchema>;
/** The accepted patches a part was built on: every content they wrote to a path, in their order (null = deleted), and what each path they touched held when this part's
 * worker started. `left` null = one of those patches cannot be read, so nothing proves that they are on a branch. `undone`: the paths they changed that stand in this
 * part's result as at the Run's first base (`first`), so its patch does not name them; `written` = what the starts put there. */
export interface PatchStarts { readonly written: ReadonlyMap<string, readonly (PatchFile | null)[]>; readonly left: ReadonlyMap<string, PatchFile | null> | null;
  /** Display only. A recorded direct start supplied this exact file in its own declared scope. */
  readonly inherited?: readonly Readonly<{ task: string; path: string }>[];
  readonly held?: readonly WorkspacePatch[];
  readonly undone?: ReadonlyMap<string, Readonly<{ first: PatchFile | null; written: readonly (PatchFile | null)[] }>> }
/** A patch as it applies on one base commit: what a card shows, a permit measures and the delivery writes. `startsProven`: its starts are really on that commit. */
export interface EffectivePatch {
  readonly inherited?: PatchStarts['inherited'];
  readonly patch: WorkspacePatch; readonly startsProven: boolean; readonly merged?: true;
  /** Candidate-local evidence for changes omitted because the target already holds them, and for reversals of accepted starts. */
  readonly alreadyPresent?: ReadonlyMap<string, PatchFile | null>;
  /** Local permissions proven by the previous writer, checked again under the checkout lock. */
  readonly permissions?: ReadonlyMap<string, number>;
  readonly reversals?: ReadonlyMap<string, PatchFile | null>;
}
export interface IntegrationObservation { readonly baseRef?: string; readonly digest: string; readonly source: string; readonly head: string; /** For a patch with starts, account for those already on `head`. */ readonly effective?: EffectivePatch }
const manifestFields = { kind: z.literal('integration-candidate'),
  command: integrationCommandSchema, patch: artifactReceiptSchema, observation: z.string().regex(/^[a-f0-9]{64}$/),
  workspace: persistedString(z.string().min(1)), snapshotDigest: z.string().regex(/^[a-f0-9]{64}$/),
  application: z.literal('candidate-only') };
const oid = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
export const integrationManifestSchema = z.discriminatedUnion('schemaVersion', [z.strictObject({ schemaVersion: z.literal(1), ...manifestFields }),
  z.strictObject({ schemaVersion: z.literal(2), ...manifestFields, baseCommit: oid, effectiveBaseCommit: oid })]).readonly();
export type IntegrationManifest = z.infer<typeof integrationManifestSchema>;
export const integrationIntentSchema = z.strictObject({ schemaVersion: z.literal(1), command: integrationCommandSchema,
  patch: artifactReceiptSchema, observation: z.string().regex(/^[a-f0-9]{64}$/),
  actor: z.strictObject({ id: identitySchema, issuer: identitySchema, subject: identitySchema }) }).readonly();
export type IntegrationIntent = z.infer<typeof integrationIntentSchema>;
export interface IntegrationRecord { readonly intent: IntegrationIntent; readonly manifest: z.infer<typeof artifactReceiptSchema> | null }
export interface IntegrationStore {
  claimIntegration(intent: IntegrationIntent): Promise<{ readonly acquired: boolean; readonly record: IntegrationRecord }>;
  finishIntegration(intent: IntegrationIntent, manifest: z.infer<typeof artifactReceiptSchema>): Promise<void>;
}
export interface IntegrationTarget {
  observe(patch: WorkspacePatch): Promise<IntegrationObservation>;
  /** Resolve deferred overlaps on the observed base before claiming a durable candidate. */
  preflight?(patch: WorkspacePatch, head: string): Promise<EffectivePatch | null>;
  prepare(intent: IntegrationIntent, patch: WorkspacePatch): Promise<IntegrationManifest>;
  verify(manifest: IntegrationManifest, patch: WorkspacePatch): Promise<void>;
  /** The patch as it applies on this candidate's own base (without one: on the target as it is now), read within a card's time bound counted from `since` (absent: the ordinary Git bound); null = it has no starts and applies as it is. */
  effective?(manifest: IntegrationManifest | null, patch: WorkspacePatch, since?: number): Promise<EffectivePatch | null>;
}
