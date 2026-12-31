import type { SupervisorProfileValidator } from '#engine/index.js';
import type { ModelAllocationIntegrityReader, ModelAllocationSlotReleaseStore, ModelInvocationStore, ModelInvocationPurgeStore,
  ModelInvocationCancellationStore } from '#engine/index.js';
import type { SqliteLedgerOptions } from '#adapters/core/sqlite-ledger/index.js';

/** Lazy native SQLite boundary; importing adapter aggregates never loads node:sqlite. */
export async function openSqliteModelInvocationStore(path: string, options: SqliteLedgerOptions,
  migrationMode: 'allow' | 'forbid' = 'allow', profiles?: SupervisorProfileValidator)
  : Promise<ModelInvocationStore & ModelInvocationPurgeStore & ModelInvocationCancellationStore & ModelAllocationSlotReleaseStore> {
  const implementation = await import('./internal/open.js');
  return implementation.openSqliteModelInvocationStore(path, options, migrationMode, profiles);
}
export type { ModelInvocationReader } from './internal/reader.js';
export async function openSqliteModelInvocationReader(path: string, options: { readonly busyTimeoutMs: number }) {
  const implementation = await import('./internal/reader.js');
  return implementation.openSqliteModelInvocationReader(path, options);
}
export async function openSqliteModelInvocationCancellationInventory(path: string, options: { readonly busyTimeoutMs: number }) {
  const implementation = await import('./internal/cancellation-inventory.js');
  return implementation.openSqliteModelInvocationCancellationInventory(path, options);
}
export async function openSqliteProviderSpendIntegrityReader(path: string, options: { readonly busyTimeoutMs: number }) {
  const implementation = await import('./internal/spend-integrity.js');
  return implementation.openSqliteProviderSpendIntegrityReader(path, options);
}
export async function openSqliteProviderSpendAccountReader(path: string, options: { readonly busyTimeoutMs: number }) {
  const implementation = await import('./internal/spend-account-reader.js');
  return implementation.openSqliteProviderSpendAccountReader(path, options);
}
/** Every spending reservation made for one job; read-only. */
export async function readSqliteRunSpendReservations(path: string, options: { readonly busyTimeoutMs: number }, scopeId: string, runId: string) {
  const implementation = await import('./internal/spend-account-reader.js');
  return implementation.readSqliteRunSpendReservations(path, options, scopeId, runId);
}
export async function openSqliteModelAllocationIntegrityReader(path: string,
  options: { readonly busyTimeoutMs: number }): Promise<ModelAllocationIntegrityReader> {
  const implementation = await import('./internal/allocation-integrity.js');
  return implementation.openSqliteModelAllocationIntegrityReader(path, options);
}

export async function openSqliteProviderSpendAuditStore(path: string, options: SqliteLedgerOptions,
  migrationMode: 'allow' | 'forbid' = 'allow', profiles?: SupervisorProfileValidator) {
  const implementation = await import('./internal/spend-audit-store.js');
  return implementation.openSqliteProviderSpendAuditStore(path, options, migrationMode, profiles);
}
export { openSqliteProviderSpendManagementStore } from './internal/spend-management.js';
export async function openSqliteProviderSpendRecoveryStore(path: string, options: SqliteLedgerOptions) {
  const implementation = await import('./internal/spend-recovery.js');
  return implementation.openSqliteProviderSpendRecoveryStore(path, options);
}
export { readSqliteSubscriptionUsageSummary } from './internal/subscription-usage.js';

export { resourceTaskWaits, invocationCapacityResource, readCapacityResourceOccupancy, readRunResourceCapacity, ensureLoginCapacityResource, loginCapacityFirstUse } from './internal/resource-capacity.js';
export { headlessCapacityBinding } from '#adapters/core/native-cli-registry/index.js';
export { readRunCapacityBindings } from '#adapters/core/sqlite-ledger/index.js';
