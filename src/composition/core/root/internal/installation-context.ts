import { configuredRebindAudit } from './rebind-audit.js';
import { optionalField, productResourcePath } from '#platform/index.js';

import { loadComposedConfig } from './root.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { inspectInstallationSourceFiles, localInstallationProjectContextPorts, FileProjectAttachmentStore, identityInForce } from '#adapters/index.js';
import { resolveInstallationProjectContext, type RegisteredInstallationBinding, type SourceRepairKind } from '#engine/index.js';
import type { ConfigLoadOptions, ResolvedConfig } from '#platform/index.js';
import { resolveConfiguredScopeMembership } from './membership.js';
export async function inspectConfiguredInstallationSource(root: string, scopeId: string, actor: { readonly issuer: string; readonly subject: string },
  options: ConfigLoadOptions, locked?: RegisteredInstallationBinding) {
  const config = await loadComposedConfig(root, { ...options, heal: false, force: true });
  const observed = await inspectInstallationSourceFiles(config, scopeId, actor, async () => { const document = (await contextPolicySource({ layout: config.productLayout, config }).load());
    await resolveConfiguredScopeMembership(config, document, actor, [scopeId], 'read'); }, locked);
  await identityInForce(configuredAttachmentStore(config, options), observed.identity);
  return observed;
}
export const configuredAttachmentStore = (config: ResolvedConfig, options: ConfigLoadOptions) => new FileProjectAttachmentStore(config.productLayout, options, config.installation.profileMaxBytes, config.installation.writeLockTimeoutMs);
export async function configuredInstallationProjectContext(config: ResolvedConfig, options: ConfigLoadOptions, scopeId?: string, actor?: { readonly issuer: string; readonly subject: string },
  inspectSource: typeof inspectConfiguredInstallationSource = inspectConfiguredInstallationSource, admitWrite?: (checkpoint?: 'target-publication') => Promise<void>,
  onSourceRepair?: (kind: SourceRepairKind) => void, membership = resolveConfiguredScopeMembership) {
  let owner: Pick<ResolvedConfig, 'productLayout' | 'installation'> = config;
  const write: Parameters<typeof localInstallationProjectContextPorts>[3] = admitWrite && actor ? {
    actor, audit: (source, target) => {
      const installation = configuredRebindAudit(source, actor, options);
      // The verified target may have its own ledger. Its member reads the target copy there.
      if (!target || source.company.id !== config.company.id
        || productResourcePath(source.productLayout, 'ledger') === productResourcePath(config.productLayout, 'ledger')) return installation;
      const local = configuredRebindAudit(config, actor, options);
      return async project => { await installation(project); await local(project); };
    }, ...optionalField('scopeId', scopeId), admitTarget: async repair => {
      try { await admitWrite('target-publication'); }
      catch (error) {
        if (repair) onSourceRepair?.(repair);
        throw error;
      }
    },
    loadSource: root => loadComposedConfig(root, { ...options, heal: false, force: true }),
    // A target repair returns before the ordinary source read below: keep the source layout it verified under the lock.
    inspectSource: async (root, scope, person, locked) => {
      const observed = await inspectSource(root, scope, person, options, locked);
      owner = observed.config;
      return observed;
    },
    admitSource: async (source, sourceScope) => {
      await admitWrite();
      if (source.projectRoot === config.projectRoot && sourceScope === scopeId) return;
      const document = await contextPolicySource({ layout: source.productLayout, config: source }).load();
      await membership(source, document, actor, [sourceScope], 'write');
    },
  } : undefined;
  const ports = localInstallationProjectContextPorts(config, options, async source => {
    const observed = await inspectSource(source.projectRoot, source.scopeId, actor ?? source.owner, options);
    owner = observed.config;
    return observed;
  }, write);
  const context = await resolveInstallationProjectContext(ports, { registrationId: config.installation.sharedRegistrationId ?? null, companyId: config.company.id,
    ...optionalField('scopeId', scopeId), ...optionalField('actor', actor) });
  return { ...context, installationLayout: owner.productLayout, identitySettings: owner.installation };
}
