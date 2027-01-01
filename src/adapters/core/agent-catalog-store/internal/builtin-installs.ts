import type { DatabaseSync } from 'node:sqlite';
import { AgentCatalogStoreError, builtinPackageInstallSchema, type BuiltinPackageInstall } from '#engine/index.js';

/** SA1 (v83): every sealed built-in package receipt (of one scope), cross-checked against its columns. A reader never migrates: an older ledger has none. */
export function readBuiltinInstalls(db: DatabaseSync, open: (value: unknown) => unknown, scopeId?: string): readonly BuiltinPackageInstall[] {
  if (!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='builtin_package_installs'").get()) return [];
  return db.prepare(`SELECT scope_id,package_id,version,command_id,record FROM builtin_package_installs${scopeId === undefined ? '' : ' WHERE scope_id=?'} ORDER BY rowid`)
    .all(...(scopeId === undefined ? [] : [scopeId])).map(row => {
      const parsed = builtinPackageInstallSchema.safeParse(open(row.record));
      if (!parsed.success || parsed.data.scopeId !== row.scope_id || parsed.data.packageId !== row.package_id || parsed.data.version !== row.version
        || parsed.data.commandId !== row.command_id || parsed.data.bundle.scopeId !== row.scope_id) throw new AgentCatalogStoreError('AGENT_CATALOG_CORRUPT');
      return parsed.data;
    });
}
