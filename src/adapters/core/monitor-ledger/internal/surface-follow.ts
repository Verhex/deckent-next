import { CURRENT_LEDGER_VERSION, openSqliteLedgerReadOnly, openLedgerSurfaceTail, waitForLedger, type LedgerSurfaceKind } from '#adapters/core/sqlite-ledger/index.js';
import type { ResolvedConfig } from '#platform/index.js';
import { runWorkspaceCustodySchema, workingTreeSource, type SurfaceFollowEvent } from '#engine/index.js';
import type { DatabaseSync } from 'node:sqlite';

type RuntimeSurfaceEvent = SurfaceFollowEvent;
interface AuthorizedSurfaceRead {
  readonly config: ResolvedConfig;
  readonly ledger: string;
  readonly scopeId: string;
  readonly kinds: readonly LedgerSurfaceKind[];
}

/**
 * Follow the runtime ledger publications (approval outbox, run revisions, worker event logs).
 * The service stays the writer. This reader does not delete outbox rows and does not open an effect.
 * `onReady` runs after the baseline is taken and before the first wait.
 */
export async function* followLedgerSurface(initial: AuthorizedSurfaceRead, authorize: () => Promise<AuthorizedSurfaceRead | null>,
  signal: AbortSignal, onReady?: () => void): AsyncGenerator<RuntimeSurfaceEvent> {
  const { config, ledger, scopeId, kinds } = initial;
  if (signal.aborted) return;
  const denied = (['approval', 'run', 'worker'] as const).filter(kind => !kinds.includes(kind));
  if (denied.length) yield { access: 'denied', scopeId, kinds: denied, stopped: kinds.length === 0 };
  if (kinds.length === 0 || signal.aborted) return;
  const fresh = async () => {
    const current = await authorize();
    return current !== null && current.scopeId === scopeId && current.ledger === ledger && current.config.company.id === config.company.id
      && kinds.every(kind => current.kinds.includes(kind));
  };
  // A consumer can pause at a denial or publication: recheck before opening and before every subsequent read/yield.
  if (!(await fresh())) { yield { access: 'denied', scopeId, kinds, stopped: true }; return; }
  if (signal.aborted) return;
  const tail = openLedgerSurfaceTail(ledger, config.storage.sqlite, scopeId, kinds);
  let closed = false;
  const close = () => { if (!closed) { closed = true; tail.close(); } };
  const sequence = { approval: 0, run: 0, worker: 0 };
  try {
    onReady?.();
    yield { control: 'start', scopeId, cursors: { ...sequence } };
    while (!signal.aborted) {
      if (!(await fresh())) { close(); yield { access: 'denied', scopeId, kinds, stopped: true }; return; }
      if (signal.aborted) return;
      const rows = tail.read();
      if (rows.length === 0) { await waitForLedger(ledger, config.inspection.workers.heartbeatMs, signal); continue; }
      for (const row of rows) {
        if (!(await fresh())) { close(); yield { access: 'denied', scopeId, kinds, stopped: true }; return; }
        if (signal.aborted) return;
        sequence[row.kind] += 1 + row.missed;
        yield { kind: row.kind, scopeId, sequence: sequence[row.kind], id: row.id, text: `${row.kind}:${row.id}` };
      }
    }
  } finally { close(); }
}

/** `waiting`: parked Runs. `unfinished`: every Run except a closed one that provably owes nothing (no accepted task with work input or a delivery, or all of them reached their target). */
export type SurfaceRunSelection = 'all' | 'waiting' | 'unfinished';
/** Collection membership only, newest first; composition admits the scope and run kind before this read. A selection only spares the caller a full
 * inspection of Runs it would not show: the ids are among those of `all`, and each Run is still authorized and verified when it is inspected. */
export function listSurfaceRunIds(read: AuthorizedSurfaceRead, select: SurfaceRunSelection = 'all'): readonly string[] {
  if (!read.kinds.includes('run')) return [];
  const db = openSqliteLedgerReadOnly(read.ledger, read.config.storage.sqlite), limit = read.config.inspection.workers.maxEntries;
  try {
    const rows = db.prepare(`SELECT run_id${select === 'all' ? '' : ',snapshot'} FROM runs WHERE scope_id=? ORDER BY rowid DESC LIMIT ?`).all(read.scopeId, limit);
    const keep = select === 'all' ? () => true : select === 'waiting' ? (run: StoredRun | null) => run?.state?.kind === 'parked' : owesWork(db, read.scopeId);
    return rows.filter(row => keep(select === 'all' ? null : parsed<StoredRun>(row.snapshot), String(row.run_id))).map(row => String(row.run_id));
  } finally { db.close(); }
}
type StoredRun = { state?: { kind?: string }; progress?: { taskId: string; phase: string }[]; bindings?: { identity: { taskId: string; attemptId: string } }[]; graph?: { tasks?: { id: string; workInput?: unknown }[] } };
const parsed = <T>(value: unknown) => { try { return JSON.parse(String(value)) as T; } catch { return null; } };
/** Whether a stored Run may still change or owe a delivery; anything unreadable or unproven does. */
function owesWork(db: DatabaseSync, scopeId: string) {
  // An older ledger, before its upgrade, proves nothing here.
  if (db.prepare('PRAGMA user_version').get()?.user_version !== CURRENT_LEDGER_VERSION) return () => true;
  const attempt = "CASE WHEN json_valid(intent) THEN json_extract(intent,'$.command.identity.attemptId') END AS attempt_id";
  const working = new Set(db.prepare('SELECT run_id,record FROM run_workspace_custody WHERE scope_id=?').all(scopeId).filter(row => {
    const custody = runWorkspaceCustodySchema.safeParse(parsed(row.record)); return custody.success && workingTreeSource(custody.data.source); }).map(row => row.run_id));
  // An Attempt's last settled step decides; an open step keeps the Run listed.
  const open = new Set<unknown>(), delivered = new Set<unknown>(), adopted = new Set<unknown>();
  for (const row of db.prepare(`SELECT ${attempt},delivered FROM workspace_deliveries WHERE scope_id=?`).all(scopeId)) (row.delivered === 1 ? delivered : open).add(row.attempt_id);
  for (const row of db.prepare(`SELECT ${attempt},kind,settled FROM workspace_adoptions WHERE scope_id=? AND settled<2 ORDER BY sequence`).all(scopeId)) {
    if (row.settled !== 1) open.add(row.attempt_id); else if (row.kind === 'adopt') adopted.add(row.attempt_id); else adopted.delete(row.attempt_id);
  }
  return (run: StoredRun | null, runId: string) => {
    if (run?.state?.kind !== 'terminal' || !Array.isArray(run.progress) || !Array.isArray(run.bindings) || !Array.isArray(run.graph?.tasks)) return true;
    const input = new Set(run.graph.tasks.filter(task => task.workInput).map(task => task.id)), attempts = new Map(run.bindings.map(({ identity }) => [identity.taskId, identity.attemptId]));
    return run.bindings.some(({ identity }) => open.has(identity.attemptId)) || run.progress.some(({ taskId, phase }) => {
      const id = attempts.get(taskId);
      return phase === 'accepted' && (input.has(taskId) || delivered.has(id)) && !(id && (adopted.has(id) || (working.has(runId) && delivered.has(id))));
    });
  };
}
