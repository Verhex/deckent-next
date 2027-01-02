import { createHash } from 'node:crypto';
import { basename, dirname } from 'node:path';
import { timedAsync } from '#platform/index.js';
import { configuredAttachmentStore, configuredInstallationProjectContext, configuredRebindAudit, inspectConfiguredInstallationSource, loadComposedConfig, reportIncompleteRebind, resolveConfiguredScopeMembership, retainStoreAudit, withoutSecrets } from '#composition/core/root/index.js';
import { userInfo } from 'node:os';
import { assertGlobalConfigEnvironment, ErrorRegistry, inspectProductFile, isCodedError, productResourcePath, type ConfigLoadOptions, type ProductLayout, type ResolvedConfig } from '#platform/index.js';
import { ledgerIsCurrent, readScopeCompanies, inspectInstallationSourceFiles, withOperationInventory, type OperationInventory, attachmentLifecycle, attachedProjectsArrived, identityInForce, registeredSourceDisk, relocateInstallationProjectReference, FileProjectAttachmentStore, openSqliteAuditStore, openReadOnlyAuditStore, openLocalIntegrityAuthority, FileInstallationIdentityStore, FileProjectIdentityStore, catalogProjectEligibility, pinCatalogProject, localInstallationBindingSource, localPrincipalChannel, inspectFilesystemIdentity, ledgerFileIdentity, readLocalOsIdentity, verifyLocalPeerIdentity, type LocalPeerIdentity } from '#adapters/index.js';
import { REBIND_CLASS, type InstallationBinding, type InstallationIdentityChoice } from '#domain/index.js';
import { authorizeApproval, auditRebindRefusal, AuditApplication, ProjectAttachmentError, InstallationIdentityError, ProjectIdentityError, PolicyAuthorizationError,
  resolvePolicyScopeMembership, sameProjectAttachmentAuthority, type InstallationBindingCapability, type ScopeAccess, type SourceRepairKind } from '#engine/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { admitInstallationRebinding, plainMacosRebinding } from './rebind.js';
/** Membership precedes identity bootstrap; only write admission pins scopes. Authentication/policy precede the ledger locator. */
// The local OS identity is read after the policy loads: unsupported policy custody (native Windows) refuses POLICY_UNAVAILABLE before
// any identity access (PLATFORM-TEMIZLIK). A socket peer is still verified first, so an unauthenticated caller learns nothing about policy.
type ScopeReadInputs = Readonly<{ config: ResolvedConfig; document: Awaited<ReturnType<ReturnType<typeof contextPolicySource>['load']>>;
  inspectSource: NonNullable<Parameters<typeof configuredInstallationProjectContext>[4]> }>;
type CheckRunControlLocation = (location: string) => void;
const bindingDigest = (fields: readonly unknown[]) => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const controlLocation = (config: ResolvedConfig) => bindingDigest([config.projectRoot, config.company.id, config.installation.sharedRegistrationId, config.approvals.keyFile,
  ...(['installationIdentity', 'ledger', 'policy', 'bindings', 'approvals'] as const).map(resource => productResourcePath(config.productLayout, resource))]);
const approvalLocation = async (config: ResolvedConfig, principal: ReturnType<typeof readLocalOsIdentity> & { readonly scopeIds: readonly string[] }, path: string) => bindingDigest([controlLocation(config), path, await ledgerFileIdentity(path), principal.id, principal.issuer, principal.subject, principal.assurance, principal.scopeIds]); // Company, key, ledger and policy paths, the ledger path's file identity as read now, actor and scopes of an approval context
/** `firstUse: 'require'`: a write context that creates, binds or upgrades no identity and repairs no source; a missing or pending identity refuses
 * typed (INSTALLATION_IDENTITY_UNAVAILABLE / PROJECT_IDENTITY_UNAVAILABLE), so a refused request leaves none behind. Background loops take it: a
 * project folder moved away while the service runs is reported, never re-created at its old path. */
export const loadConfiguredScopeContext = (projectRoot: string, scopeId: string, options: ConfigLoadOptions, access: ScopeAccess, inspected?: ScopeReadInputs, checkLocation?: CheckRunControlLocation,
  firstUse: FirstUse = 'create', beforeWrite?: (config: ResolvedConfig) => void) => timedScopeContext(projectRoot, scopeId, options, readLocalOsIdentity, access, inspected, undefined, checkLocation, firstUse, undefined, beforeWrite);
export const loadConfiguredPeerScopeContext = async (projectRoot: string, scopeId: string, options: ConfigLoadOptions, peer: LocalPeerIdentity, access: ScopeAccess,
  firstUse: FirstUse = 'create') => {
  const verified = verifyLocalPeerIdentity(peer);
  return timedScopeContext(projectRoot, scopeId, options, () => verified, access, undefined, undefined, undefined, firstUse);
};
/** A read context while the ledger still waits for the service start's upgrade: the same policy, membership and identities, its company pins read
 * from the older schema and nothing written. Only the person's encrypted-store decision and the held change below take it. */
export const loadScopeContextBeforeUpgrade = (projectRoot: string, scopeId: string, options: ConfigLoadOptions) => timedScopeContext(projectRoot, scopeId, options,
  readLocalOsIdentity, 'read', undefined, undefined, undefined, 'require', olderInventory);
/** `loadConfiguredScopeContext` for a view that only looks (a policy preview): the same checks and refusals, no SQLite sidecar file beside a closed ledger. */
export const observeConfiguredScopeContext = (projectRoot: string, scopeId: string, options: ConfigLoadOptions) => timedScopeContext(projectRoot, scopeId, options,
  readLocalOsIdentity, 'read', undefined, undefined, undefined, 'create', sidecarFreeInventory(false));
/** The checks of a peer's own request, attachment and source membership included, for a question that repeats by itself: nothing is pinned, repaired or created, no SQLite sidecar file either. */
export const observeConfiguredPeerScope = async (projectRoot: string, scopeId: string, options: ConfigLoadOptions, peer: LocalPeerIdentity) => {
  const verified = verifyLocalPeerIdentity(peer);
  return timedScopeContext(projectRoot, scopeId, options, () => verified, 'read', undefined, undefined, undefined, 'require', olderInventory);
};
/** The context `terminal attach --relocate` repairs a project in, before or after the upgrade: a ledger of this build is asked and pinned as ever; an older
 * one is only read, so a move together with an upgrade meets the same scope, company and policy checks. */
export const loadRelocationContext = (projectRoot: string, scopeId: string, options: ConfigLoadOptions, access: ScopeAccess) => timedScopeContext(projectRoot, scopeId, options,
  readLocalOsIdentity, access, undefined, undefined, undefined, 'create', olderInventory);
/** Pins read without leaving an SQLite sidecar file beside the ledger; `beforeUpgrade` also accepts the schema a service start still has to upgrade. */
const sidecarFreeInventory = (beforeUpgrade: boolean): InventoryLookup => async config => {
  const path = await inspectProductFile(config.productLayout, 'ledger', ['-wal', '-shm', '-journal'])
    .catch(error => { if (isCodedError(error, 'MANAGED_FILE_MISSING')) return null; throw error; });
  return { pinnedCompanies: scopes => path ? readScopeCompanies(path, config.storage.sqlite.busyTimeoutMs, scopes, true, beforeUpgrade) : new Map() };
};
const olderInventory = sidecarFreeInventory(true);
/** Where the identity record places the installation, as a person knows the folder, and whether that was this computer, where it names one. */
const formerInstallation = (binding: InstallationBinding | null | undefined, captured: InstallationBindingCapability | undefined) => binding ? {
  folder: basename(binding.canonicalRoot) === '.deckent' ? dirname(binding.canonicalRoot) : binding.canonicalRoot,
  computer: !('machineDigest' in binding) || !binding.machineDigest || !captured || !('machineDigest' in captured) ? null : captured.machineDigest === binding.machineDigest ? 'same' as const : 'other' as const } : null;
/** What a person decides on for an installation that moved: the same settings, policy and membership, and its identity as it stands in its folder but
 * not yet in force here. `keep` is `init identity --keep`, or `terminal attach --relocate` for a registered source, as setup leaves the first installation
 * of an account, with its own admission, lock and audit, for exactly the records and place seen now and while `unchanged` holds. An attached project, and a source with a project that
 * did not relocate yet, refuse as `init identity --keep` does. */
export async function loadMovedInstallation(projectRoot: string, scopeId: string, options: ConfigLoadOptions, recorded: boolean) {
  const { config, document, principal } = await scopeAuthority(projectRoot, scopeId, options, readLocalOsIdentity, undefined, undefined, false, recorded ? undefined : olderInventory);
  return readBootstrapIdentity(async () => {
    const registry = new FileProjectAttachmentStore(config.productLayout, options, config.installation.profileMaxBytes, config.installation.writeLockTimeoutMs), registration = await registry.registration();
    const source = registration && !registration.unregistered && registration.source.projectRoot === config.projectRoot && !await registry.attachment() && await attachedProjectsArrived(registration) ? registration.source : null;
    if (!source) await attachmentLifecycle(config, options).assert();
    const store = new FileInstallationIdentityStore(config.productLayout, config.configFile.writeLockTimeoutMs, undefined, config.installation);
    const { admission } = await admitInstallationRebinding(config, options, store, principal);
    const look = async () => { const { class: change, installationId, binding, captured, anchor } = await store.inspectPlainRebinding(config.projectRoot); return { change, installationId, binding, captured, anchor, registration: await registry.registration() }; };
    const seen = await look(), digest = bindingDigest([seen]), project = await new FileProjectIdentityStore(config.projectRoot).read();
    if (config.installation.sharedRegistrationId || seen.change !== REBIND_CLASS.moved || admission.basis !== 'human-tty') throw new InstallationIdentityError('INSTALLATION_IDENTITY_REBIND_REQUIRED');
    return { config, document, principal, installationId: seen.installationId, projectId: project.status === 'available' ? project.value.projectId : null, identityMove: { digest, former: formerInstallation(seen.binding, seen.captured), async keep(unchanged: () => Promise<boolean>) {
      const approved = async () => { if (bindingDigest([await look()]) !== digest || !await unchanged()) throw new InstallationIdentityError('INSTALLATION_IDENTITY_RESOLUTION_INVALID'); };
      let incomplete = false;
      if (source) await readBootstrapIdentity(() => relocateInstallationProjectReference(projectRoot, source.scopeId, options, (path, scope, actor, locked) => inspectSourceBeforeUpgrade(path, scope, actor, options, locked), false,
        (moved, actor) => configuredRebindAudit(moved, actor, options, () => { incomplete = true; }), undefined, approved));
      else incomplete = !!(await resolveConfiguredInstallationIdentity(projectRoot, 'keep', options, approved)).auditIncomplete;
      if (incomplete) reportIncompleteRebind(config, options);
    } } };
  }, 'keep');
}
/** Whether the configured ledger can take a record of this build now; an older one (false) or a missing one (null) cannot until the service start prepares it. */
export async function configuredLedgerIsCurrent(config: ResolvedConfig) {
  try { return ledgerIsCurrent(await inspectProductFile(config.productLayout, 'ledger', ['-wal', '-shm', '-journal']), config.storage.sqlite.busyTimeoutMs); }
  catch (error) { if (isCodedError(error, 'MANAGED_FILE_MISSING')) return null; throw error; }
}
/** Whether an older ledger still waits for the backup its upgrade requires: until then no service can start (on the daily schedule: unless a verified set of the last day stands in). */
export async function heldByRequiredBackup(projectRoot: string, options: ConfigLoadOptions) {
  const config = await loadComposedConfig(projectRoot, { ...options, force: true, heal: false, secretResolver: async () => undefined });
  return (options.platform ?? process.platform) === 'linux' && (config.backup.schedule === 'before-upgrade' || config.backup.schedule === 'daily') && await configuredLedgerIsCurrent(config) === false;
}
/** Set only while a required pre-upgrade backup holds the older ledger back, so no service can run: the person's changes that backup needs (its
 * passphrase, the encrypted store that keeps it) then take the read context, and their audit events wait in the signed machine record. */
export async function loadScopeContextHeldByBackup(projectRoot: string, scopeId: string, options: ConfigLoadOptions) {
  if (!await heldByRequiredBackup(projectRoot, options)) return null;
  const context = await loadScopeContextBeforeUpgrade(projectRoot, scopeId, options);
  if (!context.installationId) return null;
  return { context, record: (event: Parameters<typeof retainStoreAudit>[2]) => retainStoreAudit(context.config, options, event) };
}
/** `existing`: as `create`, for an identity that is there already; a missing one refuses typed and is never made again. */
export type FirstUse = 'create' | 'existing' | 'require';
/** A scope's config, policy and principal without a context's installation, attachment or identity reads: no repair, publication, pin, scope record, journal-mode change, ledger row or SQLite sidecar file. */
export const loadConfiguredScopeAuthority = async (projectRoot: string, scopeId: string, options: ConfigLoadOptions, peer?: LocalPeerIdentity) => {
  const verified = peer && verifyLocalPeerIdentity(peer);
  return scopeAuthority(projectRoot, scopeId, options, () => verified || readLocalOsIdentity(), undefined, undefined, true);
};
/** The same checks while the ledger may still wait for the service start's upgrade; nothing is pinned or written. */
export const loadScopeAuthorityBeforeUpgrade = (projectRoot: string, scopeId: string, options: ConfigLoadOptions) => scopeAuthority(projectRoot, scopeId, options, readLocalOsIdentity, undefined, undefined, true, olderInventory);
async function scopeAuthority(projectRoot: string, scopeId: string, options: ConfigLoadOptions, readIdentity: () => ReturnType<typeof readLocalOsIdentity>, reading?: Pick<ScopeReadInputs, 'config'> & Partial<Pick<ScopeReadInputs, 'document'>>, checkLocation?: CheckRunControlLocation, sidecarFree = false, inventory?: InventoryLookup) {
  // Every scoped request enters here: settings, policy and what follows come from the global folder the caller selected, never from one that took its path.
  await assertGlobalConfigEnvironment(options.env ?? {});
  const config = reading?.config ?? await loadComposedConfig(projectRoot, { ...options, heal: false }); const layout = config.productLayout, ownerUid = userInfo().uid;
  checkLocation?.(controlLocation(config));
  const loadPolicy = async () => { try { return await contextPolicySource({ layout, config, ownerUid }).load(); } catch { throw new PolicyAuthorizationError('POLICY_UNAVAILABLE'); } };
  const document = reading?.document ?? await loadPolicy(), identity = readIdentity();
  const scopeIds = inventory ? await inventoryMembership(config, document, identity, scopeId, inventory)
    : await resolveConfiguredScopeMembership(config, document, identity, [scopeId], 'read', sidecarFree);
  const principal = Object.freeze({ ...identity, scopeIds });
  return { config, layout, ownerUid, loadPolicy, document, identity, principal, path: () => inspectProductFile(layout, 'ledger', ['-wal', '-shm', '-journal']), async location() { return approvalLocation(config, principal, await this.path()); } };
}
async function loadScopeContext(projectRoot: string, scopeId: string, options: ConfigLoadOptions, readIdentity: () => ReturnType<typeof readLocalOsIdentity>,
  access: ScopeAccess, inspected?: ScopeReadInputs, onSourceRepair?: (kind: SourceRepairKind) => void, checkLocation?: CheckRunControlLocation, firstUse: FirstUse = 'create', inventory?: InventoryLookup, beforeWrite?: (config: ResolvedConfig) => void) {
  const reading = access === 'read' ? inspected : undefined;
  if (access === 'write') await assertGlobalConfigEnvironment(options.env ?? {}, { create: true });
  const { config, layout, ownerUid, loadPolicy, document, identity, principal } = await scopeAuthority(projectRoot, scopeId, options, readIdentity, reading, checkLocation, false, inventory);
  if (access === 'write') beforeWrite?.(config);
  const writeMembership = inventory ? membershipBeforeUpgrade : resolveConfiguredScopeMembership;
  let writeAdmitted = false;
  const admitWrite = async (checkpoint?: 'target-publication') => {
    if (writeAdmitted && !checkpoint) return;
    const current = checkpoint === 'target-publication' ? await loadPolicy() : document;
    await writeMembership(config, current, identity, [scopeId], 'write');
    writeAdmitted = true;
  };
  const inspectSource = inventory ? inspectSourceWith(inventory) : reading?.inspectSource;
  const installationContext = await readBootstrapIdentity(() => configuredInstallationProjectContext(config, options, scopeId,
    { issuer: identity.issuer, subject: identity.subject }, inspectSource, access === 'write' && firstUse !== 'require' ? admitWrite : undefined, onSourceRepair, writeMembership));
  const sourceRepaired = writeAdmitted;
  const installationStore = installationContext.kind === 'legacy'
    ? new FileInstallationIdentityStore(layout, config.configFile.writeLockTimeoutMs, undefined, config.installation, undefined, configuredRebindAudit(config, identity, options)) : null;
  const projectStore = new FileProjectIdentityStore(config.projectRoot, config.configFile.writeLockTimeoutMs, undefined, installationStore ? { installationLayout: layout, provenance: 'incidental' } : undefined);
  const accessIdentities = async (mode: ScopeAccess) => {
    const observed = installationStore ? await accessIdentity(installationStore, mode, firstUse, 'INSTALLATION_IDENTITY_UNAVAILABLE') : installationContext.identity;
    let installation = observed;
    const source = installationStore ? await readBootstrapIdentity(() => registeredSourceDisk(configuredAttachmentStore(config, options), observed)) : null;
    if (mode === 'write') {
      await admitWrite();
      if (firstUse === 'require' && (observed.status !== 'available' || observed.pendingUpgrade || (observed as { readonly pendingWrite?: true }).pendingWrite)) throw ErrorRegistry.createError('INSTALLATION_IDENTITY_UNAVAILABLE');
      // A device number of a registered source belongs to its registration too, which only the source repair above records with it. Until a write in
      // its scope does, the identity stays in force as it is; so it does for a caller that may change no identity (`require`).
      if (!sourceRepaired && installationStore && observed.status === 'available' && (observed.pendingUpgrade
        || (observed.pendingDevice && firstUse !== 'require' && source === 'none'))) {
        installation = await readBootstrapIdentity(async () => {
          await installationStore.upgradeAdmittedBinding(observed.value.installationId);
          return installationStore.read();
        });
      }
    }
    return { installation, project: await accessIdentity(projectStore, mode, firstUse, 'PROJECT_IDENTITY_UNAVAILABLE') };
  };
  const { installation, project } = await accessIdentities(access);
  const installationId = installation.status === 'available' ? installation.value.installationId : null; const projectId = project.status === 'available' ? project.value.projectId : null;
  // The ledger file read here (dev:ino; null when none): a ledger replaced at the same path is another target (owner 266).
  const ledgerFile = await inspectProductFile(layout, 'ledger', ['-wal', '-shm', '-journal']).then(ledgerFileIdentity, () => null);
  return Object.freeze({ config, layout, attached: installationContext.kind === 'attached' ? installationContext : null, installationLayout: installationContext.installationLayout, ownerUid, document, principal, projectId, installationId, identity: Object.freeze({ installation, project }), ledgerFile,
    runControlBinding: () => `${controlLocation(config)}:${bindingDigest([installationId, projectId, principal.id, principal.issuer, principal.subject, principal.assurance, ledgerFile])}`,
    // Complete write admission on this context's layout, company, policy and principal.
    async admitWrite() { await accessIdentities('write'); },
    /** KC-R4 configured catalog write: both identities available and valid, and a plain project eligible (checked here without mutation). Returns the
     * one-time enrollment to run once the operation policy permitted the request, or null. An attached project relies on its registration and attachment. */
    async catalogGuard(): Promise<(() => Promise<void>) | null> {
      if (!installationId) throw ErrorRegistry.createError('INSTALLATION_IDENTITY_UNAVAILABLE');
      const refused = () => ErrorRegistry.createError('PROJECT_IDENTITY_UNAVAILABLE', { params: { catalog: 'unproven' } });
      if (!projectId) throw refused();
      if (!installationStore) return null;
      const eligibility = await catalogProjectEligibility(layout, config.projectRoot, projectId);
      if (eligibility === 'refused') throw refused();
      return eligibility === 'pinned' ? null : async () => { if (!await pinCatalogProject(layout, config.projectRoot, projectId, config.configFile.writeLockTimeoutMs)) throw refused(); };
    },
    /** KC-R4: the admitted pair and ledger file still hold (read from disk again; never bound to a process, session or cached comparison). */
    async revalidate() {
      const installation = installationStore ? await readBootstrapIdentity(async () => identityInForce(configuredAttachmentStore(config, options), await installationStore.read()))
        : (await readBootstrapIdentity(() => configuredInstallationProjectContext(config, options, scopeId, { issuer: identity.issuer, subject: identity.subject }))).identity;
      const project = await accessIdentity(projectStore, 'read'), file = await inspectProductFile(layout, 'ledger', ['-wal', '-shm', '-journal']).then(ledgerFileIdentity, () => null);
      if ((installation.status === 'available' ? installation.value.installationId : null) !== installationId || JSON.stringify(file) !== JSON.stringify(ledgerFile))
        throw ErrorRegistry.createError('INSTALLATION_IDENTITY_UNAVAILABLE');
      if ((project.status === 'available' ? project.value.projectId : null) !== projectId) throw ErrorRegistry.createError('PROJECT_IDENTITY_UNAVAILABLE', { params: { catalog: 'unproven' } });
    },
    path: () => inspectProductFile(layout, 'ledger', ['-wal', '-shm', '-journal']), async location() { return approvalLocation(config, principal, await this.path()); } });
}
/** KC-R4: the first typed refusal of a configured catalog write names the project recovery path (`PROJECT_IDENTITY_UNAVAILABLE` with `catalog`). */
export const catalogWriteFailure = (error: unknown) => isCodedError(error, 'PROJECT_IDENTITY_UNAVAILABLE') && !(error as { params?: Record<string, unknown> }).params?.['catalog']
  ? ErrorRegistry.createError('PROJECT_IDENTITY_UNAVAILABLE', { params: { catalog: 'unproven' } }) : error;
/** Key creation and ledger access are independent: producers may require an existing key; observers open read-only without creating one. */
export async function withScopeAudit<T>(context: { path(): Promise<string>; readonly layout: ProductLayout; readonly config: Pick<ResolvedConfig, 'storage' | 'approvals'> },
  work: (audit: AuditApplication) => T | Promise<T>, createKey = true, access: ScopeAccess = 'write'): Promise<T> {
  const path = await context.path(), store = access === 'read' ? await openReadOnlyAuditStore(path, context.config.storage.sqlite) : await openSqliteAuditStore(path, context.config.storage.sqlite, 'forbid');
  try { return await work(new AuditApplication(store, await openLocalIntegrityAuthority(context.layout, context.config.approvals.keyFile, access === 'write' && createKey))); } finally { store.close(); }
}
async function accessIdentity<T extends { readonly status: string; readonly reason?: string; readonly pendingWrite?: true }>(store: { read(): Promise<T>; loadOrCreate(): Promise<unknown>; loadExisting?(): Promise<unknown> }, access: ScopeAccess,
  firstUse: FirstUse = 'create', refusal: 'INSTALLATION_IDENTITY_UNAVAILABLE' | 'PROJECT_IDENTITY_UNAVAILABLE' = 'INSTALLATION_IDENTITY_UNAVAILABLE') {
  return readBootstrapIdentity(async () => {
    const current = await store.read();
    // Write admission takes the store's write path for first use and for a pending binding transition (weak bind, strengthen, required machine binding).
    if (access === 'write' && ((current.status === 'unavailable' && current.reason === 'not-created') || current.pendingWrite)) {
      // The caller may create nothing: a missing identity is its refusal, and under `require` a pending one too.
      if (firstUse === 'require' || firstUse === 'existing' && (current.status === 'unavailable' || !store.loadExisting)) throw ErrorRegistry.createError(refusal);
      await (firstUse === 'existing' ? store.loadExisting!() : store.loadOrCreate()); return store.read();
    }
    return current;
  });
}
async function readBootstrapIdentity<T>(read: () => Promise<T>, identityChoice?: InstallationIdentityChoice) {
  try { return await read(); }
  catch (error) {
    if (error instanceof ProjectAttachmentError || error instanceof ProjectIdentityError || error instanceof InstallationIdentityError) throw ErrorRegistry.createError(error.code, {
      // Only the local CLI projects the registered target. Keep paths out of query parameters.
      cause: error.code === 'PROJECT_ATTACHMENT_TARGET_MOVED' ? error : undefined,
      params: error instanceof ProjectAttachmentError && error.code === 'PROJECT_ATTACHMENT_SOURCE_REGISTERED' && identityChoice
        ? { identityChoice, ...(error.sourceScope && { sourceScope: error.sourceScope }) }
        : error instanceof InstallationIdentityError ? error.params ?? {} : {} });
    throw error;
  }
}
export async function loadConfiguredProjectIdentity(projectRoot: string, options: ConfigLoadOptions = {}, access: ScopeAccess = 'read') { // 'write': first-use publication
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false });
  // KC-R4: the service start's first publication is incidental (flagged; refused under a positive catalog guard). An attached project is unchanged.
  return accessIdentity(new FileProjectIdentityStore(config.projectRoot, config.configFile.writeLockTimeoutMs, undefined,
    config.installation.sharedRegistrationId ? undefined : { installationLayout: config.productLayout, provenance: 'incidental' }), access);
}
/** A background maintenance pass reads the project identity before its first write and creates none: a project folder gone from this path refuses typed. */
export async function requireConfiguredProjectIdentity(projectRoot: string, options: ConfigLoadOptions = {}) {
  const read = await loadConfiguredProjectIdentity(projectRoot, options);
  if (read.status === 'unavailable' && read.reason === 'not-created') throw ErrorRegistry.createError('PROJECT_IDENTITY_UNAVAILABLE');
}
export async function loadConfiguredInstallationIdentity(projectRoot: string, options: ConfigLoadOptions = {}, inspected?: Pick<ScopeReadInputs, 'config' | 'inspectSource'>) {
  options = withoutSecrets(options);
  const config = inspected?.config ?? await loadComposedConfig(projectRoot, { ...options, heal: false });
  return readBootstrapIdentity(async () => (await configuredInstallationProjectContext(config, options, undefined, undefined, inspected?.inspectSource)).identity);
}
/** The machine that the installation identity `installationId` of this project is in force on now, as the identity's own keyed digest; null when it proves none.
 * Every rule for a use of the identity holds first. Observes only. */
export async function provenInstallationMachine(projectRoot: string, installationId: string, options: ConfigLoadOptions = {}): Promise<string | null> {
  options = withoutSecrets(options);
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false });
  return readBootstrapIdentity(async () => {
    const { identity, installationLayout, identitySettings } = await configuredInstallationProjectContext(config, options);
    return identity.status === 'available' ? new FileInstallationIdentityStore(installationLayout, undefined, undefined, identitySettings).provenMachine(installationId) : null;
  });
}
async function sourceAuditNotice(config: ResolvedConfig, options: ConfigLoadOptions) {
  const scope = (config.terminal as { scopeId?: string } | undefined)?.scopeId;
  if (!scope) return {};
  const at = await new FileInstallationIdentityStore(config.productLayout).lastResolutionAt();
  if (at === null) return {};
  const context = await scopeAuthority(config.projectRoot, scope, options, readLocalOsIdentity, { config });
  authorizeApproval(context.document, 'inspect', scope, scope, context.principal);
  const key = await openLocalIntegrityAuthority(context.layout, config.approvals.keyFile);
  const store = await openReadOnlyAuditStore(await context.path(), config.storage.sqlite);
  try {
    const limit = Math.min(config.audit.pageSize, config.audit.maxRecords);
    const page = new AuditApplication(store, key).listRecentKind(scope, 'installation-rebind', at, limit);
    const source = page.find(row => row.event.subject.kind === 'installation-rebind' && row.event.subject.part === 'source')?.event.subject;
    if (!source && page.length < limit) return { auditMissing: true as const };
    if (!source || source.kind === 'installation-rebind' && source.phase === 'intent') return { auditIncomplete: true as const };
    return {};
  } finally { store.close(); }
}
/** Doctor-only, read-soft: the binding strength and source this host reaches now (the product's own capture; nothing is written, no value shown). */
type InstallationBindingInspection = { readonly auditMissing?: true; readonly auditIncomplete?: true; readonly capability: 'supported' | 'unsupported' | 'source-invalid';
  readonly strength: 'machine' | 'weak' | null; readonly source: 'configured' | 'platform' | 'location' | null; readonly required: boolean;
  readonly filesystemIdentity: Readonly<{ status: 'available'; kind: string } | { status: 'unavailable'; reason: string }> };
export async function inspectConfiguredInstallationBinding(projectRoot: string, options: ConfigLoadOptions = {}): Promise<InstallationBindingInspection | null> {
  options = withoutSecrets(options);
  let config;
  try { config = await loadComposedConfig(projectRoot, { ...options, heal: false }); } catch { return null; }
  const notice = await sourceAuditNotice(config, options).catch(() => ({}));
  const required = config.installation.requireMachineBinding;
  const observed = await inspectFilesystemIdentity(config.productLayout.root);
  const filesystemIdentity = observed.status === 'available' ? { status: 'available' as const, kind: observed.identity.kind } : observed;
  try {
    // The capability is machine-level: probe against the project directory, which exists before `.deckent` is initialized.
    const binding = await localInstallationBindingSource({ ...config.productLayout, root: config.projectRoot }, config.installation).capture();
    return 'status' in binding ? { capability: 'unsupported', strength: null, source: null, required, filesystemIdentity, ...notice }
      : { capability: 'supported', strength: binding.strength, source: binding.source, required, filesystemIdentity, ...notice };
  } catch (error) {
    if (error instanceof InstallationIdentityError && error.code === 'INSTALLATION_IDENTITY_SOURCE_INVALID') return { capability: 'source-invalid', strength: null, source: 'configured', required, filesystemIdentity, ...notice };
    return null;
  }
}
/** Local bootstrap-metadata consent, under existing OS ownership guards; no policy or ledger authority is granted. `approved`: asked under the
 * identity's own lock up to its replacement, whether it still is what the person was shown. */
export async function resolveConfiguredInstallationIdentity(projectRoot: string, choice: InstallationIdentityChoice, options: ConfigLoadOptions = {}, approved?: () => Promise<void>) {
  options = withoutSecrets(options);
  const { issuer, subject } = readLocalOsIdentity(), principal = { issuer, subject }, config = await loadComposedConfig(projectRoot, { ...options, heal: false });
  let auditIncomplete = false;
  const audit = configuredRebindAudit(config, principal, options, () => { auditIncomplete = true; });
  const result = await readBootstrapIdentity(async () => {
    const lifecycle = attachmentLifecycle(config, options);
    await lifecycle.assert();
    const assertPlain = async () => { await lifecycle.assert(); await approved?.(); };
    const store = new FileInstallationIdentityStore(config.productLayout, config.configFile.writeLockTimeoutMs, undefined, config.installation, undefined, audit);
    const registry = new FileProjectAttachmentStore(config.productLayout, options, config.installation.profileMaxBytes, config.installation.writeLockTimeoutMs);
    const attached = config.installation.sharedRegistrationId || await registry.attachment();
    if (choice === 'new') return attached ? store.resolveRelocation({ choice }, principal) : store.resolvePlainRelocation({ choice }, principal, lifecycle.assertNewIdentity);
    const decision = await admitInstallationRebinding(config, options, store, principal);
    const keep = async () => {
      const registration = await registry.registration();
      const result = attached ? await store.resolveRelocation({ choice, ...decision }, principal)
        : await store.resolvePlainRelocation({ choice, ...decision }, principal, assertPlain);
      return { ...result, ...(registration?.source.installationId === result.installationId && registration.source.projectRoot !== config.projectRoot
        ? { attachmentRecordsUnreconciled: true as const } : {}) };
    };
    return decision.admission.basis === 'macos-plain' ? lifecycle.hold(async () => {
      if (!await plainMacosRebinding(config, options, (await store.inspectPlainRebinding(config.projectRoot)).installationId))
        throw new InstallationIdentityError('INSTALLATION_IDENTITY_REBIND_REQUIRED');
      return keep();
    }) : keep();
  }, choice).catch(async error => {
    if (isCodedError(error, 'INSTALLATION_IDENTITY_REBIND_REQUIRED')) await auditRebindRefusal(audit);
    if (auditIncomplete) reportIncompleteRebind(config, options);
    throw error;
  });
  return { ...result, ...(auditIncomplete ? { auditIncomplete: true as const } : {}) };
}
/** The CLI entry's read for a parsed local `deckent run hold|resume` naming its scope and Run (owner 2026-11-27): the same read every installation-bound
 * command takes. Only a refusal a binding repair may resolve then takes the interactive terminal's own repair for that scope, on the location the
 * refused read saw (a moved location stops with the existing binding-changed refusal before any write); any other failure keeps the read's own
 * refusal. Returns the repaired binding the control must still find, or undefined when nothing was repaired. */
export async function preflightConfiguredRunControl(root: string, scopeId: string, options: ConfigLoadOptions) {
  const config = await loadComposedConfig(root, { ...options, heal: false }), location = controlLocation(config);
  try { await loadConfiguredInstallationIdentity(root, options, { config, inspectSource: inspectConfiguredInstallationSource }); return undefined; }
  catch (error) {
    // PROJECT_ATTACHMENT_UNAVAILABLE is left out: it also stands for a transient source read failure, which no repair proves.
    if (localPrincipalChannel() || !['PROJECT_ATTACHMENT_CHANGED', 'PROJECT_ATTACHMENT_DENIED', 'INSTALLATION_IDENTITY_RELOCATED'].some(code => isCodedError(error, code))) throw error;
    try {
      return (await admitTerminalContext(root, scopeId, options, undefined, seen => {
        if (seen !== location) throw ErrorRegistry.createError('RUN_CONTROL_BINDING_CHANGED');
      })).runControlBinding();
    } catch (repair) { throw isCodedError(repair, 'RUN_CONTROL_BINDING_CHANGED') ? repair : error; }
  }
}
/** Only an interactive terminal writer defers a potentially repairable registered attachment observation. */
export async function preflightConfiguredTerminalIdentity(root: string, options: ConfigLoadOptions, scopeId?: string) {
  try {
    const observed = await loadConfiguredInstallationIdentity(root, options);
    if (observed.status === 'unavailable' && observed.reason === 'unsupported') throw ErrorRegistry.createError('INSTALLATION_IDENTITY_UNAVAILABLE');
  } catch (error) {
    const targetRepair = isCodedError(error, 'PROJECT_ATTACHMENT_CHANGED') || isCodedError(error, 'PROJECT_ATTACHMENT_DENIED');
    if (!targetRepair && !isCodedError(error, 'INSTALLATION_IDENTITY_RELOCATED') && !isCodedError(error, 'PROJECT_ATTACHMENT_UNAVAILABLE')) throw error;
    const config = await loadComposedConfig(root, { ...options, heal: false });
    const store = new FileProjectAttachmentStore(config.productLayout, options, config.installation.profileMaxBytes, config.installation.writeLockTimeoutMs);
    const registered = await store.registration().catch(() => null);
    if (targetRepair) {
      if (!registered || registered.unregistered || config.installation.sharedRegistrationId !== registered.registrationId
        || config.company.id !== registered.source.companyId) throw error;
      const local = await store.attachment();
      const entry = registered.entries.find(item => item.attachment.projectId === local?.projectId);
      if (!local || entry?.state !== 'active' || local.registrationId !== registered.registrationId
        || (scopeId !== undefined && local.scopeId !== scopeId) || !sameProjectAttachmentAuthority(entry.attachment, local)) throw error;
      return;
    }
    if (!registered || registered.unregistered || (config.installation.sharedRegistrationId !== registered.registrationId
      && (registered.source.projectRoot !== config.projectRoot || (scopeId !== undefined && registered.source.scopeId !== scopeId)))) throw error;
  }
}
/** Interactive session startup shares the existing managed-write principal, scope and policy admission. */
export async function ensureConfiguredTerminalIdentity(root: string, scopeId: string, options: ConfigLoadOptions, onSourceRepair?: (kind: SourceRepairKind) => void) {
  const { installationId, projectId } = await admitTerminalContext(root, scopeId, options, onSourceRepair);
  return Object.freeze({ installationId, projectId });
}
async function admitTerminalContext(root: string, scopeId: string, options: ConfigLoadOptions, onSourceRepair?: (kind: SourceRepairKind) => void, checkLocation?: CheckRunControlLocation) {
  await preflightConfiguredTerminalIdentity(root, options, scopeId);
  const { installationId, projectId, runControlBinding } = await timedScopeContext(root, scopeId, options, readLocalOsIdentity, 'write', undefined, onSourceRepair, checkLocation);
  if (!installationId) throw ErrorRegistry.createError('INSTALLATION_IDENTITY_UNAVAILABLE');
  if (!projectId) throw ErrorRegistry.createError('PROJECT_IDENTITY_UNAVAILABLE');
  return { installationId, projectId, runControlBinding };
}

const timedScopeContext = timedAsync('scope-context', loadScopeContext);

type InventoryLookup = (config: ResolvedConfig) => Promise<{ pinnedCompanies(scopes: readonly string[]): ReadonlyMap<string, string> }>;
function inventoryMembership(config: ResolvedConfig, document: unknown, actor: { issuer: string; subject: string }, scope: string, inventory: InventoryLookup) {
  return resolvePolicyScopeMembership(document, actor, [scope], config.company.id, {
    async pinnedCompanies(scopes) { return (await inventory(config)).pinnedCompanies(scopes); },
    async pinDeclared() { throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE'); },
  }, 'read');
}
/** Write admission while the ledger may still wait for its upgrade: an older one cannot take a pin, so its pins are read and the first write after the upgrade adds one. */
const membershipBeforeUpgrade: typeof resolveConfiguredScopeMembership = async (config, document, actor, scopeIds, access) => await configuredLedgerIsCurrent(config) === false
  ? inventoryMembership(config, document, actor, scopeIds[0]!, olderInventory) : resolveConfiguredScopeMembership(config, document, actor, scopeIds, access);
const inspectSourceWith = (inventory: InventoryLookup): ScopeReadInputs['inspectSource'] => async (root, scope, actor, options, locked) => {
  const source = await loadComposedConfig(root, { ...options, heal: false, force: true });
  const observed = await inspectInstallationSourceFiles(source, scope, actor, async () => {
    const policy = await contextPolicySource({ layout: source.productLayout, config: source }).load();
    await inventoryMembership(source, policy, actor, scope, inventory);
  }, locked);
  await identityInForce(configuredAttachmentStore(source, options), observed.identity);
  return observed;
};
/** `inspectConfiguredInstallationSource` for a move, before or after the upgrade. */
export const inspectSourceBeforeUpgrade = inspectSourceWith(olderInventory);

/** A peer inspection rechecks the selected evidence for each ledger, including an attached project's installation source.
 * Membership runs before any effect lookup. No write admission or source repair is exposed to the consumer. */
export async function withPeerInventory<T>(root: string, scopeId: string, options: ConfigLoadOptions, peer: LocalPeerIdentity,
  use: (context: Pick<Awaited<ReturnType<typeof loadScopeContext>>, 'config' | 'layout' | 'principal'> & { readonly pair: Readonly<{ installationId: string; projectId: string }> },
    reader: Pick<OperationInventory, 'loadEffect' | 'loadOperationApproval' | 'loadBoundDispatch'>) => Promise<T>) {
  try {
    return await withOperationInventory(async open => {
      const inventory = async (config: ResolvedConfig) => open(
        await inspectProductFile(config.productLayout, 'ledger', ['-wal', '-shm', '-journal']), config.storage.sqlite.busyTimeoutMs);
      const identity = verifyLocalPeerIdentity(peer);
      const context = () => loadScopeContext(root, scopeId, { ...options, force: true }, () => identity, 'read', undefined, undefined, undefined, 'require', inventory);
      const first = await context();
      const reader = await inventory(first.config);
      if (!first.installationId || !first.projectId || first.identity.installation.status !== 'available' || first.identity.installation.pendingWrite
        || reader.pinnedCompanies([scopeId]).get(scopeId) !== first.config.company.id) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
      const pair = Object.freeze({ installationId: first.installationId, projectId: first.projectId });
      const result = await use({ config: first.config, layout: first.layout, principal: first.principal, pair }, reader);
      const last = await context();
      if (first.runControlBinding() !== last.runControlBinding() || last.identity.installation.status !== 'available' || last.identity.installation.pendingWrite
        || JSON.stringify(first.document) !== JSON.stringify(last.document)) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
      if (peer.connection?.aborted || !peer.isConnectionActive?.()) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
      return result;
    });
  } catch { throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE'); }
}
