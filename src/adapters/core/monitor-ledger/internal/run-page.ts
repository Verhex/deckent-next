import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { setImmediate as yieldRead, setTimeout as pause } from 'node:timers/promises';
import type { DatabaseSync } from 'node:sqlite';
import { ErrorRegistry, getConfigFieldDefault } from '#platform/index.js';
import { ApprovalError, type ApprovalRecord, approvalSubject, type RunSnapshot } from '#domain/index.js';
import { MonitorApplication, RunStoreError, summarizeMonitorRun,
  type MonitorLedgerApproval, type MonitorLedgerRun, type WorkerObservation } from '#engine/index.js';
import { CURRENT_LEDGER_VERSION, decodeRunListRow, ledgerTransaction, openSqliteLedgerReadOnly, readQuotaHolds,
  ledgerFileIdentity, requireLedgerVersion, sidecarFreeLedgerPath, type SqliteLedgerOptions } from '#adapters/core/sqlite-ledger/index.js';
import limits from './run-page-limits.json' with { type: 'json' };
import { blockerAttempt, CorruptDispatch } from './reader.js';

type Section = 'open' | 'terminal';
type Cursor = { section: Section; runId: string; openSet: string };
// Process-local authenticity distinguishes edits from drift. The tag grants no access.
const cursorKey = randomBytes(32);
const tag = (scopeId: string, filter: string, cursor: Cursor) => createHmac('sha256', cursorKey)
  .update(JSON.stringify([scopeId, filter, cursor.section, cursor.runId, cursor.openSet])).digest();
interface Page {
  scopeId: string; filter: 'all' | 'attention'; limit: number; after: (Cursor & { tag: string }) | null;
  access: { allowByDefault: boolean; exceptions: readonly string[] };
  batchSize: number; checkBudget(): void; giveWay?(): boolean;
  workerStatus: 'complete' | 'truncated' | 'unavailable';
  observedAt: number; approvals: false | ((input: unknown) => ApprovalRecord | null); workers: readonly WorkerObservation[];
  waits(tasks: RunSnapshot['execution']['tasks']): MonitorLedgerRun['workerWaits'];
}
class CorruptRun extends Error {}
const corrupt = () => new CorruptRun();
type Unreadable = { runs: number; approvals: number; dispatches: number };
const invalid = () => ErrorRegistry.createError('RUN_LIST_CURSOR_INVALID');

// A continuation remembers only the ids actually delivered. Immutable links allow replay and
// branching. Eviction breaks the chain explicitly instead of returning duplicates or skipping rows.
type Link = { previous: string | null; ids: string[]; frontier: number; context: string };
const links = new Map<string, Link>();
let held = 0;
function continuation(page: Page, context: string, frontier: number) {
  const { after } = page, seen = new Set<string>();
  let key = after?.openSet;
  while (key) {
    const link = links.get(key);
    if (!link || link.context !== context) throw ErrorRegistry.createError('RUN_LIST_CURSOR_STALE');
    for (const id of link.ids) seen.add(id);
    frontier = link.frontier;
    key = link.previous ?? undefined;
  }
  return { seen, frontier, remember(ids: string[]) {
    const previous = after?.openSet ?? null;
    const digest = createHash('sha256').update(JSON.stringify([context, frontier, previous, ids])).digest('hex');
    if (!links.has(digest)) {
      while (links.size && held + ids.length > limits.maxCursorIds) {
        const oldest = links.keys().next().value!;
        held -= links.get(oldest)!.ids.length;
        links.delete(oldest);
      }
      links.set(digest, { previous, ids, frontier, context });
      held += ids.length;
    }
    return digest;
  } };
}

/** Read only the monitor evidence used for state. No report, output, receipt scan or installation-wide pool aggregation. */
function summaries(db: DatabaseSync, page: Page, unreadable: Unreadable) {
  const { scopeId, observedAt } = page;
  const workers = new Map(page.workers.flatMap(worker => worker.identity ? [[MonitorApplication.attemptKey(worker.identity), worker] as const] : []));
  const intent = db.prepare('SELECT 1 FROM run_execution_intents WHERE scope_id=? AND run_id=?');
  const verify = page.approvals;
  const pending = verify && db.prepare(`SELECT approval_id,task_id,revision,action_digest,snapshot FROM approvals
    WHERE scope_id=? AND run_id=? AND current=1 AND subject_kind='task'`);
  const any = pending && db.prepare('SELECT 1 FROM approvals WHERE scope_id=? LIMIT 1');
  const intents = db.prepare('SELECT 1 FROM run_execution_intents WHERE scope_id=? LIMIT 1');
  const empty = new Map<string, WorkerObservation>();
  const load = db.prepare('SELECT revision,snapshot,policy,list_v1 FROM runs WHERE scope_id=? AND run_id=? AND rowid=?');
  function readApprovals(runId: string) {
    const approvals: MonitorLedgerApproval[] = [];
    if (verify && pending) for (const item of pending.iterate(scopeId, runId)) try {
      const record = verify(JSON.parse(String(item.snapshot)));
      if (!record) throw corrupt();
      const { request, status, revision } = record;
      const subject = approvalSubject(request);
      if (revision !== item.revision || request.actionDigest !== item.action_digest || request.scopeId !== scopeId || request.approvalId !== item.approval_id || subject.kind !== 'task'
        || subject.runId !== runId || subject.taskId !== item.task_id) throw corrupt();
      if (status !== 'pending') continue;
      approvals.push({ scopeId, runId, taskId: subject.taskId, subjectKind: subject.kind, approvalId: request.approvalId,
        createdAtMs: request.createdAt, expiresAtMs: request.expiresAt, summary: '' });
    } catch (error) {
      if (!(error instanceof CorruptRun || error instanceof SyntaxError || error instanceof ApprovalError && error.code === 'APPROVAL_INTEGRITY')) throw error;
      unreadable.approvals++;
    }
    return approvals;
  }
  return { any, intents, intent, readApprovals, summary(runId: string, row: number, approvals: MonitorLedgerApproval[], admitted: boolean) {
    const data = load.get(scopeId, runId, row);
    if (!data) throw corrupt();
    const { snapshot, capacity, stamp } = decodeRunListRow(scopeId, runId, data.revision, data.snapshot, data.policy);
    if (stamp !== data.list_v1) throw corrupt();
    const open = snapshot.state.kind !== 'terminal';
    const own = open && snapshot.bindings.length ? new Map<string, WorkerObservation>() : undefined;
    const attempts = [];
    let damaged: CorruptDispatch | undefined;
    if (open) for (const binding of snapshot.bindings) {
      const worker = workers.get(MonitorApplication.attemptKey(binding.identity));
      if (worker) own!.set(binding.identity.attemptId, worker);
      try { attempts.push(blockerAttempt(db, CURRENT_LEDGER_VERSION, binding)); }
      catch (error) {
        if (!(error instanceof CorruptDispatch)) throw error;
        unreadable.dispatches++;
        damaged = error;
      }
    }
    if (damaged) throw damaged;
    const run: MonitorLedgerRun = { snapshot, attempts, poolId: null, createdAtMs: null, admitted,
      ...(open ? { quotaHolds: readQuotaHolds(db, snapshot, observedAt), workerWaits: admitted ? page.waits(snapshot.execution.tasks) ?? [] : [],
        capacity: capacity! } : {}) };
    return summarizeMonitorRun({ run, workers: own ?? empty, approvals, observedAt, pool: null }, { scoped: true });
  } };
}

/** Walk the covering index in immutable insertion order. A close cannot cross the
 * scan position. Keep at most one page per section and hydrate closed rows last. */
export async function readMonitorRunPage(path: string, options: SqliteLedgerOptions, page: Page) {
  const file = await ledgerFileIdentity(path);
  const db = openSqliteLedgerReadOnly(sidecarFreeLedgerPath(path), options);
  try {
    requireLedgerVersion(db, CURRENT_LEDGER_VERSION);
    const { scopeId, limit, filter, after: cursor, access } = page;
    const batchSize = Math.min(page.batchSize, getConfigFieldDefault('inspection').maxPageSize);
    if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw invalid();
    const exceptions = new Set(access.exceptions);
    const visible = (id: string) => access.allowByDefault !== exceptions.has(id);
    if (cursor) {
      const expected = tag(scopeId, filter, cursor), supplied = Buffer.from(cursor.tag, 'hex');
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected) || !visible(cursor.runId)
        || !db.prepare('SELECT 1 FROM runs WHERE scope_id=? AND run_id=?').get(scopeId, cursor.runId)) throw invalid();
    }
    const context = createHmac('sha256', cursorKey).update(JSON.stringify([path, file, scopeId, access.allowByDefault, [...exceptions].sort(), !!page.approvals])).digest('hex');
    const initial = cursor ? 0 : Number(db.prepare('SELECT max(list_order) AS last FROM runs WHERE scope_id=?').get(scopeId)?.last ?? 0);
    const { seen, frontier, remember } = continuation(page, context, initial);
    const unreadable = { runs: 0, approvals: 0, dispatches: 0 };
    const { summary, any, intents, intent, readApprovals } = summaries(db, page, unreadable);
    const runs: ReturnType<typeof summary>[] = [], closed: { id: string; row: number }[] = [];
    const current = db.prepare(`SELECT list_order,run_id,substr(list_v1,1,instr(list_v1,':')-1)
      FROM runs INDEXED BY runs_list WHERE scope_id=? AND list_order<=? ORDER BY list_order DESC LIMIT ?`);
    current.setReturnArrays(true);
    let total = 0, remaining = 0, key = frontier;
    let slice = performance.now(), slowYield = false, busy = false;
    for (;;) {
      page.checkBudget();
      const contested = page.giveWay?.(), quota = contested ? 1 : batchSize;
      const count = ledgerTransaction(db, () => {
        const items = current.all(scopeId, key, quota);
        const hasApprovals = !!(any && any.get(scopeId)), hasIntents = !!intents.get(scopeId);
        for (const item of items) {
          const row = Number(item[0]), id = item[1], kind = item[2];
          key = row - 1;
          if (typeof id !== 'string') { if (access.allowByDefault) unreadable.runs++; continue; }
          if (!visible(id)) continue;
          const eligible = !seen.has(id);
          if (kind === 'closed' || kind === 'failed') {
            if (filter === 'attention' && kind === 'closed') continue;
            if (eligible && closed.length < limit) closed.push({ id, row });
          } else if (kind === 'bound' || kind === 'live' || kind === 'parked' || kind === 'ready') {
            const keep = eligible && runs.length < limit;
            const approvals = hasApprovals ? readApprovals(id) : [];
            // With only immediate pending tasks and no channel hold, a ready root
            // without admission is blocked or awaiting approval. Both need attention.
            const admitted = hasIntents && !!intent.get(scopeId, id);
            const dynamic = filter === 'attention' && (kind === 'live' || (kind === 'ready' && admitted));
            if (keep || dynamic || kind === 'bound') try {
              const value = summary(id, row, approvals, admitted);
              if (filter === 'attention' && !value.attention) continue;
              if (keep) runs.push(value);
            } catch (error) {
              if (error instanceof CorruptRun || error instanceof RunStoreError) unreadable.runs++;
              else if (!(error instanceof CorruptDispatch)) throw error;
              continue;
            }
          } else { unreadable.runs++; continue; }
          total++;
          if (eligible) remaining++;
        }
        return items.length;
      }, { mode: 'read' });
      if (count < quota) break;
      // Yield every batch for prompt socket admission. Amortize costly background
      // callbacks over a short slice, yielding between single rows for an admitted peer.
      const now = performance.now();
      if (contested) await pause();
      else if (!busy || now - slice >= limits.busySliceMs) await yieldRead();
      else continue;
      slice = performance.now();
      // Direct readers have no contention signal, so always yield between batches.
      const slow = !!page.giveWay && !contested && slice - now >= limits.busyYieldMs;
      busy = slow && slowYield;
      slowYield = slow;
    }
    page.checkBudget();
    const section: Section = runs.length === limit ? 'open' : 'terminal';
    for (const { id, row } of closed) {
      if (runs.length === limit) break;
      page.checkBudget();
      try {
        const value = summary(id, row, [], false);
        if (filter === 'attention' && !value.attention) throw corrupt();
        runs.push(value);
      } catch (error) {
        if (!(error instanceof CorruptRun || error instanceof RunStoreError)) throw error;
        unreadable.runs++; total--; remaining--;
      }
    }
    const truncated = remaining > runs.length;
    // A selected terminal row can become unreadable after its index batch.
    // If the bounded candidates cannot fill a non-final page, restart before
    // recording any delivered ids. A short final page is still valid.
    if (truncated && runs.length !== limit) throw ErrorRegistry.createError('RUN_LIST_CURSOR_STALE');
    const next = truncated ? { scopeId, filter, section, runId: runs.at(-1)!.runId, openSet: remember(runs.map(run => run.runId)) } : null;
    const nextAfter = next && { ...next, tag: tag(scopeId, filter, next).toString('hex') };
    return { schemaVersion: 1 as const, scopeId, filter, runs, total, truncated, nextAfter, workers: page.workerStatus, unreadable };
  } finally { db.close(); }
}
