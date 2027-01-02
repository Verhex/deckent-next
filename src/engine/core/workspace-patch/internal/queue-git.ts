import { persistedInteger, TargetQueueError, identitySchema, type TargetQueueRecord } from '#domain/index.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const queueDeliveryPrefix = 'queue-delivery-';
const hasQueueDeliveryPrefix = (value: string) => value.startsWith(queueDeliveryPrefix);
export const queueDeliveryCommandId = {
  fromDigest: (key: string) => `${queueDeliveryPrefix}${key}`,
  matches: (value: string) => hasQueueDeliveryPrefix(value) && /^[0-9a-f]{64}$/u.test(value.slice(queueDeliveryPrefix.length)),
  hasReservedPrefix: hasQueueDeliveryPrefix,
} as const;
export const queueGenerationRef = (target: string) => `refs/deckent/queue-generations/${digest(target)}`;
export const queueGenerationSchema = z.strictObject({ schemaVersion: z.literal(1), key: z.string().regex(/^[a-f0-9]{64}$/),
  owner: identitySchema, epoch: persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER) });
export interface GitQueueFence { readonly ref: string; readonly value: string }
/** Versioned names, derived from durable ticket identity. No clock/random input on replay. */
export function queueCommandIds(record: Pick<TargetQueueRecord, 'request' | 'schedule'>) {
  return queueTicketCommandIds(record.request.identity.scopeId, record.request.commandId, record.schedule?.generation);
}
/** The same names from a ticket's scope and command id alone (a read-only caller holding only the queue view, e.g. its verification Run). */
export function queueTicketCommandIds(scopeId: string, commandId: string, generation?: number) {
  const key = digest({ scopeId, commandId, generation });
  return { candidate: `queue-candidate-${key}`, delivery: queueDeliveryCommandId.fromDigest(key), adoption: `queue-adopt-${key}`,
    verificationRun: `queue-verify-${key}`, verificationCreate: `queue-create-${key}` };
}
export const queueBranchName = (ref: string) => /^refs\/heads\/[A-Za-z0-9._/-]{1,200}$/.test(ref) && !ref.includes('..') && !ref.endsWith('.')
  && ref.split('/').every(part => part && !part.startsWith('.') && !part.endsWith('.lock'));
export function assertQueueGitTarget(ref: string, registered: string | undefined, allowed: readonly string[], protectedRefs: readonly string[], checkedOut: boolean): void {
  // BeUser DR2-06: the same refusal, now naming which rule the branch failed (the rules are unchanged; the first failing one is named).
  const reason = !queueBranchName(ref) ? 'invalid' : protectedRefs.includes(ref) ? 'protected' : checkedOut ? 'checked-out' : registered !== ref ? 'not-base' : !allowed.includes(ref) ? 'not-allowed' : null;
  if (reason) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED', { reason, ref: ref.slice(0, 256) });
}
