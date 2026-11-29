import { isDeepStrictEqual } from 'node:util';
import { activationReceiptRead, attachmentFailure, grantModelUse, revokeModelUse, type ModelUseWritePorts } from '#engine/index.js';
import { localProjectAttachmentPorts, openSqliteModelActivationStore, openSqliteModelCatalogReader, openSqliteModelCatalogStore } from '#adapters/index.js';
import type { ConfigLoadOptions } from '#platform/index.js';
import { modelUseReadPorts } from '#composition/core/model-use/index.js';
import { createConfiguredConfigApplication, snapshotConfiguredConfig } from '#composition/core/config/index.js';
import { configuredAttachmentStore } from '#composition/core/scoped-request/index.js';
/** The carried register reads its command receipt first, so a completed register replays (owner answer 206); same capability as catalog-evidence. */
const receiptRead = (busyTimeoutMs: number) => ({ busyTimeoutMs, [activationReceiptRead]: true as const });
function ports(options: ConfigLoadOptions): ModelUseWritePorts {
  return { ...modelUseReadPorts(options),
    authorize: async config => { const local = localProjectAttachmentPorts(config, options, configuredAttachmentStore(config, options)); await local.authorize(); return local.actor; },
    async write(context, keyPath, value, commandId) { const root = context.config.projectRoot, snapshot = await snapshotConfiguredConfig(root, options);
      if (isDeepStrictEqual(keyPath.split('.').reduce<unknown>((at, part) => at !== null && typeof at === 'object' ? (at as Record<string, unknown>)[part] : undefined, snapshot.document), value)) return;
      const result = await createConfiguredConfigApplication(root, options).submit('set', { keyPath, value, commandId, layer: 'project',
        scopeId: context.principal.scopeIds[0]!, principal: context.principal, expect: snapshot.digest });
      if (result.status !== 'applied') return attachmentFailure('PROJECT_ATTACHMENT_INCOMPLETE'); },
    catalogReader: async context => openSqliteModelCatalogReader(await context.path(), receiptRead(context.config.storage.sqlite.busyTimeoutMs)),
    catalogStore: async context => openSqliteModelCatalogStore(await context.path(), context.config.storage.sqlite, 'forbid'),
    activationStore: async context => openSqliteModelActivationStore(await context.path(), context.config.storage.sqlite, 'forbid'),
  };
}
export const grantConfiguredModelUse = (root: string, scopeId: string, options: ConfigLoadOptions = {}, expected?: string, attachCommandId?: string) =>
  grantModelUse(ports(options), root, scopeId, expected, attachCommandId);
export const revokeConfiguredModelUse = (root: string, projectId: string, options: ConfigLoadOptions = {}) => revokeModelUse(ports(options), root, projectId);
