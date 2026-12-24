import type { ResolvedConfig } from '#platform/index.js';
import { readScopeCompanies, registerLedgerScopes } from '#adapters/index.js';
import { installationOwnScopes, ScopeRegistrationError } from '#engine/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { existingLedger } from '#composition/core/root/index.js';
/** Under endpoint custody after upgrade, register configured company/service/loop and trusted policy scopes.
 * Missing policy uses configured scopes; missing ledger stays absent. H34 S3 Q1 (owner 2026-09-27):
 * foreign pins refuse start before any write (ledger byte-identical), preventing unusable loops/shutdown.
 * Recheck registration pins for admissions racing outside endpoint custody; never name the foreign company
 * (Astra 2122/2123). The registry retains its transaction-level race backstop. */
export async function registerConfiguredScopesAtStart(config: ResolvedConfig) {
  const path = await existingLedger(config);
  if (!path) return null;
  const policy: unknown = await contextPolicySource({ layout: config.productLayout, config }).load()
    .catch(() => null);
  const scopes = installationOwnScopes(policy, [...(config.service.identity ? [config.service.identity.scopeId] : []),
    ...(config.cancellationRuntime?.scopeIds ?? []), ...(config.reconciliationRuntime?.scopeIds ?? [])]);
  const refuseIfForeign = (pins: ReadonlyMap<string, string>) => {
    const foreign = scopes.filter(scope => { const pin = pins.get(scope); return pin !== undefined && pin !== config.company.id; });
    if (foreign.length) throw new ScopeRegistrationError('RUNTIME_SERVICE_SCOPE_FOREIGN', foreign);
  };
  refuseIfForeign(readScopeCompanies(path, config.storage.sqlite.busyTimeoutMs, scopes));
  const registration = registerLedgerScopes(path, config.storage.sqlite, config.company.id, scopes);
  refuseIfForeign(registration.pins);
  // Keep policy-declared scopes separate from configured loop-only pins; registration grants no recovery authority.
  return Object.freeze({ ...registration, policyScopeIds: installationOwnScopes(policy, []) });
}
