import { lstat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createInstallationSecretCustody, createInstallationSecretStoreSelection, ENCRYPTED_FILE_SECRET_STORE_ID, isRegisteredSecretStore, openRegisteredSecretStore } from '#adapters/index.js';
import { policySecretStoreSwitchAuthorization, SecretStoreSwitch, type SecretChangeAudit } from '#engine/index.js';
import type { AuditEvent } from '#domain/index.js';
import { assertGlobalConfigEnvironment, canonicalLocation, globalConfigOptions, normalizeGlobalScopePlatform, observeBootstrapState, pathWithin, productResourcePath, readGlobalFolder, resolveProductLayout, SystemTrustedClock, secretHostEnvironment, type ConfigLoadOptions } from '#platform/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { missingEnvironmentReferenceNames } from '#composition/core/secrets/index.js';
import { applyPolicyTemplateInstallation } from './policy-template.js';
import { consumeStoreUse, storeFolder, storeMachine, loadComposedConfig } from '#composition/core/root/index.js';
import { registerFreshInstallation, prepareConfiguredAttachmentDirectory } from './attachment.js';
// Only the installer that generates an identity may reserve an exclusively new global directory.
export function reserveInitialStore(project: string, layout: import('#platform/index.js').ProductLayout, options: ConfigLoadOptions, identitySettings: Parameters<typeof storeMachine>[0]['identitySettings']) {
  return async (installationId: string) => {
    const platform = options.platform ?? process.platform;
    if (process.platform !== 'linux' || platform !== 'linux') return;
    // As for default selection, failure keeps the installation but cannot grant access.
    const folder = await storeFolder(options).catch(() => null);
    if (!folder) return;
    const { root, env } = folder;
    const site = { projects: [project], layout, identitySettings, project: { layout, identitySettings }, installationId, projectId: null, root: await canonicalLocation(root), env, createTarget: () => assertGlobalConfigEnvironment(env, { create: 'new' }) };
    await storeMachine(site, async step => step === 'new-installation').reserve(() => consumeStoreUse(site)).catch(() => undefined);
  };
}
/** A refused secret-store default leaves the installation standing; a successful switch carries its own record. */
type InstallationSecretStoreDefault = Readonly<{ status: 'set' | 'kept' | 'platform' | 'not-set'; backend: string | null; code?: string; path?: string;
  record?: Readonly<{ policyRevision: string; atMs: number; subject: AuditEvent['subject'] }> }>;
/** A global folder on the way to (or below) a folder this installation writes is made by the installation itself: made here, before its first write there, it is
 * the selected folder and not a stranger's. Any other global folder is left to the step that writes to it. */
export async function createOwnGlobalFolder(roots: readonly string[], { env, platform }: ConfigLoadOptions) {
  const folder = await readGlobalFolder(env, platform), own = await Promise.all(roots.map(root => canonicalLocation(root)));
  if (folder && own.some(root => pathWithin(root, folder.path) || pathWithin(folder.path, root))) await assertGlobalConfigEnvironment(env ?? {}, { create: true });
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
  const result = await applyPolicyTemplateInstallation(projectRoot, scopeId, {}, undefined, options);
  if (!fresh || result.status !== 'installed') return result;
  const secretStore = await defaultSecretStore(projectRoot, scopeId, options);
  return Object.freeze({ ...result, secretStore, ...(newIdentity ? { registration: await registerFreshInstallation(projectRoot, scopeId, {}) } : {}) });
}
class KeptSelection { constructor(readonly store: string) {} }
export async function defaultSecretStore(projectRoot: string, scopeId: string, options: ConfigLoadOptions, audit?: SecretChangeAudit): Promise<InstallationSecretStoreDefault> {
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
    const context = await loadConfiguredScopeContext(projectRoot, scopeId, options, 'write'), clock = new SystemTrustedClock();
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
