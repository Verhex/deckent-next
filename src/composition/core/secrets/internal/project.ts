import type { ModelInspectionSnapshot } from '#composition/core/model-inspection/index.js';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { bindGlobalFolder, configuredSecretResolver, withKnownSecretValues, DeckentError, ErrorRegistry, globalWriterOptions, isCodedError, SystemTrustedClock, withCheckedLock, type ConfigLoadOptions } from '#platform/index.js';
import { admitProjectVault, directoryLocation, FileProjectIdentityStore, handOverProjectVault, inspectProjectVaultHandover, installationSecretRoot,
  localPrincipalChannel, localPrincipalPeer, openLocalIntegrityAuthority, openProjectVaultStore, openSecretGrantStore, openSqliteAuditStore, projectRepository, projectVaultDirectory, readProjectDeck, recordProjectVaultEvidence } from '#adapters/index.js';
import { assessProjectVaultOwnership, assertPublicSecretName, assertAuthorityWitness, AuditApplication, AuthorityDecisionRecords, SecretStoreAdministration, credentialSourceError, decideCredentialSource, decideProjectVaultHandover, decideSecretGrant,
  deckDeclaration, findSecretGrant, parseDeckDeclarations, policySecretChangeAuthorization, projectVaultAnchorSchema, projectVaultClaimed, type AuthorityWitness,
  type CredentialSource, type SecretProjectTarget, type ProjectCredentialResolver, type ProjectVaultAnchor } from '#engine/index.js';
import { assertMainStoreTrust, loadComposedConfig } from '#composition/core/root/index.js';
import { loadConfiguredScopeContext, loadConfiguredInstallationIdentity, personWitness, provenInstallationMachine } from '#composition/core/scoped-request/index.js';

type ScopeContext = Awaited<ReturnType<typeof loadConfiguredScopeContext>>;
/** What the project credential path needs of a verified scope context (the invocation and scoped-request contexts both carry it). */
type ProjectSecretContext = Pick<ScopeContext, 'config' | 'layout' | 'installationId' | 'projectId'>;
const lockMs = (context: ProjectSecretContext) => context.config.configFile.writeLockTimeoutMs;
const envOf = (options: ConfigLoadOptions) => ({ env: options.env ?? process.env, platform: options.platform ?? process.platform });
/** The machine of the vault's own project (a linked worktree's main working tree). */
const machineOf = (anchor: ProjectVaultAnchor, options: ConfigLoadOptions) => () => provenInstallationMachine(anchor.projectRoot, anchor.installationId, options);
const hasVaultRoot = (options: ConfigLoadOptions) => {
  const { env, platform } = envOf(options);
  return installationSecretRoot(env, platform) !== null;
};
const vaultFolder = (options: ConfigLoadOptions) => {
  if (!hasVaultRoot(options)) throw ErrorRegistry.createError('SECRET_STORE_UNAVAILABLE', { params: { backend: 'project-vault' } });
  return bindGlobalFolder(options);
};
/**
 * The project a vault belongs to (owner decision 5, lead 2026-10-21): a verified linked worktree resolves to its repository's main working tree
 * (one project, one vault, one grant record); any other project to itself. A `.git` file that is not a worktree of its repository (a copied
 * worktree folder) is `SECRET_PROJECT_VAULT_CLAIMED`. Null: the anchor has no installation or project identity yet.
 */
export async function resolveProjectVaultAnchor(context: ProjectSecretContext, options: ConfigLoadOptions, snapshot?: ModelInspectionSnapshot, storedOnly = false): Promise<ProjectVaultAnchor | null> {
  const projectRoot = context.config.projectRoot, repository = await projectRepository(projectRoot);
  if (repository.kind === 'foreign') {
    // Work checks go on only when no vault was ever written for this project: one that exists, now unreachable, must close them.
    // A lost repository cannot tell whose vault this worktree shares, so it closes them too.
    const { installationId, projectId } = context;
    if (storedOnly && !repository.lost && (installationId === null || projectId === null
      || !await projectVaultDirectory((await vaultFolder(options)).root, { installationId, projectId }, false))) return null;
    throw projectVaultClaimed({ projectRoot });
  }
  let installationId = context.installationId, projectId = context.projectId, dataRoot = context.layout.root, anchorRoot = projectRoot;
  if (repository.kind === 'linked' && repository.mainWorkTree !== null && repository.mainWorkTree !== projectRoot) {
    const main = await (snapshot?.configFor(repository.mainWorkTree) ?? loadComposedConfig(repository.mainWorkTree, { ...options, heal: false }));
    const installation = await loadConfiguredInstallationIdentity(main.projectRoot, options, snapshot ? { config: main, inspectSource: snapshot.inspectSource } : undefined);
    const project = await new FileProjectIdentityStore(main.projectRoot, main.configFile.writeLockTimeoutMs).read();
    installationId = installation.status === 'available' ? installation.value.installationId : null;
    projectId = project.status === 'available' ? project.value.projectId : null;
    dataRoot = main.productLayout.root; anchorRoot = main.projectRoot;
  }
  const binding = await directoryLocation(dataRoot), location = await directoryLocation(anchorRoot);
  if (installationId === null || projectId === null || binding === null || location === null) return null;
  return projectVaultAnchorSchema.parse({ installationId, projectId, binding, repository: repository.kind === 'none' ? null : repository.repository, projectRoot: location.canonicalRoot });
}
/** Read-only target shown before consent: no vault, identity or grant is created. A handover's card also names the vault record it is about. */
export async function inspectSecretProjectTarget(projectRoot: string, scopeId: string, options: ConfigLoadOptions = {}, handover = false): Promise<SecretProjectTarget> {
  const workingFolder = (await directoryLocation(projectRoot))?.canonicalRoot ?? projectRoot;
  const context = await loadConfiguredScopeContext(workingFolder, scopeId, options, 'read').catch(error => {
    if (isCodedError(error, 'POLICY_UNAVAILABLE')) throw ErrorRegistry.createError('POLICY_UNAVAILABLE', { params: { scope: scopeId }, cause: error });
    throw error;
  });
  const anchor = await resolveProjectVaultAnchor(context, options);
  if (!anchor) throw ErrorRegistry.createError('SECRET_PROJECT_IDENTITY_REQUIRED');
  const directory = handover ? await projectVaultDirectory((await vaultFolder(options)).root, anchor, false) : null;
  return Object.freeze({ anchor, workingFolder, ...(directory ? { vault: await inspectProjectVaultHandover(directory, anchor, machineOf(anchor, options)) } : {}) });
}
function assertShownTarget(anchor: ProjectVaultAnchor | null, shown?: SecretProjectTarget): void {
  if (shown && (!anchor || anchor.projectRoot !== shown.anchor.projectRoot || assessProjectVaultOwnership(shown, anchor) !== 'match')) throw ErrorRegistry.createError('SECRET_PROJECT_TARGET_CHANGED');
}
/** Check before write admission can bootstrap identities or scope bindings, then again on the writer's own context. */
async function secretWriteContext(projectRoot: string, scopeId: string, options: ConfigLoadOptions, shown?: SecretProjectTarget) {
  if (shown) options = { ...options, force: true };
  projectRoot = (await directoryLocation(projectRoot))?.canonicalRoot ?? projectRoot;
  if (shown) assertShownTarget(await resolveProjectVaultAnchor(await loadConfiguredScopeContext(projectRoot, scopeId, options, 'read'), options), shown);
  const context = await loadConfiguredScopeContext(projectRoot, scopeId, options, 'write'), anchor = await resolveProjectVaultAnchor(context, options);
  assertShownTarget(anchor, shown);
  if (!anchor) throw ErrorRegistry.createError('SECRET_PROJECT_IDENTITY_REQUIRED');
  return { context, anchor };
}
/** The project's vault, read-only (also the inventory's current project): its anchor, directory (null: never written), `.deck`, store and grants. An existing vault of another owner is refused. */
export async function openProjectSecrets(context: ProjectSecretContext, options: ConfigLoadOptions, snapshot?: ModelInspectionSnapshot, storedOnly = false) {
  const anchor = await resolveProjectVaultAnchor(context, options, snapshot, storedOnly);
  if (!anchor) return null;
  const folder = await vaultFolder(options), { root } = folder, directory = await projectVaultDirectory(root, anchor, false);
  if (storedOnly && !directory) return null;
  if (directory) await admitProjectVault(directory, anchor, false, 0, lockMs(context), undefined, machineOf(anchor, options));
  const text = await readProjectDeck(context.config.projectRoot), { platform } = envOf(options);
  return { anchor, root, directory, deck: text === null ? null : parseDeckDeclarations(text),
    store: directory ? openProjectVaultStore(directory, anchor, folder.env, platform) : null,
    grants: directory ? await openSecretGrantStore(root, anchor, lockMs(context)).read() : null };
}
type OpenedProjectSecrets = NonNullable<Awaited<ReturnType<typeof openProjectSecrets>>>;
function credentialSource(opened: OpenedProjectSecrets, name: string, has: (name: string) => boolean) {
  const declaration = deckDeclaration(opened.deck, name);
  return decideCredentialSource({ identified: true, declaration, projectHas: declaration !== 'main' && has(name),
    granted: opened.grants !== null && findSecretGrant(opened.grants, name) !== null });
}
function readCredential(opened: OpenedProjectSecrets, source: 'project' | 'main', name: string, context: ProjectSecretContext, options: ConfigLoadOptions) {
  return source === 'project' ? opened.store!.get(name) : configuredSecretResolver(context.config, options)(name);
}
/**
 * The one provider credential entry point (PRE-8 v2 §1.5): every provider read (model invocation and its invocable-now check, model
 * discovery, provider workspaces) goes through `.deck` → ownership → project vault or main vault through a grant → typed refusal, before any
 * value is read. An injected `options.secretResolver` (tests, SDK) substitutes only the final main-vault read. A personal-file MCP server's `$DECK:` key
 * comes here too (KER-17 amendment 2026-10-28); installation-level secrets (backup passphrase, `$DECK:` in global config) never do.
 */
export function projectCredentialResolver(context: ProjectSecretContext, scopeId: string, options: ConfigLoadOptions, snapshot?: ModelInspectionSnapshot): ProjectCredentialResolver {
  const decide = async (name: string): Promise<{ readonly decision: CredentialSource; readonly opened: Awaited<ReturnType<typeof openProjectSecrets>> }> => {
    assertPublicSecretName(name);
    const opened = await openProjectSecrets(context, options, snapshot);
    if (!opened) return { decision: decideCredentialSource({ identified: false, declaration: 'undeclared', projectHas: false, granted: false }), opened };
    const names = deckDeclaration(opened.deck, name) !== 'main' && opened.store ? await opened.store.listNames() : [];
    return { decision: credentialSource(opened, name, key => names.includes(key)), opened };
  };
  return Object.freeze({
    async check(name: string) { return (await decide(name)).decision; },
    async resolve(name: string) {
      const { decision, opened } = await decide(name);
      if (decision.source === 'refused') throw credentialSourceError(decision.code, { name, project: opened?.anchor.projectRoot ?? context.config.projectRoot, scopeId });
      // An injected resolver may answer without a promise, so the refusal is caught around the await, never on the returned value.
      try { return await readCredential(opened!, decision.source, name, context, options); }
      catch (error) {
        if (error instanceof DeckentError && error.code === 'SECRET_STORE_TRUST_REQUIRED')
          throw ErrorRegistry.createError(error.code, { params: { ...error.params, scope: scopeId } });
        throw error;
      }
    },
  });
}
/**
 * Only declared project names and this anchor's grants are candidates. The provider reader checks ownership,
 * shadowing, reserved names and grants. No installation-wide inventory or fallback.
 */
export async function workSecretContext<T extends ProjectSecretContext>(context: T, options: ConfigLoadOptions): Promise<T> {
  const result = await readWorkSecrets(context, options);
  if ('failure' in result) throw result.failure;
  return result.context;
}
/** Only read projections can proceed without the work text. Never attach the failed lookup or its parameters to a view. */
export async function workTextProtection(context: ProjectSecretContext, options: ConfigLoadOptions) {
  const result = await readWorkSecrets(context, options);
  return 'failure' in result ? { config: context.config, hidden: result.source } : { config: result.context.config };
}
async function readWorkSecrets<T extends ProjectSecretContext>(context: T, options: ConfigLoadOptions):
  Promise<{ context: T } | { failure: DeckentError; source: 'deck' | 'project' | 'main' }> {
  let source: 'project' | 'main' = 'project';
  if (!context.config.projectRoot || !hasVaultRoot(options)) return { context }; // No installation folder can hold a vault or grants.
  try {
    const opened = await openProjectSecrets(context, options, undefined, true);
    if (!opened) return { context };
    const candidates = new Set(opened.grants?.grants.map(grant => grant.name));
    for (const [name, source] of opened.deck ?? []) if (source === 'project') candidates.add(name);
    const main: string[] = [], store = opened.store!;
    const select = (has: (name: string) => boolean) => {
      const project: string[] = [];
      for (const name of candidates) {
        assertPublicSecretName(name);
        const decision = credentialSource(opened, name, has);
        if (decision.source === 'project') project.push(name);
        if (decision.source === 'main') main.push(name);
      }
      return project;
    };
    const values: string[] = [];
    if (store.readSelected) values.push(...await store.readSelected(select));
    else {
      const names = new Set(await store.listNames());
      for (const name of select(key => names.has(key))) {
        const value = await store.get(name);
        if (value !== undefined) values.push(value);
      }
    }
    if (main.length) {
      source = 'main';
      const resolve = configuredSecretResolver(context.config, options);
      if (resolve.readMany) values.push(...await resolve.readMany(main));
      else for (const name of main) {
        const value = await resolve(name);
        if (value !== undefined) values.push(value);
      }
    }
    return { context: Object.freeze({ ...context, config: withKnownSecretValues(context.config, values) }) };
  } catch (error) {
    const failure = error instanceof DeckentError ? error : ErrorRegistry.createError('SECRET_STORE_UNAVAILABLE', { params: { backend: source + '-vault' } });
    return { failure, source: failure.code === 'DECK_FILE_INVALID' ? 'deck' : source };
  }
}
/** Typed refusal before send (headless, Brain, runtime and terminal turns alike): the decision, never a transport error. */
export async function assertProjectCredential(context: ProjectSecretContext, scopeId: string, name: string, options: ConfigLoadOptions, snapshot?: ModelInspectionSnapshot): Promise<void> {
  const decision = await projectCredentialResolver(context, scopeId, options, snapshot).check(name);
  if (decision.source === 'main' && !options.secretResolver) {
    const { env, platform } = envOf(options);
    return assertMainStoreTrust(context.config, scopeId, env, platform);
  }
  if (decision.source !== 'refused') return;
  const anchor = await resolveProjectVaultAnchor(context, options, snapshot).catch(() => null);
  throw credentialSourceError(decision.code, { name, project: anchor?.projectRoot ?? context.config.projectRoot, scopeId });
}
/** The same decision for a project root and scope (the terminal `/provider` window, after storing a key). */
export async function assertConfiguredProjectCredential(projectRoot: string, scopeId: string, name: string, options: ConfigLoadOptions = {}): Promise<void> {
  await assertProjectCredential(await loadConfiguredScopeContext(projectRoot, scopeId, options, 'read'), scopeId, name, options);
}
/** The human gate of every project-secret authority write (law audit MAJOR 2): the same terminal attestation as `approval decide`, refused for the
 * MCP actor and for any request relayed over the runtime socket (a peer); off a terminal (an agent's host shell) nothing is read or written. */
async function witnessed(write: string, witness: AuthorityWitness) {
  await assertAuthorityWitness(write, localPrincipalChannel() ?? (localPrincipalPeer() ? 'mcp' : undefined), witness);
}
/** Opens the project's vault for a writer: anchor required, directory created, ownership recorded (a copy is refused). */
/** The project's ledger for one sealed decision; its integrity key is created on first sealed use (as `init policy --upgrade --apply` does). */
const ledgerOf = (context: ScopeContext) => async () => {
  const store = await openSqliteAuditStore(await context.path(), context.config.storage.sqlite, 'forbid');
  try { return { store, audit: new AuditApplication(store, await openLocalIntegrityAuthority(context.layout, context.config.approvals.keyFile, true)) }; }
  catch (error) { store.close(); throw error; }
};
async function writerContext(projectRoot: string, scopeId: string, options: ConfigLoadOptions, shown?: SecretProjectTarget) {
  const { context, anchor } = await secretWriteContext(projectRoot, scopeId, options, shown);
  const clock = new SystemTrustedClock(), folder = await vaultFolder(options), directory = (await projectVaultDirectory(folder.root, anchor, true, folder.check))!;
  await admitProjectVault(directory, anchor, true, clock.sample().wallMs, lockMs(context), folder.check, machineOf(anchor, options));
  // The earlier record is renewed by the first write that is allowed and recorded, never by the admission before that decision.
  const allowed = async <T>(write: () => Promise<T>) => { await recordProjectVaultEvidence(directory, anchor, lockMs(context), machineOf(anchor, options), folder.check); return write(); };
  return { context, anchor, folder, directory, clock, open: ledgerOf(context), allowed };
}
/** `deckent secret grant|revoke NAME --scope S`: lend (or take back) main-vault key NAME to this project, decided on `secret`/`set` and sealed first. */
export async function changeProjectSecretGrant(projectRoot: string, scopeId: string, name: string, action: 'grant' | 'revoke', source: 'card' | 'admin',
  options: ConfigLoadOptions = {}, witness: AuthorityWitness = personWitness(projectRoot, options), shown?: SecretProjectTarget) {
  assertPublicSecretName(name);
  options = await globalWriterOptions(options);
  await witnessed('secretGrant', witness);
  const { context, anchor, folder, clock, open, allowed } = await writerContext(projectRoot, scopeId, options, shown), ledger = await open();
  try {
    const records = new AuthorityDecisionRecords(ledger.audit), grants = openSecretGrantStore(folder.root, anchor, lockMs(context), folder.check);
    const file = await decideSecretGrant({ principal: context.principal, scopeId, name, action, source, commandId: randomUUID() },
      { anchor, policy: context.document, record: (subject, atMs) => records.record(subject, atMs),
        store: { id: grants.id, read: () => grants.read(), update: change => allowed(() => grants.update(change)) }, now: () => clock.sample().wallMs });
    return Object.freeze({ name, project: anchor.projectRoot, granted: findSecretGrant(file, name) !== null, revision: file.revision });
  } finally { ledger.store.close(); }
}
/** `deckent secret set NAME --project`: the governed change (policy cell, `secret-change` audit before the write) on this project's own vault. */
export async function setProjectSecret(projectRoot: string, scopeId: string, name: string, value: string | null, options: ConfigLoadOptions = {}, witness: AuthorityWitness = personWitness(projectRoot, options)) {
  options = await globalWriterOptions(options);
  await witnessed('secretSet', witness);
  const { context, anchor, folder, directory, clock, open, allowed } = await writerContext(projectRoot, scopeId, options), ledger = await open();
  try {
    const store = openProjectVaultStore(directory, anchor, folder.env, options.platform);
    const administration = new SecretStoreAdministration({ ...store, set: (key, next) => allowed(() => store.set(key, next)), delete: key => allowed(() => store.delete(key)) }, policySecretChangeAuthorization(context.document, context.principal), event => { ledger.audit.record(event); },
      () => clock.sample().wallMs, { exclusive: work => withCheckedLock(join(directory, '.vault'), work, lockMs(context), folder.check), selected: async () => store.descriptor.id });
    const request = { principal: { issuer: context.principal.issuer, subject: context.principal.subject }, scopeId, name };
    if (value === null) return Object.freeze({ name, project: anchor.projectRoot, removed: await administration.delete(request) });
    await administration.set(request, value);
    // A hint after a committed change must never turn a successful write into a failure.
    const declared = await readProjectDeck(context.config.projectRoot)
      .then(text => text !== null && deckDeclaration(parseDeckDeclarations(text), name) === 'project').catch(() => false);
    return Object.freeze({ name, project: anchor.projectRoot, removed: false, ...(!declared && { declarationRequired: true }) });
  } finally { ledger.store.close(); }
}
/** `deckent secret handover`: a moved project takes its vault along — an intact record whose owner's data root is gone — or, only on the card that shows it,
 * the project's own vault opens again under another device number when its record names no machine (owner 366). Either is authorized on `secret`/`set`
 * (resource `project-vault`) and sealed before the binding changes (Astra REVISE 2704 A). A lost record is refused, never recovered here. */
export async function handOverProjectSecrets(projectRoot: string, scopeId: string, options: ConfigLoadOptions = {}, witness: AuthorityWitness = personWitness(projectRoot, options), shown?: SecretProjectTarget) {
  options = await globalWriterOptions(options);
  await witnessed('secretHandover', witness);
  const { context, anchor } = await secretWriteContext(projectRoot, scopeId, options, shown);
  const folder = await vaultFolder(options), directory = await projectVaultDirectory(folder.root, anchor, false);
  if (!directory) throw projectVaultClaimed(anchor);
  const clock = new SystemTrustedClock(), now = () => clock.sample().wallMs;
  const record = await handOverProjectVault(directory, anchor, now(), lockMs(context), async (recorded, reopens) => {
    const ledger = await ledgerOf(context)();
    try {
      const records = new AuthorityDecisionRecords(ledger.audit);
      decideProjectVaultHandover({ principal: context.principal, scopeId, commandId: randomUUID() },
        { from: recorded.anchor, to: anchor, reopens, policy: context.document, record: (subject, atMs) => records.record(subject, atMs), now });
    } finally { ledger.store.close(); }
  }, folder.check, machineOf(anchor, options), shown?.vault);
  return Object.freeze({ project: record.anchor.projectRoot, handedOverAtMs: record.handedOverAtMs });
}

/** A6-3 (alpha.63.2, Astra 3042 R2): the names the person granted this project's main vault; the runtime service keeps those environment names so
 * an environment-backed grant still resolves. The grant is the authority: a name that only appears in a config file is not passed. Names only. */
export async function grantedMainSecretNames(projectRoot: string, options: ConfigLoadOptions): Promise<readonly string[]> {
  try {
    const config = await loadComposedConfig(projectRoot, { ...options, heal: false, onWarning: () => {} });
    const installation = await loadConfiguredInstallationIdentity(config.projectRoot, options);
    const project = await new FileProjectIdentityStore(config.projectRoot, config.configFile.writeLockTimeoutMs).read();
    if (installation.status !== 'available' || project.status !== 'available') return [];
    const opened = await openProjectSecrets({ config, layout: config.productLayout, installationId: installation.value.installationId, projectId: project.value.projectId } as ProjectSecretContext, options);
    return opened?.grants ? opened.grants.grants.map(grant => grant.name) : [];
  } catch { return []; }
}
