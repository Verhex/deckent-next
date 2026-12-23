import { inspectProductFile, ManagedFileError, type ResolvedConfig } from '#platform/index.js';
import { readScopeCompanies, registerLedgerScopes } from '#adapters/index.js';
import { resolvePolicyScopeMembership, type ScopeAccess, type ScopeRegistry } from '#engine/index.js';
export async function existingLedger(config: ResolvedConfig): Promise<string | null> {
  try { return await inspectProductFile(config.productLayout, 'ledger', ['-wal', '-shm', '-journal']); }
  catch (error) { if (error instanceof ManagedFileError && error.code === 'MANAGED_FILE_MISSING') return null; throw error; }
}
/** Read-only lookup; only first write admission inserts pins. Missing ledgers stay absent. */
function configuredScopeRegistry(config: ResolvedConfig, sidecarFree = false): ScopeRegistry {
  return {
    async pinnedCompanies(scopeIds) {
      const path = await existingLedger(config);
      return path ? readScopeCompanies(path, config.storage.sqlite.busyTimeoutMs, scopeIds, sidecarFree) : new Map();
    },
    async pinDeclared(scopeIds, companyId) {
      const path = await existingLedger(config);
      return path ? registerLedgerScopes(path, config.storage.sqlite, companyId, scopeIds, 'admission').pins : null;
    },
  };
}
/** H34 S1: all entry points share trusted grants plus durable company pins at first write admission. */
export async function resolveConfiguredScopeMembership(config: ResolvedConfig, document: unknown,
  identity: { readonly issuer: string; readonly subject: string }, scopeIds: readonly string[], access: ScopeAccess, sidecarFree = false): Promise<readonly string[]> {
  return resolvePolicyScopeMembership(document, identity, scopeIds, config.company.id, configuredScopeRegistry(config, sidecarFree), access);
}
