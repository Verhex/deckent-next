import { aiExecutionGap, samePrincipalRef, type AiExecutionGap, type ApprovalActor, delegationWithin, mcpPrincipalRef, type Policy, type VerifiedPrincipal, describePolicyGrants, FIRST_RUN_CURRENT_UPGRADE_RULE_IDS, FIRST_RUN_PROPOSAL_UPGRADE_RULE_IDS, firstRunExecutionRules, policyGrantSchema, type PolicyGrant } from '#domain/index.js';
import { t, terminalRecordText, terminalSafeText, type Locale } from '#platform/index.js';

/** Describe the actual old rules removed by the change, without claiming that every other grant is revoked. */
export function policyExecutionWithdrawalLines(rules: readonly PolicyGrant[], locale: Locale): string[] {
  const removed = rules.filter(rule => [...FIRST_RUN_CURRENT_UPGRADE_RULE_IDS, ...FIRST_RUN_PROPOSAL_UPGRADE_RULE_IDS].some(id => id === rule.id));
  return removed.map(rule => t('policy.aiExecution.withdraw', {
    id: terminalRecordText(rule.id), scopes: rule.scopes === 'all' ? t('policy.aiExecution.allScopes', {}, locale) : rule.scopes.map(terminalRecordText).join('\n') }, locale));
}

/** All-scope selection is separate from every explicit scope ID, including a literal star. */
export function policyExecutionScopeList(scopes: readonly string[], allScopes: boolean, locale: Locale): string {
  const params = { count: scopes.length, scopes: scopes.map(terminalRecordText).join('\n') };
  return [...(allScopes ? [t('policy.aiExecution.allScopes', {}, locale)] : []),
    ...(!allScopes || scopes.length ? [allScopes ? t('policy.aiExecution.rollbackNamedScopes', params, locale) : t('policy.aiExecution.rollbackScopes', params, locale)] : [])].join('\n');
}

/** The notice checks actual cells against the trusted planner's scopes; an arbitrary card defaults to its one scope. */
export function policyExecutionLines(rules: readonly unknown[], scope: string, locale: Locale, heldRules: readonly unknown[] = [], form: 'full' | 'short' | 'card' = 'full', plannedScopes: readonly string[] = [scope]): string[] {
  const ids: readonly string[] = FIRST_RUN_CURRENT_UPGRADE_RULE_IDS;
  const parse = (values: readonly unknown[]) => values.flatMap(value => { const parsed = policyGrantSchema.safeParse(value); return parsed.success ? [parsed.data] : []; });
  const grants = parse(rules).filter(rule => ids.includes(rule.id)), held = parse(heldRules);
  const actors = new Map(grants.flatMap(rule => rule.principals === 'all' ? [] : rule.principals.filter(actor => actor.issuer.endsWith('/mcp') && actor.issuer.length > '/mcp'.length).map(actor => [JSON.stringify(actor), actor] as const)));
  const same = (a: PolicyGrant, b: PolicyGrant) => JSON.stringify(policyGrantSchema.parse(a)) === JSON.stringify(policyGrantSchema.parse(b));
  return [...actors.values()].flatMap(actor => {
    const person = { issuer: actor.issuer.slice(0, -'/mcp'.length), subject: actor.subject };
    const expected = firstRunExecutionRules([], person, plannedScopes).wanted;
    const named = grants.filter(rule => rule.principals !== 'all' && rule.principals.some(value => value.issuer === actor.issuer && value.subject === actor.subject));
    if (!expected.length || named.some(rule => !expected.some(want => same(rule, want)))) return [];
    const params = { actor: terminalSafeText(`${actor.issuer}/${actor.subject}`), scope: terminalSafeText(scope), scopes: terminalSafeText(plannedScopes.join(', ')) };
    const uncovered = firstRunExecutionRules(held, person, plannedScopes).wanted;
    const complete = form === 'card' ? expected.every(want => named.some(rule => same(rule, want)))
      : uncovered.every(want => named.some(rule => same(rule, want)) || held.some(rule => same(rule, want)));
    if (complete) return [form === 'short' ? t('policy.aiExecution.previewShort', params, locale) : t('policy.aiExecution.preview', params, locale)];
    if (form !== 'card') return [];
    return [t('policy.aiExecution.previewPartial', params, locale), ...named.map(rule => rule.resource.kind === 'attempt'
      ? t('policy.aiExecution.addAttempts', {}, locale) : rule.actions.includes('reserve')
        ? t('policy.aiExecution.addReserve', {}, locale) : t('policy.aiExecution.addCancel', {}, locale))];
  });
}

/** Read-only coverage of the six standing actions. A restriction on even one id prevents scope-wide coverage. */
export function executionPermissionCoverage(document: Policy, principal: VerifiedPrincipal, scopeId: string) {
  const actor = mcpPrincipalRef(principal), rules = firstRunExecutionRules([], principal, [scopeId]).wanted;
  const cells = rules.flatMap(rule => rule.actions === 'all' ? [] : rule.actions.map(action =>
    delegationWithin(document, actor, [{ ...rule, actions: [action] }])));
  if (!cells.length) return null;
  return { actor: `${actor.issuer}/${actor.subject}`, total: cells.length, allowed: cells.filter(cell => cell.ok).length,
    restricted: cells.some(cell => !cell.ok && cell.reason !== 'no-grant') };
}

/** The plan card's own check (`aiExecutionGap`) for a job already accepted, on the policy of now; undefined when `principal` is not its requester. */
export function requesterExecutionGap(document: Policy, principal: VerifiedPrincipal, job: Readonly<{ scopeId: string; runId: string; requester: ApprovalActor }>): AiExecutionGap | null | undefined {
  const { id, issuer, subject } = principal;
  return samePrincipalRef({ id, issuer, subject } as ApprovalActor, job.requester) ? aiExecutionGap(document, principal, job.scopeId, job.runId) : undefined;
}
/** Installer previews share the domain description producer through the existing approval presentation seam. */
export function policyGrantDescription(rules: readonly unknown[]): string | null { return describePolicyGrants(rules); }
