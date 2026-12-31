import { delegatedUseOf, delegationOwner, delegationPrincipalClass, subscriptionDelegationRefusal, subscriptionRawUseRefusal, subscriptionConsent, readHeadlessRejection, verifiedPrincipalSchema, type JsonObject, type ModelInvocationProfile, type VerifiedPrincipal } from '#domain/index.js';
import { modelInvocationBillingAxis } from '#engine/core/provider-spend/index.js';
import { ErrorRegistry, flagWords, shellCommand } from '#platform/index.js';

/**
 * Owner Q-H3 (2026-10-23), one rule for every caller of the invocation application: an AI/MCP actor or a system workload spends a subscription
 * profile only under the connection owner's delegated-use consent naming its class (`adapter.definition.delegatedUse`, written only by the person
 * on the connect path). Metered and local profiles are unchanged; the person is never refused here (the adapter's uid floor binds the login).
 */
export function assertSubscriptionDelegation(principal: VerifiedPrincipal, profile: ModelInvocationProfile): void {
  const needed = delegationPrincipalClass(principal);
  const refusal = subscriptionDelegationRefusal({ billing: modelInvocationBillingAxis(profile), principalClass: needed, owner: delegationOwner(principal), consent: delegatedUseOf(profile.adapter.definition) });
  if (refusal) throw subscriptionDelegationError(needed, profile);
}
/**
 * Acceptance walk A3: the delegation refusal says the consent as it is and the one pasteable command for this profile's own model (the bound one,
 * never the first), keeping the classes already given. A consent that already names the class (given by another person) has no class to add: the
 * refusal carries no command. Host paths (the executable, the login directory) never enter error params, which cross the service transport to
 * AI and MCP callers; the connect command finds the connection's own login without them.
 */
export function subscriptionDelegationError(needed: string, profile: ModelInvocationProfile) {
  const consent = delegatedUseOf(profile.adapter.definition);
  const classes: readonly string[] = ((consent as { classes?: unknown } | null)?.classes as readonly string[] | undefined)?.filter(value => value === 'ai' || value === 'system') ?? [];
  if (classes.includes(needed)) return ErrorRegistry.createError('HEADLESS_DELEGATION_REFUSED');
  const command = shellCommand(['deckent', 'models', 'connect', ...flagWords('--scope', profile.scopeId), '--connection', profile.reference.providerId, '--model', profile.reference.modelId,
    '--delegate', ['ai', 'system'].filter(value => value === needed || classes.includes(value)).join(',')]);
  return ErrorRegistry.createError('HEADLESS_DELEGATION_REFUSED', { params: { needed, classes: classes.join(','), command } });
}

export function assertSubscriptionRawUse(principal: VerifiedPrincipal, profile: ModelInvocationProfile, entry: 'raw' | 'feature'): void {
  const refusal = subscriptionRawUseRefusal({ entry, principalClass: delegationPrincipalClass(principal), rawUse: profile.adapter.definition['rawUse'] });
  if (refusal) throw ErrorRegistry.createError(refusal);
}

/** Application-owned access interpretation shared by connection composition and invocation. Authentication remains with the caller. */
export function subscriptionActor(input: VerifiedPrincipal) {
  const principal = verifiedPrincipalSchema.parse(input);
  return Object.freeze({ owner: delegationOwner(principal), principalClass: delegationPrincipalClass(principal) });
}
export function prepareSubscriptionConsent(existing: JsonObject | null | undefined, classes: readonly ('ai' | 'system')[] | undefined,
  by: Readonly<{ issuer: string; subject: string }>, atMs: number) {
  return subscriptionConsent(existing, classes, by, atMs);
}
/** As above for a connect that writes: the time is asked only when a new consent is given; an unchanged one keeps its own. */
export async function timedSubscriptionConsent(existing: JsonObject | null | undefined, classes: readonly ('ai' | 'system')[] | undefined,
  by: Readonly<{ issuer: string; subject: string }>, at: () => Promise<number>) {
  const consent = subscriptionConsent(existing, classes, by, -1);
  return consent?.atMs === -1 ? subscriptionConsent(existing, classes, by, await at()) : consent;
}
export function readSubscriptionRejection(evidence: Parameters<typeof readHeadlessRejection>[0], adapterIds: ReadonlySet<string>) {
  return readHeadlessRejection(evidence, adapterIds);
}
