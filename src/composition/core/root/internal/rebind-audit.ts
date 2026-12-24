import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { emit, inspectProductFile, resolveLocale, t, type ConfigLoadOptions, type ResolvedConfig } from '#platform/index.js';
import { openLocalIntegrityAuthority, openSqliteAuditStore } from '#adapters/index.js';
import { AuditApplication, type RebindAudit } from '#engine/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';

/** Called inside installation custody. No scope admission, healing, key creation or recursive write context. */
export function configuredRebindAudit(config: ResolvedConfig, actor: { issuer: string; subject: string }, options: ConfigLoadOptions,
  incomplete?: () => void): RebindAudit {
  let warned = false;
  return async project => {
    let missing: boolean;
    try {
      const layout = config.productLayout, key = await openLocalIntegrityAuthority(layout, config.approvals.keyFile);
      const { revision } = await contextPolicySource({ layout, config }).load();
      const path = await inspectProductFile(layout, 'ledger', ['-wal', '-shm', '-journal']);
      const store = await openSqliteAuditStore(path, config.storage.sqlite, 'forbid');
      try {
        const audit = new AuditApplication(store, key), limit = config.audit.maxScopes;
        const scopes = store.companyScopes(config.company.id, limit + 1), atMs = Date.now();
        missing = !scopes.length || scopes.length > limit;
        for (const scopeId of scopes.slice(0, limit)) {
          try {
            audit.record({ schemaVersion: 1, eventId: randomUUID(), scopeId, policyRevision: revision, atMs,
              principal: { issuer: actor.issuer, subject: actor.subject }, subject: project(scopeId, key, atMs) });
          } catch { missing = true; }
        }
      } finally { store.close(); }
    } catch { missing = true; }
    if (missing && !warned) {
      warned = true;
      try {
        if (incomplete) return incomplete();
        reportIncompleteRebind(config, options);
      } catch { /* A diagnostic sink cannot veto publication. */ }
    }
  };
}

const notice = new AsyncLocalStorage<{ told: boolean }>();
/** One command tells the person once that its evidence is incomplete, however many ledgers and steps missed a row. */
export const withOneRebindNotice = <T>(work: () => Promise<T>) => notice.run({ told: false }, work);
export function reportIncompleteRebind(config: ResolvedConfig, options: ConfigLoadOptions) {
  const command = notice.getStore();
  if (command?.told) return;
  if (command) command.told = true;
  try {
    const warning = { code: 'REBIND_AUDIT_INCOMPLETE', path: 'audit',
      message: t('cli.identity.auditIncomplete', {}, resolveLocale(undefined, options.env, config.language)) };
    if (options.onWarning) options.onWarning(warning);
    else emit(warning, { level: 'warning', render: value => value.message });
  } catch { /* Preserve the original outcome. */ }
}
