import type { DatabaseSync } from 'node:sqlite';
import { AGENT_CATALOG_LIMITS } from '#domain/index.js';
import { agentWork, workResult, RunStoreError, type AgentWork, type AgentStatsQuery, type CatalogEvolutionRow, type WorkAccess } from '#engine/index.js';
import { CURRENT_LEDGER_VERSION, decodeRunListRow, ledgerTransaction, readCurrentMetricRows, readQuotaHolds } from '#adapters/core/sqlite-ledger/index.js';
import { blockerAttempt, CorruptDispatch, monitorRunKey, pendingPlans, readDeliveryReceipts, taskApprovalReader } from '#adapters/core/monitor-ledger/index.js';

const { workScanRows, workScanMs } = AGENT_CATALOG_LIMITS;
const closed = "substr(list_v1,1,instr(list_v1,':')-1) IN ('closed','failed')";
/** A finite grant can look up its own jobs directly, even under a long history of unrelated work. */
function* orderedJobs(db: DatabaseSync, scopeId: string, access: WorkAccess, hidden: () => void) {
  if (access.allowedRuns) {
    const ids = JSON.stringify(access.allowedRuns);
    if (db.prepare('SELECT 1 FROM runs WHERE scope_id=? AND run_id NOT IN (SELECT value FROM json_each(?)) LIMIT 1').get(scopeId, ids)) hidden();
    yield* db.prepare(`SELECT run_id FROM json_each(?) AS allowed CROSS JOIN runs WHERE scope_id=? AND run_id=allowed.value ORDER BY ${closed},list_order DESC`).iterate(ids, scopeId);
    return;
  }
  yield* db.prepare(`SELECT run_id FROM runs INDEXED BY work_active WHERE scope_id=? AND substr(list_v1,1,instr(list_v1,':')-1) NOT IN ('closed','failed') ORDER BY list_order DESC`).iterate(scopeId);
  yield* db.prepare(`SELECT run_id FROM runs INDEXED BY runs_list WHERE scope_id=? AND ${closed} ORDER BY list_order DESC`).iterate(scopeId);
}

/** The deadline includes filtering rejected rows. Only authorized jobs use a slot. */
function* candidates(db: DatabaseSync, scopeId: string, access: WorkAccess, approvals: ReturnType<typeof taskApprovalReader>, now: number,
  scan: { deadline: number; limited: boolean }, hidden: () => void) {
  const ids = new Set<string>();
  let batch: string[] = [];
  const restricted = !access.allOutputs && db.prepare(`SELECT json_array_length(snapshot,'$.graph.tasks') AS tasks,
    json_extract(snapshot,'$.bindings') AS bindings FROM runs WHERE scope_id=? AND run_id=? AND list_v1!='!:' AND json_valid(snapshot)`);
  const visible = (id: string) => {
    if (!access.run(id)) { hidden(); return false; }
    const row = restricted && restricted.get(scopeId, id);
    if (!row) return true;
    // A prefilter only. The validated snapshot and each exact binding are checked again for display.
    const bindings = JSON.parse(String(row.bindings)) as { identity?: { attemptId?: string } }[] | null;
    if (!Array.isArray(bindings) || bindings.length < Number(row.tasks) || bindings.some(binding => !binding?.identity?.attemptId || access.output(binding.identity.attemptId))) return true;
    hidden();
    return false;
  };
  const pending = access.approvals && db.prepare(`SELECT run_id FROM approvals INDEXED BY approvals_pending WHERE subject_kind='task' AND scope_id=? AND current=1
    AND (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.status') END)='pending' ORDER BY approval_id`).iterate(scopeId);
  for (const source of [pending, orderedJobs(db, scopeId, access, hidden)]) {
    if (!source) continue;
    for (const row of source) {
      if (performance.now() >= scan.deadline) { scan.limited = true; return; }
      const id = String(row.run_id);
      if (ids.has(id) || !visible(id) || (source === pending && !approvals(id).some(item => item.expiresAtMs > now))) continue;
      if (ids.size === workScanRows) { scan.limited = true; break; }
      ids.add(id);
      batch.push(id);
      if (batch.length === AGENT_CATALOG_LIMITS.workPageSize + 1) { yield batch; batch = []; }
    }
    // Render verified waits before spending the remaining time on unrelated jobs.
    if (batch.length) { yield batch; batch = []; }
    if (scan.limited) return;
  }
}

/** One read snapshot. The scorecard window and its evidence never depend on the work page or its deadline. */
export function inspectWork(db: DatabaseSync, query: AgentStatsQuery, access: WorkAccess, readMax: number, now: number) {
  const { scopeId, agentId, limit = AGENT_CATALOG_LIMITS.pageMax, page = 1 } = query;
  let hidden = false, unreadable = false;
  const visible = (runId: string, attemptId?: string) => {
    const allowed = access.run(runId) && (attemptId === undefined || access.output(attemptId));
    if (!allowed) hidden = true;
    return allowed;
  };
  return ledgerTransaction(db, () => {
    const view = { visible, allowedRuns: access.allowedRuns, unreadable: false, truncated: false };
    const metrics = readCurrentMetricRows(db, scopeId, readMax, { view });
    const byRun = new Map<string, CatalogEvolutionRow[]>();
    for (const [index, row] of metrics.entries()) {
      const id = row.metric.identity.runId;
      if (!byRun.has(id)) byRun.set(id, []);
      byRun.get(id)!.push({ ...row, position: metrics.length - index });
    }
    const load = db.prepare('SELECT snapshot,policy,revision,list_v1 FROM runs WHERE scope_id=? AND run_id=?');
    const read = (id: string) => {
      const data = load.get(scopeId, id);
      const value = data && decodeRunListRow(scopeId, id, data.revision, data.snapshot, data.policy);
      if (value && value.stamp !== data?.list_v1) throw new RunStoreError('RUN_STORE_CORRUPT');
      return value;
    };
    const damaged = new Set<string>();
    const deliveries = (runIds: string[]) => readDeliveryReceipts(db, CURRENT_LEDGER_VERSION, undefined, { scopeId, runIds, damaged },
      { ...access, unreadable: () => { unreadable = true; } });
    const receipts = deliveries([...byRun.keys()]);
    const rows: CatalogEvolutionRow[] = [], work: AgentWork[] = [];
    for (const [id, own] of byRun) {
      if (damaged.has(id)) { unreadable = true; continue; }
      try {
        const snapshot = read(id)?.snapshot, deliveryReceipts = receipts.get(monitorRunKey(scopeId, id)) ?? [];
        for (const row of own) {
          const { taskId, attemptId } = row.metric.identity;
          const binding = snapshot?.bindings.find(item => item.identity.taskId === taskId && item.identity.attemptId === attemptId && item.identity.generation === row.metric.attemptSequence);
          rows.push({ ...row, result: workResult(snapshot, taskId, binding, deliveryReceipts, row.metric) });
        }
      } catch (error) {
        if (!(error instanceof RunStoreError && error.code === 'RUN_STORE_CORRUPT')) throw error;
        unreadable = true;
      }
    }
    const failures = { approvals: 0 }, approvals = taskApprovalReader(db, scopeId, access.approvals ?? false, failures);
    const scan = { deadline: performance.now() + workScanMs, limited: false };
    let plansLimited = false;
    const plans = new Set<string>();
    if (page === 1 && !agentId && access.approvals) {
      let scanned = 0;
      for (const id of pendingPlans(db, scopeId, access.approvals, failures, now)) {
        if (++scanned > workScanRows || performance.now() >= scan.deadline) { plansLimited = true; break; }
        if (id && access.run(id)) plans.add(id);
        if (plans.size > limit) { plansLimited = true; break; }
      }
    }
    const intent = db.prepare('SELECT 1 FROM run_execution_intents WHERE scope_id=? AND run_id=?');
    let skipped = (page - 1) * limit, more = false;
    for (const batch of candidates(db, scopeId, access, approvals, now, scan, () => { hidden = true; })) {
      // Even after filling the page, continue the bounded lookahead to report truncation on page one.
      if (more) continue;
      const extra = batch.filter(id => !byRun.has(id));
      if (extra.length) for (const [key, history] of deliveries(extra)) receipts.set(key, history);
      for (const id of batch) {
        if (more) break;
        if (performance.now() >= scan.deadline) { scan.limited = true; break; }
        try {
          const value = read(id);
          if (!value) continue;
          const { snapshot } = value;
          const matches = snapshot.execution.tasks.filter(task => (!agentId || task.agent?.agentId === agentId)
            && visible(id, snapshot.bindings.find(binding => binding.identity.taskId === task.taskId)?.identity.attemptId)).length;
          if (!matches) continue;
          if (damaged.has(id)) { unreadable = true; continue; }
          const deliveryReceipts = receipts.get(monitorRunKey(scopeId, id)) ?? [];
          const open = snapshot.state.kind !== 'terminal';
          const attempts = open ? snapshot.bindings.filter(binding => visible(id, binding.identity.attemptId))
            .map(binding => blockerAttempt(db, CURRENT_LEDGER_VERSION, binding)) : [];
          const before = failures.approvals, pending = open ? approvals(id) : [];
          const tasks = agentWork({ snapshot, attempts, deliveryReceipts, poolId: null, createdAtMs: null, admitted: !!intent.get(scopeId, id),
            ...(value.capacity ? { capacity: value.capacity, quotaHolds: readQuotaHolds(db, snapshot, now) } : {}) }, access, now, byRun.get(id) ?? [], pending, !!access.approvals && failures.approvals === before, !view.truncated && !view.unreadable);
          if (pending.length) tasks.sort((a, b) => Number(b.wait?.code === 'awaiting-approval') - Number(a.wait?.code === 'awaiting-approval'));
          for (const task of tasks) {
            if (agentId && task.agent?.agentId !== agentId) continue;
            if (skipped) { skipped--; continue; }
            if (work.length === limit) { more = true; break; }
            work.push(task);
          }
        } catch (error) {
          if (!(error instanceof CorruptDispatch || error instanceof RunStoreError && error.code === 'RUN_STORE_CORRUPT')) throw error;
          unreadable = true;
        }
      }
    }
    const emptyCatalog = !db.prepare(`SELECT 1 FROM agent_definitions WHERE scope_id=? UNION ALL SELECT 1 FROM skill_definitions WHERE scope_id=?
      UNION ALL SELECT 1 FROM skill_signer_keys WHERE scope_id=? LIMIT 1`).get(scopeId, scopeId, scopeId);
    return { rows, work, ...(plans.size ? { pendingPlans: [...plans].slice(0, limit) } : {}), hidden, more, unreadable: unreadable || failures.approvals > 0 || view.unreadable,
      scanLimited: scan.limited || plansLimited, emptyCatalog, truncated: view.truncated };
  }, { mode: 'read' });
}
