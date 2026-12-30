import { createHash } from 'node:crypto';
import { isAiPrincipal, sameAttemptIdentity, TargetQueueError, type AttemptIdentity, type TargetBinding, type TargetQueueRecord, type VerifiedPrincipal } from '#domain/index.js';
import { isCodedError } from '#platform/index.js';
import limits from './delivery-ask-limits.json' with { type: 'json' };
import type { deliveryParts } from './delivery-ask.js';
import { deliverUnderPermit, type QueuePermit } from './permit-execution.js';
import { targetQueueKey } from './queue-key.js';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
type SentenceResult = 'delivered' | 'queued' | 'checking' | 'pending' | 'ready' | 'work-class' | 'waiting' | 'sensitive' | 'declined' | 'refused' | 'blocked' | 'unknown' | 'unconfigured';
export type DeliverySentence = (ids: readonly string[], signal: AbortSignal) => Promise<readonly (readonly SentenceResult[])[]>;
export type SentencePart = Readonly<{ identity: AttemptIdentity; unknown: boolean; revision: number; outputDigest: string; sensitive?: boolean; previous?: boolean; paths: readonly string[] }>;
type Ticket = Parameters<typeof deliverUnderPermit>[1];
type Context = Ticket['context'] & { target: { current?(): Promise<TargetBinding> }; accepted(identity: AttemptIdentity): Promise<{ acceptedRevision: number; outputDigest: string }> };
export interface SentencePorts<C> {
  sentenceParts?(context: C, scopeId: string, prefix: string | null): Promise<readonly SentencePart[]>;
  acceptSentence?(context: C, part: SentencePart, commandId: string): Promise<void>;
  sentenceEffects?(context: C, consent: () => Promise<void>): ReturnType<Ticket['effects']>;
}

export function bindDeliverySentence<C extends Context, Peer extends { pid: number; uid: number }>(ports: SentencePorts<C> & {
  snapshot(): Promise<readonly TargetQueueRecord[]>;
  isMcp(peer: Peer): boolean;
  captureProcess(pid: number, uid: number): Promise<{ processStart: string; terminal: string } | null>;
  withScope<T>(scopeId: string, peer: Peer, readOnly: boolean, work: (c: C) => Promise<T>): Promise<T>;
  permit?(context: C): Promise<QueuePermit>;
}, lock: <T>(key: string, work: () => Promise<T>, by: 'request') => Promise<T>, parts: ReturnType<typeof deliveryParts>, deliveryOrder: (words: string) => { run: string | null } | null,
  answered: (key: string) => boolean) {
  const resume = async (c: C, record: TargetQueueRecord, permit: QueuePermit | undefined, begin?: () => void) => {
    const { identity, commandId } = record.request;
    const sealedOrder = permit?.ordered?.(record, c.principal);
    if (!permit?.sentence || !ports.sentenceEffects || !sealedOrder) return null;
    try {
      return await parts.deliver(identity, start => deliverUnderPermit(permit, { sealedOrder, begin: () => { begin?.(); start(); },
        context: c, scopeId: identity.scopeId, commandId, pending: [record], effects: consent => ports.sentenceEffects!(c, consent) }));
    } catch (error) {
      if (!isCodedError(error, 'WORK_PERMIT_HOLD') || c.app.current(record).state !== 'awaiting-confirmation') throw error;
      c.app.transition(record, { state: 'parked', reason: 'WORK_PERMIT_HOLD' });
      return null;
    }
  };
  /** Capture before the model runs. A tool argument can neither select a patch nor manufacture this closure. */
  const capture = async (scopeId: string, peer: Peer, person: VerifiedPrincipal, words: string, turnId: string): Promise<DeliverySentence | null> => {
    const order = deliveryOrder(words);
    if (!order || ports.isMcp(peer) || isAiPrincipal(person) || person.assurance !== 'os-user' || !person.scopeIds.includes(scopeId)) return null;
    const live = () => ports.captureProcess(peer.pid, peer.uid), witness = await live();
    if (!witness) return null;
    const expiresAt = Date.now() + limits.orderMaxMs;
    const wordsDigest = sha256(words), orderDigest = sha256(JSON.stringify([scopeId, person.id, turnId, wordsDigest]));
    const rows = (await ports.snapshot()).filter(row => row.request.identity.scopeId === scopeId && row.request.operation !== 'rollback');
    const { target, fresh, revision } = await ports.withScope(scopeId, peer, false, async c => ({
      target: await c.target.current?.(), fresh: await ports.sentenceParts?.(c, scopeId, order.run) ?? [], revision: c.document.revision }));
    const items = [...rows, ...fresh.filter(part => !rows.some(row => sameAttemptIdentity(row.request.identity, part.identity)))];
    let used = false;
    return async (ids, signal) => {
      if (used || ports.isMcp(peer) || order.run && (ids.length !== 1 || !ids[0]!.startsWith(order.run))) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
      used = true;
      const results = new Map<string, SentenceResult[]>();
      for (const item of items) {
        const identity = 'request' in item ? item.request.identity : item.identity, { runId } = identity;
        if (!target || !ids.includes(runId) || signal.aborted) continue;
        let status: SentenceResult, begun = false;
        try {
          status = await lock(targetQueueKey(target), () => ports.withScope(scopeId, peer, false, async (c): Promise<SentenceResult> => {
            const permit = await ports.permit?.(c), current = await live(), { principal } = c;
            if (Date.now() >= expiresAt || !permit?.sentence || !current || current.processStart !== witness.processStart || current.terminal !== witness.terminal
              || isAiPrincipal(principal) || principal.id !== person.id || principal.subject !== person.subject || principal.issuer !== person.issuer
              || revision !== c.document.revision || JSON.stringify(target) !== JSON.stringify(await c.target.current?.())) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
            signal.throwIfAborted();
            const patch = 'request' in item ? item.request : item;
            if (!permit.declinedDelivery) return 'blocked';
            if (permit.declinedDelivery(identity, targetQueueKey(target), patch.outputDigest)) return 'declined';
            let record: TargetQueueRecord;
            if ('request' in item) {
              const row = await c.app.inspect(scopeId, item.request.commandId, principal);
              if (!row || row.key !== targetQueueKey(target) || JSON.stringify(row.request) !== JSON.stringify(item.request)
                || item.candidate && row.candidate?.candidateDigest !== item.candidate.candidateDigest
                || item.verification && row.verification?.evidenceReceipt !== item.verification.evidenceReceipt) return 'blocked';
              if (permit.ordered?.(row, principal)) {
                if (row.state === 'verifying') return 'checking';
                if (row.state === 'awaiting-confirmation') return 'ready';
                if (row.state === 'queued' || row.state === 'revalidating') return 'pending';
              }
              record = row;
            } else {
              if (item.previous) return 'blocked';
              if (item.sensitive) return 'sensitive';
              if (!permit.checkOrder || (await c.accepted(identity)).outputDigest !== item.outputDigest) return 'blocked';
              await permit.checkOrder(identity, principal, target.target.id, revision, item.paths);
              const commandId = sha256(JSON.stringify([orderDigest, identity])), submittedAt = Date.now();
              signal.throwIfAborted();
              if (item.unknown) {
                if (!ports.acceptSentence) return 'blocked';
                await ports.acceptSentence(c, item, sha256(commandId));
              }
              const accepted = await c.accepted(identity);
              if (accepted.outputDigest !== item.outputDigest) return 'blocked';
              record = await c.app.submit({ schemaVersion: 1, commandId, identity, target, ...accepted, submittedAt, deadline: submittedAt + c.config.targetQueue.ttlMs,
                actor: { id: person.id, issuer: person.issuer, subject: person.subject }, payloadDigest: orderDigest, policyRevision: revision }, principal);
              if (record.request.commandId !== commandId) return 'blocked';
            }
            if (!['queued', 'revalidating', 'verifying', 'awaiting-confirmation'].includes(record.state)) return 'blocked';
            signal.throwIfAborted();
            if (Date.now() >= Math.min(expiresAt, record.request.deadline)) return 'blocked';
            await permit.sentence(record, principal, { wordsDigest, orderDigest, expiresAt });
            if (record.state !== 'awaiting-confirmation' || c.queue.head(record.key)?.ordinal !== record.ordinal || answered(record.key)) return 'queued';
            const execution = await resume(c, record, permit, () => { begun = true; });
            return execution?.settledPrefix === 1 ? 'delivered' : execution?.items[0]?.state === 'unknown' ? 'unknown' : 'blocked';
          }), 'request');
        } catch (error) {
          const reason = isCodedError(error, 'WORK_PERMIT_HOLD') && error.params?.['reason'];
          status = begun ? 'unknown' : reason === 'sensitive' || reason === 'work-class' || reason === 'declined' || reason === 'refused' ? reason : isCodedError(error, 'ADOPTION_VERIFICATION_NOT_CONFIGURED') ? 'unconfigured' : 'blocked';
        }
        const done = results.get(runId) ?? [];
        done.push(status); results.set(runId, done);
        if (status === 'unknown') break;
      }
      return ids.map(id => results.get(id) ?? ['waiting']);
    };
  };
  return { capture, resume };
}
