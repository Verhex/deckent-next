import { dirname } from 'node:path';
import { lstatSync } from 'node:fs';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { approvalRecordSchema, type AttemptIdentity } from '#domain/index.js';
import { AttemptStoreError } from '#engine/index.js';
import { decodeRunBoundDispatch } from '#adapters/core/run-store/index.js';
import { SqliteEffectJournal } from '#adapters/core/sqlite-effect-store/index.js';
import { LEDGER_INSPECTION_LIMITS, CURRENT_LEDGER_VERSION, decodeStored, deferLedgerAnchor, ledgerTransaction, openLedgerDatabase, openSqliteLedgerAnchor, requireLedgerVersion, sidecarFreeLedgerPath, type SqliteLedgerOptions } from '#adapters/core/sqlite-ledger/index.js';
import { ledgerActivity } from './ledger-activity.js';
import { checkDetachedWal, unavailable } from './detached-wal.js';

function source(path: string, anchored = false) {
  const files = ['', '-wal', '-shm', '-journal'].map(suffix => {
    const file = lstatSync(path + suffix, { throwIfNoEntry: false, bigint: true });
    if (!file) return null;
    if (!file.isFile() || file.nlink !== 1n || file.uid !== BigInt(process.getuid?.() ?? -1) || (file.mode & 0o777n) !== 0o600n) unavailable();
    return file;
  });
  const [main, wal, index, journal] = files;
  if (!main?.size || !!wal !== !!index || journal || (index && index.size < 128n)) unavailable();
  // A live WAL can grow or reset. Only file replacement invalidates custody. An immutable file cannot change.
  const directory = lstatSync(dirname(path), { bigint: true });
  const identity = [directory, ...files].map(file => file && [file.dev, file.ino].join(':')).join('|');
  return { hot: !!wal, key: anchored || wal ? identity : [identity, main.size, main.mtimeNs, main.ctimeNs].join(':') };
}

type Anchor = { db: DatabaseSync; key: string; activity?: ReturnType<typeof ledgerActivity> };
type Service = { anchor?: Anchor; tail: Promise<void>; cancel?: () => void };
const services = new Map<string, Service>();
/** Lend the service's read-only R6 connection exclusively, only to the same files.
 * When the ledger is missing at startup, wait for a writer instead of creating it. */
export function openServiceLedgerAnchor(path: string, options: SqliteLedgerOptions, when: 'now' | 'lazy' = 'now') {
  if (services.has(path)) unavailable();
  const service: Service = { tail: Promise.resolve() };
  function attach() {
    const db = openSqliteLedgerAnchor(path, options);
    try { service.anchor = { db, key: source(path, true).key }; }
    catch (error) { db.close(); throw error; }
    service.cancel?.();
  }
  if (when === 'lazy') service.cancel = deferLedgerAnchor(path, attach);
  else attach();
  services.set(path, service);
  return {
    /** The ledger's change mark and whether it holds open work; `null` while that cannot be told (no ledger yet, other files, a lent read in progress). */
    activity(now: number) {
      const anchor = service.anchor;
      if (!anchor?.db.isOpen || anchor.db.isTransaction) return null;
      try { return source(path, true).key === anchor.key ? (anchor.activity ??= ledgerActivity(anchor.db))(now) : null; } catch { return null; }
    }, close() {
    if (services.get(path) !== service) return;
    services.delete(path);
    service.cancel?.();
    service.anchor?.db.close();
  } };
}

const queries = {
  company: 'SELECT CASE WHEN octet_length(company_id)<=? THEN company_id END AS company_id FROM scope_registry WHERE scope_id=?',
  effect: 'SELECT target_kind,target_id,sequence,state,idempotency_key_hash,record FROM effect_intents WHERE scope_id=? AND command_id=? AND octet_length(record)+octet_length(target_kind)+octet_length(target_id)+octet_length(state)+octet_length(idempotency_key_hash)<=?',
  approval: 'SELECT snapshot,revision FROM approvals WHERE scope_id=? AND approval_id=? AND octet_length(snapshot)<=?',
  run: 'SELECT revision,snapshot FROM runs WHERE scope_id=? AND run_id=? AND octet_length(snapshot)<=?',
  dispatch: 'SELECT record FROM dispatches WHERE scope_id=? AND attempt_id=? AND octet_length(record)<=?',
};
function readSet(db: DatabaseSync) {
  const checks: (() => void)[] = [];
  let remaining = LEDGER_INSPECTION_LIMITS.maxOperationEvidenceBytes;
  function select(kind: 'company', scope: string): Record<string, unknown> | undefined;
  function select(kind: Exclude<keyof typeof queries, 'company'>, scope: string, id: string): Record<string, SQLOutputValue>;
  function select(kind: keyof typeof queries, ...args: string[]) {
    const limit = remaining;
    const params = kind === 'company' ? [limit, ...args] : [...args, limit];
    const query = () => db.prepare(queries[kind]).get(...params), row = query();
    if (!row && kind !== 'company') unavailable();
    const encode = (value: unknown) => JSON.stringify(value ?? null), bytes = encode(row);
    remaining -= Buffer.byteLength(bytes);
    if (remaining < 0) unavailable();
    checks.push(() => { if (encode(query()) !== bytes) unavailable(); });
    return row;
  }
  return { verify() { for (const check of checks) check(); }, reader: {
    pinnedCompanies(scopes: readonly string[]) {
      const pins = new Map<string, string>();
      for (const scope of scopes) {
        const row = select('company', scope);
        if (row && typeof row.company_id !== 'string') unavailable();
        if (row) pins.set(scope, String(row.company_id));
      }
      return pins;
    },
    async loadEffect(scope: string, command: string) { return SqliteEffectJournal.decode(select('effect', scope, command), scope, command); },
    loadOperationApproval(scope: string, id: string) {
      const row = select('approval', scope, id);
      return decodeStored(approvalRecordSchema, row.snapshot, () => new AttemptStoreError('ATTEMPT_STORE_CORRUPT'), value => value.request.scopeId === scope && value.request.approvalId === id && value.revision === row.revision);
    },
    async loadBoundDispatch(identity: AttemptIdentity) {
      return decodeRunBoundDispatch(identity, select('run', identity.scopeId, identity.runId), () => select('dispatch', identity.scopeId, identity.attemptId)).dispatch;
    },
  } };
}
export type OperationInventory = ReturnType<typeof readSet>['reader'];

async function acquire(path: string, timeout: number, primary: boolean) {
  const service = primary ? services.get(path) : undefined;
  let release: (() => void) | undefined;
  if (service) {
    const previous = service.tail;
    service.tail = new Promise<void>(resolve => { release = resolve; });
    await previous;
  }
  let db: DatabaseSync | undefined, anchor = service?.anchor;
  try {
    if (service && services.get(path) !== service) unavailable();
    const { hot, key } = source(path, !!anchor);
    if (anchor && (anchor.key !== key || !anchor.db.isOpen)) unavailable();
    if (!anchor && hot) checkDetachedWal(path);
    db = anchor?.db ?? openLedgerDatabase(hot ? pathToFileURL(path).href + '?mode=ro&readonly_shm=1' : sidecarFreeLedgerPath(path), { readOnly: true, timeout });
    if (source(path, !!anchor).key !== key) unavailable();
    requireLedgerVersion(db, CURRENT_LEDGER_VERSION);
    // An external writer may get there first. Retain only a checked live WAL connection,
    // never the immutable view of a cold ledger or an attached installation's ledger.
    if (service && !anchor && hot) {
      if (source(path, true).key !== key) unavailable();
      service.cancel?.();
      anchor = service.anchor = { db, key };
    }
    const set = readSet(db), connection = db;
    return { reader: set.reader, verify() {
      if (source(path, !!anchor).key !== key) unavailable();
      ledgerTransaction(connection, () => {
        requireLedgerVersion(connection, CURRENT_LEDGER_VERSION);
        set.verify();
      }, { mode: 'read' });
    }, close };
  } catch (error) { close(); throw error; }
  function close() {
    try { if (db?.isOpen && db.isTransaction) db.exec('ROLLBACK'); }
    finally { try { if (!anchor && db?.isOpen) db.close(); } finally { release?.(); } }
  }
}

/** Autocommit reads, then one synchronous snapshot per ledger to recheck all selected bytes.
 * Never nest anchor leases when resolving an installation source. */
export async function withOperationInventory<T>(work: (open: (path: string, timeout: number) => Promise<OperationInventory>) => Promise<T>) {
  const opened = new Map<string, ReturnType<typeof acquire>>();
  try {
    const result = await work(async (path, timeout) => {
      let pending = opened.get(path);
      if (!pending) opened.set(path, pending = acquire(path, timeout, !opened.size));
      return (await pending).reader;
    });
    for (const lease of await Promise.all(opened.values())) lease.verify();
    return result;
  } finally {
    let failed = false;
    for (const lease of await Promise.allSettled(opened.values())) {
      if (lease.status === 'fulfilled') try { lease.value.close(); } catch { failed = true; }
    }
    if (failed) unavailable();
  }
}
