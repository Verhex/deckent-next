import type { DatabaseSync } from 'node:sqlite';
import { damagedRunSlots, decodeLedgerRunSnapshot, decodeStored, requireLedgerVersion, RUN_LIST_LEDGER_VERSION, POOL_CAPACITY_LEDGER_VERSION, PREVIOUS_WORK_LEDGER_VERSION } from '#adapters/core/sqlite-ledger/index.js';
import { poolCapacityReceiptSchema, type PoolCapacityReceipt, executionPoolSchema, poolHoldRecordSchema, runExecutionPolicySchema, RunStoreError, measureTaskOccupancy, remainingCapacity, type ExecutionPool, type PoolHoldRecord } from '#engine/index.js';
/** Called within the caller's existing write transaction. Run progress is the sole occupancy truth;
 * no expiring lease or second mutable counter can silently release uncertain work.
 */
export class SqliteExecutionPools {
  constructor(private readonly db: DatabaseSync) {}
  create(input: ExecutionPool) {
    const pool = executionPoolSchema.parse(input); const encoded = JSON.stringify(pool);
    this.db.prepare('INSERT INTO execution_pools(pool_id,policy) VALUES(?,?) ON CONFLICT DO NOTHING').run(pool.poolId, encoded);
    const row = this.db.prepare('SELECT policy FROM execution_pools WHERE pool_id=?').get(pool.poolId);
    if (row?.policy !== encoded) throw new RunStoreError('RUN_POOL_CONFLICT');
    return pool;
  }
  require(poolId: string) {
    const row = this.db.prepare('SELECT policy FROM execution_pools WHERE pool_id=?').get(poolId);
    if (!row) throw new RunStoreError('RUN_POOL_REQUIRED');
    try {
      const pool = executionPoolSchema.parse(JSON.parse(String(row.policy)));
      if (pool.poolId !== poolId) throw new RunStoreError('RUN_STORE_CORRUPT');
      const receipt = this.capacityReceipt(poolId);
      return receipt ? { ...pool, capacity: receipt.next } : pool;
    } catch { throw new RunStoreError('RUN_STORE_CORRUPT'); }
  }
  capacityReceipt(poolId: string): PoolCapacityReceipt | null {
    if (requireLedgerVersion(this.db, 0) < POOL_CAPACITY_LEDGER_VERSION) return null;
    const row = this.db.prepare('SELECT record FROM execution_pool_capacities WHERE pool_id=?').get(poolId);
    if (!row) return null;
    try {
      const receipt = poolCapacityReceiptSchema.parse(JSON.parse(String(row.record)));
      if (receipt.poolId !== poolId || !receipt.changed) throw new Error();
      return receipt;
    } catch { throw new RunStoreError('RUN_STORE_CORRUPT'); }
  }
  /** An already reserved attempt takes no new slot (`requested` 0): a damaged Run's upper bound, which may exceed what it held, never stops it. */
  assertAvailable(poolId: string, requested: number): void {
    const { execution, inFlight, damaged } = this.tally(poolId), held = requested > 0 ? damaged : 0;
    if (requested > remainingCapacity(this.require(poolId).capacity, { execution: execution + held, inFlight: inFlight + held })) throw new RunStoreError('RUN_POOL_FULL');
  }
  /** Room for new work. A damaged Run keeps every slot it could hold; when those alone leave none, waiting cannot help, so the damage is the refusal. */
  available(poolId: string, ceiling = Infinity): number {
    const pool = this.require(poolId), { execution, inFlight, damaged } = this.tally(poolId);
    const capacity = { executionSlots: Math.min(pool.capacity.executionSlots, ceiling), inFlightSlots: Math.min(pool.capacity.inFlightSlots, ceiling) };
    if (damaged && remainingCapacity(capacity, { execution: damaged, inFlight: damaged }) <= 0) throw new RunStoreError('RUN_STORE_CORRUPT');
    return remainingCapacity(capacity, { execution: execution + damaged, inFlight: inFlight + damaged });
  }
  /** K5: the pool's typed hold (null = never held). A row that disagrees with its sealed record is corruption, never "open". */
  hold(poolId: string): PoolHoldRecord | null {
    const row = this.db.prepare('SELECT pool_id,revision,state,record FROM execution_pool_holds WHERE pool_id=?').get(poolId);
    if (!row) return null;
    let record: PoolHoldRecord;
    try { record = poolHoldRecordSchema.parse(JSON.parse(String(row.record))); } catch { throw new RunStoreError('RUN_STORE_CORRUPT'); }
    if (record.poolId !== row.pool_id || record.revision !== row.revision || record.state !== row.state) throw new RunStoreError('RUN_STORE_CORRUPT');
    return record;
  }
  /** Reservation-only gate: already reserved attempts still pass dispatch admission (`assertAvailable`) while held. */
  assertNotHeld(poolId: string): void {
    if (this.hold(poolId)?.state === 'held') throw new RunStoreError('RUN_POOL_HELD');
  }
  /** The exact numbers, for whoever shows them: a damaged Run's record leaves them unknown (refused), never estimated. */
  occupancy(poolId: string, observe = false): { execution: number; inFlight: number } {
    const { execution, inFlight, damaged } = this.tally(poolId, observe);
    if (damaged) throw new RunStoreError('RUN_STORE_CORRUPT');
    return { execution, inFlight };
  }
  /** The most the pool can hold now, damaged Runs included: a capacity change may never go below it. */
  occupancyBound(poolId: string): { execution: number; inFlight: number } {
    const { execution, inFlight, damaged } = this.tally(poolId);
    return { execution: execution + damaged, inFlight: inFlight + damaged };
  }
  /** Run progress is the sole occupancy truth, summed over every scope's Runs of the pool. `observe` (a read that only shows the numbers, never an
   * admission) skips closed Runs, which hold no open task by the Run contract; a Run whose list class is unreadable ('!') is still read. `damaged`: the
   * slots that Runs with an unreadable record may still hold, from their own policy row (one per task). A damaged Run
   * whose policy is unreadable too names no pool or bound: refused. */
  private tally(poolId: string, observe = false): { execution: number; inFlight: number; damaged: number } {
    let execution = 0, inFlight = 0, damaged = 0;
    const version = requireLedgerVersion(this.db, 0), open = observe && version >= PREVIOUS_WORK_LEDGER_VERSION;
    const rows = this.db.prepare(`SELECT scope_id,run_id,revision,snapshot,policy,${version >= RUN_LIST_LEDGER_VERSION ? 'list_v1' : 'NULL'} AS list_class,(CASE WHEN json_valid(policy) THEN json_extract(policy,'$.poolId') END) AS assigned_pool FROM runs` + (open ? " INDEXED BY work_active WHERE substr(list_v1,1,instr(list_v1,':')-1) NOT IN ('closed','failed') AND (" : ' WHERE (')
      + "(CASE WHEN json_valid(policy) THEN json_extract(policy,'$.poolId') END)=? OR (CASE WHEN json_valid(policy) THEN json_extract(policy,'$.poolId') END) IS NULL)").all(poolId);
    for (const row of rows) {
      let run;
      try { run = decodeLedgerRunSnapshot(row.snapshot, String(row.scope_id), String(row.run_id), undefined, value => value.revision === row.revision); }
      catch {
        const { ordering } = decodeStored(runExecutionPolicySchema, row.policy, () => new RunStoreError('RUN_STORE_CORRUPT'));
        damaged += damagedRunSlots(ordering.length, row.list_class); continue;
      }
      const occupancy = measureTaskOccupancy(run.progress);
      if (row.assigned_pool === null && (occupancy.execution > 0 || occupancy.inFlight > 0)) throw new RunStoreError('RUN_POOL_REQUIRED');
      execution += occupancy.execution; inFlight += occupancy.inFlight;
    }
    return { execution, inFlight, damaged };
  }
}
