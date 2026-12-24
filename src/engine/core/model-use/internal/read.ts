import { configuredInvocationProfiles } from '#engine/core/provider-catalog/index.js';
import { nativeCliHeadlessDefinitionSchema } from '#capabilities/index.js';
import { ErrorRegistry } from '#platform/index.js';
import { isDeepStrictEqual } from 'node:util';
import { NATIVE_CLI_HEADLESS_ADAPTER_ID, delegatedUseOf, subscriptionDelegationRefusal, modelInvocationProfileSchema, type ModelInvocationProfile, type VerifiedPrincipal } from '#domain/index.js';
import { attachmentFailure, sameAttachmentPerson } from '#engine/core/project-attachment/index.js';
import { modelInvocationProfileDigest, subscriptionActor, subscriptionDelegationError } from '#engine/core/model-invocation/index.js';
import { ModelBindingApplication } from '#engine/core/provider-catalog/index.js';
import { ModelInvocationPolicyAuthorization } from '#engine/core/policy/index.js';
import { modelInvocationBillingAxis } from '#engine/core/provider-spend/index.js';
import type { ModelUseReadPorts, ModelUseContext } from './ports.js';
import { pinModelUse, recheckModelUse, type ModelUsePin } from './recheck.js';

/** @deprecated Use configuredInvocationProfiles for validated configuration. */
export const modelUseProfiles = (config: Readonly<Record<string, unknown>>) => configuredInvocationProfiles(config).map(value => modelInvocationProfileSchema.parse(value));
/** Current binding, active set and source policy, never a historical connect receipt. */
export async function assertModelUseSource(ports: ModelUseReadPorts, context: ModelUseContext, profile: ModelInvocationProfile, actor: VerifiedPrincipal = context.principal, requireActive = true) {
  if (profile.schemaVersion === 3) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
  assertModelUsePerson(context, profile, actor);
  await new ModelInvocationPolicyAuthorization({ load: async () => context.document }).authorize('invoke', profile, actor);
  const binding = await (ports.binding?.(context, profile.reference) ?? new ModelBindingApplication({ read: async () => context.config['provider_catalog'] }).inspect(profile.reference));
  if (binding.status !== 'declared' || binding.binding.digest !== profile.bindingDigest) return attachmentFailure('MODEL_USE_BINDING_CHANGED');
  if (!requireActive) return binding;
  const active = await ports.activation(context, profile.scopeId, profile.reference);
  if (!active || active.state !== 'active') return attachmentFailure('MODEL_USE_NOT_ACTIVE');
  if (active.binding?.digest !== binding.binding.digest) return attachmentFailure('MODEL_USE_BINDING_CHANGED');
  const activationRevision = active.revision;
  return { ...binding, activationRevision };
}
/** Rechecked at preview, admission and every send. The two scopes remain separate authorities. */
export function resolveModelUse(ports: ModelUseReadPorts, root: string, profile: ModelInvocationProfile, actor: VerifiedPrincipal, check: { action: 'pin' }): Promise<ModelUsePin | null>;
export function resolveModelUse(ports: ModelUseReadPorts, root: string, profile: ModelInvocationProfile, actor: VerifiedPrincipal, check: { action: 'recheck'; pin: ModelUsePin }): Promise<void>;
export function resolveModelUse(ports: ModelUseReadPorts, root: string, profile: ModelInvocationProfile, actor: VerifiedPrincipal, check: { action: 'inspect' }): Promise<NonNullable<Awaited<ReturnType<typeof inspectModelUse>>>['use']>;
export function resolveModelUse(ports: ModelUseReadPorts, root: string, profile: ModelInvocationProfile, actor: VerifiedPrincipal): Promise<NonNullable<Awaited<ReturnType<typeof inspectModelUse>>>['use']>;
export async function resolveModelUse(ports: ModelUseReadPorts, root: string, profile: ModelInvocationProfile, actor: VerifiedPrincipal, check?: { action: 'pin' | 'inspect' } | { action: 'recheck'; pin: ModelUsePin }) {
  if (check?.action === 'pin') return pinCurrentModelUse(ports, root, profile, actor);
  if (check?.action === 'recheck') return recheckCurrentModelUse(ports, root, profile, actor, check.pin);
  return (await inspectModelUse(ports, root, profile, actor, check?.action !== 'inspect'))?.use ?? null;
}
/** K5 pin of one fresh snapshot; `target` is the caller's own fresh context for (root, profile.scopeId), so one chain loads it once. */
export async function pinCurrentModelUse(ports: ModelUseReadPorts, root: string, profile: ModelInvocationProfile, actor: VerifiedPrincipal, target?: ModelUseContext): Promise<ModelUsePin | null> {
  const resolved = await inspectModelUse(ports, root, profile, actor, true, target);
  return resolved && (profile.schemaVersion === 3 || modelInvocationBillingAxis(profile) === 'subscription') ? pinModelUse(profile, actor, resolved) : null;
}
export async function recheckCurrentModelUse(ports: ModelUseReadPorts, root: string, profile: ModelInvocationProfile, actor: VerifiedPrincipal, pin: ModelUsePin, target?: ModelUseContext) {
  recheckModelUse(await pinCurrentModelUse(ports, root, profile, actor, target), pin);
}
/** Internal snapshot shared by resolution and admission pins: authorize exactly the context being pinned. */
export async function inspectModelUse(ports: ModelUseReadPorts, root: string, profile: ModelInvocationProfile, actor: VerifiedPrincipal, requireActive = true, loaded?: ModelUseContext) {
  const subscription = modelInvocationBillingAxis(profile) === 'subscription';
  if (profile.schemaVersion !== 3 && !subscription && !(loaded?.config ?? await ports.config(root)).installation.sharedRegistrationId) return null;
  const target = loaded ?? await ports.context(root, profile.scopeId);
  if (!target.config.installation.sharedRegistrationId) {
    if (profile.schemaVersion === 3) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
    if (subscription) await assertFreshModelUse(ports, target, profile, actor, requireActive);
    return { target, use: null };
  }
  assertModelUsePerson(target, profile, actor);
  const context = await ports.shared(target.config, profile.scopeId, subscriptionActor(actor).owner);
  const registry = await ports.store(target.config).registration();
  const entry = registry?.entries.find(item => item.attachment.projectId === target.projectId), lease = entry?.modelLease;
  const retained = lease?.profiles.find(item => isDeepStrictEqual(item.reference, profile.reference));
  // A config write cannot erase a revoked lease by downgrading its profile version.
  if (profile.schemaVersion !== 3) {
    if (retained) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
    if (subscription) await assertFreshModelUse(ports, target, profile, actor, requireActive);
    return { target, use: null };
  }
  // The person withdrew this very permission: say so and how to give it back.
  if (entry?.state === 'active' && lease?.state === 'revoked' && lease.leaseId === profile.useLeaseId) return attachmentFailure('MODEL_USE_REVOKED');
  if (!registry || registry.unregistered || !context.source || !entry || entry.state !== 'active' || lease?.state !== 'active' || lease.leaseId !== profile.useLeaseId
    || !retained || retained.targetDigest !== modelInvocationProfileDigest(profile) || !actor.scopeIds.includes(profile.scopeId)
    || !sameAttachmentPerson(context.source.owner, subscriptionActor(actor).owner)) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
  const fresh = configuredInvocationProfiles(target.config).find(item => item.id === profile.id && item.scopeId === profile.scopeId);
  if (!fresh || modelInvocationProfileDigest(fresh) !== retained.targetDigest) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
  await new ModelInvocationPolicyAuthorization({ load: async () => target.document }).authorize('invoke', profile, actor);
  const source = await ports.context(context.source.projectRoot, context.source.scopeId);
  if (source.installationId !== target.installationId || source.projectId !== context.source.projectId || source.config.company.id !== target.config.company.id)
    return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
  const sourceProfile = configuredInvocationProfiles(source.config).find(item => item.scopeId === context.source!.scopeId && isDeepStrictEqual(item.reference, profile.reference));
  if (!sourceProfile || modelInvocationProfileDigest(sourceProfile) !== retained.sourceDigest || sourceProfile.bindingDigest !== retained.bindingDigest)
    return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
  await assertModelUseSource(ports, source, sourceProfile, { ...actor, scopeIds: [sourceProfile.scopeId] });
  return { target, use: { source, sourceProfile, target, lease } };
}

/** Person-only connections remain bound to the local owner; a workload needs that owner's current class consent. */
function assertModelUsePerson(context: ModelUseContext, profile: ModelInvocationProfile, actor: VerifiedPrincipal) {
  if (modelInvocationBillingAxis(profile) !== 'subscription') return;
  const caller = subscriptionActor(actor), owner = subscriptionActor(context.principal).owner;
  if (!actor.scopeIds.includes(profile.scopeId) || !sameAttachmentPerson(caller.owner, owner)) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
  const definition = profile.adapter.definition, uid = definition['ownerUid'], connectedOwner = definition['owner'];
  if (uid !== undefined && String(uid) !== owner.subject) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
  if (connectedOwner !== undefined && !isDeepStrictEqual(connectedOwner, owner)) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
  if (profile.schemaVersion !== 3 && profile.adapter.id === NATIVE_CLI_HEADLESS_ADAPTER_ID) {
    const parsed = nativeCliHeadlessDefinitionSchema.safeParse(definition);
    if (!parsed.success) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
    const bound = parsed.data.sourceBinding;
    if (!bound) throw ErrorRegistry.createError('NATIVE_AGENT_RECONNECT_REQUIRED');
    if (bound.installationId !== context.installationId || bound.companyId !== context.config.company.id || bound.scopeId !== profile.scopeId
      || !sameAttachmentPerson(bound.principal, owner)) return attachmentFailure('PROJECT_ATTACHMENT_DENIED');
  }
  const refusal = subscriptionDelegationRefusal({ billing: 'subscription', ...caller, consent: delegatedUseOf(definition) });
  if (refusal) throw subscriptionDelegationError(caller.principalClass, profile);
}

async function assertFreshModelUse(ports: ModelUseReadPorts, target: ModelUseContext, profile: ModelInvocationProfile, actor: VerifiedPrincipal, requireActive: boolean) {
  const fresh = configuredInvocationProfiles(target.config).find(item => item.id === profile.id && item.scopeId === profile.scopeId);
  if (!fresh || modelInvocationProfileDigest(fresh) !== modelInvocationProfileDigest(profile)) return attachmentFailure('PROJECT_ATTACHMENT_CHANGED');
  await assertModelUseSource(ports, target, fresh, actor, requireActive);
}

