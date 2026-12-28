import type { SqliteLedgerOptions } from '#adapters/core/sqlite-ledger/index.js';
export type { SqliteAttemptStore } from './internal/sqlite.js';
/** Load the native driver only when this storage adapter is selected by composition. */
export async function openSqliteAttemptStore(path: string, options: SqliteLedgerOptions, timing: { now: () => number; timeoutMs: number; exitEvidenceTimeoutMs?: number }, migration: 'allow' | 'forbid' = 'allow', profiles?: import('#engine/index.js').SupervisorProfileValidator) {
  const { SqliteAttemptStore } = await import('./internal/sqlite.js');
  return new SqliteAttemptStore(path, options, timing, migration, profiles);
}
export { InstallationLedgerError } from './internal/installation.js';
/** @deprecated Import SqliteExecutionPools from run-store; retained for one release. */
export { SqliteExecutionPools } from '#adapters/core/run-store/index.js';
export type { InstallationLedgerErrorCode, InstallationLedgerOwnership } from './internal/installation.js';
/** Load the native driver only for the explicit installer operation. */
export async function initializeInstallationLedger(path: string, options: SqliteLedgerOptions, ownership: unknown, pool: unknown) {
  const implementation = await import('./internal/installation.js');
  return implementation.initializeInstallationLedger(path, options, ownership, pool);
}
export async function verifyInstallationLedger(path: string, ownership: unknown, pool: unknown) {
  const implementation = await import('./internal/installation.js');
  return implementation.verifyInstallationLedger(path, ownership, pool);
}
export type { SqliteLedgerOptions } from '#adapters/core/sqlite-ledger/index.js';
export { openServiceLedgerAnchor, withOperationInventory, type OperationInventory } from './internal/operation-inventory.js';
export type { SqliteInventoryReader, SqliteInventoryOptions } from './internal/inventory-reader.js';
export async function openSqliteInventoryReader(path: string, options: import('./internal/inventory-reader.js').SqliteInventoryOptions) {
  const { SqliteInventoryReader } = await import('./internal/inventory-reader.js');
  return new SqliteInventoryReader(path, options);
}
type InventoryRead = <T>(use: (reader: import('./internal/inventory-reader.js').SqliteInventoryReader) => Promise<T>) => Promise<T>;
function inventoryReads(read: InventoryRead) {
  return Object.freeze({ loadBoundDispatch: (identity: import('#domain/index.js').AttemptIdentity) => read(reader => reader.loadBoundDispatch(identity)), loadRunMetrics: (snapshot: import('#domain/index.js').RunSnapshot) => read(reader => reader.loadRunMetrics(snapshot)), loadRunEvaluations: (snapshot: import('#domain/index.js').RunSnapshot) => read(reader => reader.loadRunEvaluations(snapshot)), receipt: (scopeId: string, commandId: string) => read(reader => reader.receipt(scopeId, commandId)), loadRunPoolEvidence: (scopeId: string, runId: string) => read(reader => reader.loadRunPoolEvidence(scopeId, runId)), loadRun: (scopeId: string, runId: string) => read(reader => reader.loadRun(scopeId, runId)),
    loadWorkerEventLog: (scopeId: string, attemptId: string) => read(reader => reader.loadWorkerEventLog(scopeId, attemptId)) });
}
/** Read-only Run and sealed worker log reads that each open and close their own connection (observation paths, WORKER-CURRENCY-2). */
export function inventoryReadsPerCall(path: () => Promise<string>, options: import('./internal/inventory-reader.js').SqliteInventoryOptions) {
  return inventoryReads(async use => {
    const reader = await openSqliteInventoryReader(await path(), options);
    try { return await use(reader); } finally { reader.close(); }
  });
}
/** The same reads over one connection for the length of `use` (a list of Runs). */
export async function withInventoryReads<T>(path: string, options: import('./internal/inventory-reader.js').SqliteInventoryOptions, use: (reads: ReturnType<typeof inventoryReadsPerCall>) => Promise<T>): Promise<T> {
  const reader = await openSqliteInventoryReader(path, options);
  try { return await use(inventoryReads(work => work(reader))); } finally { reader.close(); }
}
/** Service-start upgrade of an existing older ledger with a versioned backup; loads the native driver lazily. */
export async function upgradeExistingProductLedger(path: string, options: SqliteLedgerOptions, backupDirectory: string, now: Date,
  profiles?: import('#engine/index.js').SupervisorProfileValidator, companyId?: string, installationIdentity?: unknown) {
  const { upgradeExistingLedger } = await import('#adapters/core/sqlite-ledger/index.js');
  return upgradeExistingLedger(path, options, backupDirectory, now, profiles, companyId, installationIdentity);
}
export type { LedgerUpgrade } from '#adapters/core/sqlite-ledger/index.js';
/** @deprecated Import Run journal readers from run-store; retained for one release. */
export { SqliteRunJournal, readRunReceipt, readRunSnapshot } from '#adapters/core/run-store/index.js';
