import { readVerificationDelivery, readRunAcceptanceEvaluations, CURRENT_LEDGER_VERSION, openSqliteLedgerReadOnly, openLedgerSurfaceTail, waitForLedger, type LedgerSurfaceKind } from '#adapters/core/sqlite-ledger/index.js';
import { rollbackStarted } from '#adapters/core/git-patch/index.js';
import { productResourcePath, type ResolvedConfig } from '#platform/index.js';
import { loadedRunSchema, attemptIdentitySchema, sameAttemptIdentity, type AttemptIdentity } from '#domain/index.js';
import { IDLE_PACE, runWorkspaceCustodySchema, workingTreeSource, type SurfaceFollowEvent } from '#engine/index.js';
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
      const version = tail.version(), rows = tail.read();
      if (rows.length === 0) {
        // Files beside the ledger change without a commit (locks, companions): only a commit or the idle bound is worth a new authorized read.
        for (const until = performance.now() + IDLE_PACE.maxIdleMs; !signal.aborted && tail.version() === version && performance.now() < until;)
          await waitForLedger(ledger, Math.min(config.inspection.workers.heartbeatMs, Math.max(1, until - performance.now())), signal);
        continue;
      }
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
/** Collection membership only, newest first; composition admits the scope and run kind before this read and names in `visible` the Runs the person may
 * inspect, so neither the ids nor their count and bound tell of another one. A selection only spares the caller a full inspection of Runs it would not
 * show: the ids are among those of `all`, and each Run is still authorized and verified when it is inspected. */
export function listSurfaceRunIds(read: AuthorizedSurfaceRead, select: SurfaceRunSelection = 'all', visible: (runId: string) => boolean = () => true): readonly string[] {
  if (!read.kinds.includes('run')) return [];
  const db = openSqliteLedgerReadOnly(read.ledger, read.config.storage.sqlite), limit = read.config.inspection.workers.maxEntries, ids: string[] = [];
  try {
    const hasQueue = Number(db.prepare('PRAGMA user_version').get()?.user_version) >= 57;
    const chosen = select === 'all' ? () => true : select === 'waiting' ? (run: StoredRun | null) => run?.state?.kind === 'parked' : owesWork(db, read.scopeId, read.config);
    // A malformed record is listed under every selection: its own inspection names the fault, and the other Runs keep theirs.
    const keep = (run: StoredRun | null, runId: string) => { try { return chosen(run, runId); } catch { return true; } };
    const snapshot = db.prepare('SELECT snapshot FROM runs WHERE scope_id=? AND run_id=?');
    let seen = 0;
    for (const row of db.prepare('SELECT run_id FROM runs WHERE scope_id=? ORDER BY rowid DESC').iterate(read.scopeId)) {
      const runId = String(row.run_id);
      if (!visible(runId) || hasQueue && readVerificationDelivery(db, read.scopeId, runId)) continue;
      if (++seen > limit) break;
      if (keep(select === 'all' ? null : parsed<StoredRun>(snapshot.get(read.scopeId, runId)?.snapshot), runId)) ids.push(runId);
    }
    return ids;
  } finally { db.close(); }
}
type StoredRun = { execution?: { verificationFor?: string }; identity?: { scopeId?: unknown; runId?: unknown }; state?: { kind?: string }; progress?: { taskId: string; phase: string }[]; bindings?: { identity?: unknown }[]; graph?: { tasks?: { id: string; workInput?: unknown }[] } };
const parsed = <T>(value: unknown) => { try { return JSON.parse(String(value)) as T; } catch { return null; } };
/** Whether a stored Run may still change or owe a delivery; anything unreadable or unproven does. */
function owesWork(db: DatabaseSync, scopeId: string, config: ResolvedConfig) {
  // An older ledger, before its upgrade, proves nothing here.
  if (db.prepare('PRAGMA user_version').get()?.user_version !== CURRENT_LEDGER_VERSION) return () => true;
  const working = new Set(db.prepare('SELECT run_id,record FROM run_workspace_custody WHERE scope_id=?').all(scopeId).filter(row => {
    const custody = runWorkspaceCustodySchema.safeParse(parsed(row.record));
    return custody.success && custody.data.scopeId === scopeId && custody.data.runId === row.run_id && workingTreeSource(custody.data.source); }).map(row => row.run_id));
  // Steps are kept by Attempt id. The producer each record names must be the Run's own Attempt in full; one doubtful record keeps the Run listed,
  // and one that names no Attempt at all could belong to any Run.
  const producers = new Map<string, AttemptIdentity>(), doubtful = new Set<string>(); let unnamed = false;
  const rows = (table: string, columns: string, rest = '') => db.prepare(`SELECT CASE WHEN json_valid(intent) THEN json_extract(intent,'$.command.identity') END AS producer,${columns} FROM ${table} WHERE scope_id=?${rest}`)
    .all(scopeId).flatMap(row => {
      const named = parsed<{ attemptId?: unknown }>(row.producer), producer = attemptIdentitySchema.safeParse(named);
      if (!producer.success) { if (typeof named?.attemptId === 'string') doubtful.add(named.attemptId); else unnamed = true; return []; }
      const { attemptId } = producer.data, known = producers.get(attemptId);
      if (producer.data.scopeId !== scopeId || (known && !sameAttemptIdentity(known, producer.data))) { doubtful.add(attemptId); return []; }
      producers.set(attemptId, producer.data);
      return [{ row, attemptId }];
    });
  // An Attempt's last settled step decides; an open step keeps the Run listed.
  const open = new Set<string>(), delivered = new Set<string>(), adopted = new Set<string>();
  for (const { row, attemptId } of rows('workspace_integrations', 'manifest IS NULL AS open')) if (row.open) open.add(attemptId);
  // Membership is conservative. Only the authorized inspection verifies a reversal and offers a new card.
  const reversals = new Set(db.prepare(`SELECT CASE WHEN json_valid(record) THEN json_extract(record,'$.event.subject.deliveryCommandId') END AS id
    FROM audit_events WHERE scope_id=? AND kind='delivery-rolled-back'`).all(scopeId).map(row => row.id));
  for (const { row, attemptId } of rows('workspace_deliveries', "command_id,delivered,CASE WHEN json_valid(intent) THEN json_extract(intent,'$.plan.ref') END AS ref")) {
    if (row.delivered !== 1) open.add(attemptId);
    else if (!reversals.has(row.command_id) && !(working.has(producers.get(attemptId)?.runId) && typeof row.ref === 'string'
      && rollbackStarted(productResourcePath(config.productLayout, 'workspaces'), row.ref))) delivered.add(attemptId);
  }
  for (const { row, attemptId } of rows('workspace_adoptions', 'kind,settled', ' AND settled<2 ORDER BY sequence')) {
    if (row.settled !== 1) open.add(attemptId); else if (row.kind === 'adopt') adopted.add(attemptId); else adopted.delete(attemptId);
  }
  return (run: StoredRun | null, runId: string) => {
    if (unnamed || run?.state?.kind !== 'terminal' || run.identity?.scopeId !== scopeId || run.identity.runId !== runId
      || !Array.isArray(run.progress) || !Array.isArray(run.bindings) || !Array.isArray(run.graph?.tasks)) return true;
    if (run.execution?.verificationFor) return false;
    const attempts = new Map<string, string>();
    for (const binding of run.bindings) {
      const own = attemptIdentitySchema.safeParse(binding?.identity);
      if (!own.success || own.data.scopeId !== scopeId || own.data.runId !== runId) return true;
      const { taskId, attemptId } = own.data, producer = producers.get(attemptId);
      if (open.has(attemptId) || doubtful.has(attemptId) || (producer && !sameAttemptIdentity(producer, own.data))) return true;
      attempts.set(taskId, attemptId);
    }
    const input = new Set(run.graph.tasks.filter(task => task.workInput).map(task => task.id));
    let evaluations: ReturnType<typeof readRunAcceptanceEvaluations> | undefined;
    return run.progress.some(({ taskId, phase }) => {
      const id = attempts.get(taskId);
      if (phase !== 'accepted') return false;
      if (id === undefined) return input.has(taskId);
      if (adopted.has(id) || working.has(runId) && delivered.has(id)) return false;
      if (delivered.has(id) || !input.has(taskId)) return delivered.has(id);
      evaluations ??= readRunAcceptanceEvaluations(db, loadedRunSchema.parse(run));
      return evaluations.find(row => row.identity.taskId === taskId)?.workspaceChange?.changedFiles !== 0;
    });
  };
}
