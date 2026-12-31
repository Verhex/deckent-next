import { stat } from 'node:fs/promises';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { ErrorRegistry, SystemTrustedClock, getConfigKnownSecrets, isSensitiveConfigKey, redactForRecord, resolveLocale, t, type ConfigLoadOptions, type Locale } from '#platform/index.js';
import { LocalOsSessionAuthority, createLocalPeerSession, localPrincipalChannel, localPrincipalPeer, openLocalIntegrityAuthority, openSqliteApprovalStore, openSqliteAuditStore, readOperationsConfig, resolveOperationCatalog, resolveOperationTargets, type LocalPeerIdentity } from '#adapters/index.js';
import { AuditApplication, approvalAssuranceProducerInventory, approvalAssuranceRegistry, EffectApplication, EffectDeclarationBroker, assertAuthorityWitness, OperationApprovalBroker, OperationPolicyAuthorization, awaitOperationApproval, operationInputDescriber, runtimeOperationQuerySchema, type EffectOutcome } from '#engine/index.js';
import { PRINCIPAL_EFFECT_PRODUCER, effectCommandSchema, effectStatementSchema, type EffectCommand, type EffectStatement, type OperationDescriptor, type OperationRef } from '#domain/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { catalogWriteFailure, openConfiguredLedger, loadConfiguredPeerScopeContext, loadConfiguredScopeContext, personWitness } from '#composition/core/scoped-request/index.js';
import { ledgerTargetCustody } from './custody.js';
/** Query ('read') or command ('write') admission of the scope; stated by every entry below (Astra 2126 R1). */
type ScopeAccess = Parameters<typeof loadConfiguredScopeContext>[3];
/** Optional wait for a pending operation approval (SDK/terminal): the core never blocks; the wait polls the stored request and, on
 * `allow`, resubmits the same command once. A timed-out or cancelled wait returns the pending outcome and closes nothing. */
interface OperationSubmitOptions { readonly awaitApproval?: { readonly timeoutMs: number; readonly pollMs?: number; readonly signal?: AbortSignal } }
type Wait = (scopeId: string, approvalId: string, wait: NonNullable<OperationSubmitOptions['awaitApproval']>) => Promise<'allow' | 'deny' | 'expired' | 'timeout' | 'cancelled'>;
/** The one producer of catalog operations for every surface (SDK/CLI locally, the runtime service for its socket peers — MCP and runtime
 * clients, C12 G4). The principal is the local OS identity, or the kernel-verified socket peer supplied only by the trusted transport
 * (then the session is that live connection's witness, as for approval decisions); never the wire. Scope membership, company, policy,
 * the approval broker and the effect contract are the same for both. The catalog is the unified resolver (Core code operations,
 * registered module operations, config catalog) and targets are resolved from configuration through the same adapter registry.
 * A required approval goes through the operation approval broker (C12 G2): the first submission opens the request and reports it as
 * pending; the same command resubmitted after an `allow` applies the effect and consumes the approval. */
type EffectDeclarationCards = Readonly<{ broker: EffectDeclarationBroker; close(): void }>;
async function withEffects<T>(root: string, scopeId: string, options: ConfigLoadOptions, access: ScopeAccess,
  use: (application: EffectApplication, wait: Wait, snapshot: (operation: OperationRef) => Promise<string>, cards: (answered?: string, language?: Locale) => Promise<EffectDeclarationCards>) => Promise<T>, peer?: LocalPeerIdentity): Promise<T> {
  try {
    // KC-R4: a write creates no identity (`firstUse: 'require'`) and checks the project's catalog eligibility before any approval or target I/O.
    const firstUse = access === 'write' ? 'require' : 'create';
    const context = peer ? await loadConfiguredPeerScopeContext(root, scopeId, options, peer, access, firstUse)
      : await loadConfiguredScopeContext(root, scopeId, options, access, undefined, undefined, firstUse);
    const { config, layout, principal, path, installationId, projectId } = context, enroll = access === 'write' ? await context.catalogGuard() : null;
    const operations = readOperationsConfig(config as unknown as Record<string, unknown>);
    const catalog = resolveOperationCatalog(operations), targets = resolveOperationTargets(operations);
    const clock = new SystemTrustedClock();
    const sessions = peer ? await createLocalPeerSession(peer, principal.scopeIds, config.approvals.sessionTtlMs, clock)
      : await LocalOsSessionAuthority.create(principal.scopeIds, config.approvals.sessionTtlMs, clock);
    const source = contextPolicySource({ layout, config });
    const policy = new OperationPolicyAuthorization(source);
    // A producer of approvals, like Run reservation and the agent turn: the integrity key is created on first use (decisions only read it).
    const integrity = await openLocalIntegrityAuthority(layout, config.approvals.keyFile, true);
    const ledger = await path();
    const store = await openConfiguredLedger({ config, path: async () => ledger }, { migration: 'forbid' });
    const journal = openSqliteApprovalStore(ledger, config.storage.sqlite), locale = resolveLocale(undefined, options.env, config.language);
    try {
      const broker = new OperationApprovalBroker(journal.store, integrity, source, clock,
        { requestTtlMs: config.approvals.requestTtlMs, defaultAdmitWithinMs: config.approvals.requestTtlMs, // BeUser: the card shows what the input changes
          describe: operationInputDescriber(catalog, text => redactForRecord(text, getConfigKnownSecrets(config)), isSensitiveConfigKey,
            count => t('approval.operation.moreFields', { count }, locale)) });
      const application = new EffectApplication(catalog, targets, store, broker, sessions, policy, clock, { producer: PRINCIPAL_EFFECT_PRODUCER, custody: ledgerTargetCustody(ledger, config.storage.sqlite.busyTimeoutMs),
        installation: { pair: installationId && projectId ? { installationId, projectId } : null, ...(enroll ? { admit: enroll } : {}), revalidate: () => context.revalidate() } });
      // KC-R5: what this context binds an operation to: the pair, the ledger location and file, and the operation's owner (descriptor and target).
      const snapshot = async (operation: OperationRef) => {
        const descriptor = await catalog.resolve(operation), file = await stat(ledger);
        return JSON.stringify([installationId, projectId, ledger, file.dev, file.ino, descriptor, descriptor && targets.resolve(descriptor.targetKind)?.identity()]);
      };
      const cards = async (answered?: string, language = locale): Promise<EffectDeclarationCards> => {
        const levels = approvalAssuranceRegistry(approvalAssuranceProducerInventory(config.approvals.assuranceProducers).manifests.filter(level => level.active).map(({ level, rank }) => ({ level, rank, attests: () => false })));
        const audit = await openSqliteAuditStore(ledger, config.storage.sqlite), ttl = config.approvals.requestTtlMs;
        return { close: () => audit.close(), broker: new EffectDeclarationBroker(journal.store, integrity, source, clock, new AuditApplication(audit, integrity),
          { requestTtlMs: ttl, admitWithinMs: ttl, locale: language, levels, ...(answered ? { answered } : {}) }) };
      };
      return await use(application, (waitScope, approvalId, wait) => awaitOperationApproval(journal.store, integrity, { scopeId: waitScope, approvalId },
        () => clock.sample().wallMs, clock.sample().wallMs + wait.timeoutMs, wait.signal, wait.pollMs), snapshot, cards);
    } finally { journal.close(); store.close(); }
  } catch (error) { // the first typed refusal of a configured write names the catalog recovery path
    throw queryFailure(access === 'write' ? catalogWriteFailure(error) : error);
  }
}
function parsed(input: unknown): EffectCommand {
  try { return effectCommandSchema.parse(input); } catch (error) { throw queryFailure(error); }
}
async function submitConfiguredOperation(root: string, action: 'execute' | 'compensate', input: EffectCommand, options: ConfigLoadOptions, submit?: OperationSubmitOptions): Promise<EffectOutcome> {
  const command = parsed(input);
  const waited = await withEffects(root, command.scopeId, options, 'write', async (application, wait, snapshot) => {
    const admitted = await snapshot(command.operation), first = await application.submit(action, command);
    if (first.status !== 'approval-pending' || !submit?.awaitApproval) return { first };
    const decided = await wait(first.scopeId, first.approval.approvalId, submit.awaitApproval);
    return decided === 'timeout' || decided === 'cancelled' ? { first } : { first, admitted };
  });
  if (waited.admitted === undefined) return waited.first;
  // KC-R5: after the wait, one fresh authorized context from the root. A changed pair, ledger location or file, or operation owner stops
  // before the claim and the write; otherwise the one resubmission runs only through the new context (an allow applies, a deny or an
  // expired request is the broker's typed refusal).
  return withEffects(root, command.scopeId, options, 'write', async (application, _wait, snapshot) => {
    if (await snapshot(command.operation) !== waited.admitted) throw ErrorRegistry.createError('OPERATION_CONTEXT_CHANGED');
    return application.submit(action, command);
  });
}
export async function executeConfiguredOperation(root: string, input: EffectCommand, options: ConfigLoadOptions = {}, submit?: OperationSubmitOptions) {
  return submitConfiguredOperation(root, 'execute', input, options, submit);
}
export async function compensateConfiguredOperation(root: string, input: EffectCommand, options: ConfigLoadOptions = {}, submit?: OperationSubmitOptions) {
  return submitConfiguredOperation(root, 'compensate', input, options, submit);
}
/** `deckent operation declare`: a person at their own terminal closes one uncertain write (see `EffectApplication.declare`). It has no peer, MCP or runtime-service
 * entry; `answered` is the card this call was answered on, `language` the one the person asked for. Null: this scope has no such command. */
export async function declareConfiguredOperation(root: string, input: EffectStatement, options: ConfigLoadOptions = {}, answered?: string, language?: Locale): Promise<EffectOutcome | null> {
  await assertAuthorityWitness('declareOperation', localPrincipalChannel() ?? (localPrincipalPeer() ? 'mcp' : undefined), personWitness(root, options));
  let statement: EffectStatement;
  try { statement = effectStatementSchema.parse(input); } catch (error) { throw queryFailure(error); }
  return withEffects(root, statement.scopeId, options, 'write', async (application, _wait, _snapshot, open) => {
    const cards = await open(answered, language);
    try { return await application.declare(statement, cards.broker); } finally { cards.close(); }
  });
}
export async function inspectConfiguredOperation(root: string, query: { readonly scopeId: string; readonly commandId: string }, options: ConfigLoadOptions = {}) {
  return withEffects(root, query.scopeId, options, 'read', inspectRecord(query));
}
const inspectRecord = (query: { readonly scopeId: string; readonly commandId: string }) => async (application: EffectApplication) =>
  Object.freeze({ schemaVersion: 1 as const, record: await application.inspect(query.scopeId, query.commandId) });
/** Runtime service entries (C12 G4): the socket peer is the principal and the core never blocks — a required approval is the pending
 * outcome, resubmitted with the same command after a decision (no wait over the socket). Input is revalidated here before any I/O. */
export async function submitPeerOperation(root: string, action: 'execute' | 'compensate', input: unknown, peer: LocalPeerIdentity, options: ConfigLoadOptions = {}) {
  const command = parsed(input);
  return withEffects(root, command.scopeId, options, 'write', application => application.submit(action, command), peer);
}
export async function inspectPeerOperation(root: string, input: unknown, peer: LocalPeerIdentity, options: ConfigLoadOptions = {}) {
  let query;
  try { query = runtimeOperationQuerySchema.parse(input); } catch (error) { throw queryFailure(error); }
  return withEffects(root, query.scopeId, options, 'read', inspectRecord(query), peer);
}
/** The catalog operations a surface can reach on this installation (the unified catalog restricted to configured target kinds; Core code
 * operations have no configurable target). Inspection data for tool hints only: it grants nothing, and each call resolves again. */
export async function describeConfiguredOperationTools(root: string, options: ConfigLoadOptions = {}): Promise<readonly OperationDescriptor[]> {
  try {
    const operations = readOperationsConfig(await loadComposedConfig(root, { ...options, heal: false }) as unknown as Record<string, unknown>);
    const configured = resolveOperationTargets(operations);
    return Object.freeze(resolveOperationCatalog(operations).entries().map(entry => entry.descriptor).filter(descriptor => configured.resolve(descriptor.targetKind) !== null));
  } catch (error) { throw queryFailure(error); }
}
