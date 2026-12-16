import { z } from 'zod';
import { counterSchema, identitySchema, inspectTaskReadiness, type RunSnapshot } from '#domain/index.js';
import { hasCapacityRoom, measureTaskOccupancy } from '#engine/core/scheduling/index.js';
import { poolOccupancySchema, type PoolHoldRecord } from './pool-hold.js';
const capacity = z.strictObject({ executionSlots: counterSchema, inFlightSlots: counterSchema }).readonly();
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const poolWaitSchema = z.strictObject({ code: z.enum(['waiting-resource-slot', 'waiting-pool-slot', 'pool-held']), poolId: identitySchema, loginCommand: z.string().optional(), stopped: z.boolean().optional(), capacity, effectiveCapacity: capacity, occupancy: poolOccupancySchema, sinceMs: counterSchema.nullable() }).readonly();
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const poolDriftSchema = z.strictObject({ code: z.literal('POOL_ADMISSION_CAPACITY_DRIFT'), poolId: identitySchema,
  source: z.enum(['admission', 'run']), requested: capacity, capacity }).readonly();
export const runPoolObservationSchema = z.strictObject({ activeDispatch: z.boolean().optional(), poolId: identitySchema, capacity, effectiveCapacity: capacity, occupancy: poolOccupancySchema,
  drift: z.array(poolDriftSchema).readonly(), waiting: z.array(z.strictObject({ taskId: identitySchema, reason: poolWaitSchema }).readonly()).readonly() }).readonly();
export type PoolWait = z.infer<typeof poolWaitSchema>;
export type PoolDrift = z.infer<typeof poolDriftSchema>;
export const taskQuotaHoldSchema = z.strictObject({ taskId: identitySchema, since: counterSchema, deadline: counterSchema, resetsAtMs: counterSchema.nullable() }).readonly();
export type TaskQuotaHold = z.infer<typeof taskQuotaHoldSchema>;
export interface RunPoolEvidence extends Pick<import('./view.js').RunView, 'exitEvidenceWaits'> {
  readonly activeDispatch?: boolean; readonly workerWaits?: readonly { taskId: string; stopped: boolean; loginCommand?: string | undefined }[]; readonly quotaHolds?: readonly TaskQuotaHold[]; readonly snapshot: RunSnapshot | null; readonly pool: { readonly poolId: string; readonly capacity: z.infer<typeof capacity>; readonly runCapacity: z.infer<typeof capacity>; readonly occupancy: z.infer<typeof poolOccupancySchema>; readonly hold: PoolHoldRecord | null; readonly admitted: boolean } | null }
export const poolCapacityDrift = (poolId: string, requested: z.infer<typeof capacity>, current: z.infer<typeof capacity>, source: PoolDrift['source']): PoolDrift | null =>
  requested.executionSlots > current.executionSlots || requested.inFlightSlots > current.inFlightSlots
    ? poolDriftSchema.parse({ code: 'POOL_ADMISSION_CAPACITY_DRIFT', poolId, source, requested: { executionSlots: requested.executionSlots, inFlightSlots: requested.inFlightSlots }, capacity: current }) : null;
/** Current snapshot evidence, never a historical refused-at time. No writes and no extra control-path work. */
export function derivePoolWait(poolId: string, current: z.infer<typeof capacity>, effective: z.infer<typeof capacity>, occupancy: z.infer<typeof poolOccupancySchema>,
  hold: { readonly state: 'held' | 'open'; readonly changedAtMs: number } | null): PoolWait | null {
  const code = hold?.state === 'held' ? 'pool-held' : !hasCapacityRoom(effective, occupancy) ? 'waiting-pool-slot' : null;
  return code ? poolWaitSchema.parse({ code, poolId, capacity: current, effectiveCapacity: effective, occupancy, sinceMs: code === 'pool-held' ? hold!.changedAtMs : null }) : null;
}
export function hasRunReservationRoom(snapshot: RunSnapshot, limit: { readonly executionSlots: number; readonly inFlightSlots: number }): boolean {
  return hasCapacityRoom(limit, measureTaskOccupancy(snapshot.progress));
}
export function observeRunPool(e: RunPoolEvidence, now: number, admission?: z.infer<typeof capacity> & { readonly poolId: string }, ceiling = Infinity) {
  const { snapshot, pool } = e, waits = new Map(e.workerWaits?.map(row => [row.taskId, row])), waiting = []; if (!snapshot || !pool) return undefined;
  const effectiveCapacity = { executionSlots: Math.min(pool.capacity.executionSlots, ceiling), inFlightSlots: Math.min(pool.capacity.inFlightSlots, ceiling) };
  const drift = [poolCapacityDrift(pool.poolId, pool.runCapacity, pool.capacity, 'run'), ...(admission?.poolId === pool.poolId ? [poolCapacityDrift(pool.poolId, admission, pool.capacity, 'admission')] : [])].filter((value): value is PoolDrift => !!value);
  const reason = derivePoolWait(pool.poolId, pool.capacity, effectiveCapacity, pool.occupancy, pool.hold);
  const eligible = snapshot.state.kind === 'running' && !snapshot.cancelRequested && pool.admitted && hasRunReservationRoom(snapshot, pool.runCapacity);
  if (eligible && (reason || waits.size)) for (const { taskId, disposition } of inspectTaskReadiness(snapshot.graph, { graphRevision: snapshot.graph.revision, now, progress: snapshot.progress })) {
    const wait = waits.get(taskId);
    if (disposition === 'ready' && (reason || wait)) waiting.push({ taskId, reason: wait ? { code: 'waiting-resource-slot', poolId: pool.poolId, capacity: pool.capacity,
      effectiveCapacity, occupancy: pool.occupancy, sinceMs: null, ...(wait.stopped ? { stopped: true, loginCommand: wait.loginCommand } : {}) } : reason });
  }
  return runPoolObservationSchema.parse({ ...(e.activeDispatch !== undefined && { activeDispatch: e.activeDispatch }), poolId: pool.poolId, capacity: pool.capacity, effectiveCapacity, occupancy: pool.occupancy, drift, waiting });
}
