import type { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { approvalRequestSchema, approvalSubject, encodeCommandProjection, samePrincipalRef, ApprovalError, standingApprovalPrefix, standingDecision,
  approvalPreviewSchema, type ApprovalRecord, type ApprovalActor, type ApprovalSubject, type AuthorityAdmission } from '#domain/index.js';
import { sha256, type IntegrityAuthority, type TrustedClock } from '#platform/index.js';
import { admitDecided, approvalActorRef, approvalRequestDigest, decidedRefusal, expireApproval, expireDue, minimumApprovalAssurance, sealApproval, verifyApproval, witnessedPersonDecision, type ApprovalStore } from '#engine/core/approval/index.js';
import type { StandingUse } from './standing-start.js';
type Subject = Extract<ApprovalSubject, { kind: 'run-create' }>;
export interface RunCreateApprovalInput { readonly standing?: StandingUse | undefined; readonly scopeId: string; readonly subject: Subject; readonly requester: ApprovalActor;
  readonly preview?: z.infer<typeof approvalPreviewSchema>; readonly policyRevision: string; readonly policy: unknown; readonly summary?: string; readonly previous?: { members: readonly string[]; shown: readonly string[]; covers(record: ApprovalRecord): boolean }; readonly personDecision?: boolean; readonly personInput?: boolean }
export class RunCreateApprovalBroker {
  constructor(private readonly store: ApprovalStore, private readonly integrity: IntegrityAuthority, private readonly clock: TrustedClock,
    private readonly options: { readonly requestTtlMs: number; readonly admitWithinMs: number },
    /** The digest of a sealed standing permit, or null: a start decided under one names exactly that permit, whether or not it is still usable. */ private readonly permitDigest: (scopeId: string, permitId: string) => string | null = () => null) {
    for (const value of [options.requestTtlMs, options.admitWithinMs]) if (!Number.isSafeInteger(value) || value < 1) throw new ApprovalError('APPROVAL_INVALID');
  }
  /** Once a command asked for approval, a changed policy cannot silently replace that decision with a new allow. */
  assertUnrequested(scopeId: string, commandId: string): void {
    if (this.store.findRunCreate(scopeId, commandId)) throw new ApprovalError('APPROVAL_CONFLICT');
  }
  admit(input: RunCreateApprovalInput): { pending: { approvalId: string; expiresAt: number } } | { approved: NonNullable<AuthorityAdmission['approval']> } {
    const digest = sha256(encodeCommandProjection('run-create-approval:1', { scopeId: input.scopeId, subject: input.subject, requester: input.requester }));
    const now = this.clock.sample().wallMs;
    let record = this.store.findRunCreate(input.scopeId, input.subject.commandId);
    const fresh = (approvalId: string = randomUUID(), at = now, summary = input.summary) => sealApproval({ request: approvalRequestSchema.parse({ schemaVersion: 3, approvalId, scopeId: input.scopeId,
        subject: input.subject, requester: input.requester, policyRevision: input.policyRevision, actionDigest: digest,
        ...(input.previous?.members.length && { previousWork: { schemaVersion: 1, digest: sha256(JSON.stringify(input.previous.members)), shown: input.previous.shown } }),
        ...(input.preview ? { preview: input.preview } : {}), summary: summary ?? `${input.subject.runId} · ${input.subject.inputDigest.slice(0, 12)} · ${input.subject.decisionRecordId}`, createdAt: at,
        expiresAt: at + this.options.requestTtlMs, facts: { risk: input.personDecision || input.personInput ? { source: 'effect-class', effectClass: input.personDecision ? 'write' : 'read', authority: true } : null, reversibility: null, onExpiry: 'nothing-runs',
          requiredAssurance: minimumApprovalAssurance(input.policy, input.scopeId, 'run-create', null) } }), revision: 0, status: 'pending', decision: null }, this.integrity);
    if (!record && input.standing) {
      const { standing } = input, pending = fresh(`${standingApprovalPrefix(standing.permitId)}${randomUUID()}`, standing.atMs, standing.summary), { request } = pending;
      record = this.store.createStanding(pending, sealApproval({ request, revision: 1, status: 'decided', decision: standing.decision(request.approvalId, approvalRequestDigest(request)) }, this.integrity));
    }
    if (!record) try { record = this.store.create(fresh(), input.previous?.members); } catch (error) { const winner = this.store.findRunCreate(input.scopeId, input.subject.commandId); if (!winner) throw error; record = winner; }
    record = verifyApproval(record, this.integrity);
    const held = approvalSubject(record.request) as Subject, same = held.kind === 'run-create' && held.commandId === input.subject.commandId && held.runId === input.subject.runId && held.inputDigest === input.subject.inputDigest;
    // A start decided under a permit counts only while that same permit still carries this exact job. Otherwise it is retired and the person gets a normal card.
    const start = standingDecision(record.decision), stands = !!start && !!input.standing && start.permitId === input.standing.permitId && record.request.actionDigest === digest && this.standingRefusal(record, { now, window: this.options.admitWithinMs }) === null;
    const missingRisk = (value: NonNullable<typeof record>) => input.previous && !input.previous.covers(value);
    if ((record.request.actionDigest !== digest || missingRisk(record) || start && !stands) && same && samePrincipalRef(approvalActorRef(record.request.requester), approvalActorRef(input.requester)) && (record.status === 'pending' || record.decision?.decision === 'allow')) {
      try { record = this.store.supersedeRunCreate(record.status === 'pending' ? expireApproval(this.store, this.integrity, record) : record, fresh(), input.previous?.members); } /* an old pending card ends expired, never answerable */ catch (error) { const winner = this.store.findRunCreate(input.scopeId, input.subject.commandId); if (!winner || winner.request.actionDigest !== digest) throw error; record = verifyApproval(winner, this.integrity); }
    }
    if (missingRisk(record) || record.request.actionDigest !== digest || record.request.policyRevision !== input.policyRevision
      || encodeCommandProjection('run-create-subject:1', approvalSubject(record.request)) !== encodeCommandProjection('run-create-subject:1', input.subject)
      || !samePrincipalRef(approvalActorRef(record.request.requester), approvalActorRef(input.requester))) throw new ApprovalError('APPROVAL_CONFLICT');
    if (input.personInput && (record.request.schemaVersion !== 3 || !record.request.preview || record.request.preview.cut
      || record.request.preview.argsDigest !== input.subject.admissionDigest || !record.request.preview.text)) throw new ApprovalError('APPROVAL_CONFLICT');
    record = expireDue(this.store, this.integrity, record, now);
    if (record.status === 'pending') return { pending: { approvalId: record.request.approvalId, expiresAt: record.request.expiresAt } };
    const decision = admitDecided(record, { now, window: this.options.admitWithinMs }, standingDecision(record.decision) ? stands && 'standing-permit' : input.personDecision ? witnessedPersonDecision(record) : !(record.request.schemaVersion === 3 && record.request.previousWork) || witnessedPersonDecision(record, false));
    return { approved: { approvalId: record.request.approvalId, actionDigest: digest, requestDigest: decision.requestDigest, commandId: decision.commandId } };
  }
  /** The seal, the request and the exact permit it names; `at` = null checks no time. Whether the permit may still be used is its owner's question, asked before and never here. */
  private standingRefusal(record: ApprovalRecord, at: { readonly now: number; readonly window: number } | null) {
    const start = standingDecision(record.decision);
    return start && this.permitDigest(record.request.scopeId, start.permitId) === start.permitDigest ? decidedRefusal(record, at, 'standing-permit') : 'APPROVAL_DENIED' as const;
  }
  /** A committed Run is historical replay, not a new use of an expired admission window. */
  verifyConsumed(input: RunCreateApprovalInput, reference: NonNullable<AuthorityAdmission['approval']>): void {
    const loaded = this.store.load(input.scopeId, reference.approvalId);
    if (!loaded) throw new ApprovalError('APPROVAL_MISSING');
    const record = verifyApproval(loaded, this.integrity);
    const digest = sha256(encodeCommandProjection('run-create-approval:1', { scopeId: input.scopeId, subject: input.subject, requester: input.requester }));
    if (record.status !== 'decided' || record.decision?.decision !== 'allow' || record.request.actionDigest !== digest || reference.actionDigest !== digest
      || record.decision.commandId !== reference.commandId || record.decision.requestDigest !== reference.requestDigest
      || approvalRequestDigest(record.request) !== reference.requestDigest) throw new ApprovalError('APPROVAL_CONFLICT');
    if (standingDecision(record.decision)) { const refused = this.standingRefusal(record, null); if (refused) throw new ApprovalError(refused); return; }
    admitDecided(record, null, !input.personDecision || witnessedPersonDecision(record));
  }
}
