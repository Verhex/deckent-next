import { randomUUID } from 'node:crypto';
import { approvalRequestSchema, approvalDecisionAssurance, approvalSubject, commandEnvelopeSchema, effectTargetAnswerSchema, encodeCommandProjection, evaluatePolicy, policyResources, separationOfDutiesViolation, ApprovalError, type ApprovalActor, type ApprovalRecord,
  type AuthorityDecisionSubject, type EffectDeclarationApprovalSubject, type EffectRecord, type EffectTargetAnswer, type Policy, type VerifiedPrincipal } from '#domain/index.js';
import { sha256, t, type IntegrityAuthority, type Locale, type TrustedClock } from '#platform/index.js';
import { AuditApplication, AuthorityDecisionRecords } from '#engine/core/audit/index.js';
import type { PolicySource } from '#engine/core/policy/index.js';
import type { EffectDeclarationAsk, EffectDeclarationGate } from '#engine/core/effect/index.js';
import { approvalActorRef, decidedRefusal, effectDeclarationActionDigest, expireApproval, expireDue, operationApprovalFacts, requiredApprovalAssurance, sealApproval, verifyApproval, type approvalAssuranceRegistry, type ApprovalStore } from '#engine/core/approval/index.js';

const hash = (tag: string, value: unknown) => sha256(encodeCommandProjection(tag, value));

/** One sealed step of a declaration: `request`, the person's `allowed`/`denied`, and `closed`. The policy verdict names the rule the step stood on. */
function declarationStep(step: 'request' | 'allowed' | 'denied' | 'closed', policy: Policy, principal: VerifiedPrincipal, scopeId: string, operation: string,
  id: { readonly commandId: string; readonly input: string; readonly basis: string | null }): AuthorityDecisionSubject {
  const decides = step === 'allowed' || step === 'denied', resource = decides ? { kind: policyResources.approval.kind, id: id.commandId } : { kind: policyResources.operation.kind, id: operation };
  const { decision, revision, reason, ruleId } = evaluatePolicy(policy, { principal, scopeId, action: decides ? 'decide' : 'declare', resource });
  return { kind: 'authority-decision', schemaVersion: 1, envelope: commandEnvelopeSchema.parse({ schemaVersion: 1, commandId: id.commandId, scopeId, principalRef: approvalActorRef(principal), idempotencyKeyHash: sha256(id.commandId) }),
    action: `operation-declare-${step}`, resource, inputDigest: id.input, basisDigest: id.basis, policyDigest: hash('policy:1', policy), verdict: { decision, revision, reason, ...(ruleId === undefined ? {} : { ruleId }) } };
}
/** The audit record of a person's answer to a declaration card (null for every other card), written in the transaction that stores the answer. */
export function declarationDecisionRecord(record: ApprovalRecord, policy: Policy, principal: VerifiedPrincipal): AuthorityDecisionSubject | null {
  const subject = approvalSubject(record.request), { decision } = record;
  if (subject.kind !== 'operation' || !('purpose' in subject) || !decision) return null;
  return declarationStep(decision.decision === 'allow' ? 'allowed' : 'denied', policy, principal, record.request.scopeId, subject.operation.id,
    { commandId: record.request.approvalId, input: record.request.actionDigest, basis: decision.requestDigest });
}

/**
 * The person's card for closing one uncertain operation. The card is bound to this installation, project, recorded effect, statement and evidence file, and it is
 * always asked: a policy `allow` permits asking, never closing. An allow is used within its window and only while the record is still the one shown.
 * The rules in force at the close decide again whether that person's answer counts. A declined, expired or no longer fitting card is final; asking again opens a new card bound to that one, and only the newest card counts.
 */
export class EffectDeclarationBroker implements EffectDeclarationGate {
  constructor(private readonly store: ApprovalStore, private readonly integrity: IntegrityAuthority, private readonly policy: PolicySource, private readonly clock: TrustedClock,
    private readonly audit: AuditApplication, private readonly options: { readonly requestTtlMs: number; readonly admitWithinMs: number; readonly locale: Locale;
      /** The approval levels this installation knows, to weigh the answer again at the close. */ readonly levels: ReturnType<typeof approvalAssuranceRegistry>;
      /** The card this call answers for: its refusal is reported instead of opening another card. */ readonly answered?: string }) {}

  async admit(ask: EffectDeclarationAsk) {
    const { statement, record, principal } = ask, { command } = record.intent, { scopeId } = statement, requester = approvalActorRef(principal), policy = await this.policy.load();
    const { wallMs: now } = this.clock.sample(), bind = (answer: EffectTargetAnswer, again: string | null) => {
      const subject: EffectDeclarationApprovalSubject = { kind: 'operation', purpose: 'declare', operation: command.operation, target: command.target, commandId: command.commandId, sequence: record.sequence,
        recordDigest: hash('effect-record:1', record), location: ask.location, answer, outcome: statement.outcome, artifactDigest: statement.artifact.digest,
        reasonDigest: hash('effect-statement:1', { reason: statement.reason, reference: statement.artifact.reference, again }) };
      return { subject, actionDigest: effectDeclarationActionDigest(scopeId, subject, requester) };
    };
    // Every card names the one before it, whatever the target answered then: only the newest counts, so an earlier yes never comes back past a later card.
    const following = (again: string | null) => effectTargetAnswerSchema.options.flatMap(answer => { const card = this.store.findOperation(scopeId, bind(answer, again).actionDigest); return card ? [{ card, answer }] : []; })[0];
    let newest: ReturnType<typeof following>;
    for (let next = following(null); next; next = following(next.card.request.approvalId)) newest = next;
    if (newest) {
      const card = expireDue(this.store, this.integrity, verifyApproval(newest.card, this.integrity), now), { approvalId, actionDigest } = card.request, answered = approvalId === this.options.answered, same = newest.answer === ask.answer;
      if (card.status === 'pending') { if (same || answered) return { pending: this.pending(card) }; expireApproval(this.store, this.integrity, card); } // replaced below: nobody is asked to answer it any more
      else {
        const refusal = decidedRefusal(card, { now, window: this.options.admitWithinMs });
        if (refusal && (answered || refusal !== 'APPROVAL_DENIED' && refusal !== 'APPROVAL_EXPIRED')) throw new ApprovalError(refusal);
        if (!refusal && same && this.stands(card, policy)) return { approvalId, closed: (closed: EffectRecord) => {
          const step = declarationStep('closed', policy, principal, scopeId, command.operation.id, { commandId: approvalId, input: hash('effect-record:1', closed), basis: actionDigest });
          return (store: ConstructorParameters<typeof AuditApplication>[0]) => { new AuthorityDecisionRecords(new AuditApplication(store, this.integrity)).record(step, closed.declaration!.declaredAt); };
        } };
      }
    }
    const { subject, actionDigest } = bind(ask.answer, newest?.card.request.approvalId ?? null);
    return { pending: this.pending(this.open(ask, subject, requester, actionDigest, policy, now, newest !== undefined)) };
  }

  /** Whether the person's yes would still be taken now: their right to decide, the second-person rule and the required level can all change after it. */
  private stands({ request, decision }: ApprovalRecord, policy: Policy): boolean {
    const { scopeId, approvalId, requester } = request, { levels } = this.options, decider = decision!.actor, given = levels.rank(approvalDecisionAssurance(decision!)), needed = levels.rank(requiredApprovalAssurance(policy, request, levels));
    return evaluatePolicy(policy, { principal: { ...decider, assurance: 'os-user', scopeIds: [scopeId] }, scopeId, action: 'decide', resource: { kind: policyResources.approval.kind, id: approvalId } }).decision === 'allow'
      && separationOfDutiesViolation(policy, { scopeId, requester, decider }) === null && Number.isFinite(needed) && Number.isFinite(given) && given >= needed;
  }
  private open(ask: EffectDeclarationAsk, subject: EffectDeclarationApprovalSubject, requester: ApprovalActor, actionDigest: string, policy: Policy, now: number, again: boolean): ApprovalRecord {
    const { statement } = ask, { scopeId } = statement, approvalId = randomUUID();
    const request = approvalRequestSchema.safeParse({ schemaVersion: 5, approvalId, scopeId, subject, requester, actionDigest, policyRevision: policy.revision, summary: this.card(ask, again), createdAt: now,
      expiresAt: now + this.options.requestTtlMs, facts: { ...operationApprovalFacts(policy, scopeId, ask.descriptor), reversibility: { kind: 'irreversible' } } }); // the statement itself, not the operation it is about
    // A statement whose card would not fit is refused whole: a person never answers a cut card.
    if (!request.success) throw new ApprovalError('APPROVAL_INVALID');
    new AuthorityDecisionRecords(this.audit).record(declarationStep('request', policy, ask.principal, scopeId, subject.operation.id, { commandId: approvalId, input: actionDigest, basis: null }), now);
    return verifyApproval(this.store.create(sealApproval({ request: request.data, revision: 0, status: 'pending', decision: null }, this.integrity)), this.integrity);
  }
  private card({ statement, record, answer }: EffectDeclarationAsk, again: boolean): string {
    const { locale } = this.options, { command } = record.intent, { outcome, reason, artifact } = statement;
    return [`${command.operation.id}@${command.operation.version} · ${command.target.kind}/${command.target.id} · ${command.commandId}`,
      record.unknownAt === undefined ? t('operation.declare.card.sinceUnrecorded', {}, locale) : t('operation.declare.card.since', { at: new Date(record.unknownAt).toISOString() }, locale),
      answer === 'absent' ? t('operation.declare.card.absent', {}, locale) : answer === 'unsupported' ? t('operation.declare.card.unsupported', {}, locale) : t('operation.declare.card.unanswered', {}, locale),
      outcome === 'applied' ? t('operation.declare.card.applied', {}, locale) : outcome === 'not-applied' ? t('operation.declare.card.notApplied', {}, locale) : t('operation.declare.card.undetermined', {}, locale),
      t('operation.declare.card.reason', { reason }, locale), t('operation.declare.card.evidence', { file: artifact.reference, digest: artifact.digest.slice(0, 16) }, locale),
      t('operation.declare.card.effect', {}, locale), ...(again ? [t('operation.declare.card.again', {}, locale)] : [])].join('\n');
  }
  private pending({ request, revision }: ApprovalRecord) { return { approvalId: request.approvalId, revision, expiresAt: request.expiresAt, summary: request.summary }; }
}
