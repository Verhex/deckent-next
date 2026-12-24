import { describeConfiguredOperationTools } from '#composition/core/operations/index.js';
import { firstSessionTargets, firstSessionPublication, verifyInstallationLedgerVersion } from '#adapters/index.js';
import { lstat, readFile, stat } from 'node:fs/promises';
import { FileInstallationIdentityStore, FileProjectAttachmentStore, FileProjectIdentityStore, identityInForce, inspectInstallationFile, localPrincipalChannel, openLocalIntegrityAuthority, openReadOnlyAuditStore, openSqliteAuditStore, publishInstallationFile, readLocalOsIdentity, withInstallationJournal, withSideEffectFreeSqliteReads } from '#adapters/index.js';
import { createHash, randomUUID } from 'node:crypto'; import { dirname } from 'node:path';
import { FIRST_RUN_TOOL_NAMES, inspectFirstRunPolicyTemplate, inspectAnchoredFirstRunPolicy, InstallationPublicationError, AuditApplication, auditPolicyDigest, PolicyTemplateInstallationApplication, firstRunServiceIdentity, settleFirstRunServiceIdentity,
  upgradeInstalledPolicyTemplate, preparePolicyTemplateInstallation, firstPublicationReferenceDigests, CORE_SYSTEM_POLICY_ROWS, systemPolicyRowsPublicationEvent, assertAuthorityWitness, setInstallerPermissionModes, setInstallerOwnerBaseline, mcpCapabilityRegistry, ownerBaselineCells, describeOwnerBaseline, type InstallationIdentityRead, type AuthorityWitness, type FirstRunServiceIdentityPort, type PolicyTemplatePublishTarget,
  olderPendingRecovery, policyTemplateRecovery, recordPolicyTemplateStep, type PolicyTemplateFinalStep, type PolicyTemplateRecovery } from '#engine/index.js';
import { bindGlobalFolder, optionalField, automationMarker, getConfigFieldDefault, inspectProductFile, prepareProductFile, productResourcePath, resolveProductLayout, assertBootstrapUnchanged, observeBootstrapState, bootstrapPublishesConfig, SystemTrustedClock, withConfigLayersLocked, serializeJsonDocument, type BootstrapObservation, type ConfigLoadOptions, type ProductLayout } from '#platform/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { immutableJsonObjectSchema, asPolicy, bindingsFileSchema, policyFileSchema, readableProjectAttachmentSchema, type AuditEvent, type ProjectAttachment, type ReadableProjectAttachment } from '#domain/index.js';
import { configuredInstallationProjectContext, personWitness, unmarkedCaller } from '#composition/core/scoped-request/index.js';
import { composeCore, configuredAttachmentStore, loadComposedConfig } from '#composition/core/root/index.js';
import { admitInstallationWrite, assertConfiguredInstallationIdentity, configuredInstallationBinding } from './apply.js';
import { createConfiguredConfigApplication, resolveConfiguredConfigPrincipal, snapshotConfiguredConfig } from '#composition/core/config/index.js';
import { committedConfigTarget } from './config-progress.js';
import { reserveInitialStore } from './secret-default.js';
import { installationProjectBinding } from './project-binding.js';
const identityPort = (projectRoot: string, scopeId: string, options: ConfigLoadOptions = {}): FirstRunServiceIdentityPort => ({
  read: async () => { const snapshot = await snapshotConfiguredConfig(projectRoot, options); return { identity: snapshot.effective.service.identity, digest: snapshot.digest }; },
  write: async (identity, expect) => createConfiguredConfigApplication(projectRoot, options).set({ keyPath: 'service.identity', value: { ...identity }, layer: 'project', expect,
    principal: await resolveConfiguredConfigPrincipal(projectRoot, scopeId, options), scopeId, commandId: randomUUID() }), hold: work => withConfigLayersLocked(projectRoot, options, work) }); // v12: one config write contract and lock
/** A restore carries the installation, not its first-publication journal. Never infer a grant or replay from it. */
export async function inspectRestoredInstallation(projectRoot: string, options: ConfigLoadOptions) {
  const before = await observeBootstrapState(projectRoot);
  if (before.record || process.platform === 'win32') return false;
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false, force: true });
  const layout = config.productLayout;
  const present = (resource: 'policy' | 'projectAttachment') => lstat(productResourcePath(layout, resource)).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return false;
    throw error;
  });
  if (config.installation.sharedRegistrationId || !await present('policy') || await present('projectAttachment')) return false;
  const identity = new FileInstallationIdentityStore(layout, config.configFile.writeLockTimeoutMs, undefined, config.installation);
  if (!await identity.hasKeptIdentity()) return false;
  await identityInForce(configuredAttachmentStore(config, options), await identity.read());
  await contextPolicySource({ layout, config }).load();
  await verifyInstallationLedgerVersion(layout, config.storage.sqlite, 'inspect');
  assertBootstrapUnchanged(before, await observeBootstrapState(projectRoot));
  return true;
}

/** Fresh policy installation also initializes first-session config and ledger, without Docker or a pool. */
type AttachmentInstall = { readonly attachment: ProjectAttachment; readonly identity: () => Promise<InstallationIdentityRead> };
async function prepare(projectRoot: string, scopeId: string, options: ConfigLoadOptions, sampled?: ProductLayout, attachment?: ReadableProjectAttachment) {
  composeCore(); // v12: the shutdown rule and the first config name this scope's configured service, else the default (an unreadable config: the default).
  const loaded = await loadComposedConfig(projectRoot, { ...options, pendingBootstrap: 'config-settled', heal: false, force: true }).catch(() => null), configured = loaded === null ? null : loaded.service.identity;
  // g2-deckent-home: the configured data root (DECKENT_HOME, layout.root) as upgrade, doctor and the service read it; an unreadable config keeps the default.
  const service = firstRunServiceIdentity(scopeId, configured), layout = sampled ?? loaded?.productLayout ?? resolveProductLayout({ projectRoot }), identity = readLocalOsIdentity();
  const installation = getConfigFieldDefault('installation'), inspection = getConfigFieldDefault('inspection');
  const maxBytes = Math.min(installation.profileMaxBytes, inspection.policyMaxBytes);
  const observed = await observeBootstrapState(projectRoot);
  const held = observed.record?.recovery as { firstSessionTargets?: unknown } | undefined;
  const targets = observed.record && !held?.firstSessionTargets ? [] : await firstSessionTargets(layout, scopeId, maxBytes, held?.firstSessionTargets, service, attachment);
  const prepared = preparePolicyTemplateInstallation({ scopeId, principal: { issuer: identity.issuer, subject: identity.subject },
    paths: { policy: productResourcePath(layout, 'policy'), bindings: productResourcePath(layout, 'bindings') }, toolNames: FIRST_RUN_TOOL_NAMES, serviceId: service.serviceId, firstSessionTargets: targets, systemRows: CORE_SYSTEM_POLICY_ROWS.data });
  return { prepared, service, configured, companyId: loaded?.company.id, layout, maxBytes: Math.min(installation.profileMaxBytes, inspection.policyMaxBytes), timeoutMs: installation.writeLockTimeoutMs };
}
export async function previewPolicyTemplateInstallation(projectRoot: string, scopeId: string, options: ConfigLoadOptions = {}) { const { prepared, service } = await prepare(projectRoot, scopeId, options); return Object.freeze({ ...prepared.preview, serviceIdentity: await settleFirstRunServiceIdentity(identityPort(projectRoot, scopeId, options), service, false) }); }
/** Owner K1 (A3): the attached reference the read-only resolver verifies now for this person and scope (no write or repair port) with the
 * digest of its bytes as read, only in a form that still witnesses the retained first publication `first`; the same call twice brackets it.
 * Without a retained R0 only a folder that neither its config nor a local reference calls attached keeps its standalone history. */
async function witnessedReference(projectRoot: string, scopeId: string, options: ConfigLoadOptions, first?: { readonly attachment: ReadableProjectAttachment; readonly digest: string }) {
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false, force: true }), path = productResourcePath(config.productLayout, 'projectAttachment');
  if (!first) return config.installation.sharedRegistrationId || await lstat(path).then(() => true, (error: NodeJS.ErrnoException) => error.code !== 'ENOENT') ? null : 'standalone';
  const { issuer, subject } = readLocalOsIdentity(); // the source ledger is read from a private copy: no live sidecar, lock or write (view.ts:9)
  const current = await withSideEffectFreeSqliteReads(config.installation.packageMeasurement.maxTotalBytes, () => configuredInstallationProjectContext(config, options, scopeId, { issuer, subject }));
  const { digest } = await inspectInstallationFile({ root: dirname(path), path, maxBytes: config.installation.profileMaxBytes });
  return current.kind === 'attached' && current.attachment && digest !== null
    && firstPublicationReferenceDigests(first.attachment, current.attachment, { original: first.digest, written: createHash('sha256').update(serializeJsonDocument(current.attachment)).digest('hex') }) // FileProjectAttachmentStore.writeTarget's exact bytes
      .includes(digest) ? JSON.stringify([current.attachment, digest]) : null;
}
/** Wizard-only history root: prove the retained first publication against its original target bytes (an attached folder: K1 above), without healing. */
export async function verifiedFirstPublicationPolicy(projectRoot: string, scopeId: string, options: ConfigLoadOptions = {}) {
  try {
    const observed = await observeBootstrapState(projectRoot), record = observed.record;
    if (record?.phase !== 'committed') return null;
    const retained: unknown = record.recovery['firstSessionTargets'], held = Array.isArray(retained)
      ? (retained as { resource?: unknown; content: string; digest: string }[]).find(target => target?.resource === 'projectAttachment') : undefined;
    const first = held && { attachment: readableProjectAttachmentSchema.parse(JSON.parse(held.content)), digest: held.digest };
    const seen = await witnessedReference(projectRoot, scopeId, options, first);
    if (seen === null) return null;
    const { prepared } = await prepare(projectRoot, scopeId, options, undefined, first?.attachment); // gate 1 gets R0 itself; X was compared above
    const origin = { scopeId: record.recovery['scopeId'], principal: record.recovery['principal'], template: record.recovery['template'] };
    const rows = record.recovery['systemRows'] as { key?: unknown; packageDigest?: unknown } | undefined;
    if (JSON.stringify(immutableJsonObjectSchema.parse(origin)) !== JSON.stringify(immutableJsonObjectSchema.parse({ scopeId, principal: prepared.preview.principal, template: prepared.preview.template }))
      || rows?.key !== prepared.preview.systemRows?.key || rows?.packageDigest !== prepared.preview.systemRows?.packageDigest) return null;
    if (record.planDigest !== prepared.preview.planDigest || record.transactionId !== prepared.preview.transactionId
      || record.resources.length !== prepared.targets.length || prepared.targets.some(target => !record.resources.some(resource =>
        resource.resource === target.resource && resource.path === target.path && resource.targetDigest === target.digest))) return null;
    if (['policy', 'bindings'].some(name => !record.resources.some(resource => resource.resource === name && resource.preimageDigest === null))) return null;
    if (await witnessedReference(projectRoot, scopeId, options, first) !== seen) return null;
    const root = prepared.resolvedPolicy;
    return (await observeBootstrapState(projectRoot)).generation === observed.generation ? root : null;
  } catch { return null; }
}
/** `finalSteps`: the caller completes the fresh installation's final steps (secret-store default, registration; owner C), so the transaction records
 * them and reserves the identity it publishes (recovery v3). Without it the record stays v1, as before. */
export async function applyPolicyTemplateInstallation(projectRoot: string, scopeId: string, options: ConfigLoadOptions = {}, shared?: AttachmentInstall, finalSteps = false,
  resume?: InstalledPolicyTemplate,
  /** Owner 355: the options naming the global folder whose digest this setup records: the one its automatic choices are written to. */
  globalFolder: ConfigLoadOptions = options) {
  if (!shared) await assertConfiguredInstallationIdentity(projectRoot, true, options, 'attached-folder'); const { prepared, service, configured, companyId, layout, maxBytes, timeoutMs } = await prepare(projectRoot, scopeId, options, undefined, shared?.attachment), clock = new SystemTrustedClock(); // I40: journal times are compared (TIME_ORDER), never raw Date.now
  const identitySettings = shared ? undefined : await configuredInstallationBinding(projectRoot, options);
  const plainIdentity = identitySettings && new FileInstallationIdentityStore(layout, timeoutMs, undefined, identitySettings, undefined, undefined,
    companyId ? reserveInitialStore(projectRoot, layout, globalFolder, identitySettings) : undefined);
  const installationIdentity = shared ? { admitWrite: shared.identity, loadOrCreate: shared.identity } : plainIdentity!,
    projectIdentity = new FileProjectIdentityStore(projectRoot, timeoutMs, undefined, shared ? undefined : { installationLayout: layout, provenance: 'incidental' });
  // Identity write admission (relocation, configured source, required machine binding) before the journal or any target is written.
  await (plainIdentity ? admitInstallationWrite(plainIdentity, new FileProjectAttachmentStore(layout, globalFolder, identitySettings.profileMaxBytes, timeoutMs)) : installationIdentity.admitWrite());
  // KC-R5: a plain installation binds its project from the journal record (first ledger) inside the transaction, before commit.
  const binding = plainIdentity && installationProjectBinding(projectRoot, layout, plainIdentity, projectIdentity, timeoutMs);
  // The first-session config is the project's bootstrap file: its own directory is its root, also when the data root moved.
  const file = (target: PolicyTemplatePublishTarget) => ({ root: target.resource === 'config' ? dirname(target.path) : layout.root, path: target.path, maxBytes });
  const firstSession = firstSessionPublication(layout, maxBytes), config = await loadComposedConfig(projectRoot, { ...options, pendingBootstrap: 'config-settled', globalOnly: bootstrapPublishesConfig(await observeBootstrapState(projectRoot), projectRoot), heal: false, force: true });
  const result = await withInstallationJournal(projectRoot, { timeoutMs }, async journal => {
    const record = finalSteps || resume ? (await journal.observe()).record : null;
    if (resume && !ownRecord(record, resume)) throw new InstallationPublicationError('INSTALLATION_PUBLICATION_CHANGED');
    const recovery = record && policyTemplateRecovery(record.recovery);
    // Owner 355: an older pending record carries no folder digest; the admitted run that resumes it records that the folder is unprovable.
    const marked = finalSteps && record ? olderPendingRecovery(record) : null;
    if (record && marked && record.transactionId === prepared.preview.transactionId && record.planDigest === prepared.preview.planDigest) {
      const { checksum: ignored, ...older } = record; void ignored;
      await journal.write(await journal.observe(), { ...older, recovery: marked });
    }
    const registration = configuredAttachmentStore(config, globalFolder);
    const finishing = finalSteps && record?.phase === 'committed' && hasPendingPolicyTemplateSteps(recovery);
    const current = await prepare(projectRoot, scopeId, options, layout, shared?.attachment);
    if (current.prepared.preview.planDigest !== prepared.preview.planDigest) throw new InstallationPublicationError('INSTALLATION_PUBLICATION_CHANGED');
    // Diagnose a committed replay only when the live authority files match a sealed chain from the initial policy.
    const governedPolicyAdvanced = async (changed: 'policy' | 'bindings', digest: string) => {
      if ((await journal.observe()).record?.phase !== 'committed') return false;
      const policy = prepared.targets.find(target => target.resource === 'policy')!;
      const bindings = prepared.targets.find(target => target.resource === 'bindings')!;
      const policyDigest = changed === 'policy' ? digest : (await inspectInstallationFile(file(policy))).digest;
      const bindingsDigest = changed === 'bindings' ? digest : (await inspectInstallationFile(file(bindings))).digest;
      const current = await contextPolicySource({ layout, config }).load(), first = prepared.resolvedPolicy;
      if (current.schemaVersion !== 2 || first.schemaVersion !== 2) return false;
      const { bindings: liveBindings, policyRevision, revision: effectiveRevision, ...policyBody } = current;
      void effectiveRevision;
      // The sealed chain must attest an advanced revision of each file whose bytes differ.
      const byteDigest = (content: string) => createHash('sha256').update(content).digest('hex');
      const matchesBytes = (doc: { readonly revision: string }, observed: string | null, target: PolicyTemplatePublishTarget, firstRevision: string) =>
        observed === target.digest
          ? observed === byteDigest(`${JSON.stringify(immutableJsonObjectSchema.parse(doc))}\n`)
          : doc.revision !== firstRevision && observed === byteDigest(`${JSON.stringify(doc, null, 2)}\n`);
      if (!matchesBytes(policyFileSchema.parse({ ...policyBody, revision: policyRevision }), policyDigest, policy, first.policyRevision)) return false;
      const bound = bindingsFileSchema.parse({ schemaVersion: 3, revision: liveBindings.revision, bindings: liveBindings.entries, modes: liveBindings.modes });
      if (!matchesBytes(bound, bindingsDigest, bindings, first.bindings.revision)) return false;
      const initial = auditPolicyDigest(first), observed = auditPolicyDigest(current);
      if (initial === observed) return false;
      const integrity = await openLocalIntegrityAuthority(layout, config.approvals.keyFile);
      const store = await openReadOnlyAuditStore(await inspectProductFile(layout, 'ledger', ['-wal', '-shm', '-journal']), config.storage.sqlite);
      let proved: boolean;
      try {
        const audit = new AuditApplication(store, integrity);
        proved = store.snapshot(false, () => {
          const seed = prepared.preview.systemRows;
          let digest = initial, cursor = 0, anchored = seed === undefined;
          for (;;) {
            const page = audit.list(scopeId, cursor, config.audit.pageSize);
            for (const { event: { subject }, sequence } of page) {
              if (sequence > config.audit.maxRecords) return false;
              cursor = sequence;
              if (subject.kind !== 'authority-change' && (subject.kind !== 'permission-mode-change' || subject.bindingsRevision.after === null)) continue;
              if (!anchored) {
                if (subject.kind !== 'authority-change' || subject.commandId !== seed?.key || subject.policyDigest !== initial) return false;
                anchored = true;
                continue;
              }
              if (subject.policyDigestBefore !== digest || !subject.policyDigest) return false;
              digest = subject.policyDigest;
            }
            if (page.length < config.audit.pageSize) return anchored && digest === observed;
          }
        });
      } finally { store.close(); }
      return proved && (await inspectInstallationFile(file(policy))).digest === policyDigest
        && (await inspectInstallationFile(file(bindings))).digest === bindingsDigest;
    };
    return new PolicyTemplateInstallationApplication({
    journal,
    async inspectPreimage(target) { return (await inspectInstallationFile(file(target))).digest; },
    async publish(target, transactionId) {
      if (target.resource === 'config' || target.resource === 'ledger' || target.resource === 'projectAttachment') await firstSession.publish(target, transactionId);
      else {
        if (target.resource === 'policy' && prepared.preview.systemRows) {
          const ledger = prepared.targets.find(item => item.resource === 'ledger');
          if (ledger) await firstSession.publish(ledger, transactionId);
          const audit = await installerAudit(layout, config);
          const rows = prepared.preview.systemRows;
          try { audit.record(systemPolicyRowsPublicationEvent(CORE_SYSTEM_POLICY_ROWS.data, { scopeId, person: prepared.preview.principal },
            rows.before,
            { policy: prepared.preview.policy, bindings: prepared.preview.bindings }, prepared.preview.principal, rows.key, clock.sample().wallMs)); } finally { audit.close(); }
        }
        await publishInstallationFile({ ...file(target), transactionId }, target.content);
      }
    },
    async verify(target) {
      if (target.resource === 'config' || target.resource === 'ledger') await firstSession.verify((await journal.observe()).record?.phase === 'committed'
        ? await committedConfigTarget(target, scopeId, layout, config, maxBytes) : target);
      else {
        const digest = (await inspectInstallationFile(file(target))).digest;
        if (digest === target.digest) return;
        const explained = (target.resource === 'policy' || target.resource === 'bindings') && digest !== null
          && await governedPolicyAdvanced(target.resource, digest).catch(() => false);
        // The sealed chain preserves publication evidence for unfinished final steps. The template itself is already committed.
        if (finishing && explained) return;
        throw new InstallationPublicationError('INSTALLATION_PUBLICATION_CHANGED', explained ? 'governed-policy-advanced' : undefined, explained ? scopeId : undefined);
      }
    },
    now: () => clock.sample().wallMs,
    ...(binding ? { bindProject: binding.bindProject } : {}),
    // RESUME-REGISTER REVISE-1: recorded with the first pending record. An absent identity is reserved here: the project binding publishes it with
    // this identifier, so an identity another process published in between (another identifier) never counts as this transaction's.
    ...(plainIdentity && finalSteps ? { installationIdentityAtOpen: async () => {
      const read = await plainIdentity.read();
      // The digest binds the setup's global writes to this folder, with or without an identity to reserve; an unreadable folder stays unproven.
      // Made here through the one global-folder path: only a folder this process made may be trusted by the identity born next (#281).
      const parts = await bindGlobalFolder(globalFolder, { create: true }).then(() => registration.registrationTargetParts(true)).catch(() => null);
      const folder = { targetDigest: parts?.target ?? '', ...(parts ? { targetInode: parts.inode } : {}) };
      return read.status === 'unavailable' && read.reason === 'not-created'
        ? { state: 'absent' as const, installationId: randomUUID(), source: productResourcePath(layout, 'installationIdentity'), ...folder }
        : { state: 'present' as const, ...folder };
    } } : {}),
  }).apply(prepared); });
  if (!binding) { await installationIdentity.loadOrCreate(); await projectIdentity.loadOrCreate(); } // KC-R10: a plain installation published both before its commit
  const journaled = result.status === 'installed' && prepared.targets.some(target => target.resource === 'config' && (JSON.parse(target.content) as { service?: unknown }).service);
  return Object.freeze({ ...result, systemRows: { status: result.status === 'installed' ? 'applied' as const : 'replayed' as const, key: prepared.preview.systemRows?.key }, serviceIdentity: journaled ? Object.freeze({ status: 'written' as const, identity: service }) : await settleFirstRunServiceIdentity(identityPort(projectRoot, scopeId, options), service, true, configured) });
}
type InstalledPolicyTemplate = Readonly<{ transactionId: string; planDigest: string }>;
function hasPendingPolicyTemplateSteps(recovery: PolicyTemplateRecovery | null): boolean {
  return Object.values(recovery?.steps ?? {}).includes('pending');
}
export async function pendingPolicyTemplateCompletion(projectRoot: string, scopeId: string): Promise<InstalledPolicyTemplate | undefined> {
  const { record } = await observeBootstrapState(projectRoot);
  if (record?.phase === 'committed' && record.recovery['scopeId'] === scopeId && hasPendingPolicyTemplateSteps(policyTemplateRecovery(record.recovery))) return record;
}
const ownRecord = (record: BootstrapObservation['record'], result: InstalledPolicyTemplate) =>
  record?.phase === 'committed' && record.transactionId === result.transactionId && record.planDigest === result.planDigest ? record : null;
/** Owner C (2026-12-19): the final steps this transaction's committed record holds; null for another transaction's record, or an older record
 * without step states (it behaves as before: no step is completed from it). */
export async function committedPolicyTemplateSteps(projectRoot: string, result: InstalledPolicyTemplate): Promise<PolicyTemplateRecovery | null> {
  const record = ownRecord((await observeBootstrapState(projectRoot)).record, result);
  return record && policyTemplateRecovery(record.recovery);
}
/** RESUME-REGISTER REVISE-1 (Astra 4212): the installation identity read now is the one this transaction reserved and published: the same
 * identifier at the same source path. Absence at open alone is no proof; a mismatch or an unreadable identity is false (never registered). */
export async function publishedReservedIdentity(projectRoot: string, reservation: PolicyTemplateRecovery['reservation'], options: ConfigLoadOptions = {}): Promise<boolean> {
  if (!reservation) return false;
  try {
    const layout = await loadComposedConfig(projectRoot, { ...options, heal: false, force: true }).then(config => config.productLayout, () => resolveProductLayout({ projectRoot }));
    if (productResourcePath(layout, 'installationIdentity') !== reservation.source) return false;
    const read = await new FileInstallationIdentityStore(layout, getConfigFieldDefault('installation').writeLockTimeoutMs, undefined,
      await configuredInstallationBinding(projectRoot, options)).read();
    return read.status === 'available' && read.value.installationId === reservation.installationId;
  } catch { return false; }
}
/** Records one final step's outcome in this transaction's committed record. The journal lock is held only for this write, never while a step
 * runs or waits for its witness; a step another run recorded first is left as it is. */
export async function recordPolicyTemplateStepOutcome(projectRoot: string, result: InstalledPolicyTemplate, step: PolicyTemplateFinalStep, outcome: string) {
  await withInstallationJournal(projectRoot, { timeoutMs: getConfigFieldDefault('installation').writeLockTimeoutMs }, async journal => {
    const observed = await journal.observe(), record = ownRecord(observed.record, result), recovery = record && recordPolicyTemplateStep(record.recovery, step, outcome);
    if (!record || !recovery) return;
    const { checksum: ignored, ...current } = record; void ignored;
    await journal.write(observed, { ...current, updatedAtMs: Math.max(current.updatedAtMs, new SystemTrustedClock().sample().wallMs), recovery: immutableJsonObjectSchema.parse(recovery) });
  });
}
/** Owner 355: amends this transaction's committed record about its global folder (a skip, or a person's approval), under the journal lock. */
export async function amendPolicyTemplateRecovery(projectRoot: string, result: InstalledPolicyTemplate, amend: (recovery: Readonly<Record<string, unknown>>) => Readonly<Record<string, unknown>>) {
  await withInstallationJournal(projectRoot, { timeoutMs: getConfigFieldDefault('installation').writeLockTimeoutMs }, async journal => {
    const observed = await journal.observe(), record = ownRecord(observed.record, result);
    if (!record) throw new InstallationPublicationError('INSTALLATION_PUBLICATION_CHANGED');
    const { checksum: ignored, ...current } = record; void ignored;
    await journal.write(observed, { ...current, updatedAtMs: Math.max(current.updatedAtMs, new SystemTrustedClock().sample().wallMs), recovery: immutableJsonObjectSchema.parse(amend(current.recovery)) });
  });
}
/** `deckent init policy --upgrade [--apply] [--person <issuer>/<subject>]` (owner 2026-10-07): the first-run v4 → v5 migration of this installation's
 * policy, as the local person the template names (or, for a hand-built policy, the person its file owner names: lead 2026-10-08), through the
 * authority documents' one conditional writer. Without `--apply` it only reads (what would change, or why not). `--apply` is an authority write
 * (SEC-1, owner A48-D5): it needs the witness (Core: this process's controlling terminal; an Enterprise composition may pass a stronger one) and is
 * refused for the MCP actor, with `AUTHORITY_WITNESS_REQUIRED` before any configuration, policy, identity or audit is read or written. */
export async function upgradePolicyTemplateInstallation(projectRoot: string, scopeId: string, apply: boolean, expect?: string, options: ConfigLoadOptions = {},
  callerUid: number | undefined = process.getuid?.(), person?: { readonly issuer: string; readonly subject: string },
  witness: AuthorityWitness = personWitness(projectRoot, options) /* the person witness, `baselineOnly` too */, baselineOnly = false) {
  if (apply) await assertAuthorityWitness('policyTemplateUpgrade', localPrincipalChannel(), witness);
  // An existing installation: its configured layout (a custom data root, as a live installation has), not only the default `.deckent`.
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false }), layout = config.productLayout, identity = readLocalOsIdentity();
  if (apply && !baselineOnly) await assertAuthorityWitness('policyTemplateUpgrade', localPrincipalChannel(),
    { attest: async () => automationMarker(options.env ?? process.env, config.cli.agentEnvironment) === null && await witness.attest() });
  if (apply) await assertConfiguredInstallationIdentity(projectRoot, false, options);
  // Ownership (lead 2026-10-07): the caller's uid owns both authority documents (the same custody the policy source enforces on every read);
  // missing, foreign or unreadable documents fail closed as `not-owner`.
  const owner = await ownsAuthority(layout, callerUid);
  const writer = contextPolicySource({ layout, config, ownerUid: callerUid });
  const clock = new SystemTrustedClock(), input = { scopeId, principal: { issuer: identity.issuer, subject: identity.subject }, toolNames: FIRST_RUN_TOOL_NAMES, owner, apply, baselineOnly,
    peopleLimit: config.inspection.maxPageSize, now: () => clock.sample().wallMs, ...optionalField('expect', expect), ...optionalField('person', person) };
  const observed = await observeBootstrapState(projectRoot), seeded = observed.record?.phase === 'committed' ? observed.record.recovery['systemRows'] : null;
  const history = await writer.authorityHistory();
  if (history === null) throw new InstallationPublicationError('INSTALLATION_PUBLICATION_CHANGED');
  // The original publication retains its own data revision, not a reconstruction from today's registry seed.
  const initial = seeded && typeof seeded === 'object' && 'key' in seeded && 'before' in seeded && 'after' in seeded
    ? [{ key: String(seeded.key), before: asPolicy(seeded.before), after: asPolicy(seeded.after) }] : [];
  return upgradeInstalledPolicyTemplate(writer, identityPort(projectRoot, scopeId, options), { ...input,
    systemRows: { data: CORE_SYSTEM_POLICY_ROWS.data, history: [...initial, ...history], lookup: key => writer.lookupAuthority(key) }, openAudit: () => installerAudit(layout, config) });
}
/** The sealed audit store of this installation, opened for one authority write (the installer's own record precedes the publication). */
async function installerAudit(layout: ProductLayout, config: Awaited<ReturnType<typeof loadComposedConfig>>) {
  const store = await openSqliteAuditStore(await prepareProductFile(layout, 'ledger', ['-wal', '-shm', '-journal']), config.storage.sqlite, 'allow');
  try { const audit = new AuditApplication(store, await openLocalIntegrityAuthority(layout, config.approvals.keyFile, true)); return { record: (event: AuditEvent) => { audit.record(event); }, close: () => store.close() }; }
  catch (error) { store.close(); throw error; }
}
/** M1 (owner 618/691): the person who opens a closed mode. A positive terminal witness alone never admits a process carrying an AI-agent or CI
 * marker of the fresh K3 floor, in this process's own environment or in the one a composition caller supplies (as uninstall's floor), or a
 * service peer whose launch environment is not `unmarked`: the reserved writers' `unmarkedCaller` (an unreadable floor is no person). */
export const unmarkedPerson = (root: string, options: ConfigLoadOptions, witness: AuthorityWitness): AuthorityWitness =>
  ({ attest: async () => await unmarkedCaller(root, options).attest() && await witness.attest() });
/** `deckent init policy --scope <id> --modes <set> --preview|--apply [--expect <revision>] [--person <issuer>/<subject>]` (PRE-9, owner 2026-10-21): the
 * installation owner opens or closes full-auto / full-access for a person. The same custody as `--upgrade`: `--apply` needs the authority witness
 * (Core: this process's controlling terminal) and is refused for the MCP actor with `AUTHORITY_WITNESS_REQUIRED` before anything is read or written;
 * only the owner of both authority documents writes; the plan is the effective decision per mode (the engine's). */
export async function openPermissionModesInstallation(projectRoot: string, scopeId: string, input: { readonly modes: readonly string[]; readonly apply: boolean; readonly assertHeld?: () => Promise<void>;
  readonly expect?: string; readonly person?: { readonly issuer: string; readonly subject: string } }, options: ConfigLoadOptions = {}, callerUid: number | undefined = process.getuid?.(),
  witness: AuthorityWitness = personWitness(projectRoot, options)) {
  if (input.apply) await assertAuthorityWitness('policyPermissionModes', localPrincipalChannel(), witness);
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false }), layout = config.productLayout, identity = readLocalOsIdentity();
  // M1 (reviewer 3866): an installation file that exists but does not parse is no marker list, never the default one (the floor read refuses it).
  if (input.apply) await assertAuthorityWitness('policyPermissionModes', localPrincipalChannel(), unmarkedPerson(projectRoot, options, witness));
  if (input.apply) await assertConfiguredInstallationIdentity(projectRoot, false, options);
  const owner = await ownsAuthority(layout, callerUid), clock = new SystemTrustedClock();
  return setInstallerPermissionModes(contextPolicySource({ layout, config, ownerUid: callerUid }), { scopeId,
    principal: { issuer: identity.issuer, subject: identity.subject }, ...(input.person === undefined ? {} : { person: input.person }), modes: input.modes, apply: input.apply, ...optionalField('assertHeld', input.assertHeld),
    ...(input.expect === undefined ? {} : { expect: input.expect }), owner, peopleLimit: config.inspection.maxPageSize, now: () => clock.sample().wallMs, openAudit: () => installerAudit(layout, config) });
}
export async function openOwnerBaselineInstallation(projectRoot: string, scopeId: string, input: { readonly families: readonly string[]; readonly apply: boolean;
  readonly expect?: string; readonly person?: { readonly issuer: string; readonly subject: string } }, options: ConfigLoadOptions = {}, callerUid: number | undefined = process.getuid?.(),
  witness: AuthorityWitness = personWitness(projectRoot, options)) {
  if (input.apply) await assertAuthorityWitness('policyPermissionModes', localPrincipalChannel(), witness);
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false }), layout = config.productLayout, identity = readLocalOsIdentity();
  if (input.apply) await assertConfiguredInstallationIdentity(projectRoot, false, options);
  const owner = await ownsAuthority(layout, callerUid), clock = new SystemTrustedClock();
  return setInstallerOwnerBaseline(contextPolicySource({ layout, config, ownerUid: callerUid }), { scopeId,
    principal: { issuer: identity.issuer, subject: identity.subject }, ...(input.person === undefined ? {} : { person: input.person }), families: input.families, candidates: ownerBaselineCells(mcpCapabilityRegistry.list(), await describeConfiguredOperationTools(projectRoot, options)), apply: input.apply,
    ...(input.expect === undefined ? {} : { expect: input.expect }), owner, peopleLimit: config.inspection.maxPageSize, now: () => clock.sample().wallMs, openAudit: () => installerAudit(layout, config) });
}
/** Ownership (lead 2026-10-07): the caller's uid owns both authority documents (the custody the policy source enforces on every read); missing,
 * foreign or unreadable documents fail closed. */
async function ownsAuthority(layout: ProductLayout, callerUid: number | undefined) {
  const owns = async (path: string) => { try { const stat = await lstat(path); return callerUid !== undefined && stat.isFile() && !stat.isSymbolicLink() && stat.uid === callerUid; } catch { return false; } };
  return await owns(productResourcePath(layout, 'policy')) && await owns(productResourcePath(layout, 'bindings'));
}
/** Doctor-only, read-soft: not the trusted gate (that stays FilePolicySource); oversized/missing/unparsable/custom -> null, never a doctor failure. */
export async function inspectPolicyTemplate(projectRoot: string, options: ConfigLoadOptions = {}) {
  try {
    const source = await softPolicySource(projectRoot, options); if (!source) return null;
    const exact = await inspectFirstRunPolicyTemplate(source); if (exact) return exact;
    const observed = await observeBootstrapState(projectRoot), scopeId = observed.record?.recovery['scopeId'];
    if (observed.record?.phase !== 'committed' || typeof scopeId !== 'string') return null;
    const { prepared } = await prepare(projectRoot, scopeId, options);
    return `${JSON.stringify(await source.load())}\n` === prepared.targets.find(target => target.resource === 'policy')?.content ? prepared.preview.template : null;
  } catch { return null; }
}
/** Setup-only, read-soft: a first-run policy whose revision a governed edit rewrote (U4E full-auto) stays installed when its anchor names this person. */
export async function inspectAnchoredPolicyTemplate(projectRoot: string, scopeId: string, options: ConfigLoadOptions = {}) {
  try { const source = await softPolicySource(projectRoot, options), { issuer, subject } = readLocalOsIdentity();
    return source && await inspectAnchoredFirstRunPolicy(source, { scopeId, person: { issuer, subject }, toolNames: FIRST_RUN_TOOL_NAMES }); } catch { return null; }
}
async function softPolicySource(projectRoot: string, options: ConfigLoadOptions) {
  const path = productResourcePath((await loadComposedConfig(projectRoot, { ...options, heal: false })).productLayout, 'policy');
  return (await stat(path)).size > getConfigFieldDefault('inspection').policyMaxBytes ? null : { load: async () => JSON.parse(await readFile(path, 'utf8')) as unknown };
}

/** Read-only, read-soft doctor information; no writer, audit store, network call or implicit baseline installation. */
export async function inspectOwnerBaselineInstallation(root: string, scopeId: string, options: ConfigLoadOptions = {}) {
  const config = await loadComposedConfig(root, { ...options, heal: false }), identity = readLocalOsIdentity();
  const document = await contextPolicySource({ layout: config.productLayout, config, ownerUid: process.getuid?.() }).load();
  return describeOwnerBaseline(document, { issuer: identity.issuer, subject: identity.subject }, scopeId,
    ownerBaselineCells(mcpCapabilityRegistry.list(), await describeConfiguredOperationTools(root, options)));
}
