import { ApprovalError, type ApprovalRecord, type VerifiedPrincipal } from '#domain/index.js';
import type { TrustedClock } from '#platform/index.js';
import { ApprovalApplication, approvalCommandFingerprint, type ApprovalCommand } from './application.js';
import { agentToolApprovalLeft, approvalRequestDigest } from './integrity.js';
import { SessionStanding } from './standing.js';
import type { SessionApprovalResult, SessionStandingResult } from './session-contract.js';

type Refusal = Extract<SessionStandingResult, { status: 'not-saved' }>['reason'];
type Offer = { readonly record: ApprovalRecord; readonly principal: VerifiedPrincipal; readonly peerPid: number; readonly session: string; readonly key: string;
  readonly signal: AbortSignal; readonly clock: TrustedClock; readonly started: { readonly wallMs: number; readonly monotonicMs: number };
  readonly remember: (valid: () => boolean, refused: (reason: Refusal) => void) => Promise<boolean> };
type Card = { readonly offer: Offer; valid(): boolean; reason(): Refusal; invalidate(): void; close(): void;
  readonly ended: Promise<void>; closed: boolean; claim?: { readonly fingerprint: string; readonly result: Promise<SessionApprovalResult>; readonly sampled: Promise<SessionApprovalResult>; done?: SessionApprovalResult } };
const address = (scope: string, approval: string) => `${scope}\0${approval}`;
const unknown = (): SessionStandingResult => ({ scope: 'session', status: 'unconfirmed', reason: 'result-unavailable' });
const refused = (reason: Refusal): SessionStandingResult => ({ scope: 'session', status: 'not-saved', reason });

/** Service-process owner of active offers and answer barriers; only producer-held closures can remember. No durable answer cache. */
export class SessionApprovalAnswers {
  readonly memory = new SessionStanding();
  private readonly cards = new Map<string, Card>();
  private stopped = false;
  constructor(signal?: AbortSignal) {
    if (signal?.aborted) this.stop();
    else signal?.addEventListener('abort', () => this.stop(), { once: true });
  }
  register(offer: Offer): { wait(): Promise<void>; close(): void } | null {
    const id = address(offer.record.request.scopeId, offer.record.request.approvalId);
    if (this.stopped || this.cards.has(id)) return null;
    const binding = this.memory.bind(offer.session);
    if (!binding) return null;
    let end!: () => void;
    const ended = new Promise<void>(resolve => { end = resolve; });
    const reason = (): Refusal => offer.signal.aborted ? 'cancelled' : agentToolApprovalLeft(offer.record.request.expiresAt, offer.started, offer.clock.sample()) <= 0 ? 'expired' : 'revoked';
    const valid = () => !card.closed && binding.valid() && !offer.signal.aborted && reason() !== 'expired';
    const invalidate = () => { binding.close(); end(); };
    // The original producer budget bounds the barrier; every validity check also samples both clocks.
    const sampled = offer.clock.sample(), ttl = offer.record.request.expiresAt - offer.started.wallMs;
    const timer = setTimeout(invalidate, Math.max(0, Math.min(offer.record.request.expiresAt - sampled.wallMs, ttl - (sampled.monotonicMs - offer.started.monotonicMs))));
    timer.unref();
    const card: Card = { offer, valid, reason, ended, invalidate, closed: false, close: () => {
      if (card.closed) return;
      card.closed = true; clearTimeout(timer); offer.signal.removeEventListener('abort', invalidate); invalidate();
      if (this.cards.get(id) === card) this.cards.delete(id);
    } };
    offer.signal.addEventListener('abort', invalidate, { once: true });
    this.cards.set(id, card);
    if (!valid()) { card.close(); return null; }
    return { wait: async () => { if (card.claim) await Promise.race([card.claim.result.then(() => undefined, () => undefined), ended]); }, close: card.close };
  }
  clear(session: string) { for (const card of this.cards.values()) if (card.offer.session === session) card.invalidate(); this.memory.forget(session); }
  stop() { this.stopped = true; for (const card of this.cards.values()) card.close(); this.memory.clear(); }
  /** The current card and its claim (a pending claim's one shared settle-time sample, a settled one sampled now): a request's hint for `answer`. */
  enter(command: { readonly scopeId: string; readonly approvalId: string }) { const card = this.cards.get(address(command.scopeId, command.approvalId)), claim = card?.claim; return { card, claim, joined: claim && (claim.done ? Promise.resolve(this.sample(card!, claim.done)) : claim.sampled) }; }
  async answer(command: ApprovalCommand, principal: VerifiedPrincipal, peerPid: number | null, app: ApprovalApplication, seen?: ReturnType<SessionApprovalAnswers['enter']>): Promise<SessionApprovalResult> {
    const now = this.enter(command), fingerprint = approvalCommandFingerprint('approval-command:1', command, principal), offerOf = (offer: Offer) => principal.issuer === offer.principal.issuer && principal.subject === offer.principal.subject && peerPid === offer.peerPid;
    // Answer 205: nothing is decided for or disclosed to a "this session" caller before its own current person evidence.
    const person = async () => { if ('standing' in command && !await app.personEvidence(principal)) throw new ApprovalError('AI_AUTHORITY_NON_DELEGABLE'); };
    const held = (card: Card, before: SessionApprovalResult) => before.standing.status !== 'saved' || this.memory.has(card.offer.session, card.offer.key) ? before : card.closed ? { record: before.record, standing: unknown() } : this.sample(card, before); // "saved" while memory holds it
    // No current card: the exact historical replay answers (its checks and errors); only for the observed offer's caller, same command, exact verified result, its claim adds the sample the request observed (a claim installed since: its settle-time one).
    if (!now.card) { const old = seen?.card, claim = old?.claim; await person(); const { record } = await app.decideWithSettlement(command);
      const before = old && claim?.fingerprint === fingerprint && offerOf(old.offer) ? await (seen?.claim === claim && seen.joined || claim.sampled).catch(() => null) : null;
      return !old || !before || JSON.stringify(before.record) !== JSON.stringify(record) ? { record, standing: unknown() } : (await app.assertDecidable(command), held(old, before)); }
    const card = now.card, { claim, joined } = seen?.joined && seen.card === card && seen.claim === now.claim ? seen : now; // the current card decides
    if (!offerOf(card.offer)) throw new ApprovalError('APPROVAL_DENIED');
    if (claim && joined) { if (claim.fingerprint !== fingerprint) throw new ApprovalError('APPROVAL_CONFLICT');
      await person(); const before = await joined; await app.assertDecidable(command); return held(card, before); } // the read-only final check precedes any disclosure
    // Install before any application await; exact duplicates share the whole decision + audit barrier, whose first step is the person evidence.
    const result = Promise.resolve().then(async (): Promise<SessionApprovalResult> => {
      await person(); const settled = await app.decideWithSettlement(command, undefined, (record, actor) => {
        if (!card.valid() || actor.issuer !== card.offer.principal.issuer || actor.subject !== card.offer.principal.subject
          || record.revision !== card.offer.record.revision || approvalRequestDigest(record.request) !== approvalRequestDigest(card.offer.record.request)) throw new ApprovalError('APPROVAL_INVALID');
      });
      if (settled.commit === 'replay') return { record: settled.record, standing: unknown() };
      let failure: Refusal = 'policy-changed';
      const saved = await Promise.race([card.offer.remember(card.valid, reason => { failure = reason; }), card.ended.then(() => false)]);
      return { record: settled.record, standing: saved ? { scope: 'session', status: 'saved' } : refused(card.valid() ? failure : card.reason()) };
    });
    const mine: NonNullable<Card['claim']> = card.claim = { fingerprint, result, sampled: result.then(shared => this.sample(card, mine.done = shared)) }; mine.sampled.catch(() => undefined);
    try { return this.sample(card, await result); }
    catch (error) { if (card.claim === mine) delete card.claim; throw error; }
  }
  private sample(card: Card, result: SessionApprovalResult): SessionApprovalResult {
    if (card.closed) return { record: result.record, standing: unknown() };
    if (result.standing.status !== 'saved') return result;
    return { record: result.record, standing: !card.valid() ? refused(card.reason()) : this.memory.has(card.offer.session, card.offer.key)
      ? result.standing : refused('evicted') };
  }
}
