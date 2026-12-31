import { lstat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createInstallationSecretCustody, createInstallationSecretStoreSelection, ENCRYPTED_FILE_SECRET_STORE_ID, FileInstallationIdentityStore, isRegisteredSecretStore, openRegisteredSecretStore } from '#adapters/index.js';
import { existingSharedIdentity, isLegacyStandaloneInstallation, olderPendingRecovery, policySecretStoreSwitchAuthorization, policyTemplateGlobalFolder, policyTemplateRecovery, SecretStoreSwitch, type SecretChangeAudit } from '#engine/index.js';
import type { AuditEvent } from '#domain/index.js';
import { assertGlobalConfigEnvironment, canonicalLocation, globalConfigOptions, isCodedError, normalizeGlobalScopePlatform, observeBootstrapState, pathWithin, productResourcePath, readGlobalFolder, resolveProductLayout, SystemTrustedClock, secretHostEnvironment, type ConfigLoadOptions } from '#platform/index.js';
import { configuredAttachmentStore, loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { missingEnvironmentReferenceNames } from '#composition/core/secrets/index.js';
import { amendPolicyTemplateRecovery, applyPolicyTemplateInstallation, committedPolicyTemplateSteps, pendingPolicyTemplateCompletion, publishedReservedIdentity, recordPolicyTemplateStepOutcome } from './policy-template.js';
import { consumeStoreUse, storeFolder, storeMachine, loadComposedConfig } from '#composition/core/root/index.js';
import { registerFreshInstallation, prepareConfiguredAttachmentDirectory } from './attachment.js';
import { globalFolderProven, readRegistration, registerCommand } from './global-folder-state.js';
// Only the installer that generates an identity may reserve an exclusively new global directory.
export function reserveInitialStore(project: string, layout: import('#platform/index.js').ProductLayout, options: ConfigLoadOptions, identitySettings: Parameters<typeof storeMachine>[0]['identitySettings']) {
  return async (installationId: string) => {
    const platform = options.platform ?? process.platform;
    if (process.platform !== 'linux' || platform !== 'linux') return;
    // Owner 355: a resumed setup makes the identity too; it reserves only in the global folder its journal recorded.
    const { record } = await observeBootstrapState(project), recorded = record && policyTemplateGlobalFolder(olderPendingRecovery(record) ?? record.recovery);
    if (recorded && !await globalFolderProven(project, options, recorded.target)) return;
    // As for default selection, failure keeps the installation but cannot grant access.
    const folder = await storeFolder(options).catch(() => null);
    if (!folder) return;
    const { root, env } = folder;
    const site = { projects: [project], layout, identitySettings, project: { layout, identitySettings }, installationId, projectId: null, root: await canonicalLocation(root), env, createTarget: () => assertGlobalConfigEnvironment(env, { create: 'new' }) };
    await storeMachine(site, async step => step === 'new-installation').reserve(() => consumeStoreUse(site)).catch(() => undefined);
  };
}
/** A refused secret-store default leaves the installation standing; a successful switch carries its own record. */
type InstallationSecretStoreDefault = Readonly<{ status: 'set' | 'kept' | 'platform' | 'not-set'; backend: string | null; code?: string; path?: string; reason?: 'global-folder';
  record?: Readonly<{ policyRevision: string; atMs: number; subject: AuditEvent['subject'] }> }>;
/** A global folder on the way to (or below) a folder this installation writes is made by the installation itself: made here, before its first write there, it is
 * the selected folder and not a stranger's. Any other global folder is left to the step that writes to it. */
export async function createOwnGlobalFolder(roots: readonly string[], { env, platform }: ConfigLoadOptions) {
  const folder = await readGlobalFolder(env, platform), own = await Promise.all(roots.map(root => canonicalLocation(root)));
  if (folder && own.some(root => pathWithin(root, folder.path) || pathWithin(folder.path, root))) await assertGlobalConfigEnvironment(env ?? {}, { create: true });
}
const witnessRequired = (scopeId: string) => Object.freeze({ status: 'witness-required', nextCommand: registerCommand(scopeId, '--apply') } as const);
const unprovenTarget = (scopeId: string) => ({ status: 'unproven', reason: 'target', nextCommand: registerCommand(scopeId, '--apply') } as const);
/** A summary reads the committed outcome and the current shared source. It never reopens the automatic step. */
export async function inspectSetupRegistration(projectRoot: string, scopeId: string, options: ConfigLoadOptions) {
  const { record } = await observeBootstrapState(projectRoot);
  if (record?.phase !== 'committed' || record.recovery['scopeId'] !== scopeId) return;
  const final = policyTemplateRecovery(record.recovery), status = final?.steps.registration;
  const legacy = isLegacyStandaloneInstallation(record);
  if (!legacy && status !== 'witness-required' && status !== 'unproven') return;
  options = await globalConfigOptions(options); // the shared record is read in the folder the product writes
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false, force: true });
  // A summary still answers beside a record it cannot read: registration is unproven there, and the preview names what is wrong with it.
  const current = await readRegistration(configuredAttachmentStore(config, options)).catch((error: unknown) => {
    if (isCodedError(error, 'PROJECT_ATTACHMENT_INVALID') || isCodedError(error, 'PROJECT_ATTACHMENT_NEWER_RECORD')) return 'unreadable' as const;
    throw error;
  });
  if (current === 'unreadable') return { status: 'unproven' as const, nextCommand: registerCommand(scopeId, '--preview') };
  if (current && !current.unregistered) {
    // A manual registration can legitimately name a different identity than the original reservation.
    const identity = await new FileInstallationIdentityStore(config.productLayout, config.configFile.writeLockTimeoutMs, undefined, config.installation)
      .read().then(existingSharedIdentity).catch(() => undefined);
    return current.source.projectRoot === config.projectRoot && current.source.scopeId === scopeId && current.source.installationId === identity?.installationId
      ? { status: 'kept' as const } : { status: 'unproven' as const };
  }
  if (legacy && !current) return { status: 'unproven' as const, nextCommand: registerCommand(scopeId, '--preview') };
  if (!final || !await publishedReservedIdentity(projectRoot, final.reservation, options)) return { status: 'unproven' as const };
  if (status === 'unproven') return unprovenTarget(scopeId);
  return witnessRequired(scopeId);
}
export async function resumePolicyTemplateFinalSteps(projectRoot: string, scopeId: string, options: ConfigLoadOptions) {
  const pending = await pendingPolicyTemplateCompletion(projectRoot, scopeId);
  if (pending) return finishPolicyTemplateInstallation(projectRoot, scopeId, options, await applyPolicyTemplateInstallation(projectRoot, scopeId, {}, undefined, true, pending));
}
export async function applyPolicyTemplateInstallationWithSecretDefault(projectRoot: string, scopeId: string, options: ConfigLoadOptions = {}, confirm?: (path: string) => Promise<boolean>) {
  // Keep the installer's process environment and layout fallback; options select the secret-store default.
  options = await globalConfigOptions(options);
  const layout = await loadComposedConfig(projectRoot, { heal: false, force: true }).then(config => config.productLayout, () => resolveProductLayout({ projectRoot }));
  const absent = (resource: 'policy' | 'installationIdentity') => lstat(productResourcePath(layout, resource)).then(() => false, (error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return true; throw error; });
  // KC-R11: a resumed first installation (its pending journal record publishes the policy over no pre-image) is as fresh as an uninterrupted one.
  const resumed = await observeBootstrapState(projectRoot).then(({ record }) => record?.phase === 'pending'
    && record.resources.some(resource => resource.resource === 'policy' && resource.preimageDigest === null), () => false);
  const fresh = resumed || await absent('policy'), newIdentity = fresh && await absent('installationIdentity');
  if (newIdentity) await prepareConfiguredAttachmentDirectory(projectRoot, {}, confirm);
  await createOwnGlobalFolder([projectRoot, layout.root], options);
  const installed = await finishPolicyTemplateInstallation(projectRoot, scopeId, options, await applyPolicyTemplateInstallation(projectRoot, scopeId, {}, undefined, true, undefined, options), fresh);
  return resumed && installed.status === 'installed' ? Object.freeze({ ...installed, resumed: true as const }) : installed;
}
async function finishPolicyTemplateInstallation(projectRoot: string, scopeId: string, options: ConfigLoadOptions,
  result: Awaited<ReturnType<typeof applyPolicyTemplateInstallation>>, fresh = false) {
  const final = await committedPolicyTemplateSteps(projectRoot, result);
  // An older record (no step states, recovery v1/v2) behaves as before: the run that committed sets the default; no registration, its identity's
  // origin is not proven (Astra 4212).
  if (!final) {
    if (!fresh || result.status !== 'installed') return result;
    const record = (await observeBootstrapState(projectRoot)).record, folder = record && policyTemplateGlobalFolder(record.recovery);
    const secretStore = await globalFolderProven(projectRoot, options, folder?.target ?? null)
      ? await defaultSecretStore(projectRoot, scopeId, options) : SKIPPED_STORE;
    if (secretStore === SKIPPED_STORE) await skippedForFolder(projectRoot, result, 'secretStore');
    const registration = await inspectSetupRegistration(projectRoot, scopeId, options);
    return Object.freeze({ ...result, secretStore, ...(registration ? { registration } : {}) });
  }
  // Owner C (2026-12-19): each pending final step is completed once, by the run that commits or by a later replay after a loss: its effect is read
  // first (a store already chosen is `kept`, an existing registration is `kept`; nothing runs twice), then its outcome is recorded. `witness-required`
  // is an attempt, not a registration: recorded as done and never retried.
  const secretStore = final.steps.secretStore !== 'pending' ? undefined
    : await globalFolderProven(projectRoot, options, final.globalTarget)
      ? await defaultSecretStore(projectRoot, scopeId, options) : SKIPPED_STORE;
  if (secretStore) await recordPolicyTemplateStepOutcome(projectRoot, result, 'secretStore', secretStore.status);
  if (secretStore === SKIPPED_STORE) await skippedForFolder(projectRoot, result, 'secretStore');
  const { code } = secretStore?.status === 'not-set' ? secretStore : {};
  if (code) await amendPolicyTemplateRecovery(projectRoot, result, recovery => ({ ...recovery, secretStoreCode: code }));
  if (final.steps.registration !== 'pending') return Object.freeze({ ...result, ...(secretStore ? { secretStore } : {}) });
  const registration = final.reservation && await publishedReservedIdentity(projectRoot, final.reservation)
    ? await registerFreshInstallation(projectRoot, scopeId, {}, { ...final.reservation, targetDigest: final.globalTarget }) : { status: 'unproven' as const };
  await recordPolicyTemplateStepOutcome(projectRoot, result, 'registration', registration.status);
  if (registration.status === 'unproven' && 'reason' in registration) await skippedForFolder(projectRoot, result, 'registration');
  return Object.freeze({ ...result, ...(secretStore ? { secretStore } : {}),
    registration: registration.status === 'witness-required' ? witnessRequired(scopeId)
      : registration.status === 'unproven' && 'reason' in registration ? unprovenTarget(scopeId) : registration });
}
const skippedForFolder = (projectRoot: string, result: Parameters<typeof amendPolicyTemplateRecovery>[1], step: string) =>
  amendPolicyTemplateRecovery(projectRoot, result, recovery => ({ ...recovery, globalFolderSkipped: [...new Set([...(policyTemplateGlobalFolder(recovery)?.skipped ?? []), step])] }));
const SKIPPED_STORE: InstallationSecretStoreDefault = Object.freeze({ status: 'not-set', backend: null, reason: 'global-folder' });
class KeptSelection { constructor(readonly store: string) {} }
export async function defaultSecretStore(projectRoot: string, scopeId: string, options: ConfigLoadOptions, audit?: SecretChangeAudit, firstUse?: 'existing'): Promise<InstallationSecretStoreDefault> {
  try {
    options = await globalConfigOptions(options);
    const env = options.env ?? process.env, platform = options.platform ?? process.platform;
    if (normalizeGlobalScopePlatform(platform, env) === 'win32') return Object.freeze({ status: 'platform', backend: null });
    const installation = createInstallationSecretStoreSelection(env, platform), selected = (await installation.read()).store;
    if (selected !== null) return Object.freeze({ status: 'kept', backend: selected });
    // One file for both layers: a project config may not name the store, so writing it here would make every later read refuse the file.
    if ((await readGlobalFolder(env, platform))?.path === await canonicalLocation(dirname(resolveProductLayout({ projectRoot }).bootstrapConfigPath))) {
      return Object.freeze({ status: 'not-set', backend: null, code: 'SECRETS_PROJECT_LAYER_FORBIDDEN' });
    }
    const context = await loadConfiguredScopeContext(projectRoot, scopeId, options, 'write', undefined, undefined, firstUse), clock = new SystemTrustedClock();
    const records: AuditEvent[] = []; // Re-read under custody: a concurrently chosen store is kept.
    const selection = { publish: installation.publish, read: async () => { const current = await installation.read(); if (current.store !== null) throw new KeptSelection(current.store); return current; } };
    await new SecretStoreSwitch({ has: isRegisteredSecretStore, open: id => openRegisteredSecretStore(id, secretHostEnvironment(env, projectRoot, scopeId), platform), selection,
      authorize: policySecretStoreSwitchAuthorization(context.document, context.principal), audit: async event => { await audit?.(event); records.push(event); },
      now: () => clock.sample().wallMs, custody: createInstallationSecretCustody(env, platform), environmentReferences: target => missingEnvironmentReferenceNames(projectRoot, options, target) })
      .switch({ principal: { issuer: context.principal.issuer, subject: context.principal.subject }, scopeId, to: ENCRYPTED_FILE_SECRET_STORE_ID, confirmDowngrade: false });
    const record = records[0]!;
    return Object.freeze({ status: 'set', backend: ENCRYPTED_FILE_SECRET_STORE_ID, record: Object.freeze({ policyRevision: record.policyRevision, atMs: record.atMs, subject: record.subject }) });
  } catch (error) {
    if (error instanceof KeptSelection) return Object.freeze({ status: 'kept', backend: error.store });
    const { code, params } = (error ?? {}) as { code?: unknown; params?: { path?: unknown } }, path = params?.path;
    return Object.freeze({ status: 'not-set', backend: null, ...(typeof code === 'string' ? { code } : {}), ...(typeof path === 'string' && path ? { path } : {}) });
  }
}
