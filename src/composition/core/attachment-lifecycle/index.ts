import { FileInstallationIdentityStore, FileProjectIdentityStore, relocateInstallationProjectReference } from '#adapters/index.js';
import { loadComposedConfig, reportIncompleteRebind } from '#composition/core/root/index.js';
import { configuredRebindAudit, inspectConfiguredInstallationSource, loadConfiguredScopeContext, loadScopeAuthorityBeforeUpgrade } from '#composition/core/scoped-request/index.js';
import type { AttachmentPerson, ReadableInstallationRegistration } from '#domain/index.js';
import { attachmentFailure, type RebindAudit } from '#engine/index.js';
import { productResourcePath, type ConfigLoadOptions } from '#platform/index.js';

/** Whether the registered source itself stands at its recorded path: another project there is not asked for its policy and gets no audit row. */
async function registeredSourceStands({ projectRoot, installationId, projectId, companyId }: ReadableInstallationRegistration['source'], options: ConfigLoadOptions) {
  const project = await new FileProjectIdentityStore(projectRoot).read().catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
  if (project?.status !== 'available' || project.value.projectId !== projectId) return false;
  const config = await loadComposedConfig(projectRoot, options);
  const found = await new FileInstallationIdentityStore(config.productLayout, config.configFile.writeLockTimeoutMs, undefined, config.installation).inspectPlainRebinding(projectRoot);
  if (found.installationId !== installationId) return false;
  return config.company.id === companyId || attachmentFailure('PROJECT_ATTACHMENT_DENIED');
}
/** The scope, company and policy checks an ordinary repair makes for the project and its source, and the ledgers its audit rows then belong to. */
async function admitApprovedRelocation(root: string, scopeId: string, options: ConfigLoadOptions, registry: ReadableInstallationRegistration, actor: AttachmentPerson): Promise<RebindAudit> {
  const fresh = { ...options, force: true, heal: false }, { config } = await loadScopeAuthorityBeforeUpgrade(root, scopeId, fresh), project = configuredRebindAudit(config, actor, options);
  if (!await registeredSourceStands(registry.source, fresh)) {
    let warned = false;
    return async row => { await project(row); if (!warned) reportIncompleteRebind(config, options); warned = true; };
  }
  const { config: source } = await loadScopeAuthorityBeforeUpgrade(registry.source.projectRoot, registry.source.scopeId, fresh);
  if (productResourcePath(source.productLayout, 'ledger') === productResourcePath(config.productLayout, 'ledger')) return project;
  const from = configuredRebindAudit(source, actor, options);
  return async row => { await project(row); await from(row); };
}
/** `expect`: the digest of the records and place a person approved on the card. */
export const relocateConfiguredProjectAttachment = (root: string, scopeId: string, options: ConfigLoadOptions = {}, witnessed = false, expect?: string) =>
  relocateInstallationProjectReference(root, scopeId, options, (path, scope, actor, locked) => inspectConfiguredInstallationSource(path, scope, actor, options, locked), witnessed,
    (config, actor) => configuredRebindAudit(config, actor, options),
    access => loadConfiguredScopeContext(root, scopeId, { ...options, force: true, heal: false }, access), undefined,
    expect === undefined ? undefined : { expect, admit: (registry, actor) => admitApprovedRelocation(root, scopeId, options, registry, actor) });
