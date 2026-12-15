import { setImmediate as yieldRead } from 'node:timers/promises';
import type { DatabaseSync } from 'node:sqlite';
import { ErrorRegistry } from '#platform/index.js';
import { approvalRecordSchema, approvalSubject, runSnapshotSchema, type RunSnapshot } from '#domain/index.js';
import { MonitorApplication, runExecutionPolicySchema, summarizeMonitorRun,
  type MonitorLedgerApproval, type MonitorLedgerRun, type WorkerObservation } from '#engine/index.js';
import { CURRENT_LEDGER_VERSION, decodeStored, ledgerTransaction, openSqliteLedgerReadOnly, readQuotaHolds,
  requireLedgerVersion, sidecarFreeLedgerPath, type SqliteLedgerOptions } from '#adapters/core/sqlite-ledger/index.js';
import { blockerAttempt } from './reader.js';

type Section = 'open' | 'terminal';
interface Page {
  scopeId: string; filter: 'all' | 'attention'; limit: number; after: { section: Section; runId: string } | null;
  access: { allowByDefault: boolean; exceptions: readonly string[] };
  batchSize: number; checkBudget(): void;
  observedAt: number; approvals: boolean; workers: readonly WorkerObservation[];
  waits(tasks: RunSnapshot['execution']['tasks']): MonitorLedgerRun['workerWaits'];
}
const kind = "(CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.state.kind') END)";
const terminal = kind + "='terminal'";
const terminalAttention = terminal + " AND (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.state.outcome') END) IN ('failed','incomplete')";
const corrupt = () => ErrorRegistry.createError('RUN_STORE_CORRUPT');
const invalid = () => ErrorRegistry.createError('INVENTORY_QUERY_INVALID');

/** Read only the monitor evidence used for state. No report, output, receipt scan or installation-wide pool aggregation. */
function summaries(db: DatabaseSync, page: Page) {
  const { scopeId, observedAt } = page;
  const workers = new Map(page.workers.flatMap(worker => worker.identity ? [[MonitorApplication.attemptKey(worker.identity), worker] as const] : []));
  const intent = db.prepare('SELECT 1 FROM run_execution_intents WHERE scope_id=? AND run_id=?');
  const pending = page.approvals && db.prepare(`SELECT approval_id,task_id,snapshot FROM approvals
    WHERE scope_id=? AND run_id=? AND current=1 AND subject_kind='task'
      AND (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.status') END)='pending'`);
  const load = db.prepare('SELECT revision,snapshot,policy FROM runs WHERE scope_id=? AND run_id=?');
  return (runId: string) => {
    const row = load.get(scopeId, runId);
    if (!row) throw corrupt();
    const snapshot = decodeStored(runSnapshotSchema, row.snapshot, corrupt, value => value.revision === row.revision
      && value.identity.scopeId === scopeId && value.identity.runId === runId);
    const open = snapshot.state.kind !== 'terminal';
    const approvals: MonitorLedgerApproval[] = [];
    if (open && pending) for (const item of pending.iterate(scopeId, runId)) {
      const { request } = decodeStored(approvalRecordSchema, item.snapshot, corrupt);
      const subject = approvalSubject(request);
      if (request.scopeId !== scopeId || request.approvalId !== item.approval_id || subject.kind !== 'task'
        || subject.runId !== runId || subject.taskId !== item.task_id) throw corrupt();
      approvals.push({ scopeId, runId, taskId: subject.taskId, subjectKind: subject.kind, approvalId: request.approvalId,
        createdAtMs: request.createdAt, expiresAtMs: request.expiresAt, summary: '' });
    }
    const own = new Map<string, WorkerObservation>();
    const attempts = open ? snapshot.bindings.map(binding => {
      const worker = workers.get(MonitorApplication.attemptKey(binding.identity));
      if (worker) own.set(binding.identity.attemptId, worker);
      return blockerAttempt(db, CURRENT_LEDGER_VERSION, binding);
    }) : [];
    const run: MonitorLedgerRun = { snapshot, attempts, poolId: null, createdAtMs: null, admitted: open && !!intent.get(scopeId, runId),
      ...(open ? { quotaHolds: readQuotaHolds(db, snapshot, observedAt), workerWaits: page.waits(snapshot.execution.tasks) ?? [],
        capacity: decodeStored(runExecutionPolicySchema, row.policy, corrupt).capacity } : {}) };
    return summarizeMonitorRun({ run, workers: own, approvals, observedAt, pool: null });
  };
}

/** Totals and both sections share a read transaction. Only open attention candidates require dynamic classification.
 * Keep one summary page and one lookahead. The cursor exposes a readable Run id, never a global row number. */
export async function readMonitorRunPage(path: string, options: SqliteLedgerOptions, page: Page) {
  const db = openSqliteLedgerReadOnly(sidecarFreeLedgerPath(path), options);
  try { return await ledgerTransaction(db, async () => {
    requireLedgerVersion(db, CURRENT_LEDGER_VERSION);
    const { scopeId, limit, filter, after: cursor, access } = page, attention = filter === 'attention';
    const where = access.exceptions.length ? ` AND run_id ${access.allowByDefault ? 'NOT ' : ''}IN (SELECT value FROM json_each(?))` : '';
    const args = access.exceptions.length ? [scopeId, JSON.stringify(access.exceptions)] : [scopeId];
    const visible = 'scope_id=?' + where;
    const closed = attention ? terminalAttention : terminal;
    const count = (condition: string) => Number(db.prepare(`SELECT count(*) AS n FROM runs WHERE ${visible}${condition}`).get(...args)?.n);
    let total = count(attention ? ' AND ' + closed : '');
    const summarize = summaries(db, page), runs: ReturnType<typeof summarize>[] = [];
    let last: Section = 'open', truncated = false, scanned = 0;
    for (const section of ['open', 'terminal'] as const) {
      const open = section === 'open', dynamic = open && attention;
      const condition = open ? kind + "!='terminal'" : closed;
      const index = open ? 'runs_nonterminal' : attention ? 'runs_terminal_attention' : 'runs_terminal';
      const anchor = cursor?.section === section ? db.prepare(`SELECT rowid FROM runs WHERE ${visible} AND run_id=? AND ${condition}`)
        .get(...args, cursor.runId)?.rowid : null;
      if (anchor === undefined) throw invalid();
      const skip = open && cursor?.section === 'terminal';
      if (!dynamic && (skip || truncated)) continue;
      const after = anchor !== null && !dynamic;
      const sql = `SELECT rowid,run_id FROM runs INDEXED BY ${index} WHERE ${visible} AND ${condition}${after ? ' AND rowid<?' : ''}
        ORDER BY rowid DESC${dynamic ? '' : ' LIMIT ?'}`;
      for (const item of db.prepare(sql).iterate(...args, ...(after ? [anchor] : []), ...(dynamic ? [] : [limit + 1 - runs.length]))) {
        if (scanned === page.batchSize) { await yieldRead(); page.checkBudget(); scanned = 0; }
        scanned++;
        if (typeof item.run_id !== 'string') throw corrupt();
        if (!dynamic && runs.length === limit) { truncated = true; break; }
        const summary = summarize(item.run_id);
        if (dynamic) {
          if (!summary.attention) {
            if (cursor?.section === section && cursor.runId === item.run_id) throw invalid();
            continue;
          }
          total++;
          if (skip || (anchor !== null && Number(item.rowid) >= Number(anchor))) continue;
          if (runs.length === limit) { truncated = true; continue; }
        }
        last = section;
        runs.push(summary);
      }
    }
    page.checkBudget();
    const nextAfter = truncated ? { scopeId, filter, section: last, runId: runs.at(-1)!.runId } : null;
    return { schemaVersion: 1 as const, scopeId, filter, runs, total, truncated, nextAfter };
  }, { mode: 'read' }); } finally { db.close(); }
}
