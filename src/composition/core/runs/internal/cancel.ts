import { workTextProtection } from '#composition/core/secrets/index.js';
import { protectRunText } from './result-view.js';
import { type ConfigLoadOptions } from '#platform/index.js';
import { openSqliteInventoryReader } from '#adapters/index.js';
import { verifiedPrincipal, RunApplication, runCommandSchema, projectRunView, RunPolicyAuthorization, type RunCommand, type RunCancellation } from '#engine/index.js';
import { openConfiguredLedger, loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
/** Durable cancellation intent only. Delivery to supervisors and proof of termination are separate;
 * a successful response must never be presented as stopped workers or reversed external effects.
 */
export async function requestConfiguredRunCancellation(projectRoot: string, input: RunCommand, options: ConfigLoadOptions = {}) {
  try {
    const command = runCommandSchema.parse(input);
    const context = await loadConfiguredScopeContext(projectRoot, command.scopeId, options, 'write');
    const { config, layout, document, principal, path } = context;
    const store = {
      async loadRun(scopeId: string, runId: string) {
        const reader = await openSqliteInventoryReader(await path(), { busyTimeoutMs: config.storage.sqlite.busyTimeoutMs });
        try { return await reader.loadRun(scopeId, runId); } finally { reader.close(); }
      },
      async cancelRun(request: RunCancellation) {
        const writer = await openConfiguredLedger({ config, path: () => path() }, { migration: 'forbid' });

        try { return await writer.cancelRun(request); } finally { writer.close(); }
      },
    };
    const app = new RunApplication(store, verifiedPrincipal(principal), new RunPolicyAuthorization({ async load() { return document; } }));
    const receipt = await app.execute(command);
    return Object.freeze({ schemaVersion: 1 as const, layout,
      cancellation: Object.freeze({ schemaVersion: 1 as const, commandId: receipt.commandId, run: protectRunText(projectRunView(receipt.snapshot), await workTextProtection(context, options)) }) });
  } catch (error) { throw queryFailure(error); }
}
