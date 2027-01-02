import { assertWorkGraph } from '#capabilities/index.js';
import { commandEnvelopeSchema, deriveProposalPermissions, encodeCommandProjection, evaluatePolicy, isAiPrincipal, standingAgentsChanged, standingDecision, AuditError, nativeCliWorkerWrapperSchema, NATIVE_CLI_WORKER_ADAPTER_ID,
  type AuthorityAdmission, type AuditRecord, type Policy, type PolicyDecision, type VerifiedPrincipal, type WorkClassRegistry, aiExecutionGap } from '#domain/index.js';
import { ErrorRegistry, sha256, type TrustedClock, type Locale, type KnownSecretSnapshot } from '#platform/index.js';
import { AuditApplication, AuthorityDecisionRecords } from '#engine/core/audit/index.js';
import { RunCreateApprovalBroker, renderPackageApprovalPreview, type PackageApprovalRow, type RunCreateApprovalInput, type StandingStarts } from '#engine/core/run-approval/index.js';
import { PolicyAuthorizationError, type PolicySource } from '#engine/core/policy/index.js';
import { runCreateSchema, RunStoreError, type RunCreate } from './store.js';
import type { RunWorkspaceCustody } from '#engine/core/workspaces/index.js';
import type { BoundRunAdmission } from './admission.js';
import { PreviousWorkChanged, previousWorkHistory, workMember, type PreviousWork, type PreviousApprovalStore } from '#engine/core/previous-work/index.js';
import { renderRunCreateApprovalSummary } from './approval-summary.js';
/** `askedAtExecution`: tasks whose task restriction requires approval; TaskApprovalAdmission asks for each once, when it runs. Never sealed. */
export { PreviousWorkChanged, type PreviousWork };
export type RunAdmissionEvaluation = { readonly approvalRequested?: boolean; readonly workUnchanged?: () => () => boolean; readonly previousWork?: (seen: (member: string) => boolean) => readonly PreviousWork[]; readonly policy: Policy; readonly verdict: PolicyDecision; readonly askedAtExecution?: readonly string[] };
const hash = (tag: string, input: unknown) => sha256(encodeCommandProjection(tag, input));
/** The admitted input a Run-create approval seals; recomputing it proves the Run is the approved one. */ export const runAdmissionDigest = (command: BoundRunAdmission) => hash('run-admission:1', command);
const packageInputs = (create: RunCreate) => create.execution.tasks.flatMap(({ profile }) => {
  const parsed = profile.adapter.id === NATIVE_CLI_WORKER_ADAPTER_ID ? nativeCliWorkerWrapperSchema.safeParse(profile.parameters).data : undefined;
  return parsed?.schemaVersion === 2 ? [parsed.dependencies] : [];
});
/** Whether a person must answer for the packages again; a reusable allowance has answered. A standing start limit asks a wider question: any package input at all. */
const hasSealedInputs = (create: RunCreate) => packageInputs(create).some(input => input.state !== 'sealed' || !input.allowance);
/** Run's first consumer of general sealed authority decisions; only evaluatePolicy owns policy semantics. */
export class RunCreationAuthority {
  constructor(private readonly source: PolicySource, private readonly records: AuthorityDecisionRecords,
    private readonly approvals: RunCreateApprovalBroker, private readonly clock: TrustedClock,
    private readonly presentation: { readonly locale?: Locale; readonly known?: KnownSecretSnapshot; readonly registry?: WorkClassRegistry | undefined; readonly permitGaps?: import('#engine/core/permit-card/index.js').PermitGapReader } = {},
    private readonly history: ReturnType<typeof previousWorkHistory>, private readonly starts?: StandingStarts) {}
  /** Commands whose permit no longer held when their Run was written, with the reason: the next preparation asks the person and says it. */ private readonly unpermitted = new Map<string, string | null>();
  async evaluate(command: BoundRunAdmission, principal: VerifiedPrincipal): Promise<RunAdmissionEvaluation> {
    let policy: Policy, verdict: PolicyDecision;
    try { policy = await this.source.load(); verdict = evaluatePolicy(policy, { principal, action: 'create',
      scopeId: command.scopeId, resource: { kind: 'run', id: command.runId } }); }
    catch { throw new PolicyAuthorizationError('POLICY_UNAVAILABLE'); }
    if (verdict.decision === 'deny') {
      this.seal(command, principal, { policy, verdict }, null);
      throw new PolicyAuthorizationError('POLICY_DENIED');
    }
    assertWorkGraph(command.graph, this.presentation.known);
    return { policy, verdict };
  }
  /** A proposal's requirements come from the system, never from the proposer's list (live 2026-10-18: a model's invented entries refused
   * its plan): the graph-derived task restriction only, read as TaskApprovalAdmission reads it at execution, where NO_GRANT means the
   * optional task restriction is absent. An explicit deny refuses the plan early. A require-approval is not a plan decision (g4-cift-onay,
   * owner-approved 2026-10-18; approval-and-delivery.md: TaskApprovalAdmission owns it when the task runs, on the then-current policy): it never
   * raises the Run-create verdict and is only named on the plan card. The proposer's list stays stored as advisory. A plain Run create keeps
   * its single create decision. */
  evaluatePermissions(command: BoundRunAdmission, principal: VerifiedPrincipal, evaluation: RunAdmissionEvaluation): RunAdmissionEvaluation {
    let verdict = evaluation.verdict; const askedAtExecution: string[] = [];
    for (const permission of command.proposal ? deriveProposalPermissions(command.graph) : []) {
      const checked = evaluatePolicy(evaluation.policy, { principal, scopeId: command.scopeId, action: permission.action, resource: { kind: permission.kind, id: permission.resourceId } });
      if (checked.reason === 'NO_GRANT') continue;
      if (checked.decision === 'require-approval') askedAtExecution.push(permission.resourceId);
      else if (checked.decision === 'deny' && verdict.decision !== 'deny') verdict = checked;
    }
    if (verdict.decision === 'deny') { this.seal(command, principal, { ...evaluation, verdict }, null); throw new PolicyAuthorizationError('POLICY_DENIED'); }
    return { ...evaluation, verdict, askedAtExecution };
  }
  private previous(command: BoundRunAdmission, principal: VerifiedPrincipal, evaluation: RunAdmissionEvaluation) {
    const unchanged = evaluation.workUnchanged?.();
    const rows = evaluation.previousWork?.(member => this.history.seen(command.scopeId, command.commandId, member)) ?? [];
    const pending = rows.filter(row => !row.informational && !this.history.denied(command.scopeId, row));
    const visible = (row: PreviousWork) => evaluatePolicy(evaluation.policy, { principal, scopeId: command.scopeId,
      action: 'inspect', resource: { kind: 'run', id: row.runId } }).decision === 'allow';
    return { unchanged, members: pending.map(row => workMember(command.scopeId, row)).sort(), display: pending.filter(visible),
      info: rows.find(row => row.informational && visible(row)), shown: [] as string[] };
  }
  isPending(command: BoundRunAdmission, principal: VerifiedPrincipal, evaluation: RunAdmissionEvaluation, approvalId: string) {
    this.evaluatePermissions(command, principal, evaluation);
    const record = this.history.find(command.scopeId, command.commandId);
    const { members } = this.previous(command, principal, evaluation);
    return record?.status === 'pending' && this.history.covers(record, members) && record.request.approvalId === approvalId && record.request.policyRevision === evaluation.verdict.revision
      && record.request.expiresAt > this.clock.sample().wallMs;
  }
  async prepare(command: BoundRunAdmission, principal: VerifiedPrincipal, evaluation: RunAdmissionEvaluation, create: RunCreate,
    workspace?: RunWorkspaceCustody, packageRows?: readonly PackageApprovalRow[], withCurrentInputs?: <T>(work: () => Promise<T>) => Promise<T>,
    beforeRecord?: (card?: Readonly<{ summary: string; review: string }>) => Promise<void>) {
    // Resolution may have awaited catalogs or workspace custody; never apply a stale sampled policy.
    const policyDigest = hash('policy:1', evaluation.policy);
    if (hash('policy:1', await this.source.load()) !== policyDigest) {
      this.recordUnapplied(command, principal, evaluation);
      throw ErrorRegistry.createError('APPROVAL_STALE');
    }
    if (command.proposal && !command.proposal.admission) throw ErrorRegistry.createError('RUN_PROPOSAL_CORRUPT');
    const previous = this.previous(command, principal, evaluation);
    const personInput = hasSealedInputs(create), personProposal = !!command.proposal && isAiPrincipal(principal);
    // Owner S4/S6: AI proposals always need the person card; D2b, S8-1b (N29) and owner 373 retain the delivery, changed-agent and work-permit gates.
    if ((previous.members.length || evaluation.approvalRequested || personInput || personProposal || command.proposal && (!command.proposal.admission!.standingAdmission || command.proposal.delivery || command.proposal.permit || standingAgentsChanged(command.proposal.admission!.agents, create.execution.tasks))) && evaluation.verdict.decision === 'allow') {
      evaluation = { ...evaluation, verdict: { decision: 'require-approval', revision: evaluation.verdict.revision, reason: 'APPROVAL_REQUIRED' } };
    }
    // Owner 375: only a required card can be answered by a standing permit; a refusal was thrown long before, and an allow needs none.
    const standing = (under?: string) => { const card = this.history.find(command.scopeId, command.commandId), allowed = standingDecision(card?.decision);
      return !this.starts || !command.proposal || evaluation.verdict.decision !== 'require-approval' || this.unpermitted.has(command.commandId) ? { refused: this.unpermitted.get(command.commandId) ?? null }
        : this.starts.use({ scopeId: command.scopeId, runId: command.runId, graph: command.graph, proposal: command.proposal, principal, policy: evaluation.policy, asked: evaluation.approvalRequested === true || !!card && !allowed, under: under ?? allowed?.permitId,
          unresolved: previous.members.length > 0, sealedInputs: packageInputs(create).length > 0, agentsChanged: standingAgentsChanged(command.proposal.admission!.agents, create.execution.tasks) }); };
    const start = standing(), permit = 'use' in start ? start.use : undefined;
    // R9 (owner 2026-11-05): the worker ceiling belongs to a plan the person approves on its card (shown there, sealed in its basis); a Run admitted without a card keeps the current mode alone.
    if ((permit || evaluation.verdict.decision === 'allow') && create.execution.workerMode) create = { ...create, execution: Object.fromEntries(Object.entries(create.execution).filter(([key]) => key !== 'workerMode')) as RunCreate['execution'] };
    // Custody covers publication of the approval request. The person answers the recorded request separately.
    const admit = async () => {
      const basisDigest = hash('run-admission-basis:1', this.basis(create, workspace));
      const presentation = (allowed = false) => ({
        preview: personInput ? renderPackageApprovalPreview(packageRows, basisDigest, this.presentation.locale, this.presentation.known) : undefined,
        summary: renderRunCreateApprovalSummary(command, create, evaluation.verdict, this.presentation.locale, this.presentation.known,
          this.presentation.registry, evaluation.askedAtExecution, previous, personProposal ? aiExecutionGap(evaluation.policy, principal, command.scopeId, command.runId) : null, 'refused' in start ? start.refused : null, allowed, command.proposal ? this.presentation.permitGaps?.(command.graph, command.proposal) : null),
      });
      const seal = () => this.seal(command, principal, evaluation, basisDigest);
      let prepared: ReturnType<typeof presentation> | undefined;
      if (beforeRecord) {
        try { if (personInput) prepared = presentation(); }
        catch (error) { await beforeRecord(); seal(); throw error; }
        await beforeRecord(prepared?.preview ? { summary: prepared.summary, review: prepared.preview.text } : undefined);
        if (hash('policy:1', await this.source.load()) !== policyDigest) throw ErrorRegistry.createError('APPROVAL_STALE');
      }
      const record = seal(), reference = { eventId: record.event.eventId, sequence: record.sequence };
      const input = this.approvalInput(record, evaluation.policy, personProposal);
      const { preview, summary } = prepared ?? presentation();
      const approvalInput: RunCreateApprovalInput = { ...input, previous: { ...previous, covers: this.history.coverage(previous.members) }, personInput, ...(preview ? { preview } : {}), summary, standing: permit && { ...permit, summary: presentation(true).summary } };
      if (evaluation.verdict.decision === 'allow') this.approvals.assertUnrequested(command.scopeId, command.commandId);
      const authority: AuthorityAdmission = evaluation.verdict.decision === 'allow' ? { decision: reference }
        : { decision: reference, approval: this.approve(approvalInput) };
      return { authority, create, recheckPolicy: async () => {
        if (hash('policy:1', await this.source.load()) !== policyDigest) throw ErrorRegistry.createError('APPROVAL_STALE');
      }, work: this.history.guard(command, previous, authority.approval?.approvalId, () => this.previous(command, principal, evaluation)),
      assert: () => {
        this.records.verify(record);
        const still = permit && standing(permit.permitId); // the last place went to another job, or the limit ended: this command asks
        if (still && 'refused' in still) { this.unpermitted.set(command.commandId, still.refused); throw new PreviousWorkChanged(); }
        if (!authority.approval) this.approvals.assertUnrequested(command.scopeId, command.commandId);
        if (authority.approval && encodeCommandProjection('approval-reference:1', this.approve(approvalInput)) !== encodeCommandProjection('approval-reference:1', authority.approval)) throw new AuditError('AUDIT_INTEGRITY');
        return still?.use.atMs;
      } };
    };
    return withCurrentInputs ? withCurrentInputs(admit) : admit();
  }
  /** A evaluated Run policy remains evidence even when another admission prerequisite refuses the effect. */
  recordUnapplied(command: BoundRunAdmission, principal: VerifiedPrincipal, evaluation: RunAdmissionEvaluation): void { this.seal(command, principal, evaluation, null); }
  verifyReplay(command: BoundRunAdmission, principal: VerifiedPrincipal, create: RunCreate, workspace?: RunWorkspaceCustody): void {
    if (!create.authority) return; // Historical pre-v52 receipts stay byte-exact; no invented decision.
    const record = this.records.load(command.scopeId, create.authority.decision.eventId);
    if (!record || record.sequence !== create.authority.decision.sequence || record.event.subject.kind !== 'authority-decision') throw new AuditError('AUDIT_INTEGRITY');
    const subject = record.event.subject;
    if (subject.envelope.commandId !== command.commandId || subject.envelope.scopeId !== command.scopeId
      || encodeCommandProjection('actor:1', subject.envelope.principalRef) !== encodeCommandProjection('actor:1', { id: principal.id, issuer: principal.issuer, subject: principal.subject })
      || subject.action !== 'create' || subject.resource.kind !== 'run' || subject.resource.id !== command.runId
      || subject.inputDigest !== runAdmissionDigest(command) || subject.basisDigest !== hash('run-admission-basis:1', this.basis(create, workspace))) throw new RunStoreError('RUN_COMMAND_CONFLICT');
    if (subject.verdict.decision === 'deny' || (subject.verdict.decision === 'require-approval') !== (create.authority.approval !== undefined)) throw new AuditError('AUDIT_INTEGRITY');
    if (create.authority.approval) this.approvals.verifyConsumed(this.approvalInput(record, null, !!command.proposal && isAiPrincipal(principal)), create.authority.approval);
  }
  private basis(create: RunCreate, workspace?: RunWorkspaceCustody) {
    return { create: runCreateSchema.omit({ now: true, authority: true }).strip().parse(create), workspace: workspace ?? null };
  }
  private seal(command: BoundRunAdmission, principal: VerifiedPrincipal, evaluation: RunAdmissionEvaluation, basisDigest: string | null) {
    const envelope = commandEnvelopeSchema.parse({ schemaVersion: 1, commandId: command.commandId, scopeId: command.scopeId,
      principalRef: { id: principal.id, issuer: principal.issuer, subject: principal.subject }, idempotencyKeyHash: sha256(command.commandId) });
    return this.records.record({ kind: 'authority-decision', schemaVersion: 1, envelope, action: 'create', resource: { kind: 'run', id: command.runId },
      inputDigest: runAdmissionDigest(command), basisDigest,
      policyDigest: hash('policy:1', evaluation.policy), verdict: evaluation.verdict }, this.clock.sample().wallMs);
  }
  private approvalInput(record: AuditRecord, policy: unknown, personDecision: boolean): RunCreateApprovalInput {
    const subject = record.event.subject;
    if (subject.kind !== 'authority-decision' || subject.basisDigest === null) throw new AuditError('AUDIT_INTEGRITY');
    return { scopeId: record.event.scopeId, requester: subject.envelope.principalRef, policyRevision: record.event.policyRevision, policy, personDecision,
      subject: { kind: 'run-create', commandId: subject.envelope.commandId, runId: subject.resource.id, inputDigest: subject.inputDigest,
        admissionDigest: subject.basisDigest, decisionRecordId: record.event.eventId } };
  }
  private approve(input: RunCreateApprovalInput): NonNullable<AuthorityAdmission['approval']> {
    const outcome = this.approvals.admit(input);
    if ('pending' in outcome) throw ErrorRegistry.createError('RUN_APPROVAL_REQUIRED', { params: { ...outcome.pending, decisionRecordId: input.subject.decisionRecordId } });
    return outcome.approved;
  }
}

export function createRunCreationAuthority(source: PolicySource, audit: ConstructorParameters<typeof AuditApplication>[0], approvals: PreviousApprovalStore,
  integrity: ConstructorParameters<typeof AuditApplication>[1], clock: TrustedClock, requestTtlMs: number, presentation: { locale?: Locale; known?: KnownSecretSnapshot; registry?: WorkClassRegistry | undefined; permitGaps?: import('#engine/core/permit-card/index.js').PermitGapReader }, starts?: StandingStarts) {
  return new RunCreationAuthority(source, new AuthorityDecisionRecords(new AuditApplication(audit, integrity)),
    new RunCreateApprovalBroker(approvals, integrity, clock, { requestTtlMs, admitWithinMs: requestTtlMs }, (scopeId, permitId) => starts?.digest(scopeId, permitId) ?? null), clock, presentation, previousWorkHistory(approvals, integrity), starts);
}
