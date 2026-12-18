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
interface LedgerSurfaceTail<K> { read(): readonly LedgerSurfaceRow<K>[]; close(): void }

type IdRow = { n: number; id: string };
type RunRow = { run_id: string; revision: number };
type StateRow = { id: string; state: string };

function tip(db: DatabaseSync, table: 'approval_outbox' | 'worker_event_logs' | 'target_queue_events', scopeId: string): number {
  const row = db.prepare(`SELECT coalesce(max(rowid),0) AS n FROM ${table} WHERE scope_id=?`).get(scopeId) as { n: number } | undefined;
  return Number(row?.n ?? 0);
}

/** Read-only tail of the ledger publications the runtime already writes. Rows at open are the baseline, not events. */
export function openLedgerSurfaceTail<K extends LedgerSubscriptionKind>(path: string, options: SqliteLedgerOptions, scopeId: string, kinds: readonly K[]): LedgerSurfaceTail<K> {
  if (!identitySchema.safeParse(scopeId).success) throw new AttemptStoreError('ATTEMPT_STORE_OPTIONS');
  const db = openSqliteLedgerReadOnly(path, options), has = (kind: LedgerSubscriptionKind) => (kinds as readonly LedgerSubscriptionKind[]).includes(kind);
  let approvalRow = has('approval') ? tip(db, 'approval_outbox', scopeId) : 0;
  let workerRow = has('worker') ? tip(db, 'worker_event_logs', scopeId) : 0;
  let deliveryRow = has('delivery') ? tip(db, 'target_queue_events', scopeId) : 0;
  const revisions = new Map<string, number>(), states = new Map<string, string>();
  // Preserve primary-key publication order even when the planner prefers a newest-first list index.
  const runRows = has('run') && db.prepare('SELECT run_id, revision FROM runs WHERE scope_id=? ORDER BY run_id');
  if (runRows) for (const row of runRows.all(scopeId) as RunRow[]) revisions.set(String(row.run_id), Number(row.revision));
  if (has('operation')) for (const row of db.prepare('SELECT command_id AS id, state FROM effect_intents WHERE scope_id=?').all(scopeId) as StateRow[]) states.set(String(row.id), String(row.state));
  // D8 F8: a worker's dispatch (its execution slot), launch grant and recorded end advance no run revision and write no event log until the
  // worker ends, so a list that read "waiting for an execution slot" stayed stale. Each change of that state is a worker change.
  const dispatchRows = has('worker') && db.prepare("SELECT attempt_id AS id, coalesce(json_extract(record,'$.launch'),'') || ':' || (json_extract(record,'$.terminal') IS NULL) AS state FROM dispatches WHERE scope_id=?");
  const dispatched = new Map<string, string>();
  if (dispatchRows) for (const row of dispatchRows.all(scopeId) as StateRow[]) dispatched.set(String(row.id), String(row.state));
  return {
    read() {
      const found: LedgerSurfaceRow<K>[] = [], push = (kind: LedgerSubscriptionKind, id: unknown, missed = 0) => found.push({ kind: kind as K, id: String(id), missed });
      if (has('approval')) for (const row of db.prepare('SELECT rowid AS n, approval_id AS id FROM approval_outbox WHERE scope_id=? AND rowid>? ORDER BY rowid').all(scopeId, approvalRow) as IdRow[]) {
        approvalRow = Number(row.n); push('approval', row.id);
      }
      if (has('worker')) for (const row of db.prepare('SELECT rowid AS n, attempt_id AS id FROM worker_event_logs WHERE scope_id=? AND rowid>? ORDER BY rowid').all(scopeId, workerRow) as IdRow[]) {
        workerRow = Number(row.n); push('worker', row.id);
      }
      if (dispatchRows) for (const row of dispatchRows.all(scopeId) as StateRow[]) {
        const id = String(row.id), state = String(row.state);
        if (dispatched.get(id) !== state) { dispatched.set(id, state); push('worker', id); }
      }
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
      return found;
    },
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
