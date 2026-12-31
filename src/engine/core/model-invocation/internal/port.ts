import { CodedError } from '#platform/index.js';
import type { ModelActivationRecord, ModelBindingDefinition, ModelInvocationActor, ModelInvocationAuthorization,
  ModelInvocationClaim, ModelInvocationCommand, ModelInvocationCancellationCommand, ModelInvocationCancellationReceipt, ModelInvocationControlRecord, ModelInvocationNativeResponse, ModelInvocationProfile,
  ModelInvocationPurgeCommand, ModelInvocationPurgeReceipt, ModelInvocationReceipt, ModelInvocationResponseContent,
  ModelInvocationResponseEvidence, ModelInvocationUnknownReason, NativeCallObservation, ProviderSpendBudget, ProviderSpendQuote, ProviderSpendRunAttempt } from '#domain/index.js';
import type { ProviderSpendMeasurement } from '#engine/core/provider-spend/index.js';

export interface ModelInvocationAdmission {
  readonly command: ModelInvocationCommand;
  readonly requestDigest: string;
  readonly actor: ModelInvocationActor;
  readonly authorization: ModelInvocationAuthorization;
  readonly definition: ModelBindingDefinition;
  readonly activation: ModelActivationRecord;
  readonly profile: ModelInvocationProfile;
  readonly profileDigest: string;
  readonly invocationId: string;
  readonly claimedAtMs: number;
  /** Required by the application for new calls; historical store records may predate monetary admission. */
  readonly spending?: { readonly budget: ProviderSpendBudget; readonly quote: ProviderSpendQuote };
  /** The attempt this call is made for, from the trusted composition (never the command). The store checks it and applies its job's ceiling. */
  readonly run?: ProviderSpendRunAttempt;
}
export interface ModelInvocationRecord { readonly receipt: ModelInvocationReceipt; readonly content: ModelInvocationResponseContent | null;
  readonly purge: ModelInvocationPurgeReceipt | null }
export interface ModelInvocationClaimResult { readonly replayed: boolean; readonly record: ModelInvocationRecord }
export interface ModelInvocationPurgeAdmission { readonly command: ModelInvocationPurgeCommand; readonly actor: ModelInvocationActor;
  readonly authorization: ModelInvocationAuthorization; readonly purgedAtMs: number }
export interface ModelInvocationPurgeResult { readonly replayed: boolean; readonly receipt: ModelInvocationPurgeReceipt }
export interface ModelInvocationPurgeStore { purgeContent(input: ModelInvocationPurgeAdmission): Promise<ModelInvocationPurgeResult>; close(): void }
export interface ModelInvocationCancellationAdmission { readonly command: ModelInvocationCancellationCommand;
  readonly actor: ModelInvocationActor; readonly authorization: ModelInvocationAuthorization; readonly requestedAtMs: number }
export interface ModelInvocationCancellationResult { readonly replayed: boolean; readonly receipt: ModelInvocationCancellationReceipt }
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface ModelInvocationSendPermission { readonly granted: boolean; readonly control: ModelInvocationControlRecord; readonly record: ModelInvocationRecord }
export interface ModelInvocationCancellationStore {
  loadReceipt(scopeId: string, commandId: string): Promise<ModelInvocationRecord | null>;
  loadControl(scopeId: string, invocationId: string): Promise<ModelInvocationControlRecord | null>;
  cancelInvocation(input: ModelInvocationCancellationAdmission): Promise<ModelInvocationCancellationResult>;
  close(): void;
}
export type ModelCapacityNotice = (counts: { limit: number; execution: number; evaluating: number; remainingMs: number }) => void | Promise<void>;
export interface ModelInvocationStore {
  waitForCapacity?(profile: ModelInvocationProfile, requestDigest: string, signal?: AbortSignal, notify?: ModelCapacityNotice): Promise<(() => void) | undefined>;
  loadReceipt(scopeId: string, commandId: string): Promise<ModelInvocationRecord | null>;
  claim(input: ModelInvocationAdmission): Promise<ModelInvocationClaimResult>;
  /** A committed single-use permission, not an observation that HTTP was sent. Never replay a grant. */
  permitSend(claim: ModelInvocationClaim, ownerId: string, now: number): Promise<ModelInvocationSendPermission>;
  recordResponse(claim: ModelInvocationClaim, response: ModelInvocationNativeResponse, observedAtMs: number,
    measurement?: ProviderSpendMeasurement | null, observation?: NativeCallObservation | null): Promise<ModelInvocationRecord>;
  /** `observation`: the native call's facts, kept in its plan-usage row (v2) when the outcome is first settled. */
  recordRejected(claim: ModelInvocationClaim, evidence: ModelInvocationResponseEvidence, observedAtMs: number, observation?: NativeCallObservation | null): Promise<ModelInvocationRecord>;
  recordUnknown(claim: ModelInvocationClaim, reason: ModelInvocationUnknownReason, observedAtMs: number, evidence?: ModelInvocationResponseEvidence | null, measurement?: ProviderSpendMeasurement | null,
    observation?: NativeCallObservation | null): Promise<ModelInvocationRecord>;
  loadInvocation(scopeId: string, invocationId: string): Promise<ModelInvocationRecord | null>;
  close(): void;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type ModelInvocationStoreErrorCode = 'MODEL_INVOCATION_COMMAND_CONFLICT' | 'MODEL_INVOCATION_CORRUPT'
  | 'MODEL_INVOCATION_UNAVAILABLE' | 'MODEL_INVOCATION_OUTCOME_UNKNOWN' | 'MODEL_INVOCATION_ACTIVATION_CONFLICT' | 'MODEL_NOT_ACTIVATED' | 'MODEL_INVOCATION_REASONING_UNSUPPORTED'
  | 'MODEL_INVOCATION_ALLOCATION_CONFLICT' | 'MODEL_INVOCATION_QUOTA_EXHAUSTED' | 'MODEL_INVOCATION_CAPACITY_EXHAUSTED'
  | 'NATIVE_AGENT_RECONNECT_REQUIRED' | 'MODEL_INVOCATION_DELIVERY_UNAVAILABLE' | 'MODEL_INVOCATION_RESULT_LIMIT';
export class ModelInvocationStoreError extends CodedError {
  constructor(override readonly code: ModelInvocationStoreErrorCode, override readonly params?: Readonly<Record<string, string | number>>) { super(code); this.name = 'ModelInvocationStoreError'; }
}
