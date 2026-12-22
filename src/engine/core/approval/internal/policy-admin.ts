import { PRINCIPAL_EFFECT_PRODUCER, AUTHORITY_DOCUMENT_TARGET_KIND, POLICY_ADMINISTER_OPERATION, ApprovalError, EffectError, isStandingGrantId, authorityDocuments, delegationWithin, describePolicyChange, planPolicyChange,
  effectCommandSchema, policyChangeSchema, type DelegationOptions, PolicyChangeError, PolicyLastAdminError, resolvePolicyBindings, type ApprovalActor, type DelegatedRule, type EffectCommand, type EffectTargetRef, type OperationDescriptor, type Policy,
  type PolicyChangePlan, type VerifiedPrincipal } from '#domain/index.js';
import { t, type IntegrityAuthority, type TrustedClock, type Locale } from '#platform/index.js';
import { authenticateSession, type SessionAuthority, type SessionVerifier } from '#engine/core/authentication/index.js';
import { AuthorityChangeError, delegationExceeded, authorityChangeAuditEvent, authorityRefusalAuditEvent, chainAuthorityRevision, governedPolicyDigest, type AuthorityDocumentStore, type PermissionModeAudit, type PolicySource } from '#engine/core/policy/index.js';
import { EffectApplication, EffectTargetError, OperationPolicyAuthorization, type EffectAdmission, type EffectApplyRequest, type EffectApprovalContext,
  type EffectApprovalGate, type EffectOutcome, type EffectStore, type EffectTarget } from '#engine/core/effect/index.js';
import { standingRevokeVersion } from './standing.js';
import type { ApprovalStore } from './store.js';
import { verifyApproval } from './integrity.js';
import { OperationApprovalBroker } from './operation.js';
import { policyExecutionLines, policyExecutionWithdrawalLines } from './policy-execution.js';

/** Refusal codes of an authority submission that are audited (transient or unknown-outcome failures are not refusals). */
const AUDITED_REFUSALS: ReadonlySet<string> = new Set(['POLICY_DELEGATION_EXCEEDS', 'POLICY_DENIED', 'POLICY_CHANGE_INVALID', 'POLICY_LAST_ADMIN', 'EFFECT_REJECTED',
  'EFFECT_PRECONDITION_CHANGED', 'APPROVAL_DENIED', 'APPROVAL_EXPIRED', 'APPROVAL_STALE']);
/** What the approval gate learned about this submission, for the target that writes inside the store's lock. */
interface AuthoritySubmission { requester?: VerifiedPrincipal; decider?: ApprovalActor; approvalId?: string; inputDigest?: string }
/** The bound's actor: the decider, with the requester's assurance only when the requester is that same person (else none: never a person raise).
 * `changeKind` (DelegationOptions) is engine input only, never part of the wire change: no raw submission declares `policy-recovery`. */
const boundActor = (decider: ApprovalActor, requester?: VerifiedPrincipal) => requester?.issuer === decider.issuer && requester.subject === decider.subject ? { ...decider, assurance: requester.assurance } : decider;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface AuthorityTargetHooks {
  /** Throws when the touched rules exceed the bounding principal's authority on exactly this snapshot. */
  bound(snapshot: Policy, touched: readonly DelegatedRule[]): void;
  /** Records the applied change before any file changes (no record, no change). */
  audit(change: { readonly before: string; readonly after: string; readonly counts: PolicyChangePlan['counts']; readonly policyDigest: string | undefined; readonly policyDigestBefore: string | undefined }): void;
}
const refuse = (cause?: unknown): never => { throw new EffectTargetError('EFFECT_TARGET_REJECTED', cause === undefined ? undefined : { cause }); };

/** Under the authority lock, check the observed version and delegation on the same snapshot before audit and publication. */
export class AuthorityDocumentTarget implements EffectTarget {
  readonly kind = AUTHORITY_DOCUMENT_TARGET_KIND;
  constructor(private readonly store: AuthorityDocumentStore & PolicySource, private readonly hooks: AuthorityTargetHooks, private readonly removalId?: string) {}
  private version(policy: Policy) { return this.removalId === undefined ? policy.revision : standingRevokeVersion(policy, this.removalId); }
  identity() { return this.store.identity(); }
  private record(ref: EffectTargetRef) { if (ref.kind !== this.kind || ref.id !== 'installation') refuse(); }
  async observe(ref: EffectTargetRef) { this.record(ref); return { version: this.version(await this.store.load()) }; }
  async apply(request: EffectApplyRequest): Promise<{ readonly version: string }> {
    this.record(request.target);
    const expected = request.expectedVersion ?? refuse();
    try {
      return await this.store.updateAuthority(snapshot => {
        if (snapshot.bindings === null) refuse();
        let current: Policy, plan: PolicyChangePlan;
        try { current = resolvePolicyBindings(snapshot.policy, snapshot.bindings); } catch (error) { return refuse(error); }
        if (this.version(current) !== expected) throw new EffectTargetError('EFFECT_TARGET_PRECONDITION');
        try { plan = planPolicyChange(snapshot.policy, snapshot.bindings, request.input); } catch (error) { return refuse(error); }
        const files = authorityDocuments(current) as { readonly policy: { readonly revision: string }; readonly bindings: { readonly revision: string } };
        const policy = plan.policy && { ...plan.policy, revision: chainAuthorityRevision('authority-policy:1', 'a', files.policy.revision, plan.policy) };
        const bindings = plan.bindings && { ...plan.bindings, revision: chainAuthorityRevision('authority-bindings:1', 'a', files.bindings.revision, plan.bindings) };
        const after = `${(policy ?? files.policy).revision}+${(bindings ?? files.bindings).revision}`;
        try { this.hooks.bound(current, plan.touched); } catch (error) { return refuse(error); }
        // The audit runs after the writer's invariant check and before any temporary file, archive record or rename: its failure leaves
        // nothing behind, so it is a clean refusal (no record, no change), never an unknown outcome.
        const policyDigest = governedPolicyDigest(policy ?? snapshot.policy, bindings ?? snapshot.bindings), policyDigestBefore = governedPolicyDigest(snapshot.policy, snapshot.bindings);
        const beforePublish = () => { try { this.hooks.audit({ before: current.revision, after, counts: plan.counts, policyDigest, policyDigestBefore }); } catch (error) { refuse(error); } };
        return { write: { policy, bindings, order: plan.order, beforePublish }, result: { version: after } };
      }, request.idempotencyKey);
    } catch (error) {
      if (error instanceof EffectTargetError) throw error;
      if (error instanceof PolicyLastAdminError) return refuse(error);
      // A conflict found before the first rename left nothing behind (a changed precondition); anything later, or any other failure, may
      // have replaced one file: only the keyed archive record decides (C11 lookup), never a blind resend.
      if (error instanceof AuthorityChangeError && error.code === 'POLICY_CONFLICT' && error.detail !== 'partial') throw new EffectTargetError('EFFECT_TARGET_PRECONDITION', { cause: error });
      throw new EffectTargetError('EFFECT_TARGET_UNKNOWN', { cause: error });
    }
  }
  async lookup(_ref: EffectTargetRef, idempotencyKey: string) { return this.store.lookupAuthority(idempotencyKey); }
}

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17).
 * The sealed decider's delegation is checked before claim and again by the locked target. */
export class DelegationBoundGate implements EffectApprovalGate {
  constructor(private readonly inner: EffectApprovalGate, private readonly approvals: ApprovalStore, private readonly integrity: IntegrityAuthority,
    private readonly policy: PolicySource, private readonly submission: AuthoritySubmission, private readonly options: DelegationOptions = {}, private readonly removalId?: string) {}
  async admit(descriptor: OperationDescriptor, decision: 'allow' | 'require-approval', command: EffectCommand, principal: VerifiedPrincipal,
    context: EffectApprovalContext): Promise<EffectAdmission | void> {
    // The broker can open a decision before the effect observes its target. Refuse a stale card there too.
    if (this.removalId && context.record === null && !this.submission.requester && standingRevokeVersion(await this.policy.load(), this.removalId) !== command.expectedVersion) {
      throw new EffectError('EFFECT_PRECONDITION_CHANGED');
    }
    const admission = await this.inner.admit(descriptor, decision, command, principal, context);
    if (!admission || !('approval' in admission)) return admission;
    const loaded = this.approvals.load(command.scopeId, admission.approval.approvalId);
    const stored = loaded ? verifyApproval(loaded, this.integrity).decision : null;
    if (!stored || stored.decision !== 'allow') throw new ApprovalError('APPROVAL_CONFLICT');
    Object.assign(this.submission, { requester: principal, decider: stored.actor, approvalId: admission.approval.approvalId, inputDigest: context.inputDigest });
    if (context.record === null) {
      const current = await this.policy.load();
      const files = authorityDocuments(current);
      const verdict = delegationWithin(current, boundActor(stored.actor, principal), planPolicyChange(files.policy, files.bindings, command.input).touched, this.options);
      if (!verdict.ok) throw delegationExceeded(verdict, current, command.scopeId, stored.actor);
    }
    return admission;
  }
}

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface PolicyAdministrationDependencies {
  readonly authority: AuthorityDocumentStore & PolicySource; readonly policy: PolicySource; readonly effects: EffectStore; readonly approvals: ApprovalStore;
  readonly integrity: IntegrityAuthority; readonly sessions: SessionVerifier & SessionAuthority; readonly clock: TrustedClock; readonly requestTtlMs: number;
  readonly audit: PermissionModeAudit; readonly locale?: Locale;
}
/** Sole authority producer for policy.administer@1. A resubmission after approval claims and applies the same command. */
export class PolicyAdministrationApplication {
  constructor(private readonly deps: PolicyAdministrationDependencies) {}
  async submit(input: unknown, credential?: unknown, options: DelegationOptions = {}): Promise<EffectOutcome> {
    const { deps } = this;
    const command = effectCommandSchema.parse(input);
    const submission: AuthoritySubmission = {};
    const previous = await deps.effects.loadEffect(command.scopeId, command.commandId);
    try { return await this.run(command, submission, credential, options); }
    catch (caught) {
      const cause = caught instanceof Error ? caught.cause : null;
      const root = cause instanceof Error ? cause.cause : null;
      const error = root instanceof PolicyLastAdminError ? root : caught;
      // A replay of a command already refused terminally is the same refusal, not a new event; anything else that stops here is recorded.
      const code = (error as { code?: unknown } | null)?.code;
      if (typeof code === 'string' && AUDITED_REFUSALS.has(code) && previous?.state !== 'refused') {
        // `settle`: the command had claimed its intent (now or before) — the refusal came at the effect, not before any intent.
        const stopped = (await deps.effects.loadEffect(command.scopeId, command.commandId))?.state;
        await this.auditRefusal(command, submission, code, previous?.state === 'claimed' || stopped === 'refused' ? 'settle' : 'submit', credential);
      }
      throw error;
    }
  }
  /** Best-effort: the refusal stands with or without its audit record (a refusal changes nothing to protect by failing differently). */
  private async auditRefusal(command: EffectCommand, submission: AuthoritySubmission, code: string, stage: 'submit' | 'settle', credential: unknown) {
    const { deps } = this;
    try {
      const principal = submission.requester ?? (await authenticateSession(deps.sessions, deps.sessions, deps.clock, credential, command.scopeId)).principal;
      deps.audit(authorityRefusalAuditEvent({ scopeId: command.scopeId, principal, atMs: deps.clock.sample().wallMs, policyRevision: (await deps.policy.load() as Policy).revision,
        stage, code, operation: command.operation, commandId: command.commandId, approvalId: submission.approvalId ?? null, decider: submission.decider ?? null }));
    } catch { /* see above */ }
  }
  private run(command: EffectCommand, submission: AuthoritySubmission, credential: unknown, options: DelegationOptions): Promise<EffectOutcome> {
    const { deps } = this;
    // Reject invalid input before opening a card. The gate and locked target validate the plan.
    const parsed = policyChangeSchema.safeParse(command.input);
    if (!parsed.success) return Promise.reject(new PolicyChangeError('POLICY_CHANGE_INVALID'));
    const describe = async (asked: EffectCommand, budget: number) => {
      const elision = (count: number) => t('policy.change.elision', { count }, deps.locale ?? 'en');
      const change = parsed.data, snapshot = await deps.policy.load(), files = authorityDocuments(snapshot);
      const removed = change.changes.flatMap(item => item.kind === 'grant.remove' ? snapshot.grants.filter(rule => rule.id === item.id) : []);
      const withdrawal = policyExecutionWithdrawalLines(removed, deps.locale ?? 'en').join('\n');
      const rules = change.changes.flatMap(item => item.kind === 'grant.add' || item.kind === 'grant.replace' ? [item.grant] : []);
      const diff = describePolicyChange(files, asked.input, { budget, elision });
      if (!diff) return diff;
      const room = budget - diff.length - 1;
      if (withdrawal && change.changes.every(item => item.kind === 'grant.remove')) {
        const count = new Set(removed.flatMap(rule => rule.scopes === 'all' ? [] : rule.scopes)).size;
        const short = removed.some(rule => rule.scopes === 'all')
          ? t('policy.aiExecution.withdrawAllShort', { scopes: t('policy.aiExecution.allScopes', {}, deps.locale ?? 'en') }, deps.locale ?? 'en')
          : t('policy.aiExecution.withdrawShort', { count }, deps.locale ?? 'en');
        const notice = withdrawal.length <= room ? withdrawal : short;
        return notice.length <= room ? `${diff}\n${notice}` : diff;
      }
      let heldRules: readonly unknown[] = [];
      let lines = policyExecutionLines(rules, asked.scopeId, deps.locale ?? 'en');
      if (!lines.length) try {
        const plan = planPolicyChange(files.policy, files.bindings, asked.input);
        const after = resolvePolicyBindings({ ...(plan.policy ?? files.policy as object), revision: 'preview' }, { ...(plan.bindings ?? files.bindings as object), revision: 'preview' });
        heldRules = after.grants;
        lines = policyExecutionLines(rules, asked.scopeId, deps.locale ?? 'en', heldRules);
      } catch { /* A snapshot-dependent invalid plan still shows the original diff. */ }
      const notice = lines.join('\n');
      if (notice && notice.length <= room) return `${diff}\n${notice}`;
      const short = policyExecutionLines(rules, asked.scopeId, deps.locale ?? 'en', heldRules, 'short').join('\n');
      return short && short.length <= room ? `${diff}\n${short}` : diff;
    };
    const broker = new OperationApprovalBroker(deps.approvals, deps.integrity, deps.policy, deps.clock, { requestTtlMs: deps.requestTtlMs, defaultAdmitWithinMs: deps.requestTtlMs, describe });
    // Existing policy commands use the policy+bindings revision. Only a single standing removal can use the content precondition.
    const only = parsed.data.changes.length === 1 ? parsed.data.changes[0] : undefined;
    const removalId = only?.kind === 'grant.remove' && isStandingGrantId(only.id) && /^standing-v1:[a-f0-9]{64}$/u.test(command.expectedVersion ?? '') ? only.id : undefined;
    const gate = new DelegationBoundGate(broker, deps.approvals, deps.integrity, deps.policy, submission, options, removalId);
    const target = new AuthorityDocumentTarget(deps.authority, {
      bound(snapshot, touched) {
        const verdict = submission.decider ? delegationWithin(snapshot, boundActor(submission.decider, submission.requester), touched, options) : null;
        if (verdict && !verdict.ok) throw delegationExceeded(verdict, snapshot, command.scopeId, submission.decider!);
        if (!verdict?.ok) throw new AuthorityChangeError('POLICY_DELEGATION_EXCEEDS', null);
      },
      audit(change) {
        const { requester, decider, approvalId, inputDigest } = submission;
        if (!requester || !decider || !approvalId || !inputDigest) throw new ApprovalError('APPROVAL_MISSING');
        deps.audit(authorityChangeAuditEvent({ scopeId: command.scopeId, requester, decider, atMs: deps.clock.sample().wallMs, operation: POLICY_ADMINISTER_OPERATION.operation,
          commandId: command.commandId, approvalId, inputDigest, before: change.before, after: change.after, counts: change.counts, policyDigest: change.policyDigest, policyDigestBefore: change.policyDigestBefore }));
      },
    }, removalId);
    return new EffectApplication({ async resolve(ref) { return ref.id === POLICY_ADMINISTER_OPERATION.operation.id && ref.version === 1 ? POLICY_ADMINISTER_OPERATION : null; } },
      { resolve: kind => kind === AUTHORITY_DOCUMENT_TARGET_KIND ? target : null }, deps.effects, gate, deps.sessions, new OperationPolicyAuthorization(deps.policy), deps.clock,
      { surface: 'authority', producer: PRINCIPAL_EFFECT_PRODUCER }).submit('execute', command, credential);
  }
}
