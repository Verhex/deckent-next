import { proposalRunGraph } from './review-plan.js';
import { approvalSubject, samePrincipalRef, resolveTaskWorkClass, encodeCommandProjection, isAiPrincipal, type ApprovalRecord, type ModelInvocationBillingAxis, type ProposalPermission, type RecordedTaskAgent, type RunProposal, type RunProposalBinding, type RunWorkPermit, type VerifiedPrincipal, type WorkClassRegistry } from '#domain/index.js';
import { DeckentError, ErrorRegistry, isUnconfirmedAdmission, isUnconfirmedOutcome, type TrustedClock } from '#platform/index.js';
import { authenticate, type PrincipalVerifier } from '#engine/core/authentication/index.js';
import type { ProviderSpendCheckpoint } from '#engine/core/provider-spend/index.js';
import { workerCliFact, WorkerModelAdmissionError, type WorkerAdmissionWarning } from '#engine/core/model-activation/index.js';
import { recordedCliWarnings, RunAdmissionApplication, RunCreationAuthority, type BoundRunAdmission, type RunAuthorization, type RunView } from '#engine/core/runs/index.js';
import { isRunIntent, proposalIdentity, parseRunProposal, runProposalDigest, runProposalQuerySchema, type RunProposalQuery, type RunProposalRecord, type RunProposalStore, type RunIntentRecord } from './proposal-contract.js';
import { intentResult, type RunPlanningResult } from './intent-application.js';
import { stableRunProposalBasis, unrecognisedRunProposalPermissions, validateRunProposal } from './proposal-validation.js';
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface RunProposalContext {
  readonly registry?: WorkClassRegistry | undefined;
  readonly clock: TrustedClock;
  loadBudget(scopeId: string, principal: VerifiedPrincipal): Promise<ProviderSpendCheckpoint | Readonly<{ checkpoint: ProviderSpendCheckpoint | null; source?: 'configured' }> | null>;
  classifySpending?(proposal: RunProposal, pending?: NonNullable<RunProposalRecord['approval']>['workerCli']): Promise<Readonly<{ semantics: 'metered' | 'not-metered'; digest: string }>>;
  verifyIntent?(proposal: RunProposal, intent: RunIntentRecord): Promise<void>;
  deliveryTargetRefusal?(target: NonNullable<RunProposal['delivery']>['target']): string | null;
  verifySource(proposal: RunProposal, principal: VerifiedPrincipal): Promise<void>;
  /** Owner 373: the limits of this job's permit, computed by the system once the admission basis is known; absent or null = none. */
  permit?(proposal: RunProposal, binding: RunProposalBinding, now: number): Promise<RunWorkPermit | NonNullable<RunProposalBinding['permitOmitted']> | null>;
  /** Owner 375: who stands behind this call, read by the host from the calling process; absent = not recorded, so a start permit never applies. */
  origin?(): Promise<RunProposalBinding['origin']>;
  /** S8-1b: the system's agent selection per work-input task now (the same selection admission re-derives); absent = no catalog. */
  selectAgents?(proposal: RunProposal): Promise<ReadonlyMap<string, Omit<RecordedTaskAgent, 'taskId'>>>;
}
export interface RunProposalResult { readonly schemaVersion: 1; readonly proposal: RunProposalRecord; readonly run: RunView | null;
  readonly planningSpending?: Readonly<{ billingAxis?: ModelInvocationBillingAxis; class: 'metered' | 'not-metered' | 'unknown'; currency: string | null;
    amountMinorUnits: number | null; evidence: 'measured-tariff' | 'measured-tariff-upper-bound' | 'provider-reported' | 'settled-local' | 'plan-usage' | 'held' | 'unknown' }>;
  readonly budgetSemantics: 'run-ceiling' | 'admission-check-only' | 'not-metered'; readonly runtimeTotalSpendEnforced: boolean;
  /** Safe refusal details. Budget and assignment details are response-only. Work-class and package-review-limit details are derived on replay too. */
  readonly recorded?: readonly Extract<WorkerAdmissionWarning, { code: 'WORKER_CLI_VERSION_RECORDED' }>[];
  readonly reasonParams?: Readonly<Record<string, string | number>>;
  /** Advisory entries this installation's vocabulary and registry do not recognise, each once (accept_mark, owner 2026-10-18). Response-only and
   * derived from the current registry: never stored, never evaluated, never a grant; absent when every entry is recognised. */
  readonly unrecognisedPermissions?: readonly ProposalPermission[];
  /** S4B-6: the project memory of the planning call that recorded this proposal (response-only, never stored; a replay carries none). `selected`:
   * entries sealed for the call (sent with `on`, only sealed with `shadow`); `omitted`: left out by the size limits; `withheld`: from work the
   * person may not read; `reason`: why no memory was read at all. Absent when memory is off. */
  readonly planningMemory?: PlanningMemoryNote;
  /** Owner 2026-11-06: the planning model is below the built-in recommended Brain class (response-only, never stored; a replay carries none). */
  readonly brainBelowRecommended?: true;
  /** The project's worker instruction file was left out of the prompts this proposal compiled (response-only, never stored; a replay carries none). */
  readonly instructionsWithheld?: Extract<WorkerAdmissionWarning, { code: 'WORKER_INSTRUCTIONS_WITHHELD' }> }
export type PlanningMemoryNote = Readonly<{ mode: 'shadow' | 'on'; selected: number; omitted: number; withheld: number; reason: 'policy' | 'contests' | 'template' | null }>;
/** Trusted chat presentation checks a complete package card before Run admission writes. */
export type RunPackageCardCheck = (result: RunProposalResult, card: Readonly<{ summary: string; review: string }>) => void | Promise<void>;
const result = (registry: WorkClassRegistry | undefined, proposal: RunProposalRecord, run: RunView | null = null, error?: unknown): RunProposalResult => {
  // Older ledgers could persist an uncertain reply as a rejection. Never claim that no Run exists on that basis.
  if (proposal.status === 'rejected' && proposal.reason && isUnconfirmedAdmission(proposal.reason))
    throw ErrorRegistry.createError('RUN_PROPOSAL_OUTCOME_UNKNOWN', { params: { commandId: proposal.proposal.commandId } });
  const recorded = recordedCliWarnings(run?.tasks.map(task => task.taskBrief?.workerCli) ?? proposal.approval?.workerCli ?? []);
  const unrecognised = unrecognisedRunProposalPermissions(proposal.proposal, registry);
  return Object.freeze({ schemaVersion: 1, proposal, run, budgetSemantics: proposal.binding.admission?.budgetSemantics ?? 'admission-check-only', runtimeTotalSpendEnforced: proposal.binding.admission?.budgetSemantics === 'run-ceiling',
    ...(error instanceof DeckentError && ['RUN_PROPOSAL_BUDGET_EXCEEDED', 'EXECUTION_RESOURCE_CEILING'].includes(error.code) && error.code === proposal.reason && error.params ? { reasonParams: error.params } : {}),
    ...(proposal.reason === 'NATIVE_WORKER_PACKAGE_REVIEW_OVER_LIMIT' ? { reasonParams: { preview: 'over-limit' } } : {}),
    ...(error instanceof WorkerModelAdmissionError && error.code === proposal.reason && error.code === 'WORKER_MODEL_CLI_TOO_OLD'
      ? { reasonParams: { taskId: error.detail.taskId, modelId: error.detail.modelId ?? '-', minCliVersion: error.detail.minCliVersion ?? '-',
        cliVersion: error.detail.cliVersion ?? '-', ...(error.detail.subscription && { subscription: 'yes', source: error.detail.source ?? 'recorded' }) } } : {}),
    // ATAMA-1: which task, which WorkClass list and why each listed worker was skipped; response-only, like the budget detail.
    ...(error instanceof WorkerModelAdmissionError && error.code === proposal.reason && error.detail.workClass !== undefined
      ? { reasonParams: { taskId: error.detail.taskId, workClass: error.detail.workClass, skipped: error.detail.skipped ?? '-',
        ...(error.detail.source && { source: error.detail.source, cliVersion: error.detail.cliVersion ?? '-' }), ...(error.detail.skippedMore ? { skippedMore: error.detail.skippedMore } : {}) } } : {}),
    ...(['WORK_CLASS_NOT_REGISTERED', 'RUN_PROPOSAL_WORK_CLASS_REQUIRED'].includes(proposal.reason ?? '')
      ? { reasonParams: { allowed: resolveTaskWorkClass('', undefined, registry).policy.classes.map(row => row.id).join(', ') } } : {}),
    ...(recorded.length && { recorded }),
    ...(unrecognised.length ? { unrecognisedPermissions: unrecognised } : {}) });
};
/** A registered refusal. Unknown I/O, store and commit outcomes cannot be laundered into a rejection or a safe retry claim. */
export const isDefiniteRefusal = (code: string): boolean => ErrorRegistry.has(code) && !isUnconfirmedAdmission(code)
  && !isUnconfirmedOutcome(code) && !code.startsWith('ATTEMPT_STORE_') && !code.startsWith('AUDIT_');
const codeOf = (error: unknown) => error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : null;
export class RunProposalApplication {
  constructor(private readonly store: RunProposalStore, private readonly verifier: PrincipalVerifier, private readonly authority: RunCreationAuthority,
    private readonly runs: RunAdmissionApplication, private readonly context: RunProposalContext) {}
  private async validate(proposal: RunProposal, principal: VerifiedPrincipal, now: number, pending?: NonNullable<RunProposalRecord['approval']>['workerCli']) {
    const refusal = proposal.delivery && this.context.deliveryTargetRefusal?.(proposal.delivery.target);
    if (refusal) throw ErrorRegistry.createError(refusal);
    const spending = await this.context.classifySpending?.(proposal, pending);
    const loaded = spending?.semantics === 'not-metered' ? null : await this.context.loadBudget(proposal.scopeId, principal);
    const snapshot = loaded && 'checkpoint' in loaded ? loaded : { checkpoint: loaded };
    return validateRunProposal(proposal, this.context.registry, snapshot.checkpoint, now, spending, 'source' in snapshot ? snapshot.source : undefined, await this.context.selectAgents?.(proposal));
  }
  async propose(input: unknown, credential?: unknown, checkPackageCard?: RunPackageCardCheck): Promise<RunProposalResult> {
    const proposal = parseRunProposal(input), principal = await authenticate(this.verifier, credential, proposal.scopeId);
    const actor = { id: principal.id, issuer: principal.issuer, subject: principal.subject };
    if (encodeCommandProjection('actor', actor) !== encodeCommandProjection('actor', proposal.proposer)) throw ErrorRegistry.createError('RUN_PROPOSAL_ACTOR_MISMATCH');
    // D2b: only a verified human grants a delivery intent; an MCP/AI or workload proposer never obtains one (it is also never standing).
    if (proposal.delivery && isAiPrincipal(principal)) throw ErrorRegistry.createError('DELIVERY_INTENT_NOT_ADMITTED');
    const digest = runProposalDigest(proposal);
    const loaded = await this.store.loadProposal(proposal.scopeId, proposal.commandId);
    const enabled = this.context.registry?.bindings.some(row => row.kind === 'independent-review' && row.classId === 'review') === true;
    const graph = proposalRunGraph(proposal.graph, loaded && !isRunIntent(loaded) ? loaded.binding.admission?.agents : enabled);
    const planned = graph.tasks.length === proposal.graph.tasks.length ? proposal : { ...proposal, graph };
    // The proposal keeps the author's graph (its digest and any model source check); the admitted command carries the system edges.
    const command: BoundRunAdmission = { schemaVersion: 1, commandId: proposal.commandId, scopeId: proposal.scopeId, runId: proposal.runId,
      graph, proposal: { schemaVersion: 1, proposalId: proposal.proposalId, digest,
        budgetCeiling: proposal.budgetCeiling, requiredPermissions: proposal.requiredPermissions, ...(proposal.delivery ? { delivery: { ...proposal.delivery, grantedBy: actor } } : {}), admission: null } };
    // One Run-create policy evaluation. Proposal does not create a second decision/approval owner.
    const verdict = await this.authority.evaluate(command, principal).catch(async error => {
      // A value in the recorded plan became a configured secret after its card opened: the plan ends as refused, it never stays pending.
      if (codeOf(error) !== 'WORK_TEXT_SECRET_REFUSED' || !loaded || isRunIntent(loaded) || loaded.digest !== digest
        || loaded.status === 'accepted' || await this.runs.hasReceipt(proposal.scopeId, proposal.commandId)) throw error;
      return ['rejected', 'parked'].includes(loaded.status) ? loaded : this.store.transitionProposal(loaded, { ...loaded, revision: loaded.revision + 1, status: 'rejected',
        reason: proposal.source.kind === 'model' ? 'RUN_PROPOSAL_SOURCE_INVALID' : 'WORK_TEXT_SECRET_REFUSED', authority: null, approval: null });
    });
    if ('status' in verdict) { if (isRunIntent(verdict)) throw ErrorRegistry.createError('RUN_PROPOSAL_COMMAND_CONFLICT'); return result(this.context.registry, verdict); }
    const evaluation = { ...verdict,
      workUnchanged: () => this.store.workUnchanged(proposal.scopeId),
      previousWork: (seen: (member: string) => boolean) => this.store.previousWork(proposal.scopeId, proposal.commandId,
        proposal.source.kind === 'model' ? proposal.source.contribution?.inputSummary : undefined, seen) };
    const origin = loaded && isRunIntent(loaded) ? loaded : null;
    if (origin) {
      if (origin.status !== 'starting' || !this.context.verifyIntent) throw ErrorRegistry.createError('RUN_PROPOSAL_COMMAND_CONFLICT');
      await this.context.verifyIntent(proposal, origin);
    }
    let record: RunProposalRecord | null = loaded && !isRunIntent(loaded) ? loaded : null;
    const save = async (next: RunProposalRecord) => {
      const stored = origin ? await this.store.transitionProposal(origin, next) : await this.store.recordProposal(next);
      if (isRunIntent(stored)) throw ErrorRegistry.createError('RUN_PROPOSAL_COMMAND_CONFLICT');
      return stored;
    };
    if (record && record.digest !== digest) throw ErrorRegistry.createError('RUN_PROPOSAL_COMMAND_CONFLICT');
    if (record && ['rejected', 'parked'].includes(record.status)) return result(this.context.registry, record);
    let unrecorded = !record;
    if (!record) {
      record = { schemaVersion: 2, kind: 'planned', origin, proposal, digest, revision: origin ? origin.revision + 1 : 0, recordedAt: origin?.recordedAt ?? this.context.clock.sample().wallMs,
        status: 'recorded', binding: command.proposal!, reason: null, approval: null, authority: null };
      try {
        await this.context.verifySource(proposal, principal);
        const admission = await this.validate(planned, principal, record.recordedAt);
        const caller = await this.context.origin?.(), binding = { ...record.binding, ...(caller ? { origin: caller } : {}), admission }, permit = await this.context.permit?.(planned, binding, record.recordedAt);
        record = { ...record, binding: typeof permit === 'string' ? { ...binding, permitOmitted: permit } : permit ? { ...binding, permit } : binding };
      } catch (error) {
        const code = codeOf(error); if (!code || !ErrorRegistry.has(code) || isUnconfirmedOutcome(code)) throw error;
        this.authority.recordUnapplied(command, principal, evaluation);
        return result(this.context.registry, await save({ ...record, status: 'rejected', reason: code }), null, error);
      }
    }
    // Capacity refuses before even the proposal outcome is written; this command remains retryable.
    const producer = await this.runs.beginSession(command, principal);
    const saveInitial = async () => {
      if (!unrecorded) return;
      record = await save(record!);
      unrecorded = false;
    };
    let workerCli: NonNullable<RunProposalRecord['approval']>['workerCli'];
    let failed = false;
    try {
    // A failed receipt write stops before sealing/approval/Run admission.
    if (!checkPackageCard) await saveInitial();
    const bound = { ...command, proposal: record.binding };
    try {
      // Reconcile an already committed admission before consulting mutable registry/budget/model state.
      const replay = await this.runs.hasReceipt(proposal.scopeId, proposal.commandId);
      if (!replay) {
        await this.context.verifySource(proposal, principal);
        // validate rechecks the approved ceiling against today's money; a parallel charge that still leaves the ceiling covered does not park.
        // Recheck the budget and assignment with the pending card's observation. A decision requires fresh admission.
        // Older pending cards have no observation. Never replace it with a measurement made on replay.
        const pending = record.approval && this.authority.isPending(bound, principal, evaluation, record.approval.approvalId)
          ? record.approval.workerCli ?? [] : undefined;
        const current = await this.validate(planned, principal, record.recordedAt, pending);
        if (encodeCommandProjection('proposal-basis', stableRunProposalBasis(current)) !== encodeCommandProjection('proposal-basis', stableRunProposalBasis(record.binding.admission))) {
          throw ErrorRegistry.createError('RUN_PROPOSAL_BASIS_STALE');
        }
        if (pending) return result(this.context.registry, record);
      }
      // A standing permission cannot replace an existing request, even if the previous job just finished.
      const admission = { ...evaluation, approvalRequested: !!record.approval };
      const admitted = await this.runs.admitEvaluated(bound, principal, admission, undefined, producer, checkPackageCard && (async card => {
        if (card) await checkPackageCard(result(this.context.registry, record!), card);
        await saveInitial();
        if (encodeCommandProjection('proposal-binding', record!.binding) !== encodeCommandProjection('proposal-binding', bound.proposal))
          throw ErrorRegistry.createError('RUN_PROPOSAL_COMMAND_CONFLICT');
      }), execution => {
        workerCli = execution.tasks.flatMap(task => task.cliSource ? [workerCliFact(task)!] : []);
      });
      const completed = await this.store.loadProposal(proposal.scopeId, proposal.commandId);
      if (!completed || isRunIntent(completed) || completed.status !== 'accepted' || completed.digest !== digest
        || encodeCommandProjection('authority', completed.authority) !== encodeCommandProjection('authority', admitted.run.authority)) throw ErrorRegistry.createError('RUN_PROPOSAL_OUTCOME_UNKNOWN');
      return result(this.context.registry, completed, admitted.run);
    } catch (error) {
      const code = codeOf(error);
      const pending = error instanceof DeckentError && code === 'RUN_APPROVAL_REQUIRED' ? error.params : undefined;
      if (!code || !isDefiniteRefusal(code) || ['AI_RUN_SESSION_CAPACITY', 'RUN_COMMAND_CONFLICT', 'RUN_PROPOSAL_COMMAND_CONFLICT',
        'CHAT_PACKAGE_APPROVAL_CARD_TOO_LARGE'].includes(code)) throw error;
      await saveInitial();
      const status = pending ? 'pending' : ['APPROVAL_EXPIRED', 'APPROVAL_STALE', 'APPROVAL_CONFLICT', 'RUN_PROPOSAL_BASIS_STALE'].includes(code) ? 'parked' : 'rejected';
      const reason = code === 'NATIVE_WORKER_DEPENDENCIES_REFUSED' && error instanceof DeckentError && error.params?.preview === 'over-limit'
        ? 'NATIVE_WORKER_PACKAGE_REVIEW_OVER_LIMIT' : code;
      const next: RunProposalRecord = { ...record, revision: record.revision + 1, status, reason, authority: null,
        approval: pending ? { ...(workerCli?.length && { workerCli }), approvalId: String(pending.approvalId), expiresAt: Number(pending.expiresAt), decisionRecordId: String(pending.decisionRecordId) } : null };
      const stored = await this.store.transitionProposal(record, next);
      if (isRunIntent(stored)) throw ErrorRegistry.createError('RUN_PROPOSAL_COMMAND_CONFLICT');
      return result(this.context.registry, stored, null, pending ? undefined : error);
    }
    } catch (error) { failed = true; throw error; }
    finally { if (failed) await producer?.finish().catch(() => undefined); else await producer?.finish(); }
  }
}

/** The stored proposal a person's fresh yes lets the service send again, unchanged, as its own requester; null when only the requester can continue: a
 * direct `create_run` stores none, another requester or decider class is not this one, or the proposal no longer waits for this approval. */
export async function approvedRunProposal({ request, decision }: ApprovalRecord, requester: VerifiedPrincipal, load: RunProposalStore['loadProposal']): Promise<RunProposal | null> {
  const subject = approvalSubject(request), actor = { id: requester.id, issuer: requester.issuer, subject: requester.subject };
  if (subject.kind !== 'run-create' || decision?.decision !== 'allow' || !('deciderClass' in decision) || decision.deciderClass !== 'human-tty'
    || !isAiPrincipal(requester) || !samePrincipalRef(actor, request.requester)) return null;
  const stored = await load(request.scopeId, subject.commandId);
  return stored && !isRunIntent(stored) && stored.status === 'pending' && stored.proposal.runId === subject.runId && stored.approval?.approvalId === request.approvalId ? stored.proposal : null;
}
export class RunProposalInspectionApplication {
  constructor(private readonly store: Pick<RunProposalStore, 'loadProposal'>, private readonly verifier: PrincipalVerifier, private readonly inspection: RunAuthorization,
    private readonly registry?: WorkClassRegistry) {}
  async inspect(input: RunProposalQuery, credential?: unknown): Promise<RunPlanningResult | null> {
    const query = runProposalQuerySchema.parse(input), principal = await authenticate(this.verifier, credential, query.scopeId);
    // authorize the scope before the command lookup, then the exact Run resource before disclosing its plan.
    await this.inspection.authorize('inspect', { scopeId: query.scopeId, runId: query.runId, schemaVersion: 1 }, principal);
    const record = await this.store.loadProposal(query.scopeId, query.commandId);
    if (!record) return null;
    if (proposalIdentity(record).runId !== query.runId) throw ErrorRegistry.createError('RUN_PROPOSAL_COMMAND_CONFLICT');
    return isRunIntent(record) ? intentResult(record) : result(this.registry, record);
  }
}
