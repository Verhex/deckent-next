import { ErrorRegistry, getConfigKnownSecrets, inspectProductFile, isCodedError, SystemTrustedClock, resolveLocale, type ConfigLoadOptions } from '#platform/index.js';
import { executionPermissionCoverage, requesterExecutionGap, verifiedPrincipal, ApprovalApplication, AuditApplication, resolveAuditedApprovalAssurance, FIRST_RUN_TOOL_NAMES, McpToolGrants, PersistentStanding, PolicyAdministrationApplication,
  PolicyAdministrationInspection, PolicyTemplateUpgrade, assertAuthorityWitness, StandingGrantsInspection, firstRunServiceIdentity, type StandingGrantsPage, type PolicyAdministrationQuery, type PolicyAdministrationStatus, type McpToolGrantOutcome, type McpToolGrantTarget, type TemplateUpgradeResult,
  type PersistentStandingDependencies, type StandingReview, type StandingGrantView } from '#engine/index.js';
import { attestLocalInteractiveTerminal, localPrincipalChannel, localPrincipalPeer, withLocalPrincipalChannel, LocalOsSessionAuthority, openLocalIntegrityAuthority, openReadOnlyAuditStore, openSqliteApprovalStore, openSqliteAuditStore, readLocalOsIdentity, type LocalPeerIdentity } from '#adapters/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { openConfiguredLedger, loadConfiguredScopeAuthority, loadConfiguredScopeContext, observeConfiguredScopeContext, personWitness, unmarkedCaller } from '#composition/core/scoped-request/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
type ScopeContext = Awaited<ReturnType<typeof loadConfiguredScopeContext>>;
type Person = ScopeContext['principal'];
type AdministrationUse<T> = (deps: PersistentStandingDependencies & { readonly policy: import('#engine/index.js').PolicySource & Partial<import('#engine/index.js').AuthorityHistorySource>; readonly effects?: import('#engine/index.js').EffectStore; readonly serviceIdentity?: { readonly scopeId: string; readonly serviceId: string } | null }, person: Person, document: ScopeContext['document']) => Promise<T>;
export function withPolicyAdministration<T>(root: string, scopeId: string, options: ConfigLoadOptions, access: 'read' | 'write', use: AdministrationUse<T>): Promise<T> {
  return administer(root, scopeId, options, access, use, {});
}
/** `ownRevoke` is module-private (never exported): every other write needs the unmarked person first; `peer` is a turn's service peer; `preview` (a revoke's view) reads only policy and membership, so it needs no repair. */
async function administer<T>(root: string, scopeId: string, options: ConfigLoadOptions, access: 'read' | 'write', use: AdministrationUse<T>,
  gate: { readonly ownRevoke?: boolean; readonly peer?: LocalPeerIdentity; readonly preview?: true }): Promise<T> {
  try {
    // Answer 205: before any write context, card or intent: a marked, CI or unverifiable caller is refused (A), then a missing terminal keeps its
    // APPROVAL_INTERACTIVE_REQUIRED; the MCP actor is decided by the administration itself, read-only. One peer (the turn's, else the request's) for all.
    const mcp = localPrincipalChannel() === 'mcp', peer = gate.peer ?? localPrincipalPeer(), write = access === 'write' && !mcp;
    if (write && !gate.ownRevoke) await assertAuthorityWitness('policyAdministration', undefined, unmarkedCaller(root, options, peer));
    if (write && !gate.ownRevoke && !await attestLocalInteractiveTerminal(peer?.pid, peer?.uid)) throw ErrorRegistry.createError('APPROVAL_INTERACTIVE_REQUIRED'); // a person's own standing-allow revoke keeps its declined result
    const { config, layout, principal, path, document } = await (gate.preview ? loadConfiguredScopeAuthority(root, scopeId, options) : write ? loadConfiguredScopeContext(root, scopeId, options, 'write') : observeConfiguredScopeContext(root, scopeId, options));
    const source = contextPolicySource({ layout, config }), denied = () => Promise.reject(new Error('read-only'));
    if (!write) return await use({ policy: source, knownSecrets: getConfigKnownSecrets(config), administration: { submit: denied }, approve: denied, serviceIdentity: config.service.identity }, principal, document);
    const clock = new SystemTrustedClock(), sessions = await LocalOsSessionAuthority.create(principal.scopeIds, config.approvals.sessionTtlMs, clock, peer);
    // Except for that own revoke, the child decision needs the same real peer's CURRENT person evidence, not the physical terminal alone.
    const evidence = () => gate.ownRevoke ? attestLocalInteractiveTerminal(peer?.pid, peer?.uid) : personWitness(root, options, peer).attest();
    const integrity = await openLocalIntegrityAuthority(layout, config.approvals.keyFile, true), ledger = await path();
    const effects = await openConfiguredLedger({ config, path: async () => ledger }, { migration: 'forbid' }), journal = openSqliteApprovalStore(ledger, config.storage.sqlite);
    const auditStore = await openSqliteAuditStore(ledger, config.storage.sqlite, 'forbid');
    try {
      const audit = new AuditApplication(auditStore, integrity);
      const administration = new PolicyAdministrationApplication({ authority: source, policy: source, effects, approvals: journal.store, integrity, sessions, clock,
        requestTtlMs: config.approvals.requestTtlMs, locale: resolveLocale(undefined, options.env, config.language), audit: event => { audit.record(event); } });
      const approve = async (approval: { approvalId: string; revision: number }, commandId: string, reason: string) => {
        if (!await evidence()) throw ErrorRegistry.createError('APPROVAL_INTERACTIVE_REQUIRED');
        sessions.requireInteractiveTerminal();
        const producers = resolveAuditedApprovalAssurance(config.approvals.assuranceProducers, undefined,
          { scopeId, principal, policyRevision: document.revision, atMs: clock.sample().wallMs }, event => { audit.record(event); });
        return new ApprovalApplication(journal.store,
        verifiedPrincipal(principal), sessions, source, integrity, clock, 'local-sdk', config.approvals.pageSize, undefined, undefined, { producers, peerPid: peer?.pid ?? null, interactive: evidence })
        .decide({ schemaVersion: 1, scopeId, approvalId: approval.approvalId, commandId, expectedRevision: approval.revision, decision: 'allow', reason });
      };
      return await use({ administration, approve, policy: source, knownSecrets: getConfigKnownSecrets(config), effects, serviceIdentity: config.service.identity }, principal, document);
    } finally { journal.close(); effects.close(); auditStore.close(); }
  } catch (error) { throw queryFailure(error); }
}
export function listConfiguredStandingGrants(root: string, scopeId: string, options: ConfigLoadOptions = {}): Promise<readonly StandingGrantView[]> {
  return administer(root, scopeId, options, 'read', (deps, person) => new PersistentStanding(deps).list(scopeId, person), {});
}
/** CA-1 `deckent policy grants --all`: everyone's standing approvals, only if `policy inspect-standing-grants` allows this person; the ledger opens read-only after that. */
export async function listConfiguredAllStandingGrants(root: string, input: { readonly scopeId: string; readonly after?: string }, options: ConfigLoadOptions = {}): Promise<StandingGrantsPage> {
  try {
    const { config, layout, principal, path } = await loadConfiguredScopeContext(root, input.scopeId, options, 'read');
    const history = { open: async (scopeId: string) => {
      const store = await openReadOnlyAuditStore(await path(), config.storage.sqlite);
      try { const audit = new AuditApplication(store, await openLocalIntegrityAuthority(layout, config.approvals.keyFile));
        return { page: (after: number, limit: number) => audit.listKind(scopeId, 'authority-change', after, limit).map(({ sequence, event }) =>
          ({ sequence, atMs: event.atMs, inputDigest: event.subject.kind === 'authority-change' ? event.subject.inputDigest : '' })), close: () => store.close() };
      } catch (error) { store.close(); throw error; } } };
    return await new StandingGrantsInspection({ policy: contextPolicySource({ layout, config }), history })
      .list({ schemaVersion: 1, scopeId: input.scopeId, ...(input.after === undefined ? {} : { after: input.after }) }, principal);
  } catch (error) { throw queryFailure(error); }
}
/** Removes one of the caller's own standing grants after `confirm` (shown the grant); false = the person declined, nothing changed. */
export async function revokeConfiguredStandingGrant(root: string, input: { readonly scopeId: string; readonly id: string; readonly reason: string;
  readonly review?: StandingReview;
  readonly confirm: (grant: StandingGrantView) => Promise<boolean> }, options: ConfigLoadOptions = {}): Promise<{ readonly revoked: boolean; readonly grant: StandingGrantView | null }> {
  // Answer 205, removing your own standing grant: the confirmed rule and revision must still match; only an ordinary own allow removal can use a marked terminal. Full review always requires a person.
  const shown = await administer(root, input.scopeId, options, 'read', (deps, person) => new PersistentStanding(deps).shown(input.scopeId, person, input.id, input.review?.render), { preview: true });
  if (!shown) return { revoked: false, grant: null };
  if (!shown.grant.rule) return { revoked: false, grant: shown.grant };
  return administer(root, input.scopeId, options, 'write', async (deps, person) => {
    const answer = await input.review?.ask(shown.text, shown.fingerprint);
    if (input.review ? !answer : !await input.confirm(shown.grant)) return { revoked: false, grant: shown.grant };
    await new PersistentStanding(deps).revoke({ scopeId: input.scopeId, principal: person, id: input.id, reason: input.reason, expectedVersion: shown.expectedVersion,
      ...(input.review && answer ? { review: { render: input.review.render, text: shown.text, answer } } : {}) });
    return { revoked: true, grant: shown.grant };
  }, { ownRevoke: shown.allow && !input.review });
}
/**
 * MCP trust → permission (L1 K1): the tool-grant port of one approving person in one scope. The grant is written as the local OS person of this
 * process (the same person the CLI and the local service run for); an approver who is not that person gets no grant (`principal`), never a
 * grant in someone else's name. Every refusal is a typed outcome; trust stays recorded by its own path.
 */
export function configuredMcpToolGrants(root: string, scopeId: string, options: ConfigLoadOptions, approver: { readonly issuer: string; readonly subject: string }, turnPeer?: LocalPeerIdentity):
  { grant(server: McpToolGrantTarget, tools: readonly string[]): Promise<McpToolGrantOutcome>; revoke(server: McpToolGrantTarget): Promise<McpToolGrantOutcome>;
    inspect(server: McpToolGrantTarget): Promise<{ readonly status: 'granted'; readonly scopes: 'all' | readonly string[] } | { readonly status: 'none' }> } {
  const refuse = (error: unknown): McpToolGrantOutcome => {
    const code = (error as { code?: unknown })?.code;
    return { status: 'refused', reason: code === 'POLICY_DENIED' ? 'delegation' : String(code ?? 'failed') };
  };
  const isApprover = (person: Pick<Person, 'issuer' | 'subject'>) => person.issuer === approver.issuer && person.subject === approver.subject;
  const run = (work: (grants: McpToolGrants, person: Person) => Promise<McpToolGrantOutcome>) => administer(root, scopeId, options, 'write', (deps, person) =>
    isApprover(person) ? work(new McpToolGrants(deps), person) : Promise.resolve({ status: 'refused' as const, reason: 'principal' }), turnPeer ? { peer: turnPeer } : {})
    // A person refused write access to this scope holds no authority to grant there either (the same reason as the delegation bound's).
    .catch(refuse);
  return {
    grant: (server, tools) => run((grants, person) => grants.grant({ scopeId, principal: person, server, tools, reason: `MCP trust approval of ${server.name}` })),
    async revoke(server) {
      // Trust withdrawal already settled. Check the witness before policy administration can submit a card.
      try {
        const config = await loadComposedConfig(root, { ...options, heal: false }), channel = localPrincipalChannel();
        // The same person class as every reserved writer (agent and CI markers, the actual peer, the fresh K3 floor).
        const peer = turnPeer ?? localPrincipalPeer(), localPerson = channel === undefined && await unmarkedCaller(root, options, peer).attest();
        if (localPerson) {
          // Only an unmarked local caller can use a validated or guarded absence observation.
          const absent = await withPolicyAdministration(root, scopeId, options, 'read', async (deps, person, document) => {
            if (!isApprover(person)) return false;
            const grants = new McpToolGrants({ ...deps, policy: { load: async () => document } });
            return (await grants.inspect({ scopeId, principal: person, server })).status === 'none';
          }).catch(async (error: unknown) => {
            if (!isCodedError(error, 'POLICY_UNAVAILABLE') || !isApprover(readLocalOsIdentity())) return false;
            return inspectProductFile(config.productLayout, 'policy').then(() => false, error => isCodedError(error, 'MANAGED_FILE_MISSING'));
          });
          if (absent) return { status: 'none' };
        }
        await assertAuthorityWitness('mcpToolGrantRevoke', channel, { attest: async () => localPerson && await personWitness(root, options, peer).attest() });
      } catch (error) { return refuse(error); }
      return run((grants, person) => grants.revoke({ scopeId, principal: person, server, reason: `MCP trust of ${server.name} withdrawn` }));
    },
    // Read only (no administration opened): the same person's grant of the server, for `/mcp` detail and `deckent mcp get`.
    inspect: server => withPolicyAdministration(root, scopeId, options, 'read', (deps, person) => isApprover(person)
      ? new McpToolGrants(deps).inspect({ scopeId, principal: person, server }) : Promise.resolve({ status: 'none' as const })),
  };
}
/**
 * `deckent policy upgrade --template current`: current first-run additions for this local person through the governed chain. Preview reads
 * only (no administration opened); apply and rollback run `policy.administer@1` as this person (its card decided by them, I2, audit, archive).
 */
export function configuredPolicyTemplateUpgrade(root: string, scopeId: string, options: ConfigLoadOptions, input: { readonly mode: 'preview' | 'apply' | 'rollback'; readonly previewRollback?: boolean;
  readonly expect?: string; readonly reason: string; readonly only?: 'ai-proposals' | 'ai-execution' }, verifiedRoot?: import('#domain/index.js').Policy | null): Promise<TemplateUpgradeResult> {
  return runConfiguredPolicyTemplateUpgrade(root, scopeId, options, input, verifiedRoot);
}
/** The interactive command binds its in-process preview to the same witnessed writer. */
export function applyReviewedPolicyTemplateUpgrade(root: string, scopeId: string, options: ConfigLoadOptions, input: Parameters<typeof configuredPolicyTemplateUpgrade>[3],
  reviewedRules: readonly unknown[]): Promise<TemplateUpgradeResult> {
  return runConfiguredPolicyTemplateUpgrade(root, scopeId, options, input, undefined, reviewedRules);
}
async function runConfiguredPolicyTemplateUpgrade(root: string, scopeId: string, options: ConfigLoadOptions, input: Parameters<typeof configuredPolicyTemplateUpgrade>[3],
  verifiedRoot?: import('#domain/index.js').Policy | null, reviewedRules?: readonly unknown[]): Promise<TemplateUpgradeResult> {
  // The fresh K3 floor and the actual caller; the AI-proposal rules keep their card's terminal code and meet the shared administration gate.
  if (input.mode !== 'preview' && input.only !== 'ai-proposals') await assertAuthorityWitness('policyTemplateUpgrade', localPrincipalChannel(), personWitness(root, options));
  return withPolicyAdministration(root, scopeId, options, input.mode === 'preview' ? 'read' : 'write', (deps, person) =>
    new PolicyTemplateUpgrade(deps, { ...FIRST_RUN_TOOL_NAMES, serviceId: firstRunServiceIdentity(scopeId, deps.serviceIdentity ?? null).serviceId }, reviewedRules)
      .run({ scopeId, principal: person, mode: input.mode, reason: input.reason, ...(input.previewRollback ? { previewRollback: true } : {}), ...(input.expect === undefined ? {} : { expect: input.expect }), ...(input.only ? { only: input.only } : {}) }, input.mode === 'preview' ? verifiedRoot : null));
}
/** Whether this installation's AI, as the requester of an accepted job, may run it under the policy of now. A read; it grants nothing. */
export function inspectConfiguredRequesterExecution(root: string, job: Parameters<typeof requesterExecutionGap>[2], options: ConfigLoadOptions) {
  return withLocalPrincipalChannel('mcp', async () => {
    const { document, principal } = await loadConfiguredScopeContext(root, job.scopeId, options, 'read');
    return requesterExecutionGap(document, principal, job);
  });
}
/** Standing coverage across resource ids in this scope. A concrete Run may have narrower permissions. */
export async function inspectConfiguredExecutionPermission(root: string, scopeId: string, options: ConfigLoadOptions) {
  const { document, principal } = await loadConfiguredScopeContext(root, scopeId, options, 'read');
  return executionPermissionCoverage(document, principal, scopeId);
}

/** CLI, SDK, MCP and doctor share the same scoped, read-only policy observation. */
export function inspectConfiguredPolicyAdministration(root: string, query: PolicyAdministrationQuery, options: ConfigLoadOptions = {}): Promise<PolicyAdministrationStatus> {
  return withPolicyAdministration(root, query.scopeId, options, 'read', (deps, person) => new PolicyAdministrationInspection(deps.policy).inspect(person, query));
}
