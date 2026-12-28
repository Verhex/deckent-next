import { counterSchema, persistedInteger, TargetQueueError, targetQueueRecordSchema, targetDisplaySchema, identitySchema, attemptIdentitySchema, effectTargetRefSchema, targetQueueStateSchema, targetQueueOutcomeSchema, queueReasonSchema, queueRequeueCause, type TargetQueueRecord, type TargetDisplay } from '#domain/index.js';
import { z } from 'zod';
import { ErrorRegistry } from '#platform/index.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). `waiting-base`: no re-attempt Run yet; the service starts it once the live target base moved past the original output (a conflict against
 * an earlier candidate of the same batch waits for that candidate's adoption); `awaiting-approval`: policy asks a human to approve the
 * re-attempt Run (its normal Run-create card); `running`: the re-attempt Run works on the current base; `enqueued`: its ticket waits in the
 * queue for the same two cards; `refused`/`failed`/`exhausted`: final, a human decides. */
export const queueReattemptViewSchema = z.strictObject({ state: z.enum(['waiting-base', 'awaiting-approval', 'running', 'enqueued', 'refused', 'failed', 'exhausted']),
  count: counterSchema, bound: counterSchema.optional(), cause: queueReasonSchema,
  runId: identitySchema.optional(), commandId: identitySchema.optional(), reason: queueReasonSchema.optional() }).readonly();
export type QueueReattemptView = z.infer<typeof queueReattemptViewSchema>;
export const targetQueueViewSchema = z.strictObject({ schemaVersion: z.literal(1), commandId: identitySchema, identity: attemptIdentitySchema,
  operation: z.enum(['delivery', 'rollback']), target: effectTargetRefSchema, display: targetDisplaySchema, state: targetQueueStateSchema, outcome: targetQueueOutcomeSchema.nullable(), revision: counterSchema,
  observedAt: counterSchema, freshness: z.literal('last-known'), position: persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).nullable(),
  nextAction: z.enum(['wait-service', 'confirm-batch', 'watch-reconciliation', 'new-attempt', 'select-target', 'prepare-current', 'inspect-receipt', 'approve-run',
    'reconcile-exit', 'inspect-run']),
  responsibility: z.enum(['human', 'reconciler', 'service']), basis: z.strictObject({ observed: z.string(), effective: z.string(), candidate: z.string() }).nullable(),
  verification: z.strictObject({ phase: z.enum(['accepted', 'failed', 'pending', 'cancelled', 'unknown']), receipt: digest }).nullable(), evidenceRefs: z.array(digest),
  reason: queueReasonSchema.nullable().optional(),
  /** D1a: the service re-attempt of a base-advanced ticket under delivery intent, or why none runs (typed). Absent without an intent. */
  reattempt: queueReattemptViewSchema.optional(),
  /** D2b: submitted by the service for this human under the Run's delivery intent; `requeues` used so far of the bound. */
  delegation: z.strictObject({ grantedBy: z.strictObject({ id: identitySchema, issuer: identitySchema, subject: identitySchema }), runId: identitySchema,
    requeues: counterSchema, /** Owner 373: the system delivered it under this human's work permit; no card was answered. */ permit: z.literal(true).optional() }).optional(),
  /** K09 R10/R11: the ticket Run's worker exit-evidence state, present only when the ticket's next step, reason or outcome label would repeat the
   * work (`queueAdvisesRepeat`): 'pending' (a task of the Run awaits exit reconciliation) or 'unknown' (the Run could not be checked). A step that
   * sends a person to repeat the work becomes `reconcile-exit` or `inspect-run`; a step the service owns (its bounded re-attempt) stays. Outcome
   * and reason stay the real result; surfaces word the conflict as a fact. K09 R12/R13: a reason with a fact-only sentence carries it too
   * (`queueNeedsExitState`) without changing the step. Added within protocol v33 (not yet released). */
  exitReconciliation: z.enum(['pending', 'unknown']).optional() }).readonly();
export type QueueExitReconciliation = 'pending' | 'unknown';
/** K09 R10/R11: the one queue decision whether a ticket's guidance would repeat the work: a new attempt, a re-attempt Run to approve, a reason
 * whose sentence repeats the work (`ErrorRegistry.repeatsWork`) or the conflict outcome whose label names a new attempt. Such a ticket needs its
 * Run's exit-evidence state before it is shown. */
export const queueAdvisesRepeat = (view: { readonly nextAction?: QueueNextAction | undefined; readonly reason?: string | null | undefined;
  readonly outcome?: string | null | undefined }) => view.nextAction === 'new-attempt' || view.nextAction === 'approve-run'
  || view.outcome === 'conflict-needs-reattempt' || typeof view.reason === 'string' && ErrorRegistry.repeatsWork(view.reason);
/** K09 R12/R13: whether a ticket's view or confirmed item needs its Run's exit-evidence state: its guidance would repeat the work
 * (`queueAdvisesRepeat`), or its reason has a fact-only sentence (`ErrorRegistry.hasHeldFact`) that replaces a preparation step. Only the
 * first can change the step; the second changes the wording alone, so a reconciler- or service-owned step stays. */
export const queueNeedsExitState = (view: Parameters<typeof queueAdvisesRepeat>[0]) => queueAdvisesRepeat(view) || ErrorRegistry.hasHeldFact(view.reason);
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type QueueNextAction = 'wait-service' | 'confirm-batch' | 'watch-reconciliation' | 'new-attempt' | 'select-target' | 'prepare-current' | 'inspect-receipt' | 'approve-run'
  | 'reconcile-exit' | 'inspect-run';
/** The authorized own-ticket projection never leaks physical ordinals, other scopes or an installation-wide backlog count. */
export function projectTargetQueue(input: TargetQueueRecord, descriptor: TargetDisplay, observedAt: number, position: number | null = null, live?: QueueReattemptView, requeueMax?: number,
  exitReconciliation?: QueueExitReconciliation) {
  const record = targetQueueRecordSchema.parse(input), display = targetDisplaySchema.parse(descriptor);
  // The record alone proves an exhausted lineage; the service supplies the live state of a running one (Run and successor ticket).
  const reattempt = live ? queueReattemptViewSchema.parse(live) : record.reason === 'DELIVERY_REATTEMPT_EXHAUSTED' ? { state: 'exhausted' as const,
    count: record.request.reattempt?.count ?? 0, cause: record.request.reattempt?.cause ?? 'PATCH_BASE_ADVANCED', reason: record.reason } : undefined;
  const serviceOwned = reattempt && ['waiting-base', 'running', 'enqueued'].includes(reattempt.state), delegation = record.request.delegation;
  // D2b: a delegated ticket stopped before any effect is the service's to re-queue until the bound; then a typed terminal, owned by a human.
  // Only the service knows the bound; without it (a pure projection) the record's own state and reason stand.
  const requeue = delegation && requeueMax !== undefined && queueRequeueCause(record) ? (delegation.requeue?.count ?? 0) < requeueMax ? 'service' : 'exhausted' : null;
  if (!Number.isSafeInteger(observedAt) || observedAt < record.request.submittedAt) throw new TargetQueueError('QUEUE_CORRUPT');
  let nextAction: QueueNextAction = 'wait-service';
  if (record.state === 'reconciling') nextAction = 'watch-reconciliation';
  else if (record.state === 'awaiting-confirmation') nextAction = 'confirm-batch';
  else if (serviceOwned) nextAction = 'wait-service';
  else if (reattempt?.state === 'awaiting-approval') nextAction = 'approve-run';
  else if (record.outcome === 'conflict-needs-reattempt' || record.outcome === 'verification-failed' || (record.state === 'parked' && record.reason && record.batchDigest !== null)) nextAction = 'new-attempt';
  else if (record.outcome === 'target-protected') nextAction = 'select-target';
  else if (requeue === 'service') nextAction = 'wait-service';
  else if (record.outcome === 'stale-refused' || ['parked', 'cancelled', 'expired'].includes(record.state)) nextAction = 'prepare-current';
  else if (record.state === 'settled') nextAction = 'inspect-receipt';
  const reason = requeue === 'exhausted' ? 'QUEUE_REQUEUE_EXHAUSTED' : record.reason ?? null;
  const held = exitReconciliation && queueNeedsExitState({ nextAction, reason, outcome: record.outcome }) ? exitReconciliation : undefined;
  // K09 R10: while the Run's worker exit is unsettled, a step that would send a person to repeat the work becomes the reconcile or inspect step.
  // K09 R11: a step the service owns (its bounded re-attempt waits, runs or is enqueued) stays the service's; only the conflict's wording is held.
  // A person's own ticket that stopped before any effect is never made again by the service: only they prepare it again.
  const theirs = !delegation && !record.request.reattempt && record.state === 'parked' && record.batchDigest === null && nextAction === 'prepare-current';
  const exit = held && queueAdvisesRepeat({ nextAction, reason }) ? held : undefined;
  if (exit) nextAction = exit === 'pending' ? 'reconcile-exit' : 'inspect-run';
  const view = { commandId: record.request.commandId, identity: record.request.identity,
    operation: record.request.operation ?? 'delivery', target: record.request.target.target, display, state: record.state, outcome: record.outcome, revision: record.revision,
    observedAt, freshness: 'last-known' as const, position, nextAction,
    responsibility: exit || record.state === 'awaiting-confirmation' || (reattempt && !serviceOwned) || requeue === 'exhausted' || theirs ? 'human' as const : record.state === 'reconciling' ? 'reconciler' as const : 'service' as const,
    basis: record.candidate ? { observed: record.candidate.observedVersion, effective: record.candidate.effectiveVersion,
      candidate: record.candidate.candidateVersion } : null,
    verification: record.verification ? { phase: record.verification.phase, receipt: record.verification.evidenceReceipt } : null,
    evidenceRefs: record.evidenceRefs, reason, ...(reattempt ? { reattempt } : {}),
    ...(delegation ? { delegation: { grantedBy: delegation.grantedBy, runId: delegation.intentRef.runId, requeues: delegation.requeue?.count ?? 0 } } : {}),
    ...(held ? { exitReconciliation: held } : {}) };
  return Object.freeze({ schemaVersion: 1 as const, ...view });
}
export type TargetQueueView = z.infer<typeof targetQueueViewSchema>;
