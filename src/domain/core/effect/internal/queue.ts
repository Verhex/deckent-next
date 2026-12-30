import { z } from 'zod';
import { attemptIdentitySchema, sameAttemptIdentity } from '#domain/core/attempt/index.js';
import { CodedError, counterSchema, identitySchema, clientCommandIdSchema } from '#domain/core/primitives/index.js';
import { targetBindingSchema, candidateBindingSchema, candidateEvidenceSchema } from './candidate.js';
const digest = z.string().regex(/^[a-f0-9]{64}$/);
/** A typed error code (never a message or an arbitrary error text). */
export const queueReasonSchema = z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/);
const actor = z.strictObject({ id: identitySchema, issuer: identitySchema, subject: identitySchema }).readonly();
type QueueActor = z.infer<typeof actor>;
/** D2b (owner 2026-10-18): a human's explicit per-Run delivery intent, set only on that human's own enqueue (one Run = identity.runId, one
 * target = target). Under it the service may re-attempt this ticket's task once the target base advanced and enqueue the re-attempt for the
 * same two human cards. Additive and optional: absent keeps the human-only requeue. */
export const queueDeliveryIntentSchema = z.literal('service-reattempt');
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). D1a lineage of a service-enqueued re-attempt: the ticket it replaces, the human intent ticket it acts under, its count and typed cause.
 * `approvedBy` is the delegating human; the ticket's actor is that human's service principal (provenance, never a policy principal). */
export const queueReattemptSchema = z.strictObject({ sourceCommandId: identitySchema, intentCommandId: identitySchema, count: counterSchema.positive(),
  cause: queueReasonSchema, approvedBy: actor }).readonly();
/** The service principal acting for one delegating human; it mirrors the MCP derivation and never verifies as a human. */
export const queueServiceActor = (approver: QueueActor): QueueActor =>
  Object.freeze({ id: identitySchema.parse(`${approver.id}/service`), issuer: identitySchema.parse(`${approver.issuer}/service`), subject: approver.subject });
/** D2b (owner 2026-10-18) Run delivery intent: the service submits (or re-queues) an accepted Attempt of the Run whose human-approved
 * proposal carries the intent, as the granting human's service principal. `intentRef` names that Run's approved proposal; `requeue` is
 * the bounded lineage of a re-queue after a pre-effect stop (`parked` without a started effect, or `expired`), typed by cause. */
export const queueDelegationSchema = z.strictObject({ intentRef: z.strictObject({ runId: identitySchema, proposalId: identitySchema, digest }).readonly(), grantedBy: actor,
  requeue: z.strictObject({ sourceCommandId: identitySchema, count: counterSchema.positive(), cause: z.enum(['parked', 'expired']), reason: queueReasonSchema.optional() }).readonly().optional(),
}).readonly();
const sameActor = (a: QueueActor, b: QueueActor) => a.id === b.id && a.issuer === b.issuer && a.subject === b.subject;
export const targetQueueRequestSchema = z.strictObject({ schemaVersion: z.literal(1), commandId: clientCommandIdSchema,
  operation: z.enum(['delivery', 'rollback']).optional(), sourceCommandId: identitySchema.optional(), replacesCommandId: identitySchema.optional(), identity: attemptIdentitySchema, target: targetBindingSchema, actor, payloadDigest: digest, policyRevision: identitySchema,
  outputDigest: digest, acceptedRevision: counterSchema, submittedAt: counterSchema, deadline: counterSchema,
  deliveryIntent: queueDeliveryIntentSchema.optional(), reattempt: queueReattemptSchema.optional(), delegation: queueDelegationSchema.optional() })
  .refine(value => value.deadline > value.submittedAt && ((value.operation === 'rollback') === (value.sourceCommandId !== undefined)), 'QUEUE_EXPIRED')
  // A re-attempt exists only under an intent, as a delivery, by the approver's service principal; a rollback never carries an intent.
  .refine(value => (!value.deliveryIntent || value.operation !== 'rollback') && (!value.reattempt || (value.deliveryIntent !== undefined
    && value.replacesCommandId === undefined && sameActor(value.actor, queueServiceActor(value.reattempt.approvedBy)))), 'QUEUE_AUTHORITY_REQUIRED')
  // A delegated ticket is a delivery of the intent's own Run, by the grantor's service principal, under the re-attempt intent, never a lineage hop.
  .refine(value => !value.delegation || (value.deliveryIntent !== undefined && value.operation !== 'rollback' && !value.reattempt && value.replacesCommandId === undefined
    && value.delegation.intentRef.runId === value.identity.runId && sameActor(value.actor, queueServiceActor(value.delegation.grantedBy))), 'QUEUE_AUTHORITY_REQUIRED').readonly();
export type TargetQueueRequest = z.infer<typeof targetQueueRequestSchema>;
/** The human whose authority a ticket's background work uses: the delegating human of a re-attempt, otherwise the submitting actor. */
export const queueApprover = (request: Pick<TargetQueueRequest, 'actor' | 'reattempt' | 'delegation'>): QueueActor =>
  request.delegation?.grantedBy ?? request.reattempt?.approvedBy ?? request.actor;
/** Two requests for one delivery: the same accepted Attempt, for the same person. The caller compares the target by its queue key; a rollback is its own act. */
export const sameQueueDelivery = (a: TargetQueueRequest, b: TargetQueueRequest): boolean => a.operation !== 'rollback' && b.operation !== 'rollback'
  && sameAttemptIdentity(a.identity, b.identity) && sameActor(queueApprover(a), queueApprover(b));
export const targetQueueStateSchema = z.enum(['queued', 'revalidating', 'verifying', 'awaiting-confirmation', 'publishing', 'adopting',
  'reconciling', 'cancelled', 'expired', 'parked', 'settled']);
export const targetQueueOutcomeSchema = z.enum(['adopted', 're-prepared+adopted', 'conflict-needs-reattempt', 'verification-failed', 'target-protected', 'stale-refused']);
export const targetQueueRecordSchema = z.strictObject({ schemaVersion: z.union([z.literal(1), z.literal(2)]), request: targetQueueRequestSchema,
  /** Migrated on the first independent preparation or pass. Original tickets and immutable events retain their v1 encoding. */
  schedule: z.strictObject({ generation: counterSchema.positive(), passed: counterSchema, role: z.enum(['normal', 'probe', 'first']) }).readonly().optional(),
  key: digest, ordinal: counterSchema.positive(), revision: counterSchema, state: targetQueueStateSchema,
  ownerInstance: identitySchema.nullable(), epoch: counterSchema, leaseDeadline: counterSchema.nullable(),
  candidate: candidateBindingSchema.nullable(), verification: candidateEvidenceSchema.nullable(), batchDigest: digest.nullable(),
  effectCommandIds: z.array(identitySchema), evidenceRefs: z.array(digest), outcome: targetQueueOutcomeSchema.nullable(),
  /** Additive (BENIMSEME-DEPO-KIMLIGI): the typed code of the failure an effect stopped on, or why a started ticket parked as not applied. */
  reason: queueReasonSchema.nullable().optional(),
  /** A typed order displaced this ticket. Only its wait can grow, never an issued card or order. */
  deferredDeadline: counterSchema.optional(),
  /** Additive: when this ticket's verification began (ms), written once with `verifying`; absent on a ticket from before it, whose bound counts from `submittedAt`. */
  verifyingSince: counterSchema.optional() }).refine(row => (row.schemaVersion === 2) === !!row.schedule).readonly();
export type TargetQueueRecord = z.infer<typeof targetQueueRecordSchema>;
export const queueTicketDeadline = (record: TargetQueueRecord) => record.deferredDeadline ?? record.request.deadline;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type TargetQueueState = z.infer<typeof targetQueueStateSchema>;
export type TargetQueueOutcome = z.infer<typeof targetQueueOutcomeSchema>;
export class TargetQueueError extends CodedError {
  constructor(override readonly code: 'QUEUE_CONFLICT' | 'QUEUE_CAPACITY' | 'QUEUE_TARGET_BUSY' | 'QUEUE_CORRUPT' | 'QUEUE_AUTHORITY_REQUIRED'
    | 'QUEUE_RECOVERY_REQUIRED' | 'QUEUE_CONFIRMATION_REQUIRED' | 'QUEUE_EXPIRED' | 'QUEUE_REQUEUE_EXHAUSTED' | 'DELIVERY_CONFIRMATION_DECLINED',
    /** BeUser DR2-06: display facts of a target-branch refusal (`reason`, `ref`); never a decision input. */
    override readonly params?: Readonly<Record<string, string>>) { super(code); this.name = 'TargetQueueError'; }
}
/** D2b: the typed cause under which the service may re-queue a delegated ticket: a stop before any effect started, never a refusal. */
export function queueRequeueCause(record: Pick<TargetQueueRecord, 'state' | 'batchDigest'>): 'parked' | 'expired' | null {
  return record.state === 'expired' ? 'expired' : record.state === 'parked' && record.batchDigest === null ? 'parked' : null;
}
/** Why the service took a waiting ticket back: its candidate no longer stands on the target as it is now, so a yes could only be refused. */
export const QUEUE_BASE_MOVED = 'QUEUE_BASE_MOVED';
/** Why a ticket stopped with the one ahead of it: that one left the queue, and this one was prepared, or about to be, on its change. Unlike a moved target it adds no re-queue. */
export const QUEUE_AHEAD_REMOVED = 'QUEUE_AHEAD_REMOVED';
/** How many re-queues a stopped delegated ticket's lineage may have: `requeueMax`, plus one for each stop because the target moved, at most `revalidations` of those.
 * So one move does not use up the re-queues, and a target that keeps moving still ends. Read from the stopped tickets themselves, never from a request.
 * Each earlier ticket counts one less; stored tickets that do not are damaged: the walk ends and nothing is re-queued for them, so the delivery is its person's. */
export function queueRequeueBound(stopped: TargetQueueRecord, limits: Readonly<{ requeueMax?: number | undefined; revalidations?: number | undefined }>, load: (commandId: string) => TargetQueueRecord | null | undefined): number {
  const max = limits.requeueMax ?? 0; if (!max) return 0;
  let moved = 0, row: TargetQueueRecord | null | undefined = stopped;
  while (row) {
    if (row.state === 'parked' && row.reason === QUEUE_BASE_MOVED) moved++;
    const requeue: Readonly<{ sourceCommandId: string; count: number }> | undefined = row.request.delegation?.requeue, source: TargetQueueRecord | null | undefined = requeue ? load(requeue.sourceCommandId) : null;
    if (requeue && source && (source.request.delegation?.requeue?.count ?? 0) >= requeue.count) return 0;
    row = source;
  }
  return max + Math.min(moved, limits.revalidations ?? 0);
}
export function queueTerminal(state: TargetQueueState): boolean {
  return ['cancelled', 'expired', 'parked', 'settled'].includes(state);
}
/** Unknown is never skipped or expired; recovery needs physical custody, not a lease's wall-clock age. */
export function queueNextState(previous: Pick<TargetQueueRecord, 'state'>, state: TargetQueueState): void {
  const transitions: Readonly<Record<TargetQueueState, readonly TargetQueueState[]>> = {
    queued: ['revalidating', 'cancelled', 'expired', 'parked'], revalidating: ['verifying', 'settled', 'cancelled', 'parked', 'reconciling'],
    verifying: ['awaiting-confirmation', 'settled', 'cancelled', 'parked', 'reconciling'],
    'awaiting-confirmation': ['publishing', 'adopting', 'cancelled', 'expired', 'parked', 'reconciling'],
    publishing: ['adopting', 'reconciling'], adopting: ['settled', 'reconciling'],
    reconciling: ['reconciling', 'settled', 'parked'], cancelled: [], expired: [], parked: [], settled: [],
  };
  if (!transitions[previous.state].includes(state)) throw new TargetQueueError('QUEUE_CONFLICT');
}
