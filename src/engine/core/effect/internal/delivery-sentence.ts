import { createHash } from 'node:crypto';
import { targetBatchDigest, type SensitiveBatch } from './target-batch.js';
import type { BatchPeer, TargetBatchConfirmation } from './batch-confirmation.js';
import type { QueueAnswer, SensitiveCard, SensitiveResult } from './queue-protocol.js';
import { encodeCommandProjection, isAiPrincipal, queueApprover, queueTicketDeadline, sameAttemptIdentity, TargetQueueError, type AttemptIdentity, type TargetBinding, type TargetQueueRecord, type VerifiedPrincipal } from '#domain/index.js';
import { isCodedError } from '#platform/index.js';
import limits from './delivery-ask-limits.json' with { type: 'json' };
import type { deliveryParts } from './delivery-ask.js';
import { deliverUnderPermit, dropDeclined, parkUnrecordedDecline, type QueuePermit } from './permit-execution.js';
import { targetQueueKey } from './queue-key.js';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
type SentenceResult = 'delivered' | 'queued' | 'checking' | 'pending' | 'ready' | 'work-class' | 'waiting' | 'sensitive' | 'declined' | 'refused' | 'returns' | 'blocked' | 'unknown' | 'unconfigured';
export type DeliverySentence = (ids: readonly string[], signal: AbortSignal, waiting?: (runId: string) => void) => Promise<readonly (readonly SentenceResult[])[]>;
export type SentencePart = Readonly<{ identity: AttemptIdentity; unknown: boolean; revision: number; outputDigest: string; sensitive?: boolean; previous?: boolean; details?: Pick<SensitiveCard['items'][number], 'title' | 'report' | 'added' | 'removed'>; paths: readonly string[] }>;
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
}, lock: <T>(key: string, work: () => Promise<T>, by: 'request' | 'drop') => Promise<T>, parts: ReturnType<typeof deliveryParts>, deliveryOrder: (words: string) => { run: string | null } | null,
  answered: (key: string) => boolean, confirmation: TargetBatchConfirmation) {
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
  const prepare = async (scopeId: string, peer: Peer, person: VerifiedPrincipal, words: string, turnId: string, approved?: SensitiveBatch) => {
    const order = approved ? { run: approved.prefix } : deliveryOrder(words);
    if (!order || ports.isMcp(peer) || isAiPrincipal(person) || person.assurance !== 'os-user' || !person.scopeIds.includes(scopeId)) return null;
    const live = () => ports.captureProcess(peer.pid, peer.uid), witness = await live();
    if (!witness) return null;
    const expiresAt = approved?.until ?? Date.now() + limits.orderMaxMs;
    const wordsDigest = approved?.wordsDigest ?? sha256(words), orderDigest = approved?.orderDigest ?? sha256(JSON.stringify([scopeId, person.id, turnId, wordsDigest]));
    const rows = (await ports.snapshot()).filter(row => row.request.identity.scopeId === scopeId && row.request.operation !== 'rollback');
    const { target, fresh, revision, ttl } = await ports.withScope(scopeId, peer, false, async c => ({
      target: await c.target.current?.(), fresh: await ports.sentenceParts?.(c, scopeId, order.run) ?? [], revision: c.document.revision, ttl: c.config.targetQueue.ttlMs }));
    const digest = approved && targetBatchDigest(approved);
    const items = [...rows, ...fresh.filter(part => !rows.some(row => sameAttemptIdentity(row.request.identity, part.identity)))];
    let used = false;
    return async (ids: readonly string[], signal: AbortSignal, waiting?: (runId: string) => void) => {
      if (used || ports.isMcp(peer) || !approved && order.run && (ids.length !== 1 || !ids[0]!.startsWith(order.run))) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
      used = true;
      const held: SensitiveBatch['items'][number][] = [];
      const results = new Map<string, SentenceResult[]>();
      for (const item of items) {
        const identity = 'request' in item ? item.request.identity : item.identity, { runId } = identity;
        if (!target || !ids.includes(runId) || signal.aborted) continue;
        const shown = approved?.items.find(row => row.view.runId === runId && row.view.taskId === identity.taskId);
        if (approved && !shown) continue;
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
            let record: TargetQueueRecord | undefined;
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
              if (!['queued', 'revalidating', 'verifying', 'awaiting-confirmation'].includes(row.state)) return 'blocked';
              record = row;
            }
            const part = 'request' in item ? fresh.find(p => sameAttemptIdentity(p.identity, identity)) : item;
            if (part && (!part.paths.length || part.outputDigest !== patch.outputDigest || !('request' in item) && part.previous)) return 'blocked';
            const risk = part && await permit.sensitivity?.(part.paths, !!part.sensitive);
            let sensitive: { batch: string; reason: string } | undefined;
            if (risk && part && (risk.reasons.length || shown)) {
              if (!permit.checkOrder || !permit.askSensitive || (await c.accepted(identity)).outputDigest !== part.outputDigest) return 'blocked';
              await permit.checkOrder(identity, principal, target.target.id, revision, part.paths, risk.digest, part.sensitive);
              const commandId = sha256(encodeCommandProjection('delivery-part:1', identity));
              if (approved && digest && shown && shown.commandId === commandId && shown.outputDigest === part.outputDigest && shown.reason === risk.digest
                && shown.unknown === part.unknown && approved.policyRevision === revision && JSON.stringify(approved.target) === JSON.stringify(target)) {
                sensitive = { batch: digest, reason: risk.digest };
              } else {
                await permit.askSensitive(identity, principal, revision);
                const verified = 'request' in item && item.verification?.phase === 'accepted';
                held.push({ scopeId, commandId, ...(record ? { ticket: record.request.commandId } : {}), outputDigest: part.outputDigest, reason: risk.digest, unknown: part.unknown,
                  view: { runId, taskId: identity.taskId, reasons: risk.reasons.length ? risk.reasons : ['changed'], paths: [...part.paths],
                    verification: verified ? 'accepted' : part.unknown ? 'unknown' : 'pending',
                    ...part.details ?? { title: identity.taskId, added: 0, removed: 0, report: null } } });
                return 'sensitive';
              }
            } else if (shown) return 'blocked';
            if (!('request' in item)) {
              if (item.sensitive && !sensitive) return 'sensitive';
              if (!permit.checkOrder || (await c.accepted(identity)).outputDigest !== item.outputDigest) return 'blocked';
              if (!sensitive) await permit.checkOrder(identity, principal, target.target.id, revision, item.paths);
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
            if (!record || !['queued', 'revalidating', 'verifying', 'awaiting-confirmation'].includes(record.state)) return 'blocked';
            signal.throwIfAborted();
            if (Date.now() >= Math.min(expiresAt, queueTicketDeadline(record))) return 'blocked';
            await permit.sentence(record, principal, { wordsDigest, orderDigest, expiresAt, ...(sensitive ? { sensitive } : {}) });
            const head = c.queue.head(record.key);
            if (answered(record.key)) return 'queued';
            if (head?.ordinal !== record.ordinal) {
              if (waiting && head?.state === 'awaiting-confirmation' && head.request.identity.scopeId === scopeId
                && JSON.stringify(queueApprover(head.request)) === JSON.stringify(queueApprover(record.request)) && !permit.ordered?.(head, principal))
                waiting(head.request.identity.runId);
              return 'queued';
            }
            if (record.state !== 'awaiting-confirmation') return 'queued';
            const execution = await resume(c, record, permit, () => { begun = true; });
            return execution?.settledPrefix === 1 ? 'delivered' : execution?.items[0]?.state === 'unknown' ? 'unknown' : 'blocked';
          }), 'request');
        } catch (error) {
          const reason = isCodedError(error, 'WORK_PERMIT_HOLD') && error.params?.['reason'];
          status = begun ? 'unknown' : reason === 'sensitive' || reason === 'work-class' || reason === 'declined' || reason === 'refused' || reason === 'returns' ? reason : isCodedError(error, 'ADOPTION_VERIFICATION_NOT_CONFIGURED') ? 'unconfigured' : 'blocked';
        }
        const done = results.get(runId) ?? [];
        done.push(status); results.set(runId, done);
        if (status === 'unknown') break;
      }
      const changed = !!(held.length && target && !signal.aborted);
      if (changed && target) await confirmation.offer({ scopeId, sessionId: `${witness.processStart}:${witness.terminal}`,
        principal: { issuer: person.issuer, subject: person.subject }, peerPid: peer.pid, channel: 'terminal' },
      { operation: 'deliver', orderDigest, wordsDigest, prefix: order.run, target, policyRevision: revision, items: held,
        expiresAt: Math.min(expiresAt, Date.now() + ttl), until: expiresAt });
      return { changed, results: ids.map(id => results.get(id) ?? ['waiting' as const]) };
    };
  };
  const capture = async (scopeId: string, peer: Peer, person: VerifiedPrincipal, words: string, turnId: string): Promise<DeliverySentence | null> => {
    const send = await prepare(scopeId, peer, person, words, turnId);
    return send && (async (ids, signal, waiting) => (await send(ids, signal, waiting)).results);
  };
  const deliver = async (scopeId: string, peer: Peer, person: VerifiedPrincipal, batch: SensitiveBatch): Promise<SensitiveResult> => {
    const send = await prepare(scopeId, peer, person, '', '', batch);
    if (!send) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
    const ids = [...new Set(batch.items.map(item => item.view.runId))];
    const { results, changed } = await send(ids, new AbortController().signal);
    const outcome: SensitiveResult = { changed, delivered: [], queued: [], stopped: [], unknown: [] };
    for (const [i, id] of ids.entries()) for (const result of results[i]!)
      outcome[result === 'delivered' || result === 'queued' || result === 'unknown' ? result : 'stopped'].push(id);
    return outcome;
  };
  const answer = (who: BatchPeer, peer: Peer, c: C, decision: QueueAnswer) => {
    const { principal } = c;
    const batch = confirmation.shown(who, decision.digest);
    if (!batch) return null;
    if (isAiPrincipal(principal) || principal.assurance !== 'os-user' || !principal.scopeIds.includes(who.scopeId)) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
    return lock(targetQueueKey(batch.target), () => confirmation.answer(who, batch, decision.capability, decision.answer, async sealed => {
      const tickets = { operation: batch.operation, items: batch.items.flatMap(({ scopeId, ticket }) => ticket ? [{ scopeId, commandId: ticket }] : []) };
      if (!sealed) return parkUnrecordedDecline(c, tickets);
      // Already under the target lock. Reuse the individual card's removal and refusal rules.
      if (tickets.items.length) await dropDeclined(await ports.permit?.(c), c, tickets, ports.snapshot, (_key, work) => work());
    }), 'drop').then(async guard => { await guard(); return deliver(who.scopeId, peer, principal, batch); });
  };
  return { capture, resume, answer };
}
