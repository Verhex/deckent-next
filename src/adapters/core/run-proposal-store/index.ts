import type { SqliteLedgerOptions } from '#adapters/core/sqlite-ledger/index.js';
export { hasRunEvidence } from './internal/previous.js';
export { SqliteRunProposals, readRunProposal } from './internal/store.js';
/** Native loading and ledger selection stay lazy; the caller already authenticated the scope. */
export async function openSqliteRunProposalStore(path: string, options: SqliteLedgerOptions, migration: 'allow' | 'forbid' = 'forbid') {
  const { openLedgerStore } = await import('#adapters/core/sqlite-ledger/index.js');
  const { SqliteRunProposals } = await import('./internal/store.js');
  const db = openLedgerStore(path, options, 'write', migration), store = new SqliteRunProposals(db, path);
  return Object.assign(store, { close: () => db.close() });
}
/** Observation opens a read-only connection; it cannot migrate or write a proposal. */
export async function openSqliteRunProposalReader(path: string, options: SqliteLedgerOptions) {
  const { openLedgerStore } = await import('#adapters/core/sqlite-ledger/index.js');
  const { readRunProposal, SqliteRunProposals } = await import('./internal/store.js');
  const db = openLedgerStore(path, options, 'read');
  const store = new SqliteRunProposals(db, path);
  return { listIntents: (scopeId: string) => store.listIntents(scopeId), loadProposal: async (scopeId: string, commandId: string) => readRunProposal(db, scopeId, commandId), close: () => db.close() };
}
