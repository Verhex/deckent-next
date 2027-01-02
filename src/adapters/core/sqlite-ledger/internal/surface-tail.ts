import type { DatabaseSync } from 'node:sqlite';
import { watch, type FSWatcher } from 'node:fs';
import { dirname } from 'node:path';
import { identitySchema } from '#domain/index.js';
import { AttemptStoreError } from '#engine/index.js';
import type { SqliteLedgerOptions } from './options.js';
import { openSqliteLedgerReadOnly } from './connection.js';

export type LedgerSurfaceKind = 'approval' | 'run' | 'worker';
/** v33 subscription kinds: also delivery-queue events (append-only rows) and generic operation/effect state changes. */
export type LedgerSubscriptionKind = LedgerSurfaceKind | 'delivery' | 'operation';
/** One new publication row. `missed` is how many earlier revisions of this row were not returned. */
type LedgerSurfaceRow<K> = { readonly kind: K; readonly id: string; readonly missed: number };
interface LedgerSurfaceTail<K> { read(): readonly LedgerSurfaceRow<K>[];
  /** Another value once any connection committed: without one, `read` has nothing new. */ version(): number; close(): void }

type IdRow = { n: number; id: string };
type RunRow = { run_id: string; revision: number };
type StateRow = { id: string; state: string };

function tip(db: DatabaseSync, table: 'approval_outbox' | 'worker_event_logs' | 'target_queue_events' | 'audit_events', scopeId: string): number {
  const row = db.prepare(`SELECT coalesce(max(rowid),0) AS n FROM ${table} WHERE scope_id=?`).get(scopeId) as { n: number } | undefined;
  return Number(row?.n ?? 0);
}

type TrackedRow = { n: number; id: string; ref: string; state: string; done: number };
/** REVIEW-11 #3: rows the runtime updates in place. New rows come from the rowid tip; only rows not yet done are read again, by primary
 * key, and a done row is published once and dropped. A read costs the open rows (running attempts, pending deliveries) and the rows
 * any scope added since the last read, not the scope's history; only the opening baseline reads the scope's not-done rows once.
 * REVIEW-12 #3: the tip is the whole table's, read first and bounding the read, so a quiet scope never walks another scope's new rows
 * again; a row committed after the bound has a larger rowid (rowids only grow; these rows are never deleted) and is read next time. */
function tracked(db: DatabaseSync, scopeId: string, table: 'dispatches' | 'workspace_deliveries' | 'workspace_adoptions', key: 'attempt_id' | 'command_id', ref: string, state: string, done: string) {
  const columns = `SELECT rowid AS n, ${key} AS id, ${ref} AS ref, ${state} AS state, ${done} AS done FROM ${table}`, select = `${columns} WHERE scope_id=?`;
  // `+scope_id` keeps the planner on the rowid range (SEARCH USING INTEGER PRIMARY KEY), not a walk of the scope's primary-key index.
  const fresh = db.prepare(`${columns} WHERE +scope_id=? AND rowid>? AND rowid<=? ORDER BY rowid`), one = db.prepare(`${select} AND ${key}=?`);
  const top = db.prepare(`SELECT coalesce(max(rowid),0) AS n FROM ${table}`), tipOf = () => Number((top.get() as { n: number } | undefined)?.n ?? 0);
  const open = new Map<string, { ref: string; state: string }>();
  let last = tipOf();
  for (const row of db.prepare(`${select} AND NOT (${done})`).all(scopeId) as TrackedRow[]) open.set(String(row.id), { ref: String(row.ref), state: String(row.state) });
  return (emit: (ref: string) => void) => {
    const publish = (ref: string) => { if (ref && ref !== 'null') emit(ref); };
    const bound = tipOf();
    for (const row of fresh.all(scopeId, last, bound) as TrackedRow[]) {
      publish(String(row.ref));
      if (!row.done) open.set(String(row.id), { ref: String(row.ref), state: String(row.state) });
    }
    last = bound;
    for (const [id, seen] of [...open]) {
      const row = one.get(scopeId, id) as TrackedRow | undefined;
      if (!row || row.done) { open.delete(id); publish(row ? String(row.ref) : seen.ref); }
      else if (String(row.state) !== seen.state) { open.set(id, { ref: String(row.ref), state: String(row.state) }); publish(String(row.ref)); }
    }
  };
}

/** Read-only tail of the ledger publications the runtime already writes. Rows at open are the baseline, not events. */
export function openLedgerSurfaceTail<K extends LedgerSubscriptionKind>(path: string, options: SqliteLedgerOptions, scopeId: string, kinds: readonly K[]): LedgerSurfaceTail<K> {
  if (!identitySchema.safeParse(scopeId).success) throw new AttemptStoreError('ATTEMPT_STORE_OPTIONS');
  const db = openSqliteLedgerReadOnly(path, options), has = (kind: LedgerSubscriptionKind) => (kinds as readonly LedgerSubscriptionKind[]).includes(kind);
  const changes = db.prepare('PRAGMA data_version');
  let approvalRow = has('approval') ? tip(db, 'approval_outbox', scopeId) : 0;
  let workerRow = has('worker') ? tip(db, 'worker_event_logs', scopeId) : 0;
  let auditRow = has('run') ? tip(db, 'audit_events', scopeId) : 0;
  let deliveryRow = has('delivery') ? tip(db, 'target_queue_events', scopeId) : 0;
  const revisions = new Map<string, number>(), states = new Map<string, string>();
  // Preserve primary-key publication order even when the planner prefers a newest-first list index.
  const runRows = has('run') && db.prepare('SELECT run_id, revision FROM runs WHERE scope_id=? ORDER BY run_id');
  if (runRows) for (const row of runRows.all(scopeId) as RunRow[]) revisions.set(String(row.run_id), Number(row.revision));
  if (has('operation')) for (const row of db.prepare('SELECT command_id AS id, state FROM effect_intents WHERE scope_id=?').all(scopeId) as StateRow[]) states.set(String(row.id), String(row.state));
  // D8 F8: a worker's dispatch (its execution slot), launch grant and recorded end advance no run revision and write no event log until the
  // worker ends, so a list that read "waiting for an execution slot" stayed stale. Each change of that state is a worker change.
  const dispatches = has('worker') && tracked(db, scopeId, 'dispatches', 'attempt_id', 'attempt_id', "coalesce(json_extract(record,'$.launch'),'')",
    "json_extract(record,'$.terminal') IS NOT NULL");
  // D8-R B1 1.6: a patch delivery's claim and finish advance no run revision either, so another open terminal or Desktop kept
  // "awaiting delivery". Each change of a delivery is a change of its Run.
  const deliveries = has('run') && tracked(db, scopeId, 'workspace_deliveries', 'command_id', "json_extract(intent,'$.command.identity.runId')", 'delivered', 'delivered=1');
  const adoptions = has('run') && tracked(db, scopeId, 'workspace_adoptions', 'command_id', "json_extract(intent,'$.command.identity.runId')", 'settled', 'settled<>0');
  return {
    read() {
      const found: LedgerSurfaceRow<K>[] = [], push = (kind: LedgerSubscriptionKind, id: unknown, missed = 0) => found.push({ kind: kind as K, id: String(id), missed });
      if (has('approval')) for (const row of db.prepare('SELECT rowid AS n, approval_id AS id FROM approval_outbox WHERE scope_id=? AND rowid>? ORDER BY rowid').all(scopeId, approvalRow) as IdRow[]) {
        approvalRow = Number(row.n); push('approval', row.id);
      }
      if (has('worker')) for (const row of db.prepare('SELECT rowid AS n, attempt_id AS id FROM worker_event_logs WHERE scope_id=? AND rowid>? ORDER BY rowid').all(scopeId, workerRow) as IdRow[]) {
        workerRow = Number(row.n); push('worker', row.id);
      }
      if (dispatches) dispatches(id => push('worker', id));
      if (has('delivery')) for (const row of db.prepare('SELECT rowid AS n, command_id AS id FROM target_queue_events WHERE scope_id=? AND rowid>? ORDER BY rowid').all(scopeId, deliveryRow) as IdRow[]) {
        deliveryRow = Number(row.n); push('delivery', row.id);
      }
      if (has('operation')) for (const row of db.prepare('SELECT command_id AS id, state FROM effect_intents WHERE scope_id=?').all(scopeId) as StateRow[]) {
        const id = String(row.id), state = String(row.state);
        if (states.get(id) !== state) { states.set(id, state); push('operation', id); }
      }
      if (runRows) for (const row of runRows.all(scopeId) as RunRow[]) {
        const id = String(row.run_id), revision = Number(row.revision), seen = revisions.get(id);
        if (seen === undefined) { revisions.set(id, revision); push('run', id); continue; }
        if (revision > seen) { revisions.set(id, revision); push('run', id, revision - seen - 1); }
      }
      if (deliveries) deliveries(id => push('run', id));
      if (adoptions) adoptions(id => push('run', id));
      if (has('run')) for (const row of db.prepare(`SELECT rowid AS n, CASE WHEN kind='delivery-rolled-back' AND json_valid(record)
        THEN json_extract(record,'$.event.subject.runId') END AS id FROM audit_events WHERE +scope_id=? AND rowid>? ORDER BY rowid`).iterate(scopeId, auditRow)) {
        auditRow = Number(row.n);
        if (identitySchema.safeParse(row.id).success) push('run', row.id);
      }
      return found;
    },
    version: () => Number(changes.get()!.data_version),
    close() { db.close(); },
  };
}

const SNAPSHOT_SQL: Readonly<Record<LedgerSubscriptionKind, string>> = {
  approval: 'SELECT approval_id AS id FROM approvals WHERE scope_id=? AND current=1 ORDER BY rowid DESC LIMIT ?',
  run: 'SELECT run_id AS id FROM runs WHERE scope_id=? ORDER BY rowid DESC LIMIT ?',
  worker: 'SELECT attempt_id AS id FROM attempts WHERE scope_id=? ORDER BY rowid DESC LIMIT ?',
  delivery: 'SELECT command_id AS id FROM target_queue WHERE scope_id=? ORDER BY rowid DESC LIMIT ?',
  operation: 'SELECT command_id AS id FROM effect_intents WHERE scope_id=? ORDER BY rowid DESC LIMIT ?',
};
/** The most recent `limit` ids of each kind (newest first) for a subscription's bounded snapshot; `truncated` when any kind had more. */
export function readLedgerSurfaceSnapshot(path: string, options: SqliteLedgerOptions, scopeId: string, kinds: readonly LedgerSubscriptionKind[], limit: number) {
  if (!identitySchema.safeParse(scopeId).success || !Number.isSafeInteger(limit) || limit < 1) throw new AttemptStoreError('ATTEMPT_STORE_OPTIONS');
  const db = openSqliteLedgerReadOnly(path, options); let truncated = false;
  try {
    const items = Object.fromEntries((Object.keys(SNAPSHOT_SQL) as LedgerSubscriptionKind[]).map(kind => {
      const ids = kinds.includes(kind) ? (db.prepare(SNAPSHOT_SQL[kind]).all(scopeId, limit + 1) as { id: string }[]).map(row => String(row.id)) : [];
      if (ids.length > limit) truncated = true;
      return [kind, ids.slice(0, limit)];
    })) as unknown as Record<LedgerSubscriptionKind, readonly string[]>;
    return { items, truncated };
  } finally { db.close(); }
}

/** Resolves on a change of the ledger or its directory (WAL companions), after `pace` at the latest, or on abort. */
export function waitForLedger(ledger: string, pace: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    let settled = false;
    const watchers: FSWatcher[] = [];
    const timer = setTimeout(finish, pace);
    function finish() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      for (const watcher of watchers) watcher.close();
      resolve();
    }
    for (const path of [ledger, dirname(ledger)]) {
      try {
        const watcher = watch(path, finish);
        watcher.on('error', finish);
        watchers.push(watcher);
      } catch { /* a missing companion is the disconnected case; the pace still bounds the wait */ }
    }
    signal.addEventListener('abort', finish, { once: true });
  });
}
