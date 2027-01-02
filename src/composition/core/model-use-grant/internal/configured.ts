import { isDeepStrictEqual } from 'node:util';
import { activationReceiptRead, attachmentFailure, grantModelUse, revokeModelUse, type ApprovedAttachment, type ModelUseWritePorts } from '#engine/index.js';
import { localProjectAttachmentPorts, openSqliteModelActivationStore, openSqliteModelCatalogReader, openSqliteModelCatalogStore } from '#adapters/index.js';
import type { ConfigLoadOptions } from '#platform/index.js';
import { modelUseReadPorts } from '#composition/core/model-use/index.js';
import { createConfiguredConfigApplication, projectSettingCommand, snapshotConfiguredConfig } from '#composition/core/config/index.js';
import { configuredAttachmentStore } from '#composition/core/scoped-request/index.js';
/** The carried register reads its command receipt first, so a completed register replays (owner answer 206); same capability as catalog-evidence. */
const receiptRead = (busyTimeoutMs: number) => ({ busyTimeoutMs, [activationReceiptRead]: true as const });
function ports(options: ConfigLoadOptions): ModelUseWritePorts {
  return { ...modelUseReadPorts(options),
    authorize: async config => { const local = localProjectAttachmentPorts(config, options, configuredAttachmentStore(config, options)); await local.authorize(); return local.actor; },
    async write(context, keyPath, value, base) { const root = context.config.projectRoot, snapshot = await snapshotConfiguredConfig(root, options);
      if (isDeepStrictEqual(snapshot.project[keyPath], value)) return;
      const scopeId = context.principal.scopeIds[0]!, commandId = await projectSettingCommand(context, scopeId, keyPath, base);
      const result = await createConfiguredConfigApplication(root, options).submit('set', { keyPath, value, commandId, layer: 'project',
        scopeId, principal: context.principal, expect: snapshot.digest });
      if (result.status !== 'applied') return attachmentFailure('PROJECT_ATTACHMENT_INCOMPLETE'); },
    catalogReader: async context => openSqliteModelCatalogReader(await context.path(), receiptRead(context.config.storage.sqlite.busyTimeoutMs)),
    catalogStore: async context => openSqliteModelCatalogStore(await context.path(), context.config.storage.sqlite, 'forbid'),
    activationStore: async context => openSqliteModelActivationStore(await context.path(), context.config.storage.sqlite, 'forbid'),
  };
}
export const grantConfiguredModelUse = (root: string, scopeId: string, options: ConfigLoadOptions = {}, expected?: string, approved?: ApprovedAttachment) =>
  grantModelUse(ports(options), root, scopeId, expected, approved);
export const revokeConfiguredModelUse = (root: string, projectId: string, options: ConfigLoadOptions = {}) => revokeModelUse(ports(options), root, projectId);
