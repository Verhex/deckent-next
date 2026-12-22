import { lstat } from 'node:fs/promises';
import { createInstallationSecretCustody, createInstallationSecretStoreSelection, ENCRYPTED_FILE_SECRET_STORE_ID, FileInstallationIdentityStore, isRegisteredSecretStore, openRegisteredSecretStore } from '#adapters/index.js';
import { existingSharedIdentity, isLegacyStandaloneInstallation, policySecretStoreSwitchAuthorization, policyTemplateRecovery, SecretStoreSwitch, type SecretChangeAudit } from '#engine/index.js';
import type { AuditEvent } from '#domain/index.js';
import { normalizeGlobalScopePlatform, observeBootstrapState, productResourcePath, resolveProductLayout, SystemTrustedClock, type ConfigLoadOptions } from '#platform/index.js';
import { configuredAttachmentStore, loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { missingEnvironmentReferenceNames } from '#composition/core/secrets/index.js';
import { applyPolicyTemplateInstallation, committedPolicyTemplateSteps, pendingPolicyTemplateCompletion, publishedReservedIdentity, recordPolicyTemplateStepOutcome } from './policy-template.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { registerFreshInstallation, prepareConfiguredAttachmentDirectory } from './attachment.js';
/** A refused secret-store default leaves the installation standing; a successful switch carries its own record. */
type InstallationSecretStoreDefault = Readonly<{ status: 'set' | 'kept' | 'platform' | 'not-set'; backend: string | null; code?: string; path?: string;
  record?: Readonly<{ policyRevision: string; atMs: number; subject: AuditEvent['subject'] }> }>;
const witnessRequired = Object.freeze({ status: 'witness-required', nextCommand: 'deckent terminal attach --register --apply' } as const);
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
  if (legacy && !current) return { status: 'unproven' as const, nextCommand: 'deckent terminal attach --register --preview' };
  if (!final || status === 'unproven' || !await publishedReservedIdentity(projectRoot, final.reservation, options)) return { status: 'unproven' as const };
  return witnessRequired;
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
  const installed = await finishPolicyTemplateInstallation(projectRoot, scopeId, options, await applyPolicyTemplateInstallation(projectRoot, scopeId, {}, undefined, true), fresh);
  return resumed && installed.status === 'installed' ? Object.freeze({ ...installed, resumed: true as const }) : installed;
}
async function finishPolicyTemplateInstallation(projectRoot: string, scopeId: string, options: ConfigLoadOptions,
  result: Awaited<ReturnType<typeof applyPolicyTemplateInstallation>>, fresh = false) {
  const final = await committedPolicyTemplateSteps(projectRoot, result);
  // An older record (no step states, recovery v1/v2) behaves as before: the run that committed sets the default; no registration, its identity's
  // origin is not proven (Astra 4212).
  if (!final) {
    if (!fresh || result.status !== 'installed') return result;
    const secretStore = await defaultSecretStore(projectRoot, scopeId, options);
    const registration = await inspectSetupRegistration(projectRoot, scopeId, options);
    return Object.freeze({ ...result, secretStore, ...(registration ? { registration } : {}) });
  }
  // Owner C (2026-12-19): each pending final step is completed once, by the run that commits or by a later replay after a loss: its effect is read
  // first (a store already chosen is `kept`, an existing registration is `kept`; nothing runs twice), then its outcome is recorded. `witness-required`
  // is an attempt, not a registration: recorded as done and never retried.
  const secretStore = final.steps.secretStore === 'pending' ? await defaultSecretStore(projectRoot, scopeId, options) : undefined;
  if (secretStore) await recordPolicyTemplateStepOutcome(projectRoot, result, 'secretStore', secretStore.status);
  // RESUME-REGISTER REVISE-1: only the identity this transaction reserved and published registers; any other is recorded `unproven`, not registered.
  const proven = final.steps.registration === 'pending' && await publishedReservedIdentity(projectRoot, final.reservation);
  // REVISE-2: the registration itself is bound to the same reservation (the identity can change between this read and its preview).
  const registration = proven ? await registerFreshInstallation(projectRoot, scopeId, {}, final.reservation) : undefined;
  if (final.steps.registration === 'pending') await recordPolicyTemplateStepOutcome(projectRoot, result, 'registration', registration?.status ?? 'unproven');
  const registrationDetail = registration?.status === 'witness-required' ? witnessRequired
    : registration?.status === 'unproven' ? undefined : registration;
  return Object.freeze({ ...result, ...(secretStore ? { secretStore } : {}), ...(registrationDetail ? { registration: registrationDetail } : {}) });
}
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
