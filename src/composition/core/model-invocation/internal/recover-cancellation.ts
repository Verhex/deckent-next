import { openSqliteModelInvocationCancellationInventory, openSqliteModelInvocationStore, openSqliteProviderSpendRecoveryStore } from '#adapters/index.js';
import { verifiedPrincipal, ModelInvocationCancellationRecoveryApplication, ModelInvocationPolicyAuthorization, endedRuntimeServiceModelOwner,
  ModelInvocationStoreError, modelInvocationCancellationRecoveryCommandSchema,
  type ModelInvocationControllers } from '#engine/index.js';
import { SystemTrustedClock, type ConfigLoadOptions } from '#platform/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { loadInvocationContext } from './context.js';

/** Trusted host recovery: configured scopes and current policy, without provider or secret resolution. The runtime loop is its only caller: it creates no identity. */
export async function recoverConfiguredModelCancellations(projectRoot: string, input: unknown,
  controllers: ModelInvocationControllers, expectedLayoutIdentity: string, options: ConfigLoadOptions = {}) {
  try {
    const command = modelInvocationCancellationRecoveryCommandSchema.parse(input);
    const context = await loadInvocationContext(projectRoot, command.scopeId, options, 'write', 'require');
    const config = context.config;
    if (!config.cancellationRuntime?.scopeIds.includes(command.scopeId) || !config.cancellation
      || JSON.stringify(config.productLayout) !== expectedLayoutIdentity) {
      throw new ModelInvocationStoreError('MODEL_INVOCATION_UNAVAILABLE');
    }
    return await new ModelInvocationCancellationRecoveryApplication(verifiedPrincipal(context.principal),
      new ModelInvocationPolicyAuthorization(context.policy),
      async () => openSqliteModelInvocationCancellationInventory(await context.path(), { busyTimeoutMs: config.storage.sqlite.busyTimeoutMs }),
      controllers, { maxPageSize: config.cancellation.recoveryPageSize }).recover(command);
  } catch (error) { throw queryFailure(error); }
}

/** Start reconciliation; the caller must hold the endpoint custody named `custodyId` (INFLIGHT-FIX, FIX-2143-SLOTS). Holding it proves
 * only that no service instance is alive on that endpoint (Astra 2145 R1: another endpoint may share this ledger), so an open call
 * settles `unknown` only when its send owner names this same custody; slots an earlier build kept for settled `unknown` calls are
 * released. Any other open call, and any allocation whose records do not verify, is never rewritten. */
export async function releaseSettledModelSlots(ledgerPath: string, sqlite: Parameters<typeof openSqliteModelInvocationStore>[1], custodyId: string) {
  const endedOwner = endedRuntimeServiceModelOwner(custodyId);
  const store = await openSqliteModelInvocationStore(ledgerPath, sqlite, 'forbid');
  let slots;
  try { slots = await store.releaseSettledSlots({ atMs: new SystemTrustedClock().sample().wallMs, endedOwner }); }
  finally { store.close(); }
  const recovery = await openSqliteProviderSpendRecoveryStore(ledgerPath, sqlite);
  try { return { ...slots, spend: await recovery.recoverCertifiedHolds(new SystemTrustedClock().sample().wallMs) }; }
  finally { recovery.close(); }
}
