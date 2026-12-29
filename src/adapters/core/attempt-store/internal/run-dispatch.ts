import { decodeLedgerRunSnapshot, quotaHeldTasks } from '#adapters/core/sqlite-ledger/index.js';
import type { DatabaseSync } from 'node:sqlite';
import { readRunHold, observeRunAttempt, sameAttemptIdentity, type RunSnapshot, type AttemptIdentity, type AttemptSnapshot, type RunLifecycleTiming } from '#domain/index.js';
import { type DispatchRecord, DispatchError, RunStoreError, runExecutionPolicySchema } from '#engine/index.js';
import { readRunBoundDispatch, releaseHeldExits, SqliteExecutionPools, settleBoundAttempt } from '#adapters/core/run-store/index.js';
/** All methods run inside the dispatch journal's write transaction. */
export class SqliteRunDispatch {
  constructor(private readonly db: DatabaseSync) {}
  private read(identity: AttemptIdentity) {
    const row = this.db.prepare('SELECT revision,snapshot,policy FROM runs WHERE scope_id=? AND run_id=?').get(identity.scopeId, identity.runId);
    if (!row) throw new DispatchError('DISPATCH_NOT_ADMITTED');
    const corrupt = () => new DispatchError('DISPATCH_CORRUPT'), run = decodeLedgerRunSnapshot(row.snapshot, identity.scopeId, identity.runId, corrupt);
    const binding = run.bindings.find(value => value.identity.taskId === identity.taskId);
    if (run.revision !== row.revision) throw corrupt();
    if (!binding || !sameAttemptIdentity(binding.identity, identity)) throw new DispatchError('DISPATCH_NOT_ADMITTED');
    return { run, binding, policy: row.policy };
  }
  admit(identity: AttemptIdentity, now: number, restart?: () => void): void {
    const { run, binding, policy } = this.read(identity);
    if (run.state.kind === 'parked' && run.state.reason === 'progression-failed' && run.state.failureCode === 'NATIVE_WORKER_RESERVATION_EXPIRED') throw new DispatchError('DISPATCH_NOT_ADMITTED');
    if (readRunHold(run.state) || run.cancelRequested || run.progress.find(task => task.taskId === identity.taskId)?.phase !== 'active') throw new DispatchError('DISPATCH_NOT_ADMITTED');
    if (binding.restartReceipt) {
      if (!restart) throw new DispatchError('DISPATCH_NOT_ADMITTED');
      restart();
    }
    if (quotaHeldTasks(this.db, run, now).includes(identity.taskId)) throw new RunStoreError('RUN_POOL_HELD');
    try {
      const parsed = runExecutionPolicySchema.parse(JSON.parse(String(policy)));
      new SqliteExecutionPools(this.db).assertAvailable(parsed.poolId, 0);
    } catch { throw new DispatchError('DISPATCH_NOT_ADMITTED'); }
  }
  enrichExit(record: DispatchRecord): void {
    const { run } = readRunBoundDispatch(this.db, record.request.identity);
    const released = releaseHeldExits(this.db, run, record);
    if (released !== run) this.write(run, { ...released, revision: run.revision + 1 });
  }
  project(attempt: AttemptSnapshot, timing: RunLifecycleTiming, record: DispatchRecord): void {
    const { run, binding } = this.read(attempt.identity);
    if (binding.observedRevision === attempt.revision) {
      if (binding.observedKind !== attempt.lastObservation?.result.kind) throw new DispatchError('DISPATCH_CORRUPT');
      return;
    }
    const observed = observeRunAttempt(run, run.revision, attempt);
    // finishDispatch is the terminal write: a cancel-requested worker that has now exited settles to `cancelled` in the same transaction.
    const snapshot = (run.cancelRequested || attempt.cancelRequested) && attempt.lastObservation?.result.kind === 'exited'
      ? settleBoundAttempt(observed, attempt, 'exited', timing).run : observed;
    this.write(run, releaseHeldExits(this.db, snapshot, record));
  }
  private write(run: RunSnapshot, snapshot: RunSnapshot) {
    const written = this.db.prepare('UPDATE runs SET list_v1=NULL,revision=?,snapshot=? WHERE scope_id=? AND run_id=? AND revision=?')
      .run(snapshot.revision, JSON.stringify(snapshot), run.identity.scopeId, run.identity.runId, run.revision);
    if (written.changes !== 1) throw new DispatchError('DISPATCH_CONFLICT');
  }
}
