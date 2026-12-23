import { lstat, realpath } from 'node:fs/promises';
import { createInstallationSecretCustody, createInstallationSecretStoreSelection, ENCRYPTED_FILE_SECRET_STORE_ID, FileInstallationIdentityStore, isRegisteredSecretStore, openRegisteredSecretStore } from '#adapters/index.js';
import { existingSharedIdentity, isLegacyStandaloneInstallation, policySecretStoreSwitchAuthorization, policyTemplateGlobalTarget, policyTemplateRecovery, SecretStoreSwitch, type SecretChangeAudit } from '#engine/index.js';
import type { AuditEvent } from '#domain/index.js';
import { shellCommand, loadConfigLanguage, normalizeGlobalScopePlatform, observeBootstrapState, productResourcePath, resolveProductLayout, SystemTrustedClock, type ConfigLoadOptions, type Locale } from '#platform/index.js';
import { configuredAttachmentStore, loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { missingEnvironmentReferenceNames } from '#composition/core/secrets/index.js';
import { applyPolicyTemplateInstallation, committedPolicyTemplateSteps, pendingPolicyTemplateCompletion, publishedReservedIdentity, recordPolicyTemplateStepOutcome } from './policy-template.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { registerFreshInstallation, prepareConfiguredAttachmentDirectory } from './attachment.js';
/** A refused secret-store default leaves the installation standing; a successful switch carries its own record. */
type InstallationSecretStoreDefault = Readonly<{ status: 'set' | 'kept' | 'platform' | 'not-set'; backend: string | null; code?: string; path?: string; reason?: 'global-folder';
  record?: Readonly<{ policyRevision: string; atMs: number; subject: AuditEvent['subject'] }> }>;
const registerCommand = (scopeId: string, action: '--preview' | '--apply') => shellCommand(['deckent', 'terminal', 'attach', '--register', '--scope', scopeId, action]);
const witnessRequired = (scopeId: string) => Object.freeze({ status: 'witness-required', nextCommand: registerCommand(scopeId, '--apply') } as const);
const unprovenTarget = (scopeId: string) => ({ status: 'unproven', reason: 'target', nextCommand: registerCommand(scopeId, '--apply') } as const);
/** The global folder's store, read from the installation layer alone: a pending first installation has no project configuration to read yet. */
const globalStore = async (projectRoot: string, options: ConfigLoadOptions) =>
  configuredAttachmentStore(await loadComposedConfig(projectRoot, { ...options, globalOnly: true, heal: false, force: true }), options);
/** Owner 355: whether the global folder in use is the one the first setup recorded. Nothing is written to it automatically otherwise. */
async function globalFolderProven(projectRoot: string, options: ConfigLoadOptions, target: string | null): Promise<boolean> {
  // Native Windows writes no key store default, so there is nothing to prove there.
  if (target === null || normalizeGlobalScopePlatform(options.platform ?? process.platform, options.env ?? process.env) === 'win32') return true;
  return (await globalStore(projectRoot, options)).assertRegistrationTarget(target).then(() => true, () => false);
}
/** The one statement every surface shows while the first setup's global folder is unproven, and the hold on automatic writes there: the folder in use
 * and the exact commands for what is missing. What another installation put in that folder lifts nothing; it ends only when a person registered
 * this installation there and the key store and language exist. Reads only. */
export async function inspectSetupGlobalFolder(projectRoot: string, options: ConfigLoadOptions & Readonly<{ language: Locale }>) {
  const { record } = await observeBootstrapState(projectRoot), scopeId = record?.recovery['scopeId'];
  if (!record || typeof scopeId !== 'string' || await globalFolderProven(projectRoot, options, policyTemplateGlobalTarget(record.recovery))) return;
  const env = options.env ?? process.env, platform = options.platform ?? process.platform;
  const store = normalizeGlobalScopePlatform(platform, env) === 'win32' ? undefined
    : await createInstallationSecretStoreSelection(env, platform).read().then(selection => selection.store, () => null);
  const language = await loadConfigLanguage(projectRoot, options).catch(() => undefined);
  const registry = await globalStore(projectRoot, options), current = await registry.registration().catch(() => null);
  const here = !!current && !current.unregistered && current.source.projectRoot === await realpath(projectRoot) && current.source.scopeId === scopeId;
  if (store !== null && language && here) return;
  const reservation = policyTemplateRecovery(record.recovery)?.reservation;
  // Only the identity this setup published has a registration command; an older record offers its preview through the registration notice.
  const register = !current && reservation && await publishedReservedIdentity(projectRoot, reservation, options);
  return Object.freeze({ folder: registry.global.root, commands: Object.freeze({
    ...(store === null ? { secretStore: shellCommand(['deckent', 'secret', 'store', '--to', ENCRYPTED_FILE_SECRET_STORE_ID, '--scope', scopeId]) } : {}),
    ...(register ? { registration: registerCommand(scopeId, '--apply') } : {}),
    ...(!language ? { language: shellCommand(['deckent', 'config', 'set', 'language', JSON.stringify(options.language), '--global']) } : {}) }) });
}
/** A summary reads the committed outcome and the current shared source. It never reopens the automatic step. */
export async function inspectSetupRegistration(projectRoot: string, scopeId: string, options: ConfigLoadOptions) {
  const { record } = await observeBootstrapState(projectRoot);
  if (record?.phase !== 'committed' || record.recovery['scopeId'] !== scopeId) return;
  const final = policyTemplateRecovery(record.recovery), status = final?.steps.registration;
  const legacy = isLegacyStandaloneInstallation(record);
  if (!legacy && status !== 'witness-required' && status !== 'unproven') return;
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false, force: true });
  const current = await configuredAttachmentStore(config, options).registration();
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
  const layout = await loadComposedConfig(projectRoot, { heal: false, force: true }).then(config => config.productLayout, () => resolveProductLayout({ projectRoot }));
  const absent = (resource: 'policy' | 'installationIdentity') => lstat(productResourcePath(layout, resource)).then(() => false, (error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return true; throw error; });
  // KC-R11: a resumed first installation (its pending journal record publishes the policy over no pre-image) is as fresh as an uninterrupted one.
  const resumed = await observeBootstrapState(projectRoot).then(({ record }) => record?.phase === 'pending'
    && record.resources.some(resource => resource.resource === 'policy' && resource.preimageDigest === null), () => false);
  const fresh = resumed || await absent('policy'), newIdentity = fresh && await absent('installationIdentity');
  if (newIdentity) await prepareConfiguredAttachmentDirectory(projectRoot, {}, confirm);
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
    const record = (await observeBootstrapState(projectRoot)).record;
    const secretStore = await globalFolderProven(projectRoot, options, policyTemplateGlobalTarget(record?.recovery)) ? await defaultSecretStore(projectRoot, scopeId, options) : SKIPPED_STORE;
    const registration = await inspectSetupRegistration(projectRoot, scopeId, options);
    return Object.freeze({ ...result, secretStore, ...(registration ? { registration } : {}) });
  }
  // Owner C (2026-12-19): each pending final step is completed once, by the run that commits or by a later replay after a loss: its effect is read
  // first (a store already chosen is `kept`, an existing registration is `kept`; nothing runs twice), then its outcome is recorded. `witness-required`
  // is an attempt, not a registration: recorded as done and never retried.
  const secretStore = final.steps.secretStore !== 'pending' ? undefined
    : await globalFolderProven(projectRoot, options, final.globalTarget) ? await defaultSecretStore(projectRoot, scopeId, options) : SKIPPED_STORE;
  if (secretStore) await recordPolicyTemplateStepOutcome(projectRoot, result, 'secretStore', secretStore.status);
  if (final.steps.registration !== 'pending') return Object.freeze({ ...result, ...(secretStore ? { secretStore } : {}) });
  const registration = final.reservation && await publishedReservedIdentity(projectRoot, final.reservation)
    ? await registerFreshInstallation(projectRoot, scopeId, {}, { ...final.reservation, targetDigest: final.globalTarget }) : { status: 'unproven' as const };
  await recordPolicyTemplateStepOutcome(projectRoot, result, 'registration', registration.status);
  return Object.freeze({ ...result, ...(secretStore ? { secretStore } : {}),
    registration: registration.status === 'witness-required' ? witnessRequired(scopeId)
      : registration.status === 'unproven' && 'reason' in registration ? unprovenTarget(scopeId) : registration });
}
const SKIPPED_STORE: InstallationSecretStoreDefault = Object.freeze({ status: 'not-set', backend: null, reason: 'global-folder' });
class KeptSelection { constructor(readonly store: string) {} }
export async function defaultSecretStore(projectRoot: string, scopeId: string, options: ConfigLoadOptions, audit?: SecretChangeAudit): Promise<InstallationSecretStoreDefault> {
  const env = options.env ?? process.env, platform = options.platform ?? process.platform;
  try {
    if (normalizeGlobalScopePlatform(platform, env) === 'win32') return Object.freeze({ status: 'platform', backend: null });
    const installation = createInstallationSecretStoreSelection(env, platform), selected = (await installation.read()).store;
    if (selected !== null) return Object.freeze({ status: 'kept', backend: selected });
    const context = await loadConfiguredScopeContext(projectRoot, scopeId, options, 'write'), clock = new SystemTrustedClock();
    const records: AuditEvent[] = []; // Re-read under custody: a concurrently chosen store is kept.
    const selection = { publish: installation.publish, read: async () => { const current = await installation.read(); if (current.store !== null) throw new KeptSelection(current.store); return current; } };
    await new SecretStoreSwitch({ has: isRegisteredSecretStore, open: id => openRegisteredSecretStore(id, env, platform), selection,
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
