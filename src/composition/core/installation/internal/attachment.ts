import { globalConfigOptions, globalFolderIdentity, isCodedError, productResourcePath, type ConfigLoadOptions, type ProductLayout } from '#platform/index.js';
import { relocateConfiguredProjectAttachment } from '#composition/core/attachment-lifecycle/index.js';
import { applyConfiguredProviderSpendTemplate } from '#composition/core/provider-spend/index.js';
import { inspectModelUsePreparation } from '#composition/core/model-use/index.js';
import { configuredInvocationProfiles, modelInvocationBillingAxis, ProjectAttachmentApplication, attachmentMutationFenced, isRemovedRegistration, type PolicyTemplateRecovery } from '#engine/index.js';
import { grantConfiguredModelUse, revokeConfiguredModelUse } from '#composition/core/model-use-grant/index.js';
import { composeCore, loadComposedConfig, withoutSecrets } from '#composition/core/root/index.js';
import { configuredAttachmentStore, inspectConfiguredInstallationSource, loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { readLocalOsIdentity, localProjectAttachmentPorts, captureAttachmentLocation, prepareAttachmentDirectory, readAttachmentBootstrapConfig, withSideEffectFreeSqliteReads } from '#adapters/index.js';
import { projectAttachmentCommandSchema } from '#domain/index.js';
import { applyPolicyTemplateInstallation } from './policy-template.js';
export async function configuredProjectAttachment(root: string, options: ConfigLoadOptions = {}) {
  options = await globalConfigOptions(options);
  const folder = await globalFolderIdentity(options.env, options.platform);
  composeCore(); const config = await readAttachmentBootstrapConfig(root, options), store = configuredAttachmentStore(config, options);
  const scoped = async (scopeId: string) => { const context = await loadConfiguredScopeContext(root, scopeId, { ...options, force: true }, 'read'); await context.path(); return context; };
  return new ProjectAttachmentApplication({ store, folder, ...localProjectAttachmentPorts(config, options, store),
    observe: work => withSideEffectFreeSqliteReads(config.installation.packageMeasurement.maxTotalBytes, work),
    verify: async attachment => { await scoped(attachment.scopeId); return { status: 'existing' }; },
    attached: async scopeId => (await scoped(scopeId)).attached,
    preparation: async source => (await inspectModelUsePreparation(source.projectRoot, source.scopeId, options)).preparation,
    source: (root, scope, actor) => inspectConfiguredInstallationSource(root, scope, actor, options),
    install: (attachment, identity) => applyPolicyTemplateInstallation(root, attachment.scopeId, options, { attachment, identity }) });
}
/** Optional interaction belongs only to the trusted local CLI; SDK/MCP callers have no repair answer port. */
export async function prepareConfiguredAttachmentDirectory(root: string, options: ConfigLoadOptions, confirm?: (path: string) => Promise<boolean>) {
  const config = await loadComposedConfig(root, { ...options, globalOnly: true, heal: false, force: true }), store = configuredAttachmentStore(config, options);
  if (await attachmentMutationFenced(store)) return captureAttachmentLocation(root);
  return prepareAttachmentDirectory(root, localProjectAttachmentPorts(config, options, store).authorize, confirm);
}
export async function executeAttachmentCommand(root: string, input: unknown, options: ConfigLoadOptions = {}, confirm?: (path: string) => Promise<boolean>) {
  const command = projectAttachmentCommandSchema.parse(input);
  options = await globalConfigOptions(options); // the folder permission card, the plan and the registry belong to one folder
  // The steps that repair the identity of a registered source or a moved project come before the store's own decision.
  if (['relocate', 'detach', 'unregister'].includes(command.action)) options = withoutSecrets(options);
  if (confirm && ['preview', 'offer', 'apply', 'register-preview', 'register'].includes(command.action)) await prepareConfiguredAttachmentDirectory(root, options, confirm);
  const app = await configuredProjectAttachment(root, options);
  const complete = async (result: Awaited<ReturnType<typeof app.apply | typeof app.restore>>) => {
      const modelLease = await grantConfiguredModelUse(root, result.attachment.scopeId, options, result.preparation?.digest,
        { attachment: result.attachment, ...(command.action === 'restore' ? { restoreDigest: command.expect } : {}) });
      const config = await loadComposedConfig(root, options), registration = await configuredAttachmentStore(config, options).registration();
      const metered = configuredInvocationProfiles(config).some(profile => profile.scopeId === result.attachment.scopeId && modelInvocationBillingAxis(profile) === 'metered');
      const budget = metered && registration ? await applyConfiguredProviderSpendTemplate(root, result.attachment.scopeId,
        { root: registration.source.projectRoot, scopeId: registration.source.scopeId }, options) : { status: 'not-metered' };
      return { ...result, modelLease, budget }; };
  switch (command.action) {
    case 'register-preview': return app.registrationPreview(root, command.scopeId);
    case 'register': return app.register(root, command.scopeId, command.expect);
    case 'preview': return app.preview(command.scopeId);
    case 'offer': return app.offer(command.scopeId);
    case 'apply': return complete(await app.apply(command.scopeId, command.expect, command.commandId));
    case 'restore': return complete(await app.restore(command.projectId, command.expect));
    case 'revoke': return app.revoke(command.projectId);
    case 'lease-revoke': return revokeConfiguredModelUse(root, command.projectId, options);
    case 'detach': return app.detach(command.projectId);
    case 'unregister': return app.unregister();
    case 'relocate': return relocateConfiguredProjectAttachment(root, command.scopeId, options, false, command.expect);
  }
}
type Source = Awaited<ReturnType<Awaited<ReturnType<typeof configuredProjectAttachment>>['registrationPreview']>>['source'];
/** The previewed source is the installation a registration decision was made about, at its place: another identity is never registered for it. */
export const previewsSource = (source: Source, layout: ProductLayout, expected: Readonly<{ installationId: string; projectId?: string }>) =>
  source.installationId === expected.installationId && (expected.projectId === undefined || source.projectId === expected.projectId)
  && source.layoutRoot === layout.root && source.bootstrapConfigPath === layout.bootstrapConfigPath && source.layoutRevision === layout.revision;
/** First witnessed installation only; legacy sources still require the explicit register command. With `reserved` (the identity a resumed first
 * installation reserved and published) the source the registration previews, and so the digest it registers under its lock, must be that
 * identity at that place; another one, or one that changes before the lock, is `unproven` and never registered (RESUME-REGISTER REVISE-2). */
export async function registerFreshInstallation(root: string, scopeId: string, options: ConfigLoadOptions, reserved: NonNullable<PolicyTemplateRecovery['reservation']> & Readonly<{ targetDigest: string }>) {
  const config = await readAttachmentBootstrapConfig(root, options);
  const store = configuredAttachmentStore(config, options);
  try {
    await store.assertRegistrationTarget(reserved.targetDigest);
    const record = await store.registration();
    // `register` decides the rest: only another installation's removed record without project history gives way unasked.
    if (record && (record.entries.length || !isRemovedRegistration(record, readLocalOsIdentity()))) return { status: 'kept' as const };
    const app = await configuredProjectAttachment(root, options), preview = await app.registrationPreview(root, scopeId), layout = config.productLayout;
    if (!previewsSource(preview.source, layout, reserved) || productResourcePath(layout, 'installationIdentity') !== reserved.source) return { status: 'unproven' as const };
    const created = await app.register(root, scopeId, preview.planDigest, reserved.targetDigest);
    return created ? { status: 'registered' as const } : { status: 'kept' as const };
  } catch (error) {
    if (isCodedError(error, 'INSTALLATION_REGISTRATION_TARGET_CHANGED')) return { status: 'unproven', reason: 'target' } as const;
    if (isCodedError(error, 'AUTHORITY_WITNESS_REQUIRED')) return { status: 'witness-required' as const };
    if (isCodedError(error, 'PROJECT_ATTACHMENT_CHANGED')) return { status: 'unproven' as const };
    throw error;
  }
}
