import { z } from 'zod';
import { attemptIdentitySchema, counterSchema, identitySchema, sameAttemptIdentity, type AttemptIdentity, type RunSnapshot } from '#domain/index.js';
import { cancellationDeliverySchema } from '#engine/core/cancellation-delivery/index.js';
import { workerStopReasonSchema } from '#engine/core/worker-observation/index.js';
import { measureTaskOccupancy } from '#engine/core/scheduling/index.js';

const delivery = cancellationDeliverySchema.unwrap().pick({ state: true, attempts: true, lastOutcome: true }).extend({
  claimUntil: counterSchema.nullable(), nextEligibleAt: counterSchema.nullable(),
}).strict().readonly();
/** Inspection only. No token, command, raw output, worker file or process control handle. */
export const runObservationSchema = z.strictObject({
  schemaVersion: z.literal(1), scopeId: identitySchema, runId: identitySchema, revision: counterSchema,
  observedAt: counterSchema, stopReason: workerStopReasonSchema,
  attempts: z.array(z.strictObject({
    identity: attemptIdentitySchema, current: z.boolean(), reservedAtMs: counterSchema.nullable(),
    slot: z.enum(['held', 'released', 'unknown']), delivery: delivery.nullable(),
    stopReason: workerStopReasonSchema, terminalRecorded: z.boolean(), prevented: z.boolean(),
    grantedAtMs: counterSchema.nullable(), warnAfterMs: counterSchema.nullable(), receivedAt: counterSchema.nullable(),
    freshness: z.enum(['fresh', 'stale', 'future', 'unknown']), silent: z.boolean().nullable(),
  }).readonly()).readonly(),
}).readonly();
export type RunObservation = z.infer<typeof runObservationSchema>;

/** Read the journal through its versioned contract, never treat absence as a completed delivery. */
export function projectRunDelivery(identity: AttemptIdentity, input: unknown, maximum: number) {
  const parsed = cancellationDeliverySchema.safeParse(input);
  if (!parsed.success || !Number.isSafeInteger(maximum) || parsed.data.attempts > maximum || !sameAttemptIdentity(identity, parsed.data.identity)) return null;
  const { state, attempts, lastOutcome, claimUntil, nextEligibleAt } = parsed.data;
  if ((state === 'terminal') !== (lastOutcome === 'terminal') || (state === 'prevented') !== (lastOutcome === 'prevented')) return null;
  return delivery.parse({ state, attempts, lastOutcome, claimUntil: state === 'claimed' ? claimUntil : null,
    nextEligibleAt: state === 'queued' ? nextEligibleAt : null });
}

/** A reservation receipt proves this binding. The pool's own per-task rule owns execution occupancy. */
export function runExecutionSlot(snapshot: RunSnapshot, identity: AttemptIdentity, reservedAtMs: number | null) {
  if (reservedAtMs === null) return 'unknown';
  const task = snapshot.progress.find(row => row.taskId === identity.taskId);
  if (task && snapshot.bindings.some(row => sameAttemptIdentity(row.identity, identity)))
    return measureTaskOccupancy([task]).execution ? 'held' : 'released';
  return snapshot.previousBindings?.some(row => sameAttemptIdentity(row.identity, identity)) ? 'released' : 'unknown';
}

/** Why a non-terminal Run is not progressing; `none` only when it is progressing normally. */
export const RUN_BLOCKER_CODES = Object.freeze(['parked', 'awaiting-decision', 'none', 'waiting-resource-slot', 'waiting-pool-slot', 'waiting-execution-slot', 'pool-held', 'waiting-dependency',
  'waiting-scope-conflict', 'awaiting-approval', 'worker-running', 'worker-silent', 'worker-stale-heartbeat', 'worker-exited-unevaluated', 'evaluation-not-ready',
  'evaluation-unknown', 'unresolved-effect', 'cancellation-pending', 'not-admitted', 'unknown'] as const);
export const RUN_STATES = Object.freeze(['progressing', 'waiting', 'blocked', 'accepted', 'failed', 'cancelled', 'parked', 'incomplete'] as const);
