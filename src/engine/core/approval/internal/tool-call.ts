import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { interruptedCalls, type AgentTurnMessage, approvalRequestSchema, approvalSubject, requiresPersonProposalDecision, requiresPersonPurposeDecision, encodeCommandProjection, isEffectOpen, samePrincipalRef, ApprovalError, EffectError, type ApprovalActor, type ApprovalFacts, type ApprovalRecord, type ApprovalSubject, type ExecutionApprovalSubject, type ToolResultApprovalSubject,
  type EffectCommand, type EffectIntentApproval, type VerifiedPrincipal } from '#domain/index.js';
import { LOCALES, t, sha256, type ClockSample, type TrustedClock, type IntegrityAuthority } from '#platform/index.js';
import type { EffectApprovalGate } from '#engine/core/effect/index.js';
import type { ApprovalStore } from './store.js';
import { approvalRequestDigest, admitDecided, agentToolApprovalLeft, approvalActorRef, expireApproval, sealApproval, verifyApproval, witnessedPersonDecision } from './integrity.js';
import { undeclaredAgentToolApprovalFacts } from './assurance.js';

const placeholders = new Set(LOCALES.flatMap(locale => [t('terminal.turn.missingResult', {}, locale), t('terminal.turn.notStarted', {}, locale)]));

/** History is untrusted. Its only effect on authorization is to require a fresh decision for an uncertain repeat. */
export function uncertainToolRepeat(messages: readonly AgentTurnMessage[], digestOf: (name: string, args: Record<string, unknown>) => string) {
  const calls = new Set<string>();
  const pending = new Map<string, { name: string; argumentsJson: string }>();
  const resolved = (name: string, digest: string) => calls.delete(name + '#' + digest);
  for (const message of messages) {
    if (message.role !== 'tool') {
      pending.clear();
      for (const key of interruptedCalls(message) ?? []) calls.add(key);
      if (calls.size && message.role === 'assistant') for (const call of message.toolCalls) pending.set(call.id, call);
      continue;
    }
    const call = pending.get(message.toolCallId);
    pending.delete(message.toolCallId);
    if (!call || call.name !== message.name || !message.content.trim() || placeholders.has(message.content)
      || message.content.includes('[deckent] cleanup unverified:') || message.content.startsWith(`[deckent] ${call.name}: error=`)) continue;
    try { resolved(call.name, digestOf(call.name, JSON.parse(call.argumentsJson || '{}'))); }
    catch { /* Unreadable arguments cannot settle an earlier call. */ }
  }
  return Object.assign((name: string, digest: string) => calls.has(name) || calls.has(name + '#' + digest), { resolved });
}

type ToolCallSubject = Extract<ExecutionApprovalSubject, { kind: 'agent-tool-call' }>;
/** The action an agent tool-call approval authorizes: exactly this call of this turn, tool version, resource and arguments (C12). */
export const agentToolCallActionDigest = (scopeId: string, subject: ToolCallSubject) =>
  sha256(encodeCommandProjection('agent-tool-call:1', { scopeId, subject }));
/** The action a result approval authorizes: showing the model exactly this text of this finished call. Its own label, so no call approval has this digest. */
export const agentToolResultActionDigest = (scopeId: string, subject: ToolResultApprovalSubject) =>
  sha256(encodeCommandProjection('agent-tool-result:1', { scopeId, subject }));

/**
 * Opens (or returns the existing) pending approval of one agent tool call. Producer-only: the subject, digest and times come from the
 * engine's own turn state, never from a caller. Idempotent on the action digest, so a retried open never creates a second request.
 * Request v3 (B1): `facts` from the turn's permission cell; a producer that cannot name the cell (an MCP trust card) declares no risk,
 * and such a card needs the turn's own capability (unknown risk fails closed).
 */
export function requestAgentToolApproval(store: ApprovalStore, integrity: IntegrityAuthority, input: { readonly scopeId: string;
  readonly subject: ToolCallSubject; readonly requester: ApprovalActor; readonly policyRevision: string; readonly summary: string;
  readonly createdAt: number; readonly expiresAt: number; readonly facts?: ApprovalFacts;
  readonly origin?: Extract<ApprovalRecord['request'], { schemaVersion: 3 }>['origin']; readonly preview?: Extract<ApprovalRecord['request'], { schemaVersion: 3 }>['preview'] }): ApprovalRecord {
  return openToolCard(store, integrity, input, agentToolCallActionDigest(input.scopeId, input.subject), { schemaVersion: 3, subject: input.subject,
    facts: input.facts ?? undeclaredAgentToolApprovalFacts(input.scopeId), ...(input.preview ? { preview: input.preview } : {}), ...(input.origin ? { origin: input.origin } : {}) });
}
type ToolCard = Omit<Parameters<typeof requestAgentToolApproval>[2], 'subject' | 'facts' | 'preview' | 'origin'>;
function openToolCard(store: ApprovalStore, integrity: IntegrityAuthority, card: ToolCard, actionDigest: string, rest: object): ApprovalRecord {
  const existing = store.findToolCall(card.scopeId, actionDigest); if (existing) return verifyApproval(existing, integrity);
  const request = approvalRequestSchema.parse({ approvalId: randomUUID(), scopeId: card.scopeId, requester: card.requester, actionDigest, policyRevision: card.policyRevision, summary: card.summary.slice(0, 2048), createdAt: card.createdAt, expiresAt: card.expiresAt, ...rest });
  return verifyApproval(store.create(sealApproval({ request, revision: 0, status: 'pending', decision: null }, integrity)), integrity);
}
/** Opens (or returns) the approval to show one finished result. The record holds no text; the caller passes undeclared facts, so only the turn's own card, which shows the text, can be allowed. */
export const requestToolResultApproval = (store: ApprovalStore, integrity: IntegrityAuthority, input: ToolCard & { readonly subject: ToolResultApprovalSubject; readonly facts: ApprovalFacts }) =>
  openToolCard(store, integrity, input, agentToolResultActionDigest(input.scopeId, input.subject), { schemaVersion: 5, subject: input.subject, facts: { ...input.facts, onExpiry: 'result-not-shown' } });

export type AgentToolApprovalOutcome = 'allow' | 'deny' | 'expired' | 'cancelled';
/** Tolerance for a transient store failure while closing (attempts with a short backoff), not a policy or turn budget. */
const CLOSE_ATTEMPTS = 3, CLOSE_BACKOFF_MS = 20;

/**
 * Closes a pending request as expired. A failed transition is re-read: a terminal record means another writer settled it first and
 * that record is returned (it is authoritative). A record still pending or unreadable after the bounded attempts is
 * `APPROVAL_UNSETTLED`: a close is never reported as done when it did not happen (Astra 2092 R2).
 */
async function closeExpired(store: ApprovalStore, integrity: IntegrityAuthority, record: ApprovalRecord): Promise<ApprovalRecord> {
  let current = record;
  for (let attempt = 1; ; attempt++) {
    try { return expireApproval(store, integrity, current); } catch { /* re-read: a race or a failed write */ }
    let reread: ApprovalRecord | null;
    try { const loaded = store.load(record.request.scopeId, record.request.approvalId); reread = loaded ? verifyApproval(loaded, integrity) : null; }
    catch { reread = null; }
    if (reread && reread.status !== 'pending') return reread;
    if (attempt >= CLOSE_ATTEMPTS) throw new ApprovalError('APPROVAL_UNSETTLED');
    if (reread) current = reread;
    await new Promise(resolve => setTimeout(resolve, CLOSE_BACKOFF_MS * attempt));
  }
}

/**
 * Waits for the decision of one tool-call approval: `allow`/`deny` as decided, `expired` at its expiry, `cancelled` when the turn is
 * cancelled. An expired or abandoned request is durably closed as expired; if that close cannot be confirmed the wait throws
 * `APPROVAL_UNSETTLED` (the request then stays pending until its expiry or the service-start sweep). Nothing here permits a call
 * except a stored `allow`.
 */
export async function awaitAgentToolApproval(store: ApprovalStore, integrity: IntegrityAuthority, record: ApprovalRecord,
  clock: TrustedClock, signal: AbortSignal, pollMs = 250, started: ClockSample = clock.sample(), onPersonDenial?: (current: ApprovalRecord) => void,
  onDecided?: (current: ApprovalRecord) => void): Promise<AgentToolApprovalOutcome> {
  const { scopeId, approvalId, expiresAt } = record.request;
  const settled = (current: ApprovalRecord): AgentToolApprovalOutcome | null =>
    current.status === 'expired' ? 'expired' : current.status === 'decided' ? current.decision?.decision === 'allow' ? 'allow' : 'deny' : null;
  for (;;) {
    const loaded = store.load(scopeId, approvalId);
    const current = loaded ? verifyApproval(loaded, integrity) : null;
    if (!current) return 'expired';
    if (current.status === 'decided' && (requiresPersonProposalDecision(current.request) && !witnessedPersonDecision(current)
      || requiresPersonPurposeDecision(current.request) && !witnessedPersonDecision(current, false))) throw new ApprovalError('APPROVAL_DENIED');
    // A terminal decision is durable history, not permission to consume an allow after expiry or cancellation.
    if (signal.aborted) { if (current.status === 'pending') await closeExpired(store, integrity, current); return 'cancelled'; }
    // The producer passes its creation sample so preview/persistence time also spends the original TTL.
    const left = agentToolApprovalLeft(expiresAt, started, clock.sample());
    if (left <= 0) { if (current.status === 'pending') await closeExpired(store, integrity, current); return 'expired'; }
    const stored = settled(current);
    if (stored) {
      if (current.status === 'decided' && current.decision?.decision === 'deny' && witnessedPersonDecision(current)
        && current.decision.requestDigest === approvalRequestDigest(current.request)) onPersonDenial?.(current);
      if (current.status === 'decided') onDecided?.(current); // The one verified record the answer came from
      return stored;
    }
    await new Promise<void>(resolve => {
      const timer = setTimeout(done, Math.max(1, Math.min(pollMs, left)));
      function done() { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); }
      signal.addEventListener('abort', done, { once: true });
    });
  }
}

/**
 * KG4 F1 (X3): every producer's side of one requested tool-call approval. An allow is re-decided by policy now (`recheck`; a deny is the policy's
 * refusal, `refused` records it, the owner's settlement stays `allow`), then is `cancelled` or `expired` when the call was cancelled or the request
 * budget spent meanwhile; only a usable allow is `allowed`. `settled` hears the outcome once (`unsettled`: the wait failed). APPROVER-NOTE: a note comes only with the owner's own decision.
 */
export async function settleAgentToolApproval(store: ApprovalStore, integrity: IntegrityAuthority, record: ApprovalRecord, clock: TrustedClock, signal: AbortSignal, started: ClockSample,
  steps: { personDenied?(proof: { approvalId: string; actionDigest: string; subject: ApprovalSubject }): void; decided?(record: ApprovalRecord): void; recheck?(): Promise<boolean>; refused?(): void; allowed?(approval: NonNullable<AgentToolCallAdmission['approval']>): void; settled?(outcome: AgentToolApprovalOutcome | 'unsettled'): void }) {
  let settlement: AgentToolApprovalOutcome | 'unsettled' = 'unsettled';
  try {
    const decided = await awaitAgentToolApproval(store, integrity, record, clock, signal, 250, started, current => {
      const subject = approvalSubject(current.request);
      if (steps.personDenied && current.request.approvalId === record.request.approvalId
        && current.request.scopeId === record.request.scopeId && subject.kind === 'agent-tool-call'
        && current.request.actionDigest === ('purpose' in subject ? agentToolResultActionDigest(record.request.scopeId, subject) : agentToolCallActionDigest(record.request.scopeId, subject))
        && current.request.actionDigest === record.request.actionDigest && isDeepStrictEqual(subject, approvalSubject(record.request)))
        steps.personDenied({ approvalId: current.request.approvalId, actionDigest: current.request.actionDigest, subject });
    }, steps.decided);
    if (decided === 'allow' && steps.recheck && !await steps.recheck()) { steps.refused?.(); settlement = 'allow'; return 'policy-deny'; }
    const outcome: AgentToolApprovalOutcome = decided !== 'allow' ? decided : signal.aborted ? 'cancelled' : agentToolApprovalLeft(record.request.expiresAt, started, clock.sample()) <= 0 ? 'expired' : 'allow';
    settlement = outcome;
    if (outcome === 'allow') steps.allowed?.({ approvalId: record.request.approvalId, actionDigest: record.request.actionDigest, started });
    const note = outcome === decided && (outcome === 'allow' || outcome === 'deny') ? agentToolApprovalNote(store, integrity, record) : null;
    return note !== null && (outcome === 'allow' || outcome === 'deny') ? { outcome, note } : outcome;
  } finally { steps.settled?.(settlement); }
}

/**
 * APPROVER-NOTE (owner 2026-10-07): the decider's own words on a decided tool-call approval — its sealed reason when the decision is a noted
 * v3 decision (`approverNote`), else null (a surface's default sentence, an expired or undecided record, a record that does not verify).
 */
export function agentToolApprovalNote(store: ApprovalStore, integrity: IntegrityAuthority, record: ApprovalRecord): string | null {
  let current: ApprovalRecord | null;
  try { const loaded = store.load(record.request.scopeId, record.request.approvalId); current = loaded ? verifyApproval(loaded, integrity) : null; }
  catch { return null; }
  return current?.status === 'decided' && current.decision && 'approverNote' in current.decision ? current.decision.reason : null;
}

/**
 * Service-start reconciliation: every agent tool-call approval still pending belongs to a turn that is no longer running (turns are
 * interrupted at start under endpoint custody), so it is closed as expired, one bounded page at a time. Task approvals are untouched.
 * A record that cannot be verified or closed is counted, never guessed.
 */
export function expireOrphanedToolCallApprovals(store: ApprovalStore, integrity: IntegrityAuthority, pageLimit: number) {
  let expired = 0, failed = 0, after: { readonly scopeId: string; readonly approvalId: string } | null = null;
  for (;;) {
    const page = store.pendingToolCalls(after, pageLimit);
    for (const { scopeId, approvalId } of page) {
      try {
        const loaded = store.load(scopeId, approvalId), current = loaded ? verifyApproval(loaded, integrity) : null;
        if (current?.status === 'pending' && approvalSubject(current.request).kind === 'agent-tool-call') { expireApproval(store, integrity, current); expired++; }
      } catch { failed++; }
    }
    if (page.length < pageLimit) return { expired, failed };
    after = page.at(-1)!;
  }
}

/** One agent tool call at its effect (C12 G3): the subject rebuilt from the call being executed, and which stored approval the owner's allow
 * named (null when the owner was not asked). The reference only says which record to read; it never admits anything by itself. */
export interface AgentToolCallAdmission {
  readonly scopeId: string;
  readonly subject: ToolCallSubject;
  readonly approval: (EffectIntentApproval & { readonly started: ClockSample }) | null;
}

/**
 * The effect approval gate of one agent tool call (C12 G3): authority comes from the durable `agent-tool-call` record, never from turn
 * state. A call needs it when the effect decision asks (`require-approval` or a required descriptor) or when the owner was asked for it
 * (tool decision, write floor, shell risk). Then the command is admitted only by a sealed (MAC) `allow` whose subject and action digest
 * are exactly this call — rebuilt from the executed arguments, not copied from the request — requested by this principal, decided on the
 * request it names, and still inside its expiry at the claim (wall clock and the producer's monotonic TTL, I40-c). The claimed intent
 * pins the approval (its consumption); every later pass of that command verifies the pinned record without a window, even without a
 * pointer, and a terminal record replays untouched. `consumed` (per turn) keeps one approval to one command; across processes the subject's call position and the
 * turn's durable claim do (a turn runs once).
 */
export function agentToolCallApprovalGate(records: () => Promise<{ readonly store: ApprovalStore; readonly integrity: IntegrityAuthority }>, clock: TrustedClock,
  call: AgentToolCallAdmission, consumed: Map<string, string>): EffectApprovalGate {
  const expectedDigest = agentToolCallActionDigest(call.scopeId, call.subject);
  const verified = async (reference: EffectIntentApproval, command: EffectCommand, principal: VerifiedPrincipal) => {
    if (command.scopeId !== call.scopeId) throw new ApprovalError('APPROVAL_CONFLICT');
    // Opened only for a call that needs its record: a call nobody was asked for and the effect allows reads no approval.
    const { store, integrity } = await records();
    const loaded = store.load(command.scopeId, reference.approvalId);
    if (!loaded) throw new ApprovalError('APPROVAL_MISSING');
    const record = verifyApproval(loaded, integrity), { request } = record;
    if (request.scopeId !== call.scopeId || !isDeepStrictEqual(approvalSubject(request), call.subject) || request.actionDigest !== expectedDigest
      || reference.actionDigest !== expectedDigest || !samePrincipalRef(approvalActorRef(request.requester), approvalActorRef(principal))) {
      throw new ApprovalError('APPROVAL_CONFLICT');
    }
    if (record.status === 'pending') throw new ApprovalError('APPROVAL_REQUIRED');
    admitDecided(record, null);
    return record;
  };
  return {
    async admit(descriptor, decision, command, principal, context) {
      const { record } = context;
      if (record && !isEffectOpen(record.state)) return;
      // Consumed: the intent pinned this approval; it is still the sealed allow of exactly this call, whatever the clock says now.
      if (record?.intent.approval) { await verified(record.intent.approval, command, principal); return { approval: record.intent.approval }; }
      if (descriptor.approval !== 'required' && decision === 'allow' && !call.approval) return;
      if (!call.approval) throw new EffectError('EFFECT_APPROVAL_REQUIRED');
      const reference: EffectIntentApproval = { approvalId: call.approval.approvalId, actionDigest: call.approval.actionDigest };
      const stored = await verified(reference, command, principal);
      const user = consumed.get(reference.approvalId);
      if (user !== undefined && user !== command.commandId) throw new ApprovalError('APPROVAL_CONFLICT');
      // Admission is measured now (and again right before the claim): the owner's allow is usable only inside the request's expiry.
      const now = clock.sample(), { started } = call.approval, { expiresAt } = stored.request;
      if (agentToolApprovalLeft(expiresAt, started, now) <= 0) throw new ApprovalError('APPROVAL_EXPIRED');
      admitDecided(stored, { now: now.wallMs, window: Number.POSITIVE_INFINITY }); // the request expiry above is its window
      consumed.set(reference.approvalId, command.commandId);
      return { approval: reference };
    },
  };
}
