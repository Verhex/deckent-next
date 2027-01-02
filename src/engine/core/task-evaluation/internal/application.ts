import { evaluateReview } from './review.js';
import { reviewStep, REVIEW_EVALUATOR, readRunHold, RunError, clientCommandIdSchema, coreEvidenceTypeSchema } from '#domain/index.js';
import { z } from 'zod';
import { detectWorkerQuota } from './quota.js';
import { readWorkspaceChange } from './workspace-change.js';
import { createHash } from 'node:crypto';
import { attemptIdentitySchema, counterSchema, readWorkerModelPin, parseRun, sameAttemptIdentity, readWorkerFinalReport, workerReportEvidence, workerReportHold, workerReportRefusal,
  bindTaskAcceptance, taskEvaluationSchema, TaskEvaluationError, type AttemptIdentity, type CriterionDefinition,
  type EvaluatorDefinition, type RunSnapshot, type TaskEvaluationModel, type TaskEvaluation, type VerifiedPrincipal, type OperationEvidenceBinding } from '#domain/index.js';
import type { ArtifactStore, EvaluationEvidenceLimits } from '#capabilities/index.js';
import { authenticate, type PrincipalVerifier } from '#engine/core/authentication/index.js';
import type { AttemptStore } from '#engine/core/attempts/index.js';
import type { RunBoundDispatchStore, DispatchTerminal } from '#engine/core/dispatch/index.js';
import { assertRunExecution, projectRunView, RunStoreError, runLifecycleWriteSchema, type RunLifecycleStore, type RunReceipt, type RunStore } from '#engine/core/runs/index.js';
import { projectAttemptWorkerModels, readSealedWorkerEvents, sealedWorkerEventLog, type WorkerEventLogStore } from '#engine/core/worker-observation/index.js';
import { taskEvaluationCommitSchema, type TaskEvaluationStore } from './commit.js';
import { TaskEvidenceError, verifyDispatchEvaluationEvidence, readBeuserDispatchEvidence } from './evidence.js';
import { proposeTaskEvaluationCommit, assertTaskEvaluationReady } from './transition.js';
import { evaluateHandoff, type HandoffStartRecord } from '#engine/core/handoff-observation/index.js';
import { verifyRetainedOutputEnvelope } from '#engine/core/dispatch/index.js';
import { evaluationRecovery } from './recovery.js';
import { operationEvidenceBinding } from './operation-binding.js';
import type { ReattemptEffects } from '#engine/core/workspace-patch/index.js';
import { BEUSER_EVALUATOR, type BeuserEvidence } from '#capabilities/index.js';
const RETAINED_OUTPUT_EVIDENCE = coreEvidenceTypeSchema.enum['retained-artifact'];
/** R3 retry inputs: the installation backoff and the one adapter effect classifier (shared with the delivery re-attempt). */
interface StallRecovery { readonly backoffMs: number; effects(profile: RunSnapshot['execution']['tasks'][number]['profile']): ReattemptEffects }

export const taskEvaluationCommandSchema = z.strictObject({ schemaVersion: z.literal(1), commandId: clientCommandIdSchema,
  identity: attemptIdentitySchema, expectedRevision: counterSchema });
export type TaskEvaluationCommand = z.infer<typeof taskEvaluationCommandSchema>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface TaskEvaluationAuthorization {
  authorize(identity: AttemptIdentity, principal: VerifiedPrincipal): Promise<void>;
  readOutput?(identity: AttemptIdentity, principal: VerifiedPrincipal): Promise<void>;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface UnknownEvaluationPolicy {
  decide(evaluation: TaskEvaluation, principal: VerifiedPrincipal): Promise<'wait' | 'fail'>;
}
type TaskCriterionResult = 'pass' | 'fail' | 'unknown' | Omit<TaskEvaluation['criteria'][number], 'criterionId' | 'evidenceIds'>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface TaskTerminalEvaluator {
  evaluate(evaluator: EvaluatorDefinition, criterion: CriterionDefinition, terminal: DispatchTerminal,
    context: Readonly<{ identity: AttemptIdentity; binding?: OperationEvidenceBinding; beuserEvidence?: BeuserEvidence | null }>): Promise<TaskCriterionResult>;
}
type Store = TaskEvaluationStore & RunBoundDispatchStore & Pick<AttemptStore, 'load' | 'receipt'> & Pick<RunStore, 'loadRun' | 'loadRunReceipt'>
  & Pick<WorkerEventLogStore, 'loadWorkerEventLog'> & Partial<Pick<RunLifecycleStore, 'commitRunLifecycle'>>;

/** Public result of an evaluation receipt: the Run view and, for a pinned worker attempt, the recorded model evidence (WORKER-CURRENCY-2). */
export function describeTaskEvaluationReceipt(receipt: RunReceipt, evaluations?: readonly TaskEvaluation[], handoffs: readonly HandoffStartRecord[] = []) {
  const evidence = (JSON.parse(receipt.command) as { evaluation?: TaskEvaluation }).evaluation;
  const model = evidence?.model;
  return Object.freeze({ schemaVersion: 1 as const, commandId: receipt.commandId, run: projectRunView(receipt.snapshot, handoffs, evaluations ?? (evidence && receipt.snapshot.bindings.some(row => sameAttemptIdentity(row.identity, evidence.identity)) ? [evidence] : [])), ...(model ? { model } : {}), ...(evidence?.handoff ? { handoff: evidence.handoff } : {}) });
}
/** Authenticated evaluation ingress. Wire input carries no verdict, evaluator, artifact, actor or paths.
 * Installed evaluator code consumes pinned definitions and verified terminal/output custody.
 */
export class TaskEvaluationApplication {
  constructor(private readonly store: Store, private readonly verifier: PrincipalVerifier,
    private readonly authorization: TaskEvaluationAuthorization, private readonly evaluator: TaskTerminalEvaluator,
    private readonly artifacts: Pick<ArtifactStore, 'read'>, private readonly limits: EvaluationEvidenceLimits,
    private readonly lifecycle: { now: () => number; timeoutMs: number; automatic?: boolean; exitEvidenceDeadline?: number | undefined }, private readonly unknownPolicy?: UnknownEvaluationPolicy,
    private readonly preparePatch?: (identity: AttemptIdentity) => Promise<void>, private readonly quotaRecovery?: { maxResumes: number; maxWaitMs: number },
    private readonly stallRecovery?: StallRecovery) {}
  async execute(input: unknown, credential?: unknown) {
    const command = taskEvaluationCommandSchema.parse(input), principal = await authenticate(this.verifier, credential, command.identity.scopeId);
    await this.authorization.authorize(command.identity, principal);
    const replay = await this.store.loadRunReceipt(command.identity.scopeId, command.commandId);
    if (replay) {
      const { operation, action, ...value } = JSON.parse(replay.command);
      if (operation === 'run-lifecycle' && action === 'park-task') {
        const stored = runLifecycleWriteSchema.parse({ ...value, action });
        if (stored.expectedRevision !== command.expectedRevision || stored.runId !== command.identity.runId || stored.taskId !== command.identity.taskId
          || stored.actor.id !== principal.id || stored.actor.issuer !== principal.issuer || stored.actor.subject !== principal.subject) throw new RunStoreError('RUN_COMMAND_CONFLICT');
        const snapshot = parseRun(replay.snapshot);
        if (!snapshot.bindings.some(binding => sameAttemptIdentity(binding.identity, command.identity))) throw new RunStoreError('RUN_COMMAND_CONFLICT');
        if (snapshot.revision !== stored.expectedRevision + 1 || snapshot.identity.scopeId !== command.identity.scopeId
          || snapshot.identity.runId !== command.identity.runId || snapshot.identity.layoutRevision !== command.identity.layoutRevision) throw new RunStoreError('RUN_STORE_CORRUPT');
        return replay;
      }
    }
    // Only automatic progression supplies a due observer deadline. The journal fences the same attempt and missing details.
    if (this.lifecycle.exitEvidenceDeadline !== undefined) return this.park(command, principal, 'evaluation-not-ready');
    try {
      const receipt = await this.evaluate(command, credential);
      if (receipt) return receipt;
    } catch (error) {
      if (!(error instanceof TaskEvaluationError) || error.code !== 'TASK_EVALUATION_NOT_READY' || !this.store.commitRunLifecycle) throw error;
      const run = parseRun(await this.store.loadRun(command.identity.scopeId, command.identity.runId));
      const binding = run.bindings.find(value => sameAttemptIdentity(value.identity, command.identity));
      const dispatch = await this.store.loadBoundDispatch(command.identity);
      // Never replace an expiry with a generic park if it arrived after the caller checked for restart authority.
      // A live or uncertain effect keeps its slot and reconciliation owner.
      if (run.progress.find(value => value.taskId === command.identity.taskId)?.phase !== 'evaluating'
        || binding?.observedKind !== 'exited' || !dispatch?.terminal || dispatch.terminal.workerApprovalExpiry || run.cancelRequested
        || run.progress.find(value => value.taskId === command.identity.taskId)?.unresolvedEffects) throw error;
      // Owner 266: a clean exit whose report could not confirm its acceptance check keeps that reason while its patch cannot be had (the parked
      // decision records the retained output's digest); its accept stays refused without a retained patch, and reject, expiry and close keep the cause.
      const report = dispatch.output && dispatch.terminal.exitCode === 0 && dispatch.terminal.interrupted !== true && run.graph.tasks.find(value => value.id === command.identity.taskId)?.workInput
        ? await this.artifacts.read(command.identity.scopeId, dispatch.output).then(bytes => readWorkerFinalReport(verifyRetainedOutputEnvelope(bytes, command.identity).stdout)).catch(() => null) : null;
      return this.park(command, principal, (report && workerReportHold(workerReportEvidence(report, !!reviewStep(run.graph, command.identity.taskId)))) ?? 'evaluation-not-ready');
    }
    // An observer can precede both output and the supervisor's exit details. Do not seal a park for that transient read.
    throw new TaskEvaluationError('TASK_EVALUATION_NOT_READY');
  }
  private async park(command: TaskEvaluationCommand, principal: VerifiedPrincipal, reason: 'worker-check-unknown' | 'evaluation-not-ready') {
    const { exitEvidenceDeadline, timeoutMs } = this.lifecycle, { identity } = command;
    if (!this.store.commitRunLifecycle) throw new TaskEvaluationError('TASK_EVALUATION_NOT_READY');
    await this.authorization.authorize(identity, principal);
    return this.store.commitRunLifecycle({ schemaVersion: 1, commandId: command.commandId, scopeId: identity.scopeId, runId: identity.runId,
      expectedRevision: command.expectedRevision, action: 'park-task', taskId: identity.taskId, reason,
      ...(exitEvidenceDeadline !== undefined ? { exitEvidenceDeadline, attemptId: identity.attemptId } : {}),
      actor: { id: principal.id, issuer: principal.issuer, subject: principal.subject, assurance: principal.assurance },
      now: this.lifecycle.now(), timeoutMs });
  }
  private async evaluate(input: unknown, credential?: unknown) {
    const command = taskEvaluationCommandSchema.parse(input); const { identity } = command;
    const principal = await authenticate(this.verifier, credential, identity.scopeId);
    await this.authorization.authorize(identity, principal);
    const actor = { id: principal.id, issuer: principal.issuer, subject: principal.subject };
    const replay = await this.store.loadRunReceipt(identity.scopeId, command.commandId);
    if (replay) {
      let stored;
      try {
        const { action, ...payload } = JSON.parse(replay.command);
        if (action !== 'apply-task-evaluation') throw new Error();
        stored = taskEvaluationCommitSchema.parse(payload);
      } catch { throw new RunStoreError('RUN_COMMAND_CONFLICT'); }
      if (stored.commandId !== command.commandId || stored.expectedRevision !== command.expectedRevision
        || !sameAttemptIdentity(stored.evaluation.identity, identity) || JSON.stringify(stored.actor) !== JSON.stringify(actor)) {
        throw new RunStoreError('RUN_COMMAND_CONFLICT');
      }
      const snapshot = parseRun(replay.snapshot);
      if (snapshot.identity.scopeId !== identity.scopeId || snapshot.identity.runId !== identity.runId
        || snapshot.identity.layoutRevision !== identity.layoutRevision || snapshot.revision !== stored.expectedRevision + 1
        || !snapshot.bindings.some(binding => sameAttemptIdentity(binding.identity, identity)
          && binding.observedRevision === stored.evaluation.attemptRevision + (stored.evaluation.quota ? 1 : 0))
          && !((stored.evaluation.stall || stored.evaluation.workerApprovalExpiryDigest || reviewStep(snapshot.graph, identity.taskId)) && (snapshot.previousBindings ?? []).some(binding => sameAttemptIdentity(binding.identity, identity)))) throw new RunStoreError('RUN_STORE_CORRUPT');
      assertRunExecution(snapshot.graph, snapshot.execution);
      return replay;
    }
    const run = parseRun(await this.store.loadRun(identity.scopeId, identity.runId));
    assertRunExecution(run.graph, run.execution);
    const attempt = await this.store.load(identity.scopeId, identity.attemptId);
    let dispatch = await this.store.loadBoundDispatch(identity);
    if (!dispatch?.terminal || dispatch.terminal.interrupted === null) return null;
    if (!attempt || !dispatch.output) throw new TaskEvaluationError('TASK_EVALUATION_NOT_READY');
    assertTaskEvaluationReady(run, attempt, dispatch, command.expectedRevision, identity, this.lifecycle.now(), !!this.stallRecovery);
    const task = run.graph.tasks.find(value => value.id === identity.taskId);
    if (!task) throw new TaskEvaluationError('TASK_EVALUATION_STALE');
    // A live operator hold defers automatic acceptance. Expired holds still drain their bound exits.
    const held = this.lifecycle.automatic && run.state.kind === 'parked' && run.state.reason === 'operator-hold'
      && readRunHold(run.state)?.source === 'operator' && run.state.deadline > this.lifecycle.now();
    if (held && dispatch.patch) throw new RunError('RUN_PARKED');
    // A typed input request is consumed only from complete, exact-attempt retained output after a clean host exit.
    const manifestEvaluation = { schemaVersion: 1 as const, evaluationId: command.commandId, identity, graphRevision: run.graph.revision,
      attemptRevision: attempt.revision, criteria: task.acceptanceCriteria.map(criterionId => ({ criterionId, verdict: 'unknown' as const, evidenceIds: ['dispatch-output'] })) };
    // R3: readiness admits only a watchdog stop here; its output is partial and is never read. Unproven effects keep today's evaluation-not-ready
    // hold (human/reconciliation).
    if (dispatch.terminal.interrupted === true && dispatch.terminal.interruptCause === 'inactivity') {
      if (!this.stallable(run, identity)) throw new TaskEvaluationError('TASK_EVALUATION_NOT_READY');
      const stopped = await this.workerModel(run, identity);
      const evaluation = taskEvaluationSchema.parse(bindTaskAcceptance(run, { ...manifestEvaluation, ...(stopped ? { model: stopped } : {}), stall: { cause: 'inactivity', backoffMs: this.stallRecovery!.backoffMs } }));
      proposeTaskEvaluationCommit(run, attempt, dispatch, command.expectedRevision, evaluation, { now: this.lifecycle.now(), timeoutMs: this.lifecycle.timeoutMs });
      await this.authorization.authorize(identity, principal);
      return this.store.commitTaskEvaluation({ commandId: command.commandId, actor, expectedRevision: command.expectedRevision, evaluation, dispatch, now: this.lifecycle.now(), timeoutMs: this.lifecycle.timeoutMs });
    }
    await verifyDispatchEvaluationEvidence(manifestEvaluation, dispatch.request, [{ evidenceId: 'dispatch-output', receipt: dispatch.output }],
      { async readDispatch() { return dispatch; } }, this.artifacts, this.limits);
    const retained = verifyRetainedOutputEnvelope(await this.artifacts.read(identity.scopeId, dispatch.output), identity);
    const model = await this.workerModel(run, identity);
    if (this.quotaRecovery && !dispatch.terminal.workerApprovalExpiry && model?.verdict !== 'substituted' && dispatch.terminal.interrupted === false && dispatch.terminal.exitCode !== 0) {
      const sealed = await readSealedWorkerEvents(this.store, this.artifacts, identity);
      const signal = model ? detectWorkerQuota(sealed, retained.stdout) : null;
      if (signal && model) {
        const log = sealedWorkerEventLog(await this.store.loadWorkerEventLog(identity.scopeId, identity.attemptId));
        const evidenceDigest = signal.source === 'exit-text' ? dispatch.output.digest : log?.events.digest ?? dispatch.output.digest;
        const evidenceDigests = [dispatch.output.digest, ...(log ? [log.events.digest] : []), ...(task.workInput && dispatch.patch ? [dispatch.patch.digest] : [])];
        const evaluation = taskEvaluationSchema.parse(bindTaskAcceptance(run, { ...manifestEvaluation, model, evidenceDigests,
          quota: { signal, channelId: model.requested.channelId, evidenceDigest, maxResumes: this.quotaRecovery.maxResumes, maxWaitMs: this.quotaRecovery.maxWaitMs } }));
        proposeTaskEvaluationCommit(run, attempt, dispatch, command.expectedRevision, evaluation, { now: this.lifecycle.now(), timeoutMs: this.lifecycle.timeoutMs });
        await this.authorization.authorize(identity, principal);
        return this.store.commitTaskEvaluation({ commandId: command.commandId, actor, expectedRevision: command.expectedRevision, evaluation, dispatch,
          now: this.lifecycle.now(), timeoutMs: this.lifecycle.timeoutMs });
      }
    }
    if (dispatch.terminal.workerApprovalExpiry) {
      const workerApprovalExpiryDigest = createHash('sha256').update(JSON.stringify(dispatch.terminal.workerApprovalExpiry)).digest('hex');
      const evaluation = taskEvaluationSchema.parse(bindTaskAcceptance(run, { ...manifestEvaluation, ...(model ? { model } : {}), workerApprovalExpiryDigest }));
      proposeTaskEvaluationCommit(run, attempt, dispatch, command.expectedRevision, evaluation, { now: this.lifecycle.now(), timeoutMs: this.lifecycle.timeoutMs });
      await this.authorization.authorize(identity, principal);
      return this.store.commitTaskEvaluation({ commandId: command.commandId, actor, expectedRevision: command.expectedRevision, evaluation, dispatch });
    }
    const reviewing = reviewStep(run.graph, identity.taskId);
    const finalReport = readWorkerFinalReport(retained.stdout);
    const workerExit = !reviewing && dispatch.terminal.exitCode === 0 && dispatch.terminal.interrupted !== true && finalReport.status === 'reported' ? finalReport.report.exit : undefined;
    if (model?.verdict !== 'substituted' && !workerExit && task.workInput && !dispatch.patch && this.preparePatch && run.revision === command.expectedRevision && !run.cancelRequested
      && !attempt.cancelRequested && dispatch.terminal.interrupted !== true) {
      try { await this.preparePatch(identity); }
      catch (error) {
        if (error && typeof error === 'object' && 'code' in error && ['PATCH_UNAVAILABLE', 'EXECUTION_NOT_CONFIGURED'].includes(String(error.code))) throw new TaskEvaluationError('TASK_EVALUATION_NOT_READY');
        throw error;
      }
      dispatch = await this.store.loadBoundDispatch(identity);
      if (!dispatch?.terminal || !dispatch.output) throw new TaskEvaluationError('TASK_EVALUATION_NOT_READY');
    }
    // Retain the finished worker's patch now. Automatic acceptance could otherwise complete the Run and lift its hold.
    if (held) throw new RunError('RUN_PARKED');
    const evidenceId = 'dispatch-output';
    const proposed = taskEvaluationSchema.parse(bindTaskAcceptance(run, { schemaVersion: 1, evaluationId: command.commandId, identity,
      graphRevision: run.graph.revision, attemptRevision: attempt.revision,
      criteria: task.acceptanceCriteria.map(criterionId => ({ criterionId, verdict: 'unknown', evidenceIds: [evidenceId] })),
      ...(model ? { model } : {}),
      ...(workerExit ? { workerExit } : {}),
    }));
    await verifyDispatchEvaluationEvidence(proposed, dispatch.request, [{ evidenceId, receipt: dispatch.output }],
      { async readDispatch() { return dispatch; } }, this.artifacts, this.limits);
    const criteria = [];
    const runPrincipal = proposed.criteria.some(item => run.execution.criteria.find(value => value.criterionId === item.criterionId)?.evaluator.implementation.id === 'operation-evidence')
      ? await this.store.loadRunEvaluationPrincipal?.(identity) : null;
    const binding = operationEvidenceBinding(dispatch.grant, runPrincipal,
      runPrincipal ? await this.store.loadAcceptedOperationSettlements?.(run) : undefined);
    for (const item of proposed.criteria) {
      const criterion = run.graph.criterionDefinitions.find(value => value.id === item.criterionId)!;
      const selected = run.execution.criteria.find(value => value.criterionId === item.criterionId)!;
      const result = workerExit ? 'unknown' : selected.evaluator.implementation.id === REVIEW_EVALUATOR
        ? dispatch.terminal.exitCode === 0 && !dispatch.terminal.interrupted && !dispatch.terminal.signal && this.authorization.readOutput
          ? await evaluateReview(run, identity, retained.stdout, this.store, this.artifacts, this.limits.maxTotalBytes,
            source => this.authorization.readOutput!(source, principal), this.stallRecovery?.effects) : 'unknown'
        : await this.evaluator.evaluate(selected.evaluator, criterion, dispatch.terminal,
        { identity, ...(selected.evaluator.implementation.id === 'operation-evidence' && binding ? { binding } : {}),
          ...(selected.evaluator.implementation.id === BEUSER_EVALUATOR.id
            ? { beuserEvidence: await readBeuserDispatchEvidence(dispatch, criterion.parameters, this.artifacts, this.limits) } : {}) });
      // ATAMA-0: a plain verdict rests on the verified retained dispatch output, so a pass names that evidence type for the class's
      // acceptance profile; an evaluator that reports its own evidence types (operation evidence) keeps exactly those.
      criteria.push(typeof result === 'string' ? { ...item, verdict: result, ...(result === 'pass' ? { evidenceTypes: [RETAINED_OUTPUT_EVIDENCE] } : {}) } : { ...item, ...result });
    }
    const output = verifyRetainedOutputEnvelope(await this.artifacts.read(identity.scopeId, dispatch.output), identity);
    const handoff = reviewing ? undefined : evaluateHandoff(output);
    const report = reviewing ? finalReport : readWorkerFinalReport(output.stdout);
    const notes = !reviewing && report.status === 'reported' ? report.report.sharedNotes : undefined;
    const sharedNotes = notes?.length ? { count: notes.length, digest: createHash('sha256').update(JSON.stringify(notes)).digest('hex') } : undefined;
    const workspaceChange = workerExit ? undefined : await readWorkspaceChange(task.workInput, identity, dispatch, this.store, this.artifacts, this.limits.maxTotalBytes);
    // R5 (owner D5a): a work task's clean exit records its report status; the domain fails a missing/invalid report, typed.
    // A reviewer's checks describe the candidate. The verdict reader checks them against acceptance, the transcript retains them.
    const reportEvidence = task.workInput && !workerExit && dispatch.terminal.exitCode === 0 ? { report: workerReportEvidence(report, !!reviewing) } : {};
    // D5a: a missing/invalid report shares the bounded R3 retry (a substituted model fails as before).
    const refusal = reportEvidence.report ? workerReportRefusal(reportEvidence.report) : null;
    const stall = (refusal === 'report-missing' || refusal === 'report-invalid') && model?.verdict !== 'substituted' && this.stallable(run, identity)
      ? { stall: { cause: refusal, backoffMs: this.stallRecovery!.backoffMs } } : {};
    const recovery = await evaluationRecovery(this.store, run, identity, dispatch, model, criteria);
    const evaluation = taskEvaluationSchema.parse(bindTaskAcceptance(run, { ...proposed, ...recovery, criteria, ...(handoff ? { handoff } : {}), ...(sharedNotes ? { sharedNotes } : {}), ...(workspaceChange ? { workspaceChange } : {}), ...reportEvidence, ...stall }));
    proposeTaskEvaluationCommit(run, attempt, dispatch, command.expectedRevision, evaluation, { now: this.lifecycle.now(), timeoutMs: this.lifecycle.timeoutMs });
    const restriction = await this.unknownPolicy?.decide(evaluation, principal);
    if (restriction !== undefined && restriction !== 'wait' && restriction !== 'fail') throw new TaskEvaluationError('TASK_EVALUATION_INVALID');
    await this.authorization.authorize(identity, principal);
    return this.store.commitTaskEvaluation({ commandId: command.commandId, actor,
      expectedRevision: command.expectedRevision, evaluation, dispatch,
      ...(restriction === 'fail' ? { unknownDisposition: 'fail' as const } : {}),
      now: this.lifecycle.now(), timeoutMs: this.lifecycle.timeoutMs });
  }
  /** R3 effect gate: a frozen stall policy, settled effects, a profile the adapter proves workspace-only and no criterion that reads business
   * operation settlements (an ERP/CRM effect stays with reconciliation). Anything uncertain is never re-run. */
  private stallable(run: RunSnapshot, identity: AttemptIdentity): boolean {
    const entry = run.execution.tasks.find(row => row.taskId === identity.taskId), task = run.graph.tasks.find(row => row.id === identity.taskId);
    const progress = run.progress.find(row => row.taskId === identity.taskId);
    if (!this.stallRecovery || !entry?.stall || !task || progress?.phase !== 'evaluating' || progress.unresolvedEffects
      || task.acceptanceCriteria.some(id => run.execution.criteria.find(row => row.criterionId === id)?.evaluator.implementation.id === 'operation-evidence')) return false;
    try { return this.stallRecovery.effects(entry.profile) === 'workspace-only'; } catch { return false; }
  }
  /**
   * Worker model evidence of a pinned attempt (WORKER-CURRENCY-2, owner rule A; Jev 933e43f2, 58ffe1c9): the host-sealed verdict from the
   * sealed event log, recorded with the evaluation; the domain turns `substituted` into a failed Task and a Claude attempt without a
   * sealed `verified` verdict into a hold. A present but unreadable log refuses evaluation (typed, nothing recorded): never a silent pass.
   */
  private async workerModel(run: RunSnapshot, identity: AttemptIdentity): Promise<TaskEvaluationModel | undefined> {
    if (!readWorkerModelPin(run.execution.tasks.find(entry => entry.taskId === identity.taskId)?.profile.parameters)) return undefined;
    let sealed;
    try { sealed = await readSealedWorkerEvents(this.store, this.artifacts, identity); }
    catch { throw new TaskEvidenceError('TASK_EVIDENCE_INVALID'); }
    const view = projectAttemptWorkerModels(run, identity.taskId, sealed)!;
    return { provider: view.provider, evidenceCapability: view.evidenceCapability, requested: view.requested, init: view.init, usage: view.usage,
      verdict: view.verdict === 'pending' ? 'unverified' : view.verdict, unexpected: view.unexpected, evidence: sealed ? 'sealed' : 'absent' };
  }
}
