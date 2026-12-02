import { openReadOnlySqlite } from '#adapters/core/sqlite-read-view/index.js';
import { lstatSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { AttemptStoreError } from '#engine/index.js';
import { openLedgerDatabase, openSqliteLedger, sidecarFreeLedgerPath } from './connection.js';
import { CURRENT_LEDGER_VERSION } from './schema.js';
import { sqliteFailure, assertSqliteEngineSupported, type SqliteLedgerOptions } from './options.js';

const COMPANY = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface ScopeRegistration {
  readonly registered: readonly string[]; readonly pinnedElsewhere: readonly string[];
  /** Effective pin of every requested scope after the insert-only write (a concurrent writer may have pinned it elsewhere). */
  readonly pins: ReadonlyMap<string, string>;
}

/**
 * Read-only lookup of durable scope → company pins. It never creates, migrates or writes: a missing ledger (or one not yet
 * initialized, `user_version` 0) has no pins; an older or newer schema is `ATTEMPT_STORE_VERSION`, never folded into "unknown". `sidecarFree`
 * (a repair-free pre-check): no SQLite sidecar file is created either.
 */
export function readScopeCompanies(path: string, busyTimeoutMs: number, scopeIds: readonly string[], sidecarFree = false): ReadonlyMap<string, string> {
  try { if (!lstatSync(path).isFile()) return new Map(); } catch { return new Map(); }
  assertSqliteEngineSupported(process.versions.sqlite);
  let db: DatabaseSync;
  try { db = sidecarFree ? openLedgerDatabase(sidecarFreeLedgerPath(path), { readOnly: true, timeout: busyTimeoutMs }) : openReadOnlySqlite(path, busyTimeoutMs); } catch (error) { throw sqliteFailure(error); }
  try {
    const version = db.prepare('PRAGMA user_version').get()?.user_version;
    if (version === 0) return new Map();
    if (version !== CURRENT_LEDGER_VERSION) throw new AttemptStoreError('ATTEMPT_STORE_VERSION');
    const select = db.prepare('SELECT company_id FROM scope_registry WHERE scope_id=?'); const pins = new Map<string, string>();
    for (const scopeId of new Set(scopeIds)) {
      const company = select.get(scopeId)?.company_id;
      if (typeof company === 'string') pins.set(scopeId, company);
    }
    return pins;
  } catch (error) { throw sqliteFailure(error); }
  finally { db.close(); }
}

/** Insert-only registration of scopes to a company in one transaction: the first-start set (`start`, under endpoint custody) or a
 * declared scope at its first admission (`admission`). A scope already pinned to another company is reported, never re-homed. */
export function registerLedgerScopes(path: string, options: SqliteLedgerOptions, companyId: string, scopeIds: readonly string[],
  origin: 'start' | 'admission' = 'start'): ScopeRegistration {
  if (!COMPANY.test(companyId)) throw new AttemptStoreError('ATTEMPT_STORE_OPTIONS');
  const db = openSqliteLedger(path, options, 'forbid');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT OR IGNORE INTO companies(company_id) VALUES(?)').run(companyId);
      const insert = db.prepare('INSERT OR IGNORE INTO scope_registry(scope_id,company_id,origin) VALUES(?,?,?)');
      const pinned = db.prepare('SELECT company_id FROM scope_registry WHERE scope_id=?');
      const registered: string[] = [], pinnedElsewhere: string[] = [], pins = new Map<string, string>();
      for (const scopeId of [...new Set(scopeIds)].sort()) {
        if (Number(insert.run(scopeId, companyId, origin).changes) === 1) registered.push(scopeId);
        const company = String(pinned.get(scopeId)?.company_id);
        pins.set(scopeId, company);
        if (company !== companyId) pinnedElsewhere.push(scopeId);
      }
      db.exec('COMMIT');
      return Object.freeze({ registered: Object.freeze(registered), pinnedElsewhere: Object.freeze(pinnedElsewhere), pins });
    } catch (error) { try { db.exec('ROLLBACK'); } catch { /* Not started or already closed. */ } throw sqliteFailure(error); }
  } finally { db.close(); }
}
