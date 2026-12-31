import { persistedString, persistedUuid, clientCommandIdSchema, identitySchema } from '#domain/core/primitives/index.js';
import { z } from 'zod';
import { exactModelIdSchema, modelReferenceSchema } from '#domain/core/provider-catalog/index.js';

/**
 * `models.connect` (T4-B, owner 2026-10-08 D2): one governed operation, one typed contract for the CLI (`deckent models connect`), the SDK
 * (`connectModel`), MCP (`connect_model`) and the terminal (`/provider` → model). From a connection kind of the provider-connect registry and a
 * model it declares the model (packaged catalog seed, exact vendor ids), writes the scope's invocation profile (endpoint preset, the connection's
 * secret NAME as `credentialRef`, published tariff where the adapter carries one, limits, binding digest) and activates it — every write on its
 * existing governed path (config writer with policy and approval, ledger catalog register, chat activation), each with its own decision and
 * audit, plus one `model-connect` audit record. The command/result never carries a key value; seedless discovery resolves the stored key only
 * behind the configured HTTPS reader, before these writes.
 */
export const MODEL_CONNECT_OPERATION_ID = 'models.connect';
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const MODEL_CONNECT_SCHEMA_VERSION = 1;
/** Leaves room for the derived step ids (`<commandId>.profile.global` …) inside the identity bound. */
const commandIdSchema = clientCommandIdSchema.refine(value => value.length <= 192);
const absolutePath = persistedString(z.string().min(2).max(4096)).refine(value => value.startsWith('/') && !value.includes('\0'));
export const modelConnectCommandSchema = z.strictObject({
  schemaVersion: z.literal(MODEL_CONNECT_SCHEMA_VERSION),
  commandId: commandIdSchema,
  scopeId: identitySchema,
  /** The registry kind id (`anthropic-api`, `openai-compatible`, …): data, never a free vendor name. */
  connection: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/u),
  /** The address, only where the kind takes one (a chosen list row or a validated new address); null = the kind's own. */
  endpoint: persistedString(z.string().min(1).max(2048)).nullable().prefault(null),
  /** An exact API id from the kind's seed or freshly read endpoint list, or a previously declared exact catalog reference. */
  model: z.union([z.strictObject({ nativeId: exactModelIdSchema }), z.strictObject({ reference: modelReferenceSchema }), z.strictObject({ pull: z.literal('available') })]),
  subscription: z.strictObject({ newAccount: z.boolean().optional(), connectionId: persistedUuid().optional(), apiContinuation: modelReferenceSchema.nullable().optional() }).readonly().optional(),
  workspaceId: z.string().regex(/^wrkspc_[A-Za-z0-9]{1,120}$/u).optional(),
  /** S3-3, a CLI kind only (additive): the absolute executable and login directory (absent: the first in PATH; s3c the Brain's own login dir). */
  cli: z.strictObject({ executable: absolutePath.optional(), configDir: absolutePath.optional() }).readonly().optional(),
  /** S3-3 delegated-use consent (owner Q-H3), written only by the person: who besides them may spend the login. Absent keeps it; [] withdraws it. */
  delegate: z.array(z.enum(['ai', 'system'])).max(2).readonly().optional(),
}).readonly();
export type ModelConnectCommand = z.infer<typeof modelConnectCommandSchema>;

export type ModelConnectStepState = 'written' | 'present' | 'skipped';
export type ModelConnectResult = Readonly<{
  schemaVersion: 1; operation: typeof MODEL_CONNECT_OPERATION_ID; commandId: string; scopeId: string; connection: string;
  status: 'connected' | 'approval-pending';
  reference: z.infer<typeof modelReferenceSchema>;
  models?: readonly Readonly<{ nativeId: string; reference?: z.infer<typeof modelReferenceSchema>; code?: string } & (
    { state: 'connected'; delegate?: readonly ('ai' | 'system')[] } | { state: 'unpriced' | 'notOnKey' | 'notInCatalog' }
    | { state: 'inactive'; remainingDelegate?: readonly ('ai' | 'system')[] }
    | { state: 'cliTooOld'; version: string; minimum: string; remainingDelegate: readonly ('ai' | 'system')[] }
  )>[];
  /** The secret NAME the profile reads (`credentialRef`), never a value; null = no key is sent (a keyless or plain-http local server). */
  credentialRef: string | null;
  /** Whether that name is in the secret store now (null: the store was not listed). */
  keyStored: boolean | null;
  steps: Readonly<{ catalog: ModelConnectStepState; declaration: ModelConnectStepState; profile: ModelConnectStepState; activation: ModelConnectStepState;
    /** Models of this scope whose activation was carried to the new catalog revision (their bindings unchanged). */
    carried: number }>;
  /** Models of this scope that were active under the replaced catalog revision and could NOT be carried (with the typed reason): they need a
   * fresh activation (`deckent models activate`); every other step still completed. */
  notCarried: readonly Readonly<{ reference: z.infer<typeof modelReferenceSchema>; code: string }>[];
  /** K5 (owner 2026-10-08, Jev e3dcf2eb): the models whose activation was carried (`steps.carried` of them), shown in the result window. */
  carriedModels: readonly z.infer<typeof modelReferenceSchema>[];
  /** K4 (owner 2026-11-27), a completed connect only (additive, never stored): other models of the connected channel still active in this scope at an older
   * catalog revision (e.g. an earlier connect stopped before carrying them; the cause is not known), with the values `deckent models activate` takes. This
   * run did not plan them, so they are never in `notCarried`, and it does not carry them. Absent when there is none. */
  staleActivations?: readonly Readonly<{ reference: z.infer<typeof modelReferenceSchema>; activationRevision: number; bindingDigest: string; catalogRevision: string }>[];
  /** `published`: the profile carries the vendor's published tariff; `unmetered`: the adapter takes only a zero-rate tariff, spend is not metered. */
  tariff: 'published' | 'unmetered';
  /** İ-12 (owner 2026-10-25), a connected `published` model only (additive): whether the scope has a budget for its priced turns — `present`, `missing`
   * (Budget: 0 USD; priced turns stay refused until the person sets one) or `unknown` (not readable for this caller, with the typed code). */
  budget?: Readonly<{ state: 'present' | 'missing' | 'unknown'; code?: string }>;
  /** S3-3, a CLI kind only: the connected login directory (s3c `owned`: the Brain's own) and who besides the person may spend it (empty: nobody). A pull reports the union on connected models and lists each grant when they differ. */
  cli?: Readonly<{ configDir: string; owned?: boolean; delegate: readonly ('ai' | 'system')[]; governedUse?: 'outside-installation' }>;
  /** Owner 2026-10-31, a headless worker kind only (additive): the worker model activation; `image-required` = no admitted worker image for at least one
   * connected model, so it was connected for one-shot model calls only. */
  worker?: 'written' | 'present' | 'image-required';
  /** The pending approval that stopped the run (the same command continues after it is allowed). */
  approval: Readonly<{ approvalId: string; keyPath: string; layer: 'project' | 'global' }> | null;
  /** The running service against the configuration on disk (restart-apply sections): `stale` = restart to apply; null = not asked. */
  service: 'current' | 'stale' | 'unknown' | 'stopped' | null;
}>;

/** Personal subscription lifecycle, composed by the connection adapter; never an authentication credential. */
export type SubscriptionConnectionRequest = Readonly<{ scopeId: string; operation: 'prepare' | 'connect' | 'login' | 'logout' | 'usage';
  /** Continues a connect that waited for approval: the approval names this command. */ commandId?: string;
  newAccount?: boolean; connectionId?: string; delegate?: readonly ('ai' | 'system')[]; apiContinuation?: z.infer<typeof modelReferenceSchema> | null }>;
export type SubscriptionConnectionResult = Readonly<{ connectionId?: string; state?: string; planUse?: boolean; remoteRevocation?: string;
  usageUrl?: string;
  usage?: Readonly<{ state: 'complete' | 'unavailable'; completedRequests: number | null; busiestDayRequests: number | null; activeDays: number | null; days: number }>;
  email?: string | null; models?: ModelConnectResult; apiTargets?: readonly Readonly<{ id: string; reference: z.infer<typeof modelReferenceSchema> }>[] }>;

export type SubscriptionConnectionInspection = Readonly<{ reference: z.infer<typeof modelReferenceSchema>; connection: string;
  state: string; planUse: boolean; generation?: number; remoteRevocation?: string; code?: string; reason?: string }>;
