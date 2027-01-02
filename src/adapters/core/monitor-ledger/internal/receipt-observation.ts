import type { DatabaseSync } from 'node:sqlite';
import { CURRENT_LEDGER_VERSION, ledgerTransaction, openSqliteLedgerReadOnly } from '#adapters/core/sqlite-ledger/index.js';
import type { ResolvedConfig } from '#platform/index.js';
import { rollbackEvidence, fileRollbacks, type RollbackEvidence } from './rollback.js';
import { sameAttemptIdentity, attemptIdentitySchema, type AttemptIdentity } from '#domain/index.js';
import { runWorkspaceCustodySchema, workingTreeSource, RunWorkspaceCustodyError, deriveRunBlocker, deriveRunState, type MonitorDeliveryState, type MonitorLedgerReading, type MonitorLedgerRun, aggregateDelivery } from '#engine/index.js';

type Receipt = NonNullable<MonitorLedgerRun['deliveryReceipts']>[number];
// First ledger versions of integration, delivery and adoption evidence (schema.ts history).
const INTEGRATION_VERSION = 30, DELIVERY_VERSION = 32, ADOPTION_VERSION = 33;
export const monitorRunKey = (scopeId: string, runId: string) => JSON.stringify([scopeId, runId]);
/** Retain the command's full producer identity alongside every receipt, including historical Attempts. */
export function readDeliveryReceipts(db: DatabaseSync, version: number, scopeIds?: readonly string[], run?: { scopeId: string; runId: string } | { scopeId: string; runIds: readonly string[]; damaged?: Set<string> }, proof: RollbackEvidence = {}) {
  // M-VIS: receipts of other scopes are not read when the monitor read is scoped (same `IN (json_each)` form as the reader).
  const of = scopeIds ? { sql: ['scope_id IN (SELECT value FROM json_each(?))'], args: [JSON.stringify(scopeIds)] } : { sql: [], args: [] };
  // One inspected Run reads its own receipts only; `put` still checks the producer identity of every row.
  const where = (runOf: string) => { const sql = [...of.sql, ...(run ? ['scope_id=?', runOf + ('runIds' in run ? ' IN (SELECT value FROM json_each(?))' : '=?')] : [])]; return sql.length ? ' ' + sql.join(' AND ') : ''; };
  const within = { sql: where("(CASE WHEN json_valid(intent) THEN json_extract(intent,'$.command.identity.runId') END)"), args: [...of.args, ...(run ? [run.scopeId, 'runIds' in run ? JSON.stringify(run.runIds) : run.runId] : [])] };
  const custodyOf = where('run_id');
  const damaged = run && 'runIds' in run ? run.damaged : undefined;
  const histories = new Map<string, Receipt[]>(), modes = new Map<string, 'working-tree' | 'reference-only'>();
  for (const row of db.prepare(`SELECT scope_id,run_id,record FROM run_workspace_custody${custodyOf ? ' WHERE' + custodyOf : ''}`).all(...within.args)) {
    let custody;
    try { custody = runWorkspaceCustodySchema.parse(JSON.parse(String(row.record))); } catch { custody = null; }
    if (!custody || custody.scopeId !== row.scope_id || custody.runId !== row.run_id) {
      if (!damaged) throw new RunWorkspaceCustodyError('RUN_WORKSPACE_CUSTODY_CORRUPT');
      damaged.add(String(row.run_id)); continue;
    }
    modes.set(monitorRunKey(custody.scopeId, custody.runId), workingTreeSource(custody.source) ? 'working-tree' : 'reference-only');
  }
  const put = (row: Record<string, unknown>, state: MonitorDeliveryState, commit: unknown, targetRef: unknown) => {
    let identity;
    try { identity = attemptIdentitySchema.safeParse(JSON.parse(String(row.identity))); } catch { identity = null; }
    if (!identity?.success || identity.data.scopeId !== row.scope_id || identity.data.runId !== row.run_id) { damaged?.add(String(row.run_id)); return; }
    const producer = identity.data;
    const key = monitorRunKey(producer.scopeId, producer.runId), receipts = histories.get(key) ?? [];
    const application = modes.get(key);
    receipts.push(Object.freeze({ identity: producer, receipt: Object.freeze({ ...(application ? { schemaVersion: 2 as const, application } : {}), state,
      commit: typeof commit === 'string' && /^[0-9a-f]{40,64}$/.test(commit) ? commit : null,
      commandId: typeof row.command_id === 'string' ? row.command_id : null, targetRef: typeof targetRef === 'string' ? targetRef : null }) }));
    histories.set(key, receipts);
  };
  const fields = "scope_id,command_id,CASE WHEN json_valid(intent) THEN json_extract(intent,'$.command.identity.runId') END AS run_id,CASE WHEN json_valid(intent) THEN json_extract(intent,'$.command.identity') END AS identity";
  if (version >= INTEGRATION_VERSION) for (const row of db.prepare(`SELECT ${fields},manifest FROM workspace_integrations${within.sql ? ' WHERE' + within.sql : ''}`).all(...within.args))
    put(row, row.manifest === null ? 'integrating' : 'integrated', null, null);
  if (version >= DELIVERY_VERSION) for (const row of db.prepare(`SELECT ${fields},delivered,CASE WHEN json_valid(intent) THEN json_extract(intent,'$.plan.ref') END AS target_ref,CASE WHEN json_valid(intent) THEN json_extract(intent,'$.plan.commit') END AS commit_id FROM workspace_deliveries${within.sql ? ' WHERE' + within.sql : ''} ORDER BY rowid`).all(...within.args))
    put(row, row.delivered === 1 ? 'delivered' : 'delivering', row.commit_id, row.target_ref);
  if (version >= 41) fileRollbacks(db, histories, proof, damaged);
  const adopted = new Map<string, string>(), reversed = new Map<string, Set<string>>();
  if (version >= ADOPTION_VERSION) for (const row of db.prepare(`SELECT ${fields},CASE WHEN json_valid(intent) THEN json_extract(intent,'$.targetRef') END AS target_ref,kind,settled,sequence,
    CASE WHEN json_valid(intent) THEN json_extract(intent,'$.command.adoptionCommandId') END AS adoption,
    CASE WHEN json_valid(intent) THEN json_extract(intent,'$.command.deliveryCommandId') END AS delivery,CASE WHEN json_valid(intent) THEN json_extract(intent,'$.toCommit') END AS commit_id FROM workspace_adoptions WHERE settled<2${within.sql ? ' AND' + within.sql : ''} ORDER BY sequence`).all(...within.args)) {
    const key = JSON.stringify([row.scope_id, row.identity, row.target_ref]);
    if (row.kind === 'adopt' && row.settled === 1 && typeof row.delivery === 'string') adopted.set(key + String(row.command_id), row.delivery);
    if (row.kind === 'rollback' && row.settled === 1 && typeof row.adoption === 'string') {
      const delivery = adopted.get(key + row.adoption);
      if (delivery) {
        const runKey = monitorRunKey(String(row.scope_id), String(row.run_id));
        const ids = reversed.get(runKey) ?? new Set<string>();
        ids.add('adopted:' + row.adoption); ids.add('delivered:' + delivery); reversed.set(runKey, ids);
      }
    }
    put(row, row.kind === 'rollback' ? (row.settled === 1 ? 'rolled-back' : 'rolling-back') : (row.settled === 1 ? 'adopted' : 'adopting'), row.commit_id, row.target_ref);
  }
  // Keep the immutable history. Only the matched publication and branch move lose their current effect.
  for (const [key, ids] of reversed) histories.set(key, (histories.get(key) ?? []).map(row =>
    ids.has(row.receipt.state + ':' + row.receipt.commandId) ? Object.freeze({ ...row, superseded: true as const }) : row));
  return histories;
}
/** One output gate for monitor, inspection and evaluation, independent of which task receives a brief. */
export async function authorizeMonitorDelivery<T extends MonitorLedgerReading>(reading: T, readOutput: (identity: AttemptIdentity) => Promise<boolean>): Promise<T> {
  const decisions = new Map<string, boolean>();
  const allowed = async (identity: AttemptIdentity) => {
    const key = JSON.stringify(identity);
    if (!decisions.has(key)) decisions.set(key, await readOutput(identity));
    return decisions.get(key)!;
  };
  const runs: MonitorLedgerRun[] = [];
  for (const run of reading.runs) {
    const { scopeId, runId } = run.snapshot.identity;
    const evidence = { run, workers: new Map(), approvals: reading.approvals, pool: null, observedAt: Date.now() };
    // A job with a delivery permit has parts to deliver before it ends, or when it ended without every part.
    const hasOutlook = !!run.snapshot.proposal?.permit || deriveRunState(evidence, deriveRunBlocker(evidence)) === 'accepted';
    let deliveryOutputPermitted = hasOutlook && run.snapshot.bindings.length > 0;
    if (hasOutlook) for (const binding of run.snapshot.bindings) if (!(await allowed(binding.identity))) deliveryOutputPermitted = false;
    const receipts: Receipt[] = [];
    for (const value of run.deliveryReceipts ?? []) {
      const producer = value.identity;
      if (producer?.scopeId === scopeId && producer.runId === runId && await allowed(producer)) receipts.push(value);
    }
    // No identity custody (including an older reader) means no aggregate, never inherited Run authority.
    runs.push(Object.freeze({ ...run, deliveryReceipts: Object.freeze(receipts), delivery: aggregateDelivery(receipts), deliveryOutputPermitted }));
  }
  return Object.freeze({ ...reading, runs: Object.freeze(runs) });
}

/** Snapshot the exact prior commands before consent. The transactional claim still excludes every new or unfinished command. */
export async function reversedDeliveries(path: string, config: ResolvedConfig, identity: AttemptIdentity) {
  const proof = await rollbackEvidence(config), db = openSqliteLedgerReadOnly(path, config.storage.sqlite);
  try {
    const rows = ledgerTransaction(db, () => readDeliveryReceipts(db, CURRENT_LEDGER_VERSION, undefined, identity, proof), { mode: 'read' });
    return new Set([...rows.values()].flat().flatMap(({ identity: id, receipt, superseded }) =>
      id && sameAttemptIdentity(id, identity) && receipt.commandId && (receipt.state === 'rolled-back' && 'application' in receipt && receipt.application === 'working-tree'
        || receipt.state === 'delivered' && superseded) ? [receipt.commandId] : []));
  } finally { db.close(); }
}
