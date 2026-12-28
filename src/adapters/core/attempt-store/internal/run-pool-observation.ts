import { resourceTaskWaits } from '#adapters/core/sqlite-model-invocation/index.js';
import type { DatabaseSync } from 'node:sqlite';
import { identitySchema, sameAttemptIdentity } from '#domain/index.js';
import { dispatchRecordSchema, RunStoreError, runExecutionPolicySchema, type RunPoolEvidence } from '#engine/index.js';
import { decodeStored, readQuotaHolds, ledgerTransaction, requireLedgerVersion, POOL_HOLD_LEDGER_VERSION } from '#adapters/core/sqlite-ledger/index.js';
import { readRunSnapshot, SqliteExecutionPools } from '#adapters/core/run-store/index.js';
/** The pool's numbers cover every Run of it. Another Run's damaged record leaves them unknown (no `pool`) here, where they are only shown: this Run's own
 * record is still read. An admission counts for itself and refuses. */
function unlessDamaged<T>(read: () => T): T | null {
  try { return read(); } catch (error) { if (error instanceof RunStoreError && error.code === 'RUN_STORE_CORRUPT') return null; throw error; }
}
/** Run, policy, pool and occupancy from a single deferred read transaction. Never persist a per-poll wait. */
export async function readRunPoolEvidence(db: DatabaseSync, scopeId: string, runId: string): Promise<RunPoolEvidence> {
  identitySchema.parse(scopeId); identitySchema.parse(runId);
  return ledgerTransaction(db, () => {
    const snapshot = readRunSnapshot(db, scopeId, runId);
    let pool: RunPoolEvidence['pool'] = null;
    const row = snapshot ? db.prepare('SELECT policy FROM runs WHERE scope_id=? AND run_id=?').get(scopeId, runId) : null;
    if (row?.policy) {
      let policy; try { policy = runExecutionPolicySchema.parse(JSON.parse(String(row.policy))); } catch { throw new RunStoreError('RUN_STORE_CORRUPT'); }
      const pools = new SqliteExecutionPools(db), admitted = requireLedgerVersion(db, 0) >= 25 && !!db.prepare('SELECT 1 FROM run_execution_intents WHERE scope_id=? AND run_id=?').get(scopeId, runId);
      pool = unlessDamaged(() => { const current = pools.require(policy.poolId); return { poolId: current.poolId, capacity: current.capacity, runCapacity: policy.capacity, occupancy: pools.occupancy(current.poolId, true), hold: requireLedgerVersion(db, 0) >= POOL_HOLD_LEDGER_VERSION ? pools.hold(current.poolId) : null, admitted }; });
    }
    // Occupancy is pool-wide. Check this Run's current active bindings in the same transaction, without reading worker output.
    // Lost attempts belong to previousBindings. Keep only the last current identity per active task.
    const active = snapshot?.state.kind === 'parked' && snapshot.state.reason === 'progression-failed'
      ? snapshot.progress.filter(task => task.phase === 'active') : [];
    const current = active.length ? new Map(snapshot!.bindings.map(({ identity }) => [identity.taskId, identity.attemptId])) : null;
    const dispatched = current ? db.prepare('SELECT 1 FROM dispatches WHERE scope_id=? AND attempt_id=?') : null;
    const activeDispatch = dispatched && current ? active.some(({ taskId }) => {
      const id = current.get(taskId); return id !== undefined && !!dispatched.get(scopeId, id);
    }) : undefined;
    const exitEvidenceWaits = [];
    if (snapshot && !snapshot.cancelRequested) {
      const evaluating = new Set(snapshot.progress.filter(t => t.phase === 'evaluating').map(t => t.taskId));
      for (const { identity, observedKind } of snapshot.bindings) {
        if (observedKind !== 'exited' || !evaluating.has(identity.taskId)) continue;
        const row = db.prepare('SELECT record FROM dispatches WHERE scope_id=? AND attempt_id=?').get(scopeId, identity.attemptId);
        if (!row) continue;
        const dispatch = decodeStored(dispatchRecordSchema, row.record, () => new RunStoreError('RUN_STORE_CORRUPT'), value => sameAttemptIdentity(value.request.identity, identity));
        if (dispatch.exitEvidenceWait) exitEvidenceWaits.push({ taskId: identity.taskId, attemptId: identity.attemptId, ...dispatch.exitEvidenceWait });
      }
    }
    return { snapshot, pool, ...(exitEvidenceWaits.length ? { exitEvidenceWaits } : {}), ...(activeDispatch !== undefined && { activeDispatch }), ...(snapshot ? { workerWaits: resourceTaskWaits(snapshot), quotaHolds: readQuotaHolds(db, snapshot, Date.now()) } : {}) };
  }, { mode: 'read' });
}
