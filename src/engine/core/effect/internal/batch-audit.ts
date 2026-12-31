import { createHash, randomUUID } from 'node:crypto';
import { TargetQueueError, type TargetQueueRecord } from '#domain/index.js';
import { AuditApplication, type AuditStore } from '#engine/core/audit/index.js';
import type { BatchPeer, BatchTerminalWitness } from './batch-confirmation.js';
import { targetQueueKey } from './queue-key.js';
import type { DecisionBatch } from './target-batch.js';
/** Failure to capture the existing terminal or seal its answer never releases an effect capability. */
export function recordTargetBatchDecision(peer: BatchPeer, digest: string, operation: DecisionBatch['operation'], answer: 'allow' | 'decline',
  witness: BatchTerminalWitness | null, store: AuditStore, integrity: ConstructorParameters<typeof AuditApplication>[1] | null, policyRevision: string, now: number, declined: readonly TargetQueueRecord[], delivery?: Extract<DecisionBatch, { operation: 'deliver' }>) {
  if (!witness || !integrity) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
  const subject = { kind: 'target-batch-decision', batchDigest: digest, operation, answer, peerPid: peer.peerPid,
    witnessDigest: createHash('sha256').update(JSON.stringify(witness)).digest('hex'),
    ...(answer === 'decline' && operation !== 'rollback' ? { declinedParts: delivery ? delivery.items.map(({ commandId, outputDigest }) => ({ commandId, outputDigest, targetKey: targetQueueKey(delivery.target) })) : declined.map(({ key, request }) => ({
      commandId: request.commandId, targetKey: key, outputDigest: request.outputDigest })) } : {}) } as const;
  return new AuditApplication(store, integrity).record({ schemaVersion: subject.declinedParts || delivery ? 6 : 1, eventId: delivery ? digest : randomUUID(), scopeId: peer.scopeId,
    principal: peer.principal, policyRevision, atMs: now, subject });
}
