import { clientCommandIdSchema, identitySchema, persistedString } from '#domain/core/primitives/index.js';
import { z } from 'zod';
import { workerEffortSchema, type WorkerEffort, modelUsageEvidenceSchema, readLegacyModelUsageEvidence, type ModelUsageEvidence,
  workerModelPinEvidenceShape } from '#domain/core/provider-catalog/index.js';
import { workerProviderSchema, type WorkerEndCause, type WorkerEventSummary, type WorkerModelVerificationStatus } from './contract.js';

/**
 * Which models a worker was asked to use and which it reported using (WORKER-CURRENCY-2, owner 2026-09-30). One typed row for every
 * surface (workers list/watch, run inspect, transcript) and for the Task evaluation record: requested (the Run's frozen exact-model pin)
 * → init (session.started model) → usage (Claude `result.modelUsage` keys) → verdict. The verdict is the host's sealed comparison of
 * worker-REPORTED usage with the pin; it is not provider attestation. Before the log is sealed the verdict is `pending`.
 */
const modelText = persistedString(z.string().min(1).max(256));
/** The frozen pin may carry the catalog's session-start evidence (`workerModelPinEvidenceShape`, owner K1/K2 2026-10-22). */
export const workerModelPinSchema = z.strictObject({ channelId: modelText, modelId: modelText,
  auxiliaryModelIds: z.array(modelText).max(16).readonly(), ...workerModelPinEvidenceShape }).readonly();
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type WorkerModelPin = z.infer<typeof workerModelPinSchema>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type WorkerProvider = z.infer<typeof workerProviderSchema>;
const pinnedSubscriptionSchema = z.looseObject({ provider: workerProviderSchema, model: workerModelPinSchema, modelUsageEvidence: modelUsageEvidenceSchema.optional(), reasoningEffort: workerEffortSchema.optional() });
const parametersSchema = z.looseObject({ nativeSubscription: pinnedSubscriptionSchema });
/** The Node npm profile has a fixed, checkout-relative executable input location. */
export const NATIVE_NODE_DEPENDENCY_LAYOUT = Object.freeze({ id: 'node-npm', source: 'node_modules', lockfile: 'package-lock.json', fileList: 'deckent-package-files.json', mount: 'node_modules' } as const);
const hex = z.string().regex(/^[a-f0-9]{64}$/u);
const dependencyLayout = z.literal(NATIVE_NODE_DEPENDENCY_LAYOUT.id);
const dependencyReference = z.strictObject({ state: z.literal('sealed'), layout: dependencyLayout, platform: persistedString(z.string().min(1).max(32)),
  project: persistedString(z.string().min(1).max(4096)), workTarget: persistedString(z.string().min(1).max(4096)),
  lockfileDigest: hex, listDigest: hex, approval: z.strictObject({ scopeId: identitySchema, commandId: clientCommandIdSchema }),
  allowance: z.strictObject({ partition: hex, decisionId: z.uuid(), version: z.number().int().positive() }).optional() });
export type NativeNodeDependencyReference = z.infer<typeof dependencyReference>;
const dependencyParameters = z.discriminatedUnion('state', [z.strictObject({ state: z.literal('declared'), layout: dependencyLayout }), dependencyReference]);
export type NativeNodeDependencyParameters = z.infer<typeof dependencyParameters>;
/** Capabilities narrows `base` and `binding`. Old wrappers inherit the base evidence capability. */
export const NATIVE_CLI_WORKER_ADAPTER_ID = 'native-cli-worker', NATIVE_CODING_TEMPLATE_ADAPTER_ID = 'native-coding-template';
const wrapper = { modelUsageEvidence: z.enum(['session-events', 'optional-session-events']).optional(), base: z.looseObject({ parameters: z.unknown() }), binding: z.record(z.string(), z.unknown()) };
export const nativeCliWorkerWrapperSchema = z.discriminatedUnion('schemaVersion', [z.strictObject({ schemaVersion: z.literal(1), ...wrapper }),
  z.strictObject({ schemaVersion: z.literal(2), ...wrapper, dependencies: dependencyParameters })]);
/** Versioned task-data wrappers retain the base as the sole model-pin source. This grants no execution route. */
function workerTask(input: unknown) {
  if (!input || typeof input !== 'object' || !Object.hasOwn(input, 'base')) return { parameters: input };
  const wrapped = nativeCliWorkerWrapperSchema.safeParse(input).data;
  return { parameters: wrapped?.base.parameters, modelUsageEvidence: wrapped?.modelUsageEvidence };
}
export function workerTaskParameters(input: unknown): unknown { return workerTask(input).parameters; }

/** The exact-model pin a native worker profile carries (nativeSubscription v2 `model`), or null: not a pinned worker profile. */
export function readWorkerModelPin(profileParameters: unknown): Readonly<{ provider: WorkerProvider; pin: WorkerModelPin; evidenceCapability: ModelUsageEvidence; reasoningEffort?: WorkerEffort }> | null {
  const task = workerTask(profileParameters), parsed = parametersSchema.safeParse(task.parameters);
  return parsed.success ? Object.freeze({ provider: parsed.data.nativeSubscription.provider, pin: parsed.data.nativeSubscription.model,
    ...(parsed.data.nativeSubscription.reasoningEffort ? { reasoningEffort: parsed.data.nativeSubscription.reasoningEffort } : {}),
    evidenceCapability: task.modelUsageEvidence ?? parsed.data.nativeSubscription.modelUsageEvidence ?? readLegacyModelUsageEvidence(parsed.data.nativeSubscription.provider) }) : null;
}

/** `sealed`: the host-sealed event log; `invalid`: a sealed log that is not a valid event stream; `live`: the running worker's projected
 * events; `none`: no events; `denied`: not readable by the caller. */
export type WorkerModelEvidence = 'sealed' | 'invalid' | 'live' | 'none' | 'denied';
export type WorkerModelVerdict = WorkerModelVerificationStatus | 'pending';
export interface WorkerModelView {
  readonly reasoningEffort?: WorkerEffort;
  readonly provider: WorkerProvider; readonly evidenceCapability: ModelUsageEvidence; readonly requested: WorkerModelPin; readonly init: string | null; readonly usage: readonly string[] | null;
  readonly verdict: WorkerModelVerdict; readonly unexpected: readonly string[]; readonly evidence: WorkerModelEvidence;
  /** B5 item 2: failed tool calls and the reasons the CLI gave (worker-reported evidence); absent when none failed. */
  readonly toolErrors?: Readonly<{ count: number; reasons: readonly string[] }>;
  /** Why the worker ended. `signInCommand`: the host's sign-in command, only while its hold still stops new workers. */
  readonly endCause?: WorkerEndCause & Readonly<{ signInCommand?: string }>;
}
/** Pure projection. A sealed log without a host verdict (no session end, provider without usage) or an invalid one is `unverified`;
 * unsealed evidence is `pending`. */
export function viewWorkerModels(input: Readonly<{ provider: WorkerProvider; pin: WorkerModelPin; evidenceCapability: ModelUsageEvidence; summary: WorkerEventSummary | null;
  evidence: WorkerModelEvidence; reasoningEffort?: WorkerEffort }>): WorkerModelView {
  const sealed = input.evidence === 'sealed', verification = sealed ? input.summary?.modelVerification ?? null : null;
  const visible = input.evidence === 'denied' || input.evidence === 'invalid' ? null : input.summary;
  return Object.freeze({ ...(input.reasoningEffort ? { reasoningEffort: input.reasoningEffort } : {}), provider: input.provider, evidenceCapability: input.evidenceCapability, requested: input.pin, init: visible?.model ?? null, usage: visible?.models ?? null,
    verdict: sealed ? verification?.status ?? 'unverified' : input.evidence === 'invalid' ? 'unverified' : 'pending',
    unexpected: verification?.unexpected ?? Object.freeze([]), evidence: input.evidence,
    ...(visible?.toolErrors ? { toolErrors: Object.freeze({ count: visible.toolErrors, reasons: visible.toolErrorReasons ?? Object.freeze([]) }) } : {}),
    ...(visible?.endCause ? { endCause: visible.endCause } : {}) });
}
