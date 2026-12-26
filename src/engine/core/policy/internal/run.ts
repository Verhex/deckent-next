import { evaluatePolicy, isRunInspectionRefusal, policyRefusals, policyResources, principalGrants, type CorePolicyAction, type VerifiedPrincipal } from '#domain/index.js';
import { DeckentError } from '#platform/index.js';
import { PolicyAuthorizationError, type PolicySource } from './authorize.js';
import { policyVerdictRefusal } from './verdict.js';
interface RunAuthorizationQuery { readonly scopeId: string; readonly runId: string }
export class RunPolicyAuthorization {
  constructor(private readonly source: PolicySource) {}
  /** An alternate local path cannot circumvent a company restriction on background work. No Run is admitted here. */
  async creationPaused(scopeId: string, principal: VerifiedPrincipal): Promise<boolean> {
    const policy = await this.source.load();
    const ids = [scopeId, ...[...principalGrants(policy, principal), ...policy.restrictions]
      .filter(rule => rule.resource.kind === policyResources.run.kind).flatMap(rule => rule.resource.ids === 'all' ? [] : rule.resource.ids)];
    return ids.some(id => {
      const verdict = evaluatePolicy(policy, { principal, scopeId, action: 'create', resource: { kind: policyResources.run.kind, id } });
      return verdict.decision === 'deny';
    });
  }
  /** Run policy matches either finite ids or all ids. Evaluate each named exception and one representative
   * of the complement with the same inspect decision, against a single captured document. */
  async inspectionSet(scopeId: string, principal: VerifiedPrincipal) {
    const policy = await this.source.load(), pinned = new RunPolicyAuthorization({ async load() { return policy; } });
    const named = new Set([...principalGrants(policy, principal), ...policy.restrictions]
      .flatMap(rule => rule.resource.kind === policyResources.run.kind && rule.resource.ids !== 'all' ? rule.resource.ids : []));
    let other = 0;
    while (named.has(String(other))) other++;
    const decision = async (runId: string) => {
      try { await pinned.authorize('inspect', { scopeId, runId }, principal); return null; }
      catch (error) {
        if (error instanceof PolicyAuthorizationError && isRunInspectionRefusal(error.code)) return error;
        throw error;
      }
    };
    const refusal = await decision(String(other)), exceptions: string[] = [];
    for (const id of named) if (!!await decision(id) !== !!refusal) exceptions.push(id);
    if (refusal && !exceptions.length) throw refusal;
    return { allowByDefault: !refusal, exceptions };
  }
  /** For an answer that must not tell a Run the person may not see from one that does not exist. A policy that cannot be read still throws. */
  async mayInspect(query: RunAuthorizationQuery, principal: VerifiedPrincipal): Promise<boolean> {
    try { await this.authorize('inspect', query, principal); return true; }
    catch (error) { if (error instanceof PolicyAuthorizationError && isRunInspectionRefusal(error.code)) return false; throw error; }
  }
  async authorize(action: CorePolicyAction<'run'>, query: RunAuthorizationQuery, principal: VerifiedPrincipal): Promise<void> {
    let decision;
    try { decision = evaluatePolicy(await this.source.load(), { principal, action, scopeId: query.scopeId, resource: { kind: policyResources.run.kind, id: query.runId } }); }
    catch (error) {
      if (error instanceof DeckentError && error.code === 'RUN_CONTROL_BINDING_CHANGED') throw error;
      throw new PolicyAuthorizationError('POLICY_UNAVAILABLE');
    }
    const refusal = policyVerdictRefusal(decision.decision, { deny: policyRefusals.deny });
    if (refusal) throw new PolicyAuthorizationError(refusal);
  }
}
