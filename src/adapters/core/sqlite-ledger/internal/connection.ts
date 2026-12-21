import { registerRunListWriter } from './run-list.js';
import type { DatabaseSync, DatabaseSyncOptions } from 'node:sqlite';
import { createRequire } from 'node:module';
import { closeSync, existsSync, openSync, readSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { AttemptStoreError, type SupervisorProfileValidator } from '#engine/index.js';
import { ErrorRegistry } from '#platform/index.js';
import { CURRENT_LEDGER_VERSION, migrateLedger, requireLedgerVersion } from './schema.js';
import { ledgerTransaction, sqliteLedgerOptionsSchema, sqliteFailure, assertSqliteEngineSupported, type SqliteLedgerOptions } from './options.js';

// A service can start before installation creates the ledger. Attach while its first writer
// is still open, so a masked read never has to create a WAL or shared-memory index.
const pendingAnchors = new Map<string, () => void>();
export function deferLedgerAnchor(path: string, attach: () => void) {
  if (pendingAnchors.has(path)) throw new AttemptStoreError('ATTEMPT_STORE_READ_UNAVAILABLE');
  pendingAnchors.set(path, attach);
  return () => { if (pendingAnchors.get(path) === attach) pendingAnchors.delete(path); };
}

/** The ledger open every store unit moves to under SQL-M (contract: `new DatabaseSync(` only here): the DEPS-P0 floor check before any native
 * touch, the lazy `node:sqlite` load (reached only through a selected adapter's lazy import) and validated options. The caller owns close and path custody.
 * `write`: the existing product ledger for normal writes. `read`: never migrates or takes the write lock; the runtime service remains the writer.
 * `anchor` (R6): the runtime service's lifetime connection. While any connection is open no client's close is SQLite's last one, so concurrent
 * client opens never meet -wal/-shm being checkpointed, unlinked and recreated. Read-only; one read maps the WAL index; no transaction is
 * ever held across an await, so it blocks no writer and no checkpoint while leased. Only the final synchronous evidence check uses BEGIN. */
export function openLedgerStore(path: string, options: SqliteLedgerOptions, mode: 'write' | 'read' | 'anchor',
  migration: 'allow' | 'forbid' = 'allow', profiles?: SupervisorProfileValidator, companyId?: string): DatabaseSync {
  const parsed = sqliteLedgerOptionsSchema.safeParse(options);
  if ((migration !== 'allow' && migration !== 'forbid') || !parsed.success) throw new AttemptStoreError('ATTEMPT_STORE_OPTIONS');
  const timeout = parsed.data.busyTimeoutMs;
  let db: DatabaseSync;
  try { db = openLedgerDatabase(path, mode === 'write' ? { timeout, enableForeignKeyConstraints: true } : { readOnly: true, timeout }); }
  catch (error) { throw sqliteFailure(error); }
  if (mode === 'read') return db;
  try {
    if (mode === 'anchor') { db.prepare('PRAGMA user_version').get(); return db; }
    /* R6: a current ledger needs no migration, so its open takes no write lock (under load 99% of ATTEMPT_STORE_BUSY was this check).
     * Any other version (older, newer, unreadable) takes the lock and `migrateLedger` re-reads and judges it there, as before. */
    if (db.prepare('PRAGMA user_version').get()?.user_version !== CURRENT_LEDGER_VERSION) {
      db.exec('BEGIN IMMEDIATE'); migrateLedger(db, migration, profiles, companyId); db.exec('COMMIT');
    }
    const journal = { wal: 'PRAGMA journal_mode=WAL', delete: 'PRAGMA journal_mode=DELETE' };
    const durability = { full: 'PRAGMA synchronous=FULL', extra: 'PRAGMA synchronous=EXTRA' };
    const selected = db.prepare(journal[parsed.data.journalMode]).get()?.journal_mode;
    if (selected !== parsed.data.journalMode) throw new AttemptStoreError('ATTEMPT_STORE_OPTIONS');
    db.exec(durability[parsed.data.durability]);
    pendingAnchors.get(path)?.();
    return db;
  } catch (error) {
    if (mode === 'write') try { db.exec('ROLLBACK'); } catch { /* Transaction may not have started. */ }
    db.close(); throw sqliteFailure(error);
  }
}
/** The one raw `node:sqlite` construction: the DEPS-P0 floor check, then the lazy load. Opens that keep their own protocol (installer, inventory,
 * backup copies and checkpoints, member checks) use it directly; it maps no error and the caller owns close. */
export function openLedgerDatabase(path: ConstructorParameters<typeof DatabaseSync>[0], options: DatabaseSyncOptions = {}): DatabaseSync {
  assertSqliteEngineSupported(process.versions.sqlite);
  const { DatabaseSync: NativeDatabase } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  const db = new NativeDatabase(path, options);
  if (!options.readOnly) registerRunListWriter(db);
  return db;
}
/** Kept for the store units that SQL-M has not yet moved to `openLedgerStore`. */
export const openSqliteLedger = (path: string, options: SqliteLedgerOptions, migration: 'allow' | 'forbid' = 'allow', profiles?: SupervisorProfileValidator,
  companyId?: string) => openLedgerStore(path, options, 'write', migration, profiles, companyId);
export const openSqliteLedgerReadOnly = (path: string, options: SqliteLedgerOptions) => openLedgerStore(path, options, 'read');
export const openSqliteLedgerAnchor = (path: string, options: SqliteLedgerOptions) => openLedgerStore(path, options, 'anchor');

/** Derive required columns from the same migrations as a fresh installation. Only the in-memory reference is writable. */
export function requireRestoredLedgerSchema(db: DatabaseSync) {
  const fields = `SELECT json_array(t.type, t.name, c.name) AS field
    FROM pragma_table_list t JOIN pragma_table_info(t.name, 'main') c
    WHERE t.schema='main' AND t.type!='view' AND t.name NOT GLOB 'sqlite_*'`;
  ledgerTransaction(db, () => {
    requireLedgerVersion(db, CURRENT_LEDGER_VERSION);
    const reference = openLedgerDatabase(':memory:');
    try {
      ledgerTransaction(reference, () => migrateLedger(reference, 'allow'));
      const missing = new Set(reference.prepare(fields).all().map(row => row.field));
      for (const row of db.prepare(fields).iterate()) missing.delete(row.field);
      if (missing.size) throw ErrorRegistry.createError('RESTORED_LEDGER_INCOMPLETE');
    } finally { reference.close(); }
  }, { mode: 'read' });
}
/** The identity (`dev:ino`) of the file at the ledger path when read, so two reads can tell whether the path named the same file each time; null
 * when the path cannot be read. */
export const ledgerFileIdentity = (path: string) => lstat(path, { bigint: true }).then(({ dev, ino }) => `${dev}:${ino}`, () => null);
/** What a read that must leave no file behind opens: a WAL ledger (header byte 18 = 2) without both `-wal` and `-shm` as an `immutable` URI, so
 * SQLite reads the file as it stands and creates neither (a read-only open would create both); any other ledger by its own path. */
export function sidecarFreeLedgerPath(path: string): string {
  const header = Buffer.alloc(1); // an unreadable file is left to the open's own error
  try { const fd = openSync(path, 'r'); try { if (readSync(fd, header, 0, 1, 18) !== 1 || header[0] !== 2) return path; } finally { closeSync(fd); } } catch { return path; }
  return existsSync(`${path}-wal`) && existsSync(`${path}-shm`) ? path : `${pathToFileURL(path).href}?immutable=1`;
}
