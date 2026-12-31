import { DeckentError, ErrorRegistry, isHeadlessDiagnosticCode, timedAsync } from '#platform/index.js';
import type { ModelInvocationControllerHandle } from './controllers.js';
import { claimModelInvocation } from './claim.js';
import { acquireModelInvocationEvidence, type ModelInvocationAcquisitionInput } from './acquisition.js';
import { authorizeModelInvocationSpending, type ModelInvocationSpendingAuthority } from './spending.js';
import { identitySchema, ModelInvocationError, modelActivationActorSchema, modelActivationAuthorizationSchema, parseModelInvocationCommand,
  parseModelInvocationNativeResult, parseModelInvocationPurgeCommand, parseModelInvocationControlRecord, type JsonObject, type ModelBindingDefinition, type ModelInvocationAuthorization,
  type ModelInvocationClaim, type ModelInvocationNativeResponse, type ModelInvocationNativeResult, type ModelInvocationProfile, type ModelInvocationReceipt,
  type ModelInvocationPurgeReceipt, type ModelActivationCommand, type ModelReference, type VerifiedPrincipal, type ModelInvocationDeltaSink, type NativeCallObservation, type ProviderSpendRunAttempt } from '#domain/index.js';
import { authenticate, type PrincipalVerifier } from '#engine/core/authentication/index.js';
import type { ModelActivationReader } from '#engine/core/model-activation/index.js';
import type { ModelBindingApplication } from '#engine/core/provider-catalog/index.js';
import { modelInvocationProfileDigest, modelInvocationRequestDigest, parseModelInvocationAdmission,
  sameModelInvocationRequest, createModelInvocationClaimReceipt } from './evidence.js';
import { createModelInvocationResponseEvidence, verifyModelInvocationResponseEvidence } from './response-evidence.js';
import { createModelInvocationPreventedRecord, createModelInvocationEvidenceRecord, createModelInvocationResponseRecord, createModelInvocationUnknownRecord,
  parseModelInvocationPurgeAdmission, verifyModelInvocationPurgeReceipt, verifyModelInvocationRecord } from './content.js';
import { assertInvocationDeliveryFit, assertInvocationEvidenceStorageFit, checkInvocationResultDelivery, validateInvocationDelivery, type ModelInvocationDelivery } from './delivery.js';
import { ModelInvocationStoreError, type ModelInvocationAdmission, type ModelInvocationClaimResult,
  type ModelInvocationRecord, type ModelInvocationStore } from './port.js';
import type { ProviderSpendMeasurement } from '#engine/core/provider-spend/index.js';
import { observeModelInvocationSpending, observeModelInvocationPartialSpending } from './measurement.js';
import { assertModelInvocableNow, refuseInactiveModel, type ModelInvocableNowChecks } from './invocable-now.js';
import { assertSubscriptionDelegation, assertSubscriptionRawUse } from './delegation.js';
import type { ModelInvocationPurgeResult, ModelInvocationPurgeStore } from './port.js';

export interface ModelInvocationAuthorizer {
  authorize(action: 'invoke' | 'inspect' | 'inspect-content' | 'purge-content' | 'cancel-invocation', target: { readonly scopeId: string; readonly reference: ModelReference },
    principal: VerifiedPrincipal): Promise<ModelInvocationAuthorization>;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface ModelInvocationProfileSource {
  resolve(scopeId: string, reference: ModelReference): Promise<ModelInvocationProfile | null>;
}
export interface ModelInvocationNativePort {
  /** Trusted transport capability. Absent means metered/local tariff transport; profile input cannot grant subscription billing. */
  readonly billingAxis?: 'subscription';
  /** Ephemeral custody only, after a fresh durable claim AND a verified granted send permit. Never on replay/register/denial. */
  claimed?(receipt: ModelInvocationReceipt): void;
  /** Pure validation/serialization only: no network, credential lookup or other external effect. */
  prepare(profile: ModelInvocationProfile, definition: ModelBindingDefinition, nativeRequest: JsonObject, signal?: AbortSignal): Promise<unknown>;
  /** Pure upper bound for serialized {schemaVersion,native,usage}; required by bounded result callers. */
  responseBytesUpperBound?(prepared: unknown): bigint;
  /** The model execution transport operation; authorized metadata acquisition is separate. A streaming adapter may
   * report presentation-only deltas to `onDelta`; the returned result remains the only governed outcome. It settles (resolves or
   * rejects) only after its transport request is closed locally: the store then releases the call's concurrency slot, `unknown` included. */
  /** `onObservation` receives the call's native facts (plan-usage v2) once it ends, however it ends. */
  send(prepared: unknown, signal?: AbortSignal, onDelta?: ModelInvocationDeltaSink, onObservation?: (observation: NativeCallObservation) => void): Promise<ModelInvocationNativeResult>;
  /** Pure observation captured by this exact send; never an operator/model supplied settlement amount. Only the provider's final
   * usage of the send may back it (an interim count is never a settlement basis): without it, return null and the reservation stays held. */
  observePartialSpending?(prepared: unknown, contentDigest: string): ProviderSpendMeasurement | null;
  observeSpending?(prepared: unknown, response: ModelInvocationNativeResponse): ProviderSpendMeasurement | null;
  /** Context measurement (T-L5): the provider's own token count of exactly the prepared request and, when reported, the served
   * window. Null when this model or server has no counter or the count failed; never a model execution, receipt or spend. */
  measure?(prepared: unknown, signal?: AbortSignal): Promise<{ readonly promptTokens: number; readonly windowTokens: number | null } | null>;
  /** A transport without a counter (subscription CLI, ChatGPT sign-in; owner 2026-10-31): UTF-8 bytes of exactly what it sends plus its
   * registry-declared framing allowance. Pure; an estimate, never a count or a proven bound (the provider may add hidden context). */
  estimatePrompt?(prepared: unknown): number;
}
/** One prepared request's prompt size (T-L5): `provider-count` is the provider's own count; `estimated` is the transport's byte estimate
 * (`estimatePrompt`), which a caller must never treat as a count. Callers use their own tagged upper bound when there is neither. */
export interface ModelInvocationMeasurement { readonly promptTokens: number; readonly windowTokens: number | null; readonly quality: 'provider-count' | 'estimated' }
export interface ModelInvocationNativeRegistry {
  resolve(profile: ModelInvocationProfile): ModelInvocationNativePort | null;
  /** Called only after initial identity, policy, activation and profile checks; no secrets or model execution. */
  acquire?(input: ModelInvocationAcquisitionInput, signal?: AbortSignal): Promise<void>;
  /** PRE-8 v2: the credential source decision before anything is acquired, prepared or sent; a refusal is typed (grant, `.deck`, project
   * vault), never collapsed into the transport's credential error. Reads no value. */
  admit?(profile: ModelInvocationProfile, signal?: AbortSignal): Promise<void>;
}
export interface ModelInvocationRuntime {
  capacityNotice?: import('./port.js').ModelCapacityNotice | undefined;
  invocationId(): string; ownerId(): string; now(): number;
  register?(claim: ModelInvocationClaim, ownerId: string): ModelInvocationControllerHandle;
}
export interface ModelInvocationResult { readonly replayed: boolean; readonly receipt: ModelInvocationReceipt;
  readonly response: ModelInvocationNativeResponse | null; readonly contentStatus: 'retained' | 'not-captured' | 'purged';
  readonly purge: ModelInvocationPurgeReceipt | null }

// Fresh results can carry a validated diagnosis in process memory without changing their receipt or wire shape.
const freshDiagnostics = new WeakMap<ModelInvocationResult, DeckentError>();
export const freshModelInvocationDiagnostic = (result: ModelInvocationResult): DeckentError | undefined => freshDiagnostics.get(result);
const cancelledSends = new WeakSet<ModelInvocationResult>();
export const freshModelInvocationCancelled = (result: ModelInvocationResult): boolean => cancelledSends.has(result);

function exactReference(left: ModelReference, right: ModelReference): boolean { return JSON.stringify(left) === JSON.stringify(right); }
function checkedResult(result: ModelInvocationClaimResult, command: ReturnType<typeof parseModelInvocationCommand>,
  requestDigest: string, actor: Parameters<typeof sameModelInvocationRequest>[3], admission?: ModelInvocationAdmission): ModelInvocationClaimResult {
  const record = verifyModelInvocationRecord(result.record);
  if (typeof result.replayed !== 'boolean' || !sameModelInvocationRequest(record.receipt, command, requestDigest, actor)) {
    throw new ModelInvocationStoreError('MODEL_INVOCATION_CORRUPT');
  }
  const receipt = record.receipt;
  if (!result.replayed && receipt.outcome !== null) {
    throw new ModelInvocationStoreError('MODEL_INVOCATION_CORRUPT');
  }
  if (admission && !result.replayed && (!exactReference(receipt.request.reference, admission.command.reference)
    || receipt.claim.invocationId !== admission.invocationId || receipt.claim.profileDigest !== admission.profileDigest
    || receipt.activationRevision !== admission.activation.revision
    || JSON.stringify(receipt.authorization) !== JSON.stringify(admission.authorization)
    || JSON.stringify(receipt.profile) !== JSON.stringify(admission.profile)
    || JSON.stringify(receipt.definition) !== JSON.stringify(admission.definition))) {
    throw new ModelInvocationStoreError('MODEL_INVOCATION_CORRUPT');
  }
  return Object.freeze({ replayed: result.replayed, record });
}
function publicResult(replayed: boolean, recordInput: ModelInvocationRecord): ModelInvocationResult {
  const record = verifyModelInvocationRecord(recordInput), content = record.content;
  return Object.freeze({ replayed, receipt: record.receipt,
    response: content?.kind === 'native-response' ? content.response : null,
    contentStatus: record.purge ? 'purged' : content === null ? 'not-captured' : 'retained', purge: record.purge });
}

export class ModelInvocationPurgeApplication {
  constructor(private readonly verifier: PrincipalVerifier, private readonly authorization: ModelInvocationAuthorizer,
    private readonly openStore: () => Promise<ModelInvocationPurgeStore>, private readonly runtime: Pick<ModelInvocationRuntime, 'now'>) {}
  async purge(input: unknown, credential?: unknown, delivery?: ModelInvocationDelivery): Promise<ModelInvocationPurgeResult> {
    validateInvocationDelivery(delivery);
    const command = parseModelInvocationPurgeCommand(input);
    const principal = await authenticate(this.verifier, credential, command.scopeId);
    const actor = modelActivationActorSchema.parse({ id: principal.id, issuer: principal.issuer,
      subject: principal.subject, assurance: principal.assurance });
    await this.authorization.authorize('purge-content', { scopeId: command.scopeId, reference: command.reference }, principal);
    const store = await this.openStore();
    try {
      const authorization = modelActivationAuthorizationSchema.parse(await this.authorization.authorize('purge-content',
        { scopeId: command.scopeId, reference: command.reference }, principal));
      const admission = parseModelInvocationPurgeAdmission({ command, actor, authorization, purgedAtMs: this.runtime.now() });
      const expectedReceipt = verifyModelInvocationPurgeReceipt({ schemaVersion: 1, ...admission });
      checkInvocationResultDelivery({ replayed: false, receipt: expectedReceipt }, delivery);
      const result = await store.purgeContent(admission);
      if (typeof result.replayed !== 'boolean') throw new ModelInvocationStoreError('MODEL_INVOCATION_CORRUPT');
      const receipt = verifyModelInvocationPurgeReceipt(result.receipt);
      if (!isDeepStrictEqual(receipt.command, command) || !isDeepStrictEqual(receipt.actor, actor)
        || (!result.replayed && !isDeepStrictEqual(receipt, expectedReceipt))) {
        throw new ModelInvocationStoreError('MODEL_INVOCATION_CORRUPT');
      }
      return checkInvocationResultDelivery(Object.freeze({ replayed: result.replayed, receipt }), delivery);
    } finally { store.close(); }
  }
}

export class ModelInvocationApplication {
  constructor(private readonly verifier: PrincipalVerifier, private readonly authorization: ModelInvocationAuthorizer,
    private readonly bindings: Pick<ModelBindingApplication, 'inspect'>, private readonly openActivationReader: () => Promise<ModelActivationReader>,
    private readonly profiles: ModelInvocationProfileSource, private readonly natives: ModelInvocationNativeRegistry,
    private readonly openStore: () => Promise<ModelInvocationStore>, private readonly runtime: ModelInvocationRuntime,
    private readonly spending?: ModelInvocationSpendingAuthority,
    private readonly refreshActivation?: (command: ModelActivationCommand) => Promise<unknown>,
    private readonly entry: 'raw' | 'feature' = 'raw', private readonly run?: ProviderSpendRunAttempt) {}

  /** Binding, activation and profile of a command as `invoke` admits them, and the native port that serves the profile. */
  private async admittedTarget(command: ReturnType<typeof parseModelInvocationCommand>, preview: boolean | 'invocable-now' = false, preparedNative?: ModelInvocationNativePort) {
    const binding = await this.bindings.inspect(command.reference);
    if (binding.status !== 'declared' || binding.catalogRevision !== command.catalogRevision
      || binding.binding.digest !== command.expectedBinding.digest) throw new ModelInvocationError('MODEL_INVOCATION_BINDING_CONFLICT');
    const activationReader = await this.openActivationReader(); let activation;
    try { activation = await activationReader.loadRecord(command.scopeId, command.reference); }
    finally { activationReader.close(); }
    if (!activation || activation.state !== 'active') refuseInactiveModel(command, activation);
    if (activation.binding.digest !== command.expectedBinding.digest) throw new ModelInvocationStoreError('MODEL_INVOCATION_ACTIVATION_CONFLICT');
    if (!preview && activation.catalogRevision !== command.catalogRevision) {
      if (!this.refreshActivation) throw new ModelInvocationStoreError('MODEL_INVOCATION_ACTIVATION_CONFLICT');
      await this.refreshActivation({ schemaVersion: 1, action: 'activate', commandId: this.runtime.invocationId(), scopeId: command.scopeId, reference: command.reference,
        expectedRevision: activation.revision, catalogRevision: command.catalogRevision, expectedBinding: command.expectedBinding });
      const reader = await this.openActivationReader();
      try { activation = await reader.loadRecord(command.scopeId, command.reference); } finally { reader.close(); }
      if (!activation || activation.state !== 'active') refuseInactiveModel(command, activation);
      if (activation.catalogRevision !== command.catalogRevision
        || activation.binding.digest !== command.expectedBinding.digest) throw new ModelInvocationStoreError('MODEL_INVOCATION_ACTIVATION_CONFLICT');
    }
    const profile = await this.profiles.resolve(command.scopeId, command.reference);
    if (!profile || profile.scopeId !== command.scopeId || !exactReference(profile.reference, command.reference)
      || profile.bindingDigest !== command.expectedBinding.digest
      || !binding.definition.model.protocols.some(protocol => protocol.family === profile.protocol.family
        && protocol.version === profile.protocol.version)) throw new ModelInvocationError('MODEL_INVOCATION_PROFILE_CONFLICT');
    const native = preparedNative ?? this.natives.resolve(profile);
    if (!native) throw new ModelInvocationStoreError('MODEL_INVOCATION_UNAVAILABLE');
    if ((profile.schemaVersion !== 1 && profile.billingAxis === 'subscription') !== (native.billingAxis === 'subscription'))
      throw new ModelInvocationError('MODEL_INVOCATION_PROFILE_CONFLICT');
    return { binding, activation, profile, native };
  }

  /** Non-sending readiness check using the invocation's own policy, profile, adapter and quote. A stale catalog revision is reported only
   * for an already-active identical binding: the caller must use governed activate before pinning; invoke never accepts that stale record. */
  preview(input: unknown, credential?: unknown, signal?: AbortSignal, checks?: ModelInvocableNowChecks) { return timedAsync('invocation-preview', () => this.previewTimed(input, credential, signal, checks))(); }
  private async previewTimed(input: unknown, credential?: unknown, signal?: AbortSignal, checks?: ModelInvocableNowChecks) {
    const command = parseModelInvocationCommand(input);
    const principal = await authenticate(this.verifier, credential, command.scopeId);
    modelActivationAuthorizationSchema.parse(await this.authorization.authorize('invoke', { scopeId: command.scopeId, reference: command.reference }, principal));
    const { binding, activation, profile, native } = await this.admittedTarget(command, checks ? 'invocable-now' : true);
    assertSubscriptionRawUse(principal, profile, this.entry);
    assertSubscriptionDelegation(principal, profile);
    if (checks) await assertModelInvocableNow(activation, profile, binding.definition, binding.catalogRevision, checks);
    await this.natives.admit?.(profile, signal);
    await acquireModelInvocationEvidence(this.natives, { profile, definition: binding.definition, native }, signal);
    const prepared = await native.prepare(profile, binding.definition, command.nativeRequest, signal);
    const spending = await authorizeModelInvocationSpending(this.spending, { command, requestDigest: modelInvocationRequestDigest(command), profile,
      profileDigest: modelInvocationProfileDigest(profile), definition: binding.definition, prepared }, signal);
    if (spending.quote) await this.spending?.checkCapacity?.(spending);
    if (signal?.aborted) throw new ModelInvocationStoreError('MODEL_INVOCATION_UNAVAILABLE');
    modelActivationAuthorizationSchema.parse(await this.authorization.authorize('invoke', { scopeId: command.scopeId, reference: command.reference }, principal));
    const fresh = await this.admittedTarget(command, checks ? 'invocable-now' : true, native);
    if (!isDeepStrictEqual(fresh.profile, profile)) throw new ModelInvocationError('MODEL_INVOCATION_PROFILE_CONFLICT');
    if (checks) await assertModelInvocableNow(fresh.activation, fresh.profile, fresh.binding.definition, fresh.binding.catalogRevision, checks);
    if (checks) {
      const currentSpending = await authorizeModelInvocationSpending(this.spending, { command, requestDigest: modelInvocationRequestDigest(command), profile: fresh.profile,
        profileDigest: modelInvocationProfileDigest(fresh.profile), definition: fresh.binding.definition, prepared }, signal);
      if (!isDeepStrictEqual(currentSpending, spending)) throw new ProviderSpendError('PROVIDER_SPEND_CONFLICT');
      if (currentSpending.quote) await this.spending?.checkCapacity?.(currentSpending);
    }
    return Object.freeze({ activation: fresh.activation, refreshRequired: fresh.activation.catalogRevision !== binding.catalogRevision });
  }

  /**
   * Context measurement (T-L5): the provider's token count of exactly the request `invoke` would send for this command, under the
   * same principal, policy (`invoke`), binding, activation and profile checks — the prompt reaches the same provider origin, so
   * the same authority applies. No claim, receipt, spending or model execution. Null when there is no counter.
   */
  async measure(input: unknown, credential?: unknown, signal?: AbortSignal): Promise<ModelInvocationMeasurement | null> {
    const command = parseModelInvocationCommand(input);
    const principal = await authenticate(this.verifier, credential, command.scopeId);
    modelActivationAuthorizationSchema.parse(await this.authorization.authorize('invoke',
      { scopeId: command.scopeId, reference: command.reference }, principal));
    const { binding, profile, native } = await this.admittedTarget(command, true);
    assertSubscriptionRawUse(principal, profile, this.entry);
    assertSubscriptionDelegation(principal, profile);
    if (!native.measure && !native.estimatePrompt) return null;
    const prepared = await native.prepare(profile, binding.definition, command.nativeRequest, signal);
    if (signal?.aborted) throw new ModelInvocationStoreError('MODEL_INVOCATION_UNAVAILABLE');
    if (!native.measure) {
      const estimated = native.estimatePrompt!(prepared);
      return Number.isSafeInteger(estimated) && estimated > 0 ? Object.freeze({ promptTokens: estimated, windowTokens: null, quality: 'estimated' as const }) : null;
    }
    const counted = await native.measure(prepared, signal);
    if (!counted || !Number.isSafeInteger(counted.promptTokens) || counted.promptTokens < 0
      || (counted.windowTokens !== null && (!Number.isSafeInteger(counted.windowTokens) || counted.windowTokens <= 0))) return null;
    return Object.freeze({ promptTokens: counted.promptTokens, windowTokens: counted.windowTokens, quality: 'provider-count' as const });
  }

  /** `onDelta` observes a freshly sent streamed response only; a replayed command never reaches the provider again. */
  async invoke(input: unknown, credential?: unknown, signal?: AbortSignal, delivery?: ModelInvocationDelivery,
    onDelta?: ModelInvocationDeltaSink): Promise<ModelInvocationResult> {
    validateInvocationDelivery(delivery);
    const command = parseModelInvocationCommand(input), requestDigest = modelInvocationRequestDigest(command);
    const principal = await authenticate(this.verifier, credential, command.scopeId);
    const actor = modelActivationActorSchema.parse({ id: principal.id, issuer: principal.issuer,
      subject: principal.subject, assurance: principal.assurance });
    modelActivationAuthorizationSchema.parse(await this.authorization.authorize('invoke',
      { scopeId: command.scopeId, reference: command.reference }, principal));
    let releaseWait: (() => void) | undefined;
    const store = await this.openStore();
    try {
      const prior = await store.loadReceipt(command.scopeId, command.commandId);
      if (prior) {
        if (!sameModelInvocationRequest(prior.receipt, command, requestDigest, actor)) {
          throw new ModelInvocationStoreError('MODEL_INVOCATION_COMMAND_CONFLICT');
        }
        assertSubscriptionRawUse(principal, prior.receipt.profile, this.entry);
        return checkInvocationResultDelivery(publicResult(true, prior), delivery);
      }
      const { binding, activation, profile, native } = await this.admittedTarget(command);
      assertSubscriptionRawUse(principal, profile, this.entry);
      assertSubscriptionDelegation(principal, profile);
      if (!this.spending && !(profile.schemaVersion !== 1 && profile.billingAxis === 'subscription')) throw new ProviderSpendError('PROVIDER_SPEND_UNAVAILABLE');
      releaseWait = await store.waitForCapacity?.(profile, requestDigest, signal, this.runtime.capacityNotice);
      await this.natives.admit?.(profile, signal);
      await acquireModelInvocationEvidence(this.natives, { profile, definition: binding.definition, native }, signal);
      const prepared = await native.prepare(profile, binding.definition, command.nativeRequest, signal);
      if (signal?.aborted) throw new ModelInvocationStoreError('MODEL_INVOCATION_UNAVAILABLE');
      // New claims require spending authority. Historical replay above never requotes or reserves again.
      // Preparation/quote precede fresh policy + binding/profile checks, then evidence/delivery admission.
      const spending = await authorizeModelInvocationSpending(this.spending, { command, requestDigest, profile,
        profileDigest: modelInvocationProfileDigest(profile), definition: binding.definition, prepared }, signal);
      if (signal?.aborted) throw new ModelInvocationStoreError('MODEL_INVOCATION_UNAVAILABLE');
      const authorization = modelActivationAuthorizationSchema.parse(await this.authorization.authorize('invoke',
        { scopeId: command.scopeId, reference: command.reference }, principal));
      const currentBinding = await this.bindings.inspect(command.reference), currentProfile = await this.profiles.resolve(command.scopeId, command.reference);
      if (currentBinding.status !== 'declared' || currentBinding.catalogRevision !== binding.catalogRevision
        || currentBinding.binding.digest !== binding.binding.digest || JSON.stringify(currentBinding.definition) !== JSON.stringify(binding.definition)
        || !currentProfile || modelInvocationProfileDigest(currentProfile) !== modelInvocationProfileDigest(profile)) {
        throw new ModelInvocationError('MODEL_INVOCATION_PROFILE_CONFLICT');
      }
      const admission = parseModelInvocationAdmission({ command, requestDigest, actor, authorization,
        definition: currentBinding.definition, activation, profile: currentProfile, profileDigest: modelInvocationProfileDigest(currentProfile),
        invocationId: identitySchema.parse(this.runtime.invocationId()), claimedAtMs: this.runtime.now(), ...(spending.budget ? { spending: { budget: spending.budget, quote: spending.quote } } : {}), ...(this.run ? { run: this.run } : {}) });
      const responseBound = delivery ? native.responseBytesUpperBound?.(prepared) : undefined;
      const prospectiveReceipt = createModelInvocationClaimReceipt(admission);
      assertInvocationEvidenceStorageFit(prospectiveReceipt);
      if (delivery) assertInvocationDeliveryFit(prospectiveReceipt, responseBound, delivery);
      // A config revocation while policy/profile checks were awaiting must not initialize a stale account.
      const currentSpending = await authorizeModelInvocationSpending(this.spending, { command, requestDigest, profile: currentProfile,
        profileDigest: admission.profileDigest, definition: currentBinding.definition, prepared }, signal);
      if (!isDeepStrictEqual(currentSpending, spending)) throw new ProviderSpendError('PROVIDER_SPEND_CONFLICT');
      if (signal?.aborted) throw new ModelInvocationStoreError('MODEL_INVOCATION_UNAVAILABLE');
      const ownerId = identitySchema.parse(this.runtime.ownerId());
      const live = this.runtime.register?.(prospectiveReceipt.claim, ownerId);
      try {
        const claimResult = checkedResult(await claimModelInvocation(store, admission), command, requestDigest, actor, admission);
        releaseWait?.(); releaseWait = undefined;
        if (claimResult.replayed) return checkInvocationResultDelivery(publicResult(true, claimResult.record), delivery);
        const claimReceipt = claimResult.record.receipt;
        const permission = await store.permitSend(claimReceipt.claim, ownerId, this.runtime.now());
        const control = parseModelInvocationControlRecord(permission.control), permittedRecord = verifyModelInvocationRecord(permission.record);
        if (typeof permission.granted !== 'boolean' || !isDeepStrictEqual(control.claim, claimReceipt.claim)
          || !isDeepStrictEqual(control.reference, claimReceipt.request.reference)
          || !isDeepStrictEqual({ ...permittedRecord.receipt, outcome: null }, claimReceipt)
          || (permission.granted && (control.send.state !== 'permitted' || control.send.ownerId !== ownerId
            || control.cancellation !== null || permittedRecord.receipt.outcome !== null))) {
          throw new ModelInvocationStoreError('MODEL_INVOCATION_CORRUPT');
        }
        if (!permission.granted) {
          // This invocation just created the claim. A denied permit can only complete it with an exact concurrent cancellation.
          if (control.send.state !== 'prevented' || !control.cancellation
            || !isDeepStrictEqual(permittedRecord, createModelInvocationPreventedRecord(claimReceipt, control.cancellation))) {
            throw new ModelInvocationStoreError('MODEL_INVOCATION_CORRUPT');
          }
          return checkInvocationResultDelivery(publicResult(false, permittedRecord), delivery);
        }
        let response, observation: NativeCallObservation | null = null;
        const sendSignal = live ? (signal ? AbortSignal.any([signal, live.signal]) : live.signal) : signal, observe = (value: NativeCallObservation) => { observation = value; };
        try {
          native.claimed?.(claimReceipt);
          response = parseModelInvocationNativeResult(await native.send(prepared, sendSignal, onDelta, observe));
          if ('kind' in response) verifyModelInvocationResponseEvidence(response.evidence, profile);
          if (!('kind' in response) && responseBound !== undefined && BigInt(Buffer.byteLength(JSON.stringify(response), 'utf8')) > responseBound) {
            throw new ModelInvocationStoreError('MODEL_INVOCATION_RESULT_LIMIT');
          }
        } catch (error) {
          try {
            const observedAtMs = this.runtime.now(), code = (error as { code?: unknown } | null)?.code;
            // The frozen envelope keeps the code under its incomplete-evidence tag. The tag alone proves no interruption.
            const evidence = typeof code === 'string' && ErrorRegistry.has(code)
              ? createModelInvocationResponseEvidence(profile.adapter, 'interrupted', null, Buffer.from(JSON.stringify({ code }), 'utf8'), false) : null;
            const record = verifyModelInvocationRecord(await store.recordUnknown(claimReceipt.claim, 'transport-error', observedAtMs, evidence, null, observation));
            if (!isDeepStrictEqual(record, evidence ? createModelInvocationEvidenceRecord(claimReceipt, evidence, observedAtMs) : createModelInvocationUnknownRecord(claimReceipt, observedAtMs))) {
              throw new ModelInvocationStoreError('MODEL_INVOCATION_CORRUPT');
            }
            const result = checkInvocationResultDelivery(publicResult(false, record), delivery);
            if (sendSignal?.aborted && error === sendSignal.reason) cancelledSends.add(result);
            if (error instanceof DeckentError && isHeadlessDiagnosticCode(error.code))
              freshDiagnostics.set(result, ErrorRegistry.createError(error.code, { params: error.params ?? { check: 'diagnostic-unverified' } }));
            // D8 F3: no connection reached the provider; the fresh cause is shown, the durable outcome stays unknown.
            else if (code === 'OPENAI_CHAT_UNREACHABLE') freshDiagnostics.set(result, ErrorRegistry.createError(code));
            return result;
          } catch { throw new ModelInvocationStoreError('MODEL_INVOCATION_OUTCOME_UNKNOWN'); }
        }
        try {
          const observedAtMs = this.runtime.now();
          const measurement = !spending.budget ? null : 'kind' in response ? observeModelInvocationPartialSpending(native, prepared, response.evidence.body.digest, spending.quote) : observeModelInvocationSpending(native, prepared, response, spending.quote);
          const record = verifyModelInvocationRecord('kind' in response
            ? response.evidence.body.complete
              ? await store.recordRejected(claimReceipt.claim, response.evidence, observedAtMs, observation)
              : await store.recordUnknown(claimReceipt.claim, 'transport-error', observedAtMs, response.evidence, measurement, observation)
            : await store.recordResponse(claimReceipt.claim, response, observedAtMs, measurement, observation));
          const expected = 'kind' in response
            ? createModelInvocationEvidenceRecord(claimReceipt, response.evidence, observedAtMs)
            : createModelInvocationResponseRecord(claimReceipt, response, observedAtMs);
          if (!isDeepStrictEqual(record, expected)) throw new Error('CORRUPT');
          return checkInvocationResultDelivery(publicResult(false, record), delivery);
        } catch { throw new ModelInvocationStoreError('MODEL_INVOCATION_OUTCOME_UNKNOWN'); }
      } finally { live?.release(); }
    } finally { try { releaseWait?.(); } finally { store.close(); } }
  }
}
import { isDeepStrictEqual } from 'node:util';
import { ProviderSpendError } from '#engine/core/provider-spend/index.js';
