import { createHash, randomUUID } from 'node:crypto';
import type { QueueAnswer } from './queue-protocol.js';
import { targetQueueKey, type targetKeyLock } from './queue-key.js';
import type { TargetQueueStore } from './target-queue.js';
import { type AttemptIdentity, type TargetBinding, encodeCommandProjection, TargetQueueError } from '#domain/index.js';
import { DecisionCapabilityRing } from '#engine/core/authentication/index.js';
import { targetBatchDigest, type TargetBatch, type DecisionBatch, type ChallengeBatch, type SensitiveBatch } from './target-batch.js';
export interface BatchPeer {
  readonly scopeId: string; readonly sessionId: string; readonly principal: { readonly issuer: string; readonly subject: string };
  readonly peerPid: number; readonly channel: 'terminal' | 'mcp' | 'sdk' | 'ai';
}
export interface BatchTerminalWitness { readonly processStart: string; readonly terminal: string }
export interface BatchWitnessAuthority {
  /** Service derives this from SO_PEERCRED and the controlling terminal; never from request fields. */
  capture(peer: BatchPeer): Promise<BatchTerminalWitness | null>;
  sessionActive(peer: BatchPeer): Promise<boolean>;
  /** Sealed decision and capability consumption must commit before any existing effect owner is called. */
  record(peer: BatchPeer, batchDigest: string, operation: DecisionBatch['operation'], answer: 'allow' | 'decline', batch: DecisionBatch): Promise<void>;
}
interface Challenge { readonly peer: string; readonly witness: string; readonly digest: string; readonly batch: ChallengeBatch; capability?: string; readonly issuedAt: number; readonly monotonicExpiresAt: number }
/** Exact-batch, operation-separated one-use capabilities. Service restart loses them; neither TTL nor a client boolean grants consent. */
export class TargetBatchConfirmation {
  private readonly ring: DecisionCapabilityRing;
  private readonly challenges = new Map<string, Challenge>();
  constructor(private readonly authority: BatchWitnessAuthority, private readonly capacity: number, private readonly now: () => number, private readonly monotonic: () => number = now) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new TargetQueueError('QUEUE_CAPACITY');
    this.ring = new DecisionCapabilityRing('target-batch', 1, capacity);
  }
  answered(cards: ReadonlyMap<string, { batch: TargetBatch; guard?: unknown }>, key: string) {
    return [...cards.values()].some(card => card.guard && card.batch.expiresAt > this.now() && targetQueueKey(card.batch.target) === key);
  }
  // Keep unanswered capabilities until expiry. A revision change invalidates consent, never the right to decline the shown parts.
  invalidate<T extends { batch: TargetBatch; guard?: unknown }>(cards: Map<string, T>, key: string, queue: TargetQueueStore) {
    for (const [digest, { batch, guard }] of cards) if (guard && targetQueueKey(batch.target) === key
      && batch.items.some(item => queue.load(item.scopeId, item.commandId)?.revision !== item.revision)) {
      cards.delete(digest); this.challenges.delete(digest); this.ring.revoke(batch.items[0]!.scopeId, digest);
    }
  }
  private async witness(peer: BatchPeer): Promise<string> {
    if (peer.channel !== 'terminal' || !Number.isSafeInteger(peer.peerPid) || peer.peerPid < 1 || !await this.authority.sessionActive(peer))
      throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
    const witness = await this.authority.capture(peer);
    if (!witness) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
    return encodeCommandProjection('batch-terminal-witness:1', witness);
  }
  private owned(peer: BatchPeer, entry: Challenge) {
    return entry.peer === encodeCommandProjection('batch-peer:1', peer) && entry.batch.expiresAt > this.now();
  }
  /** The preview has no batch capability. Only a refusal of the displayed part can be sealed here. */
  async declinePart(peer: BatchPeer, target: TargetBinding, identity: AttemptIdentity, outputDigest: string) {
    await this.witness(peer);
    const commandId = createHash('sha256').update(encodeCommandProjection('delivery-part:1', identity)).digest('hex');
    const batch = { operation: 'deliver' as const, target, nonce: randomUUID(), items: [{ scopeId: peer.scopeId, commandId, outputDigest }] };
    await this.authority.record(peer, targetBatchDigest(batch), 'deliver', 'decline', batch);
  }
  async offer(peer: BatchPeer, batch: SensitiveBatch) {
    for (const [key, entry] of this.challenges) if (entry.batch.operation === 'deliver' && this.owned(peer, entry)) {
      this.ring.revoke(peer.scopeId, key); this.challenges.delete(key);
    }
    const capability = await this.challenge(peer, batch);
    this.challenges.get(targetBatchDigest(batch))!.capability = capability;
  }
  take(peer: BatchPeer) {
    for (const entry of this.challenges.values()) if (entry.batch.operation === 'deliver' && entry.capability && this.owned(peer, entry)) {
      const { digest, capability, batch } = entry;
      delete entry.capability;
      return { digest, capability, expiresAt: batch.expiresAt, target: batch.target.target.id, items: batch.items.map(item => item.view) };
    }
    return null;
  }
  shown(peer: BatchPeer, digest: string) {
    const entry = this.challenges.get(digest);
    return entry && !entry.capability && this.owned(peer, entry) && entry.batch.operation === 'deliver' ? entry.batch : null;
  }
  async challenge(peer: BatchPeer, batch: ChallengeBatch): Promise<string> {
    const witness = await this.witness(peer), now = this.now(), digest = targetBatchDigest(batch);
    if (batch.expiresAt <= now || batch.items.some(item => item.scopeId !== peer.scopeId)) throw new TargetQueueError('QUEUE_EXPIRED');
    for (const [key, entry] of this.challenges) if (entry.batch.expiresAt <= now) { this.challenges.delete(key); this.ring.revoke(entry.batch.items[0]!.scopeId, key); }
    if (this.challenges.size >= this.capacity) throw new TargetQueueError('QUEUE_CAPACITY');
    const frozen = JSON.parse(JSON.stringify(batch)) as ChallengeBatch;
    this.challenges.set(digest, { peer: encodeCommandProjection('batch-peer:1', peer), witness, digest, batch: frozen, issuedAt: now, monotonicExpiresAt: this.monotonic() + batch.expiresAt - now });
    return this.ring.mint({ scopeId: peer.scopeId, approvalId: digest, principal: peer.principal, peerPid: peer.peerPid, expiresAt: batch.expiresAt }, now);
  }
  /** Serialize the decision with priority changes. Removal takes the same non-reentrant lock after the no is durable. */
  async answerCard(peer: BatchPeer, card: { batch: TargetBatch; guard?: () => Promise<void> }, answer: QueueAnswer,
    target: { lock: ReturnType<typeof targetKeyLock>['lock']; queue: TargetQueueStore; park(): void; drop(): Promise<void> }) {
    let declined = false;
    try {
      await target.lock(targetQueueKey(card.batch.target), async () => {
        if (answer.answer === 'allow' && card.batch.items.some(item => target.queue.load(item.scopeId, item.commandId)?.revision !== item.revision))
          throw new TargetQueueError('QUEUE_CONFIRMATION_REQUIRED');
        card.guard = await this.answer(peer, card.batch, answer.capability, answer.answer, async sealed => {
          if (sealed) declined = true;
          else target.park();
        });
      }, 'drop');
    } finally {
      if (declined) await target.drop();
    }
  }
  /** Only the trusted terminal producer supplies the answer after showing the manifest. Public SDK/MCP have no decision producer. */
  async answer(peer: BatchPeer, batch: ChallengeBatch, capability: string, answer: 'allow' | 'decline', onDecline?: (sealed: boolean) => Promise<void>): Promise<() => Promise<void>> {
    const digest = targetBatchDigest(batch), challenge = this.challenges.get(digest);
    const witness = await this.witness(peer);
    if (challenge && (this.now() < challenge.issuedAt || this.monotonic() >= challenge.monotonicExpiresAt)) throw new TargetQueueError('QUEUE_EXPIRED');
    const evidence = { scopeId: peer.scopeId, approvalId: digest, decider: peer.principal, peerPid: peer.peerPid, capability, nowMs: this.now() };
    if (!challenge || challenge.peer !== encodeCommandProjection('batch-peer:1', peer) || witness !== challenge.witness || !this.ring.attests(evidence))
      throw new TargetQueueError('QUEUE_CONFIRMATION_REQUIRED');
    // Revoke before awaiting audit, closing two-answer races. Audit failure loses this capability and never applies an effect.
    this.ring.revoke(peer.scopeId, digest); this.challenges.delete(digest);
    try { await this.authority.record(peer, digest, batch.operation, answer, challenge.batch); }
    catch (error) { if (answer === 'decline') await onDecline?.(false); throw error; }
    if (answer === 'decline') await onDecline?.(true);
    if (answer !== 'allow') throw new TargetQueueError('DELIVERY_CONFIRMATION_DECLINED'); // only after its record: a surface may say that this no was kept
    return async () => {
      const currentWitness = await this.witness(peer);
      if (this.now() < challenge.issuedAt || this.now() >= challenge.batch.expiresAt || this.monotonic() >= challenge.monotonicExpiresAt) throw new TargetQueueError('QUEUE_EXPIRED');
      if (targetBatchDigest(batch) !== challenge.digest || currentWitness !== challenge.witness) throw new TargetQueueError('QUEUE_CONFIRMATION_REQUIRED');
    };
  }
}
