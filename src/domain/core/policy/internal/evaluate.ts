import { aiAuthorityFloor } from './ai-floor.js';
import { z } from 'zod';
import { identitySchema } from '#domain/core/primitives/index.js';
import { verifiedPrincipalSchema, isMcpPrincipal } from '#domain/core/principal/index.js';
import { includes, policySchema, principalGrants, PolicyError, type Policy, type PolicyRule } from './schema.js';
export { includes, policySchema, PolicyError } from './schema.js';
export type { Policy } from './schema.js';
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Role is never a request field: authority comes from the principal's bindings in trusted policy data, not from the caller. */
export const policyRequestSchema = z.strictObject({ principal: verifiedPrincipalSchema, scopeId: identitySchema, action: identitySchema,
  resource: z.strictObject({ kind: identitySchema, id: identitySchema }).readonly() }).readonly();
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type PolicyRequest = z.infer<typeof policyRequestSchema>;
export type PolicyDecision = Readonly<{ decision: 'allow' | 'deny' | 'require-approval'; revision: string; reason: 'GRANTED' | 'NO_GRANT' | 'DENIED' | 'SCOPE' | 'APPROVAL_REQUIRED' | 'AI_NON_DELEGABLE'; ruleId?: string }>;
/** An action added after rules with `actions: 'all'` were written, and too weighty to come with them: only a rule that names it permits it.
 * A wildcard deny, restriction or approval demand still tightens it. */
export const namedActionOnly = (kind: string, action: unknown) => kind === 'operation' && action === 'declare';
function matches(rule: PolicyRule, request: PolicyRequest, everyScope = false) {
  return includes(rule.actions, request.action) && !(rule.actions === 'all' && 'effect' in rule && rule.effect === 'allow' && namedActionOnly(request.resource.kind, request.action)) && (everyScope || includes(rule.scopes, request.scopeId)) && rule.resource.kind === request.resource.kind
    && includes(rule.resource.ids, request.resource.id) && (rule.principals === 'all' ? !('effect' in rule && rule.effect === 'allow' && isMcpPrincipal(request.principal)) : rule.principals.some(principal =>
      principal.issuer === request.principal.issuer && principal.subject === request.principal.subject));
}
/** A deep-frozen document (every policy schema level is readonly, so a parsed document is one) is validated once per object: one monitor
 * snapshot evaluates the same loaded document for hundreds of attempts. Any other input is validated on every call. */
const validated = new WeakMap<object, Policy>(), unfrozen = new WeakSet<object>();
const deepFrozen = (value: unknown): boolean => value === null || typeof value !== 'object' || (Object.isFrozen(value) && Object.values(value).every(deepFrozen));
export function safePolicy(input: unknown): ReturnType<typeof policySchema.safeParse> {
  const object = input !== null && typeof input === 'object' ? input : null, known = object ? validated.get(object) : undefined;
  if (known) return { success: true, data: known };
  const parsed = policySchema.safeParse(input);
  if (object && parsed.success && !unfrozen.has(object)) { if (deepFrozen(object)) validated.set(object, parsed.data); else unfrozen.add(object); }
  return parsed;
}
export function asPolicy(input: unknown): Policy {
  const parsed = safePolicy(input); if (!parsed.success) throw parsed.error; return parsed.data;
}
/** Order is fixed and version-independent: scope → deny/restriction → require-approval → allow → NO_GRANT. Roles only add candidates. */
export function evaluatePolicy(input: Policy, requestInput: unknown, coverage: 'scope' | 'installation' = 'scope'): PolicyDecision {
  const parsed = safePolicy(input); const checked = policyRequestSchema.safeParse(requestInput);
  if (!parsed.success || !checked.success) throw new PolicyError();
  const policy = parsed.data; const request = checked.data;
  if (!request.principal.scopeIds.includes(request.scopeId)) return Object.freeze({ decision: 'deny', revision: policy.revision, reason: 'SCOPE' });
  if (aiAuthorityFloor(request.principal, request.resource, request.action)) return Object.freeze({ decision: 'deny', revision: policy.revision, reason: 'AI_NON_DELEGABLE' });
  const grants = principalGrants(policy, request.principal);
  // Every nonempty scope selection intersects an installation-wide effect. Never extend the principal's membership or an allow.
  const blocks = (rule: PolicyRule) => matches(rule, request, coverage === 'installation');
  const denied = grants.find(rule => rule.effect === 'deny' && blocks(rule)) ?? policy.restrictions.find(blocks);
  if (denied) return Object.freeze({ decision: 'deny', revision: policy.revision, reason: 'DENIED', ruleId: denied.id });
  if (namedActionOnly(request.resource.kind, request.action) && !grants.some(rule => rule.effect !== 'deny' && rule.actions !== 'all' && matches(rule, request)))
    return Object.freeze({ decision: 'deny', revision: policy.revision, reason: 'NO_GRANT' });
  const required = grants.find(rule => rule.effect === 'require-approval' && blocks(rule));
  if (required) return Object.freeze({ decision: 'require-approval', revision: policy.revision, reason: 'APPROVAL_REQUIRED', ruleId: required.id });
  let scopedRuleId: string | undefined;
  for (const rule of grants) {
    if (rule.effect !== 'allow' || !matches(rule, request)) continue;
    // Keep the first insufficient grant for a refusal receipt, but never let it mask a full grant.
    if (coverage === 'installation' && rule.scopes !== 'all') { scopedRuleId ??= rule.id; continue; }
    return Object.freeze({ decision: 'allow', revision: policy.revision, reason: 'GRANTED', ruleId: rule.id });
  }
  return Object.freeze({ decision: 'deny', revision: policy.revision, reason: 'NO_GRANT', ...(scopedRuleId ? { ruleId: scopedRuleId } : {}) });
}

/** PRE-9: the ids of every rule of this effect that matches the request (direct and role rules, evaluation order), so a caller can name each rule
 * that still decides — e.g. an unmanaged allow that keeps a mode open after a managed rule is removed. Pure; never a decision by itself. */
export function matchingRuleIds(input: unknown, requestInput: unknown, effect: 'allow' | 'deny' | 'require-approval'): readonly string[] {
  const policy = policySchema.parse(input), request = policyRequestSchema.parse(requestInput);
  const rules = [...principalGrants(policy, request.principal).filter(rule => rule.effect === effect && matches(rule, request)),
    ...(effect === 'deny' ? policy.restrictions.filter(rule => matches(rule, request)) : [])];
  return Object.freeze([...new Set(rules.map(rule => rule.id))]);
}

/**
 * Whether a `require-approval` decision may be lowered by a permission mode (T-L4 slice 4a): the ids of **every** matching
 * `require-approval` rule when all of them are marked `modeEligible` (company data, policy v2), else null. Evaluated in the same
 * order as `evaluatePolicy`, so a deny, a restriction, an allow or a missing grant is never eligible, and an allow rule never adds
 * eligibility to a require-approval it does not own.
 */
export function modeEligibleApproval(input: unknown, requestInput: unknown): readonly string[] | null {
  if (evaluatePolicy(asPolicy(input), requestInput).decision !== 'require-approval') return null;
  const policy = policySchema.parse(input), request = policyRequestSchema.parse(requestInput);
  const required = principalGrants(policy, request.principal).filter(rule => rule.effect === 'require-approval' && matches(rule, request));
  return required.length > 0 && required.every(rule => rule.modeEligible === true) ? Object.freeze(required.map(rule => rule.id)) : null;
}
