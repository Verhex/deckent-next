import { openSqliteLedgerReadOnly, type SqliteLedgerOptions } from '#adapters/core/sqlite-ledger/index.js';
import type { RunSnapshot } from '#domain/index.js';

type Selection = { page: readonly string[] } | { failures: true; maxEntries: number };
type Failure = 'failed' | 'incomplete' | 'dependency-failed' | 'rejected' | 'outcome-unknown' | 'progression-failed';
type Change = { revision: number; at: number | null; failedAt: number | null; failure?: Failure };
type Identity = { scopeId?: string; runId?: string; taskId?: string };
type Command = Identity & { commandId?: string; operation?: string; action?: string; expectedRevision?: number; expectedRunRevision?: number;
  identity?: Identity; evaluation?: { identity?: Identity }; now?: number };

const timestamp = (at: unknown) => typeof at === 'number' && Number.isSafeInteger(at) && at >= 0 && Number.isFinite(new Date(at).getTime()) ? at : null;
const undecided = (task: RunSnapshot['progress'][number]) => task.phase === 'reconciling'
  || (task.phase === 'awaiting-decision' && task.decision?.reason !== 'needs-input');

function failureOf({ state, progress, bindings }: RunSnapshot): Failure | undefined {
  if (state.kind === 'terminal') return state.reason !== 'cancelled' && (state.outcome === 'failed' || state.outcome === 'incomplete') ? state.outcome : undefined;
  if (state.kind === 'parked' && (state.reason === 'dependency-failed' || state.reason === 'progression-failed')) return state.reason;
  if (progress.some(task => task.phase === 'failed')) return 'failed';
  if (progress.some(task => undecided(task) && (task.phase !== 'reconciling' || bindings.some(b => b.identity.taskId === task.taskId && b.observedKind === 'unknown')))) return 'outcome-unknown';
  return undefined;
}

/** Only ids admitted for both readers. A live job can already have a failed task, even while other tasks run. */
export function readRunChanges(path: string, options: SqliteLedgerOptions, scopeId: string, selection: Selection, visible: (id: string) => boolean, receiptLimit: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const changes = new Map<string, Change>(), affected = new Map<string, Set<string>>();
  let partial = false;
  const db = openSqliteLedgerReadOnly(path, options);
  try {
    if ('page' in selection) {
      const current = db.prepare("SELECT revision,json_extract(snapshot,'$.state.outcome') AS outcome FROM runs WHERE scope_id=? AND run_id=?");
      for (const id of selection.page) if (visible(id)) {
        const row = current.get(scopeId, id);
        if (row) changes.set(id, { revision: Number(row.revision), at: null, failedAt: null, ...(row.outcome === 'failed' ? { failure: 'failed' as const } : {}) });
      }
    } else {
      const candidates = db.prepare(`SELECT run_id,substr(list_v1,1,instr(list_v1,':')-1) AS kind
        FROM runs INDEXED BY runs_list WHERE scope_id=? ORDER BY list_order DESC`);
      const current = db.prepare('SELECT snapshot FROM runs WHERE scope_id=? AND run_id=?');
      let seen = 0;
      for (const row of candidates.iterate(scopeId)) {
        signal.throwIfAborted();
        const id = String(row.run_id);
        if (!visible(id)) continue;
        if (++seen > selection.maxEntries) { partial = true; break; }
        if (!row.kind || row.kind === '!') { partial = true; continue; }
        if (row.kind === 'closed' || row.kind === 'ready') continue;
        const run = JSON.parse(String(current.get(scopeId, id)?.snapshot)) as RunSnapshot;
        const failure = failureOf(run);
        if (!failure) continue;
        changes.set(id, { revision: run.revision, failure, at: null, failedAt: null });
        affected.set(id, new Set(run.progress.filter(task => task.phase === 'failed' || undecided(task)).map(task => task.taskId)));
      }
    }
    if (!changes.size) return { changes, partial };
    // One bounded tail. Only receipts of selected, visible jobs in this scope consume the budget.
    const pending = new Set(changes.keys()), dated = new Set<string>();
    const receipts = db.prepare(`SELECT command_id, command, json_extract(snapshot,'$.identity.runId') AS id,
      json_extract(snapshot,'$.revision') AS revision, json_extract(snapshot,'$.state.outcome') AS outcome,
      CASE WHEN ? THEN json_extract(snapshot,'$.progress') END AS progress
      FROM run_receipts NOT INDEXED WHERE scope_id=? AND json_valid(snapshot) AND json_extract(snapshot,'$.identity.scopeId')=?
      AND json_extract(snapshot,'$.identity.runId') IN (SELECT value FROM json_each(?)) ORDER BY rowid DESC LIMIT ?`);
    const fence = db.prepare(`SELECT at_ms FROM audit_events WHERE scope_id=? AND event_id=? AND kind='run-lifecycle'
      AND json_extract(record,'$.event.subject.runId')=? AND json_extract(record,'$.event.subject.revision')=?`);
    let seen = 0;
    for (const row of receipts.iterate(Number('failures' in selection), scopeId, scopeId, JSON.stringify([...pending]), receiptLimit + 1)) {
      signal.throwIfAborted();
      if (++seen > receiptLimit) {
        partial = true;
        for (const id of pending) changes.get(id)!.failedAt = null;
        break;
      }
      const id = String(row.id), change = changes.get(id);
      if (!change || !pending.has(id) || typeof row.revision !== 'number' || row.revision > change.revision) continue;
      let command: Command | null;
      try { command = JSON.parse(String(row.command)); } catch { continue; }
      if (!command || typeof row.command_id !== 'string') continue;
      const { action, operation, identity } = command;
      const lost = operation === 'fence-lost-dispatch' && identity?.scopeId === scopeId && identity.runId === id && command.expectedRunRevision === row.revision - 1;
      if (!lost && command.commandId !== row.command_id) continue;
      const at = timestamp(lost ? fence.get(scopeId, row.command_id, id, row.revision)?.at_ms : command.now);
      const lifecycle = operation === 'run-lifecycle' && command.scopeId === scopeId && command.runId === id && command.expectedRevision === row.revision - 1;
      const closed = lifecycle && (action === 'expire' || action === 'close') && (row.outcome === 'failed' || row.outcome === 'incomplete');
      // A late cancellation can advance the revision without changing the failed outcome.
      const latest = change.failure === 'failed' && row.outcome === 'failed' ? closed : row.revision === change.revision;
      if (latest) change.at = at;
      if ('page' in selection) {
        if (latest || !change.failure) pending.delete(id);
        if (!pending.size) break;
        continue;
      }
      if (action === 'create-run' && row.revision === 0) {
        pending.delete(id);
        if (!pending.size) break;
        continue;
      }
      // Walk backwards: the newest failure of a part supersedes the later close, even if its clock is missing; an older part's failure does not hide it.
      const evaluated = command.evaluation?.identity;
      const evaluation = action === 'apply-task-evaluation' && evaluated?.scopeId === scopeId && evaluated.runId === id && command.expectedRevision === row.revision - 1;
      const taskId = evaluation ? evaluated.taskId : lost ? identity.taskId : lifecycle ? command.taskId : undefined;
      if (closed || (lifecycle && action === 'park-progression' && change.failure === 'progression-failed')) {
        change.failedAt = at;
      } else if (taskId && affected.get(id)?.has(taskId)) {
        const task = (JSON.parse(String(row.progress)) as RunSnapshot['progress']).find(t => t.taskId === taskId);
        if (task && (task.phase === 'failed' || undecided(task)) && (evaluation || lost || action === 'park-task' || action === 'reject')) {
          if (action === 'reject') change.failure = 'rejected';
          if (!dated.has(id)) change.failedAt = at;
          dated.add(id);
        }
      }
    }
    return { changes, partial };
  } finally { db.close(); }
}
