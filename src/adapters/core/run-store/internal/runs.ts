import { SqliteEffectJournal } from '#adapters/core/sqlite-effect-store/index.js';
import { readRunResourceCapacity } from '#adapters/core/sqlite-model-invocation/index.js';
import { SqliteRunProposals } from '#adapters/core/run-proposal-store/index.js';
import { readDispatchFence } from './dispatch-fence.js';
import { propagateRunCancellation } from './run-cancellation.js';
import { releaseHeldExits, settleRunCancellation } from './run-settlement.js';
import { SqliteExecutionPools } from './pools.js';
import { type RunAdmissionFilter, assertLostDispatchReleaseReplay, assertLostDispatchReleaseAudit, dispatchReleaseReceiptId, encodeLostDispatchWrite, proposeLostDispatchFence, assertLostDispatchAudit, assertLostDispatchReplay, DispatchError, type LostDispatchWrite, type LostDispatchAudit, runCancellationSchema, type RunCancellation, runCreateSchema, runReservationSchema, runProjectionSchema, RunStoreError, planSchedulingWave, assertRunExecution, assertTaskEvaluationCustody, diagnoseReservationWave, proposeTaskEvaluationCommit, taskEvaluationCommitSchema, type TaskEvaluationCommit, type ExecutionPool, runExecutionPolicySchema, type RunCapacityBinding, type RunCreate, type RunReservation, type RunProjection, type RunReceipt, type RunWorkspaceCustody, matchRunLifecycleCommand, proposeRunLifecycleWrite, runLifecycleWriteSchema, RunLifecycleError, type RunLifecycleWrite, type AuditStore } from '#engine/index.js';
import type { DatabaseSync } from 'node:sqlite';
import { sameAttemptIdentity, type AttemptIdentity, nextWorkerApproval, updateWorkerApproval, type RunSnapshot, type WorkerApprovalWait, type WorkerApprovalExpiry, releaseWorkerCustody, verifiedPrincipalSchema, readWorkerModelPin, identitySchema, requestRunCancellation, createRun, reserveRunTasks, runSnapshotSchema, createAttempt, attemptSnapshotSchema, observeRunAttempt, observeRunAttemptClosure, closesAttemptWithoutExit, RunError, TaskEvaluationError, type TaskDecisionHostEvidence } from '#domain/index.js';
import { readRunBoundDispatch } from './run-dispatch-lookup.js';
import { readTaskHandoffEvaluation } from './handoff-evaluation.js';
import { SqliteRunWorkspaceCustody } from './run-workspace-custody.js';
import { assertEvaluationDigests, readEvaluationDigests, bindOperationEvidenceUse } from './evaluation-evidence.js';
import { decodeLedgerRunSnapshot as decodeRunSnapshot, withRunCapacityBindings, quotaHeldTasks, restoreQuotaBounds, persistQuotaAttempt, recordAcceptanceMetric, sqliteFailure, ledgerTransaction, decodeStored } from '#adapters/core/sqlite-ledger/index.js';
import { SqliteAuditStore } from '#adapters/core/audit-store/index.js';
export async function readRunReceipt(db: DatabaseSync, scopeInput: string, commandInput: string): Promise<RunReceipt | null> {
  const scopeId = identitySchema.parse(scopeInput); const commandId = identitySchema.parse(commandInput);
  try {
    const row = db.prepare('SELECT command,snapshot FROM run_receipts WHERE scope_id=? AND command_id=?').get(scopeId, commandId);
    if (!row) return null;
    const snapshot = decodeStored(runSnapshotSchema, row.snapshot, () => new RunStoreError('RUN_STORE_CORRUPT'), value => value.identity.scopeId === scopeId && typeof row.command === 'string');
    return Object.freeze({ commandId, command: String(row.command), snapshot });
  } catch (error) { throw sqliteFailure(error); }
}
/** Uses dispatches_run. A pending claim already owns the attempt, even before launch. */
export function hasLiveRunDispatch(db: DatabaseSync, scopeId: string, runId: string) {
  return !!db.prepare(`SELECT 1 FROM dispatches WHERE scope_id=? AND json_valid(record)
    AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.request.identity.runId') END)=?
    AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.terminal') END) IS NULL LIMIT 1`).get(scopeId, runId);
}
export function readRunSnapshot(db: DatabaseSync, scopeId: string, runId: string) {
  try {
    const row = db.prepare('SELECT revision,snapshot FROM runs WHERE scope_id=? AND run_id=?').get(scopeId, runId);
    if (!row) return null;
    const snapshot = decodeRunSnapshot(row.snapshot, scopeId, runId);
    if (snapshot.revision !== row.revision) throw new RunStoreError('RUN_STORE_CORRUPT');
    if (!snapshot.workerApprovalWaits) return snapshot;
    return runSnapshotSchema.parse({ ...snapshot, workerApprovalWaits: snapshot.workerApprovalWaits.map(w => ({
      ...w, blocked: restartEffects(db, snapshot, w, false).blocked })) });
  } catch (error) { throw sqliteFailure(error); }
}
interface RestartPort {
  source(db: DatabaseSync, proof: WorkerApprovalExpiry): void;
  open(db: DatabaseSync, run: RunSnapshot, proof: WorkerApprovalExpiry, evidence: unknown, write: RunLifecycleWrite): RunSnapshot;
  check(db: DatabaseSync, run: RunSnapshot, wait: WorkerApprovalWait, evidence: unknown, now: number): boolean;
}
function restartEffects(db: DatabaseSync, run: RunSnapshot, wait: WorkerApprovalWait, evidence = true) {
  const { scopeId, taskId } = wait.source, journal = new SqliteEffectJournal(db);
  let blocked: WorkerApprovalWait['blocked'];
  const prior = run.previousBindings?.filter(b => b.identity.taskId === taskId) ?? [];
  const records = prior.map(b => {
    const rows = db.prepare("SELECT state,command_id,target_kind,target_id,sequence,idempotency_key_hash,record FROM effect_intents WHERE scope_id=? AND json_extract(record,'$.intent.producer.identity.attemptId')=? ORDER BY sequence,command_id")
      .iterate(scopeId, b.identity.attemptId);
    const effects: string[] = [];
    let workspace: string | undefined;
    for (const effect of rows) {
      workspace ??= readRunBoundDispatch(db, b.identity).dispatch?.request.workspace;
      const local = workspace && journal.workspaceWriter(effect, scopeId, workspace);
      if (local && sameAttemptIdentity(local, b.identity)) continue;
      if (evidence) effects.push(String(effect.record));
      if (effect.state === 'settled') blocked ??= 'RUN_RESTART_EFFECT_SETTLED';
      else if (effect.state !== 'refused') blocked = 'RUN_RESTART_EFFECT_UNCERTAIN';
    }
    return [b.identity, effects] as const;
  });
  return { blocked, records };
}
function restartEvidence(db: DatabaseSync, run: RunSnapshot, wait: WorkerApprovalWait) {
  const effects = restartEffects(db, run, wait);
  if (effects.blocked) throw new RunError(effects.blocked);
  const records = effects.records.map(([id, rows]) => [id, rows, readEvaluationDigests(db, id)]);
  const origin = run.previousBindings?.find(b => b.observedKind === 'exited' && b.restartRequired === wait.proofDigest && b.identity.taskId === wait.source.taskId);
  if (!origin) throw new RunError('RUN_DECISION_NOT_READY');
  const source = readRunBoundDispatch(db, origin.identity).dispatch;
  const proof = source?.terminal?.workerApprovalExpiry;
  if (!proof || !source?.output || source.terminal?.interrupted !== false) throw new RunError('RUN_DECISION_NOT_READY');
  return { proof, records };
}
export class SqliteRunJournal {
  assertRestartLaunch(identity: AttemptIdentity) {
    ledgerTransaction(this.db, () => {
      const run = readRunSnapshot(this.db, identity.scopeId, identity.runId);
      const receipt = run?.bindings.find(b => sameAttemptIdentity(b.identity, identity))?.restartReceipt;
      if (!run || run.state.kind !== 'running' || run.cancelRequested || !receipt || !this.restart) throw new RunError('RUN_RESTART_NOT_LAUNCHED');
      try {
        const basis = restartEvidence(this.db, run, receipt);
        this.restart.source(this.db, basis.proof);
        if (this.restart.check(this.db, run, receipt, basis, this.timing.now())) return;
      } catch (error) {
        if (!(error instanceof RunError)) throw error;
      }
      throw new RunError('RUN_RESTART_NOT_LAUNCHED');
    }, { join: true });
  }
  static decideRestart(db: DatabaseSync, scope: string, id: string, decide: (run: RunSnapshot, evidence: unknown) => RunSnapshot) {
    if (!db.isTransaction) throw new RunStoreError('RUN_STORE_CONFLICT');
    const run = readRunSnapshot(db, scope, id), wait = run && nextWorkerApproval(run);
    if (!run || !wait) throw new RunStoreError('RUN_STORE_CONFLICT');
    const next = decide(run, restartEvidence(db, run, wait));
    if (db.prepare('UPDATE runs SET list_v1=NULL,revision=?,snapshot=? WHERE scope_id=? AND run_id=? AND revision=?')
      .run(next.revision, JSON.stringify(next), scope, id, run.revision).changes !== 1) throw new RunStoreError('RUN_STORE_CONFLICT');
  }
  constructor(private readonly db: DatabaseSync, private readonly admission: Pick<RunAdmissionFilter, 'excluded'> | undefined,
    private readonly timing: { now: () => number; timeoutMs: number }, private readonly poolCeiling?: number, private readonly restart?: RestartPort) {}
  private receipt(scopeId: string, runId: string, commandId: string, command: string, matches: (prior: string) => boolean = prior => prior === command): RunReceipt | null {
    const row = this.db.prepare('SELECT command,snapshot FROM run_receipts WHERE scope_id=? AND command_id=?').get(scopeId, commandId);
    if (!row) return null;
    if (typeof row.command !== 'string' || !matches(row.command)) throw new RunStoreError('RUN_COMMAND_CONFLICT');
    return Object.freeze({ commandId, command: row.command, snapshot: decodeRunSnapshot(row.snapshot, scopeId, runId) });
  }
  private record(receipt: RunReceipt): RunReceipt {
    this.db.prepare('INSERT INTO run_receipts(scope_id,command_id,command,snapshot) VALUES(?,?,?,?)')
      .run(receipt.snapshot.identity.scopeId, receipt.commandId, receipt.command, JSON.stringify(receipt.snapshot));
    return Object.freeze(receipt);
  }
  async loadRunReceipt(scopeId: string, commandId: string) { return readRunReceipt(this.db, scopeId, commandId); }
  async createExecutionPool(input: ExecutionPool) { return ledgerTransaction(this.db, () => new SqliteExecutionPools(this.db).create(input)); }
  async loadRun(scopeId: string, runId: string) { return readRunSnapshot(this.db, scopeId, runId); }
  async fenceLostDispatch(input: LostDispatchWrite, audit: LostDispatchAudit): Promise<RunReceipt> {
    const { write, commandId, command } = encodeLostDispatchWrite(input), { scopeId, runId, attemptId } = write.identity;
    if (typeof audit !== 'function') throw new DispatchError('DISPATCH_NOT_ADMITTED');
    return ledgerTransaction(this.db, () => {
      const { dispatch: custody } = readRunBoundDispatch(this.db, write.identity);
      if (custody) readDispatchFence(this.db, custody);
      const replay = this.receipt(scopeId, runId, commandId, command);
      const prior = this.db.prepare('SELECT command,snapshot FROM attempt_receipts WHERE scope_id=? AND command_id=?').get(scopeId, commandId);
      if (replay) { assertLostDispatchReplay(prior, replay, write); return replay; }
      if (prior) throw new DispatchError('DISPATCH_CORRUPT');
      const { run, dispatch } = readRunBoundDispatch(this.db, write.identity);
      const row = this.db.prepare('SELECT revision,snapshot FROM attempts WHERE scope_id=? AND attempt_id=?').get(scopeId, attemptId);
      const { attempt, snapshot } = proposeLostDispatchFence(run, row, dispatch, write);
      const encoded = JSON.stringify(attempt);
      const updated = this.db.prepare('UPDATE attempts SET revision=?,snapshot=? WHERE scope_id=? AND attempt_id=? AND revision=?')
        .run(attempt.revision, encoded, scopeId, attemptId, write.expectedAttemptRevision);
      if (updated.changes !== 1) throw new DispatchError('DISPATCH_CONFLICT');
      const projected = this.db.prepare('UPDATE runs SET list_v1=NULL,revision=?,snapshot=? WHERE scope_id=? AND run_id=? AND revision=?')
        .run(snapshot.revision, JSON.stringify(snapshot), scopeId, runId, write.expectedRunRevision);
      if (projected.changes !== 1) throw new DispatchError('DISPATCH_CONFLICT');
      const sealed = assertLostDispatchAudit(audit(new SqliteAuditStore(this.db), snapshot), snapshot, command, write);
      const logged = this.db.prepare('SELECT record FROM audit_events WHERE scope_id=? AND event_id=?').get(scopeId, sealed.event.eventId);
      if (logged?.record !== JSON.stringify(sealed)) throw new DispatchError('DISPATCH_CORRUPT');
      this.db.prepare('INSERT INTO attempt_receipts(scope_id,command_id,command,snapshot) VALUES(?,?,?,?)').run(scopeId, commandId, command, encoded);
      return this.record({ commandId, command, snapshot });
    });
  }
  async releaseLostDispatch(write: import('#engine/index.js').LostDispatchRelease, audit: LostDispatchAudit): Promise<RunReceipt> {
    const actor = verifiedPrincipalSchema.parse(write.actor), { scopeId, runId } = write.identity;
    if (!actor.scopeIds.includes(scopeId) || typeof audit !== 'function') throw new DispatchError('DISPATCH_NOT_ADMITTED');
    const commandId = dispatchReleaseReceiptId(write.identity, write.owner);
    const command = JSON.stringify({ operation: 'release-worker-custody', identity: write.identity, owner: write.owner, actor, proof: write.proof });
    return ledgerTransaction(this.db, () => {
      const { run, dispatch } = readRunBoundDispatch(this.db, write.identity);
      if (!dispatch || dispatch.owner !== write.owner) throw new DispatchError('DISPATCH_CONFLICT');
      const fence = readDispatchFence(this.db, dispatch);
      if (!fence || write.proof.receiptId !== commandId) throw new DispatchError('DISPATCH_CONFLICT');
      const replay = this.receipt(scopeId, runId, commandId, command);
      if (replay) { assertLostDispatchReleaseReplay(replay, write, dispatch, { identity: write.identity, owner: write.owner, receiptId: fence.receiptId }, this.db.prepare('SELECT record FROM audit_events WHERE scope_id=? AND event_id=?').get(scopeId, commandId)?.record); return replay; }
      const snapshot = releaseWorkerCustody(run, write.expectedRunRevision, { identity: write.identity, owner: write.owner, launch: dispatch.launch, lost: fence.snapshot.lastObservation?.result.kind === 'unknown', worker: dispatch.worker ?? null, containerId: dispatch.containerId ?? null },
        { identity: write.identity, owner: write.owner, receiptId: fence.receiptId }, write.proof);
      const updated = this.db.prepare('UPDATE runs SET list_v1=NULL,revision=?,snapshot=? WHERE scope_id=? AND run_id=? AND revision=?').run(snapshot.revision, JSON.stringify(snapshot), scopeId, runId, write.expectedRunRevision);
      if (updated.changes !== 1) throw new DispatchError('DISPATCH_CONFLICT');
      const sealed = assertLostDispatchReleaseAudit(audit(new SqliteAuditStore(this.db), snapshot), snapshot, command, write);
      if (this.db.prepare('SELECT record FROM audit_events WHERE scope_id=? AND event_id=?').get(scopeId, commandId)?.record !== JSON.stringify(sealed)) throw new DispatchError('DISPATCH_CORRUPT');
      return this.record({ commandId, command, snapshot });
    });
  }
  async loadRunExecutionPolicy(scopeInput: string, runInput: string) {
    const scopeId = identitySchema.parse(scopeInput), runId = identitySchema.parse(runInput);
    try {
      const row = this.db.prepare('SELECT revision,snapshot,policy FROM runs WHERE scope_id=? AND run_id=?').get(scopeId, runId);
      if (!row) throw new RunStoreError('RUN_STORE_CONFLICT');
      const snapshot = decodeRunSnapshot(row.snapshot, scopeId, runId);
      if (snapshot.revision !== row.revision) throw new RunStoreError('RUN_STORE_CORRUPT');
      try { assertRunExecution(snapshot.graph, snapshot.execution); return runExecutionPolicySchema.parse(JSON.parse(String(row.policy))); }
      catch { throw new RunStoreError('RUN_STORE_CORRUPT'); }
    } catch (error) { throw sqliteFailure(error); }
  }
  async projectRunAttempt(input: RunProjection): Promise<RunReceipt> {
    const parsed = runProjectionSchema.parse(input), command = JSON.stringify({ action: 'project-run-attempt', ...parsed }), { scopeId, runId } = parsed;
    return ledgerTransaction(this.db, () => {
      const replay = this.receipt(scopeId, runId, parsed.commandId, command); if (replay) return replay;
      const row = this.db.prepare('SELECT revision,snapshot FROM runs WHERE scope_id=? AND run_id=?').get(scopeId, runId);
      if (!row || row.revision !== parsed.expectedRevision) throw new RunStoreError('RUN_STORE_CONFLICT');
      const current = decodeRunSnapshot(row.snapshot, scopeId, runId);
      if (current.revision !== row.revision) throw new RunStoreError('RUN_STORE_CORRUPT');
      const evidence = this.db.prepare('SELECT revision,snapshot FROM attempts WHERE scope_id=? AND attempt_id=?').get(scopeId, parsed.attemptId);
      if (!evidence) throw new RunStoreError('RUN_STORE_CONFLICT');
      let attempt;
      try { attempt = attemptSnapshotSchema.parse(JSON.parse(String(evidence.snapshot))); } catch { throw new RunStoreError('RUN_STORE_CORRUPT'); }
      if (attempt.revision !== evidence.revision || attempt.identity.scopeId !== scopeId || attempt.identity.attemptId !== parsed.attemptId) throw new RunStoreError('RUN_STORE_CORRUPT');
      // A closing refusal is projected with its timing (PRE-7: an environment refusal parks the Run instead of failing the task).
      const snapshot = closesAttemptWithoutExit(attempt.lastObservation?.result.kind) ? observeRunAttemptClosure(current, parsed.expectedRevision, attempt, this.timing.now(), this.timing.timeoutMs)
        : observeRunAttempt(current, parsed.expectedRevision, attempt);
      const updated = this.db.prepare('UPDATE runs SET list_v1=NULL,revision=?,snapshot=? WHERE scope_id=? AND run_id=? AND revision=?')
        .run(snapshot.revision, JSON.stringify(snapshot), scopeId, runId, parsed.expectedRevision);
      if (updated.changes !== 1) throw new RunStoreError('RUN_STORE_CONFLICT');
      return this.record({ commandId: parsed.commandId, command, snapshot });
    });
  }
  async commitTaskEvaluation(input: TaskEvaluationCommit): Promise<RunReceipt> {
    const parsed = taskEvaluationCommitSchema.parse(input), { scopeId, runId, attemptId } = parsed.evaluation.identity;
    return ledgerTransaction(this.db, () => {
      const { run, dispatch } = readRunBoundDispatch(this.db, parsed.evaluation.identity);
      const normalized = bindOperationEvidenceUse(this.db, run, parsed.evaluation);
      const command = JSON.stringify({ action: 'apply-task-evaluation', ...parsed, evaluation: normalized });
      const replay = this.receipt(scopeId, runId, parsed.commandId, command, prior => prior === command || prior === JSON.stringify({ action: 'apply-task-evaluation', ...parsed })); if (replay) return replay;
      if (!dispatch) throw new RunStoreError('RUN_STORE_CONFLICT');
      assertTaskEvaluationCustody(parsed.dispatch, dispatch);
      if (dispatch.terminal?.workerApprovalExpiry) {
        if (!this.restart) throw new TaskEvaluationError('TASK_EVALUATION_NOT_READY');
        this.restart.source(this.db, dispatch.terminal.workerApprovalExpiry);
      }
      assertEvaluationDigests(this.db, parsed.evaluation);
      const row = this.db.prepare('SELECT revision,snapshot FROM attempts WHERE scope_id=? AND attempt_id=?').get(scopeId, attemptId);
      if (!row) throw new RunStoreError('RUN_STORE_CONFLICT');
      let attempt; try { attempt = attemptSnapshotSchema.parse(JSON.parse(String(row.snapshot))); }
      catch { throw new RunStoreError('RUN_STORE_CORRUPT'); }
      if (attempt.revision !== row.revision || attempt.identity.scopeId !== scopeId || attempt.identity.attemptId !== attemptId) throw new RunStoreError('RUN_STORE_CORRUPT');
      const evaluation = { ...normalized, evidenceDigests: normalized.evidenceDigests ?? Object.values(readEvaluationDigests(this.db, parsed.evaluation.identity)).filter((value): value is string => value !== undefined) };
      const proposed = proposeTaskEvaluationCommit(run, attempt, dispatch, parsed.expectedRevision, evaluation,
        { now: parsed.now ?? this.timing.now(), timeoutMs: parsed.timeoutMs ?? this.timing.timeoutMs, ...(parsed.unknownDisposition ? { unknownDisposition: parsed.unknownDisposition } : {}) });
      if (proposed.attempt) persistQuotaAttempt(this.db, attempt, proposed.attempt);
      const updated = this.db.prepare('UPDATE runs SET list_v1=NULL,revision=?,snapshot=? WHERE scope_id=? AND run_id=? AND revision=?')
        .run(proposed.snapshot.revision, JSON.stringify(proposed.snapshot), scopeId, runId, parsed.expectedRevision);
      if (updated.changes !== 1) throw new RunStoreError('RUN_STORE_CONFLICT');
      this.db.prepare('INSERT OR IGNORE INTO task_evaluation_observations(scope_id,run_id,attempt_id,attempt_revision) VALUES(?,?,?,?)')
        .run(scopeId, runId, attemptId, parsed.evaluation.attemptRevision);
      const receipt = this.record({ commandId: parsed.commandId, command, snapshot: proposed.snapshot });
      recordAcceptanceMetric(this.db, parsed.commandId, proposed.snapshot); return receipt;
    });
  }
  /** Decision, CAS snapshot, replay receipt and the sealed audit event share one transaction. `clock` (a decision's time) is read only inside it,
   * holding the ledger's write lock, so a deadline that passed while the writer waited for the lock refuses; the audit records that same time. */
  async commitRunLifecycle(input: RunLifecycleWrite, audit?: (store: AuditStore, snapshot: import('#domain/index.js').RunSnapshot, at: number) => void, clock?: () => number,
    sameFile?: () => boolean): Promise<RunReceipt> {
    const parsed = runLifecycleWriteSchema.parse(input), command = JSON.stringify({ operation: 'run-lifecycle', ...parsed });
    const { scopeId, runId, commandId, expectedRevision, now } = parsed;
    const matches = (prior: string) => matchRunLifecycleCommand(prior, command);
    if (['accept', 'reject', 'answer', 'hold', 'park-progression', 'close', 'resume'].includes(parsed.action) && !audit) throw new RunLifecycleError('TASK_DECISION_HUMAN_REQUIRED');
    if (parsed.action === 'expire') {
      const replay = this.receipt(scopeId, runId, commandId, command, matches);
      if (replay) return replay;
      const current = await this.loadRun(scopeId, runId);
      if (!current || current.revision !== expectedRevision) throw new RunStoreError('RUN_STORE_CONFLICT');
      const due = (current.state.kind === 'parked' && current.state.deadline <= now) || (current.progress.some(task => task.decision && task.decision.deadline <= now) || current.workerApprovalWaits?.some(w => w.deadline <= now || w.renewal && (w.renewal.expiresAt <= now || !w.restartGrant && w.renewal.revision !== current.revision)));
      if (!due) return Object.freeze({ commandId, command, snapshot: current });
    }
    return ledgerTransaction(this.db, () => {
      // Owner 266: the person's accept writes only to the ledger file its shown target was read from (another file at this path refuses).
      if (sameFile && !sameFile()) throw new RunStoreError('RUN_CONTROL_BINDING_CHANGED');
      const replay = this.receipt(scopeId, runId, commandId, command, prior => {
        try { return matches(prior); } catch { throw new RunStoreError('RUN_STORE_CORRUPT'); }
      }); if (replay) return replay;
      const row = this.db.prepare('SELECT revision,snapshot FROM runs WHERE scope_id=? AND run_id=?').get(scopeId, runId);
      if (!row || row.revision !== expectedRevision) throw new RunStoreError('RUN_STORE_CONFLICT');
      const current = decodeRunSnapshot(row.snapshot, scopeId, runId);
      if (current.revision !== row.revision) throw new RunStoreError('RUN_STORE_CORRUPT');
      // A dispatch claim does not advance the Run revision. Recheck under the park write lock.
      if (parsed.action === 'park-progression' && parsed.failureCode === 'NATIVE_WORKER_RESERVATION_EXPIRED'
        && hasLiveRunDispatch(this.db, scopeId, runId)) throw new RunStoreError('RUN_STORE_CONFLICT');
      const binding = current.bindings.find(value => value.identity.taskId === parsed.taskId);
      // The executor can enrich the exit without changing either revision. Check again inside the park transaction.
      if (parsed.exitEvidenceDeadline !== undefined) {
        const dispatch = binding && readRunBoundDispatch(this.db, binding.identity).dispatch;
        if (binding?.observedKind !== 'exited' || binding.identity.attemptId !== parsed.attemptId || dispatch?.terminal?.interrupted !== null || dispatch.exitEvidenceWait?.deadline !== parsed.exitEvidenceDeadline
          || dispatch.cancellation || readDispatchFence(this.db, dispatch)) throw new RunStoreError('RUN_STORE_CONFLICT');
      }
      let host: TaskDecisionHostEvidence | undefined;
      if (parsed.action === 'accept' && binding) {
        // Bind the retained bytes for both the preview and the person's explicit order without a preview.
        const bound = parsed.shownPatch ?? parsed.sentencePatch;
        if (bound !== undefined && readRunBoundDispatch(this.db, binding.identity).dispatch?.patch?.digest !== bound) throw new RunStoreError('RUN_CONTROL_BINDING_CHANGED');
        const evaluation = readTaskHandoffEvaluation(this.db, binding.identity);
        if (evaluation && bindOperationEvidenceUse(this.db, current, evaluation).criteria.some(row => row.reason === 'OPERATION_EVIDENCE_OTHER_RUN')) throw new TaskEvaluationError('OPERATION_EVIDENCE_OTHER_RUN');
        // Owner 266: the host evidence is this attempt's own retained patch, the one its evaluation recorded (logs and output never qualify).
        const patch = evaluation?.workspaceChange?.patchDigest;
        host = { retainedPatch: patch !== undefined && readEvaluationDigests(this.db, binding.identity).patch === patch,
          modelVerified: evaluation?.model?.verdict === 'verified' && evaluation.model.evidence === 'sealed' };
      }
      const evidence = parsed.action === 'park-task' && binding ? Object.values(readEvaluationDigests(this.db, binding.identity)).filter((value): value is string => value !== undefined) : undefined;
      const write = clock ? runLifecycleWriteSchema.parse({ ...parsed, now: clock() }) : parsed;
      let snapshot = proposeRunLifecycleWrite(restoreQuotaBounds(this.db, current), write, !!audit, evidence, host);
      if (write.action === 'hold') snapshot = releaseHeldExits(this.db, snapshot);
      if (write.action === 'resume' && current.state.kind === 'parked' && current.state.reason === 'worker-approval-expired' && !current.state.operatorHold) {
        const wait = nextWorkerApproval(current);
        if (!wait || !this.restart || !write.decision || write.decision.step !== 'human-step' || !(write.decision.deciderClass === 'human-tty'
          || write.decision.deciderClass === 'ai-policy' && write.decision.ruleId)) throw new RunError('RUN_DECISION_NOT_READY');
        const basis = restartEvidence(this.db, current, wait);
        snapshot = this.restart.open(this.db, current, basis.proof, basis, write);
      }
      // Runtime checks that found no transition write neither a revision nor a replay receipt on every poll.
      if (parsed.action === 'expire' && snapshot.revision === current.revision) return Object.freeze({ commandId, command, snapshot });
      const updated = this.db.prepare('UPDATE runs SET list_v1=NULL,revision=?,snapshot=? WHERE scope_id=? AND run_id=? AND revision=?')
        .run(snapshot.revision, JSON.stringify(snapshot), scopeId, runId, expectedRevision);
      if (updated.changes !== 1) throw new RunStoreError('RUN_STORE_CONFLICT');
      audit?.(new SqliteAuditStore(this.db), snapshot, write.now);
      const receipt = this.record({ commandId, command: clock ? JSON.stringify({ operation: 'run-lifecycle', ...write }) : command, snapshot });
      recordAcceptanceMetric(this.db, commandId, snapshot); return receipt;
    });
  }
  async cancelRun(input: RunCancellation): Promise<RunReceipt> {
    const parsed = runCancellationSchema.parse(input); const command = JSON.stringify({ action: 'cancel-run', ...parsed });
    const { scopeId, runId } = parsed;
    return ledgerTransaction(this.db, () => {
      const replay = this.receipt(scopeId, runId, parsed.commandId, command); if (replay) return replay;
      const row = this.db.prepare('SELECT revision,snapshot FROM runs WHERE scope_id=? AND run_id=?').get(scopeId, runId);
      if (!row) throw new RunStoreError('RUN_NOT_FOUND');
      if (row.revision !== parsed.expectedRevision) throw new RunStoreError('RUN_STORE_CONFLICT');
      const current = decodeRunSnapshot(row.snapshot, scopeId, runId);
      if (current.revision !== row.revision) throw new RunStoreError('RUN_STORE_CORRUPT');
      propagateRunCancellation(this.db, current, parsed.actor);
      // Unlaunched attempts are prevented and already-exited unevaluated ones settled in the same transaction; running ones await delivery.
      const timing = { now: this.timing.now(), timeoutMs: this.timing.timeoutMs };
      const snapshot = settleRunCancellation(this.db, requestRunCancellation(current, parsed.expectedRevision, timing), timing);
      const updated = this.db.prepare('UPDATE runs SET list_v1=NULL,revision=?,snapshot=? WHERE scope_id=? AND run_id=? AND revision=?')
        .run(snapshot.revision, JSON.stringify(snapshot), scopeId, runId, parsed.expectedRevision);
      if (updated.changes !== 1) throw new RunStoreError('RUN_STORE_CONFLICT');
      return this.record({ commandId: parsed.commandId, command, snapshot });
    });
  }
  async createRun(input: RunCreate, workspace?: RunWorkspaceCustody, assertAuthority?: () => number | void, resources: readonly RunCapacityBinding[] = [], committed?: (receipt: RunReceipt, commit: 'fresh' | 'replay') => void): Promise<RunReceipt> {
    const parsed = runCreateSchema.parse(input); assertRunExecution(parsed.graph, parsed.execution); const command = JSON.stringify({ action: 'create-run', ...parsed });
    const { scopeId, runId } = parsed.identity;
    if (workspace && (workspace.scopeId !== scopeId || workspace.runId !== runId)) throw new RunStoreError('RUN_COMMAND_CONFLICT');
    let commit: 'fresh' | 'replay' = 'replay';
    const result = ledgerTransaction(this.db, () => withRunCapacityBindings(this.db, parsed, resources, () => {
      const custody = new SqliteRunWorkspaceCustody(this.db);
      const replay = this.receipt(scopeId, runId, parsed.commandId, command);
      if (replay) { if (workspace && !custody.matchesWithin(workspace)) throw new RunStoreError('RUN_COMMAND_CONFLICT'); return replay; }
      const proposals = new SqliteRunProposals(this.db), proposal = proposals.requireWithin(parsed);
      const admittedAt = assertAuthority?.() ?? parsed.now;
      const snapshot = { ...createRun(parsed.identity, parsed.graph, parsed.now, parsed.execution, parsed.branch), ...(parsed.proposal ? { proposal: parsed.proposal } : {}), ...(parsed.authority ? { authority: parsed.authority } : {}) };
      new SqliteExecutionPools(this.db).require(parsed.policy.poolId);
      planSchedulingWave(snapshot.graph, { schemaVersion: 2, capacity: parsed.policy.capacity, ordering: parsed.policy.ordering, snapshot: { graphRevision: snapshot.graph.revision, now: parsed.now, progress: snapshot.progress } });
      const row = this.db.prepare('INSERT INTO runs(scope_id,run_id,revision,snapshot,policy) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING')
        .run(scopeId, runId, snapshot.revision, JSON.stringify(snapshot), JSON.stringify(parsed.policy));
      if (row.changes !== 1) throw new RunStoreError('RUN_STORE_CONFLICT');
      // Admission and automatic progression intent commit together. Migration never retroactively opts in old Runs.
      this.db.prepare('INSERT INTO run_execution_intents(scope_id,run_id,actor_id,issuer,subject,admitted_at,command_id) VALUES(?,?,?,?,?,?,?)')
        .run(scopeId, runId, parsed.actor.id, parsed.actor.issuer, parsed.actor.subject, admittedAt, parsed.commandId);
      // A pinned workspace is durable before any progression turn can observe the Run (never sampled from a moving HEAD later).
      if (workspace) custody.admitWithin(workspace);
      const receipt = this.record({ commandId: parsed.commandId, command, snapshot });
      proposals.acceptWithin(proposal, receipt); commit = 'fresh'; return receipt;
    }));
    committed?.(result, commit); return result;
  }
  async reserveRunTasks(input: RunReservation): Promise<RunReceipt> {
    const parsed = runReservationSchema.parse(input), command = JSON.stringify({ action: 'reserve-run-tasks', ...parsed }), { scopeId, runId } = parsed;
    return ledgerTransaction(this.db, () => {
      const replay = this.receipt(scopeId, runId, parsed.commandId, command); if (replay) return replay;
      const row = this.db.prepare('SELECT revision,snapshot,policy FROM runs WHERE scope_id=? AND run_id=?').get(scopeId, runId);
      if (!row || row.revision !== parsed.expectedRevision) throw new RunStoreError('RUN_STORE_CONFLICT');
      const current = decodeRunSnapshot(row.snapshot, scopeId, runId);
      if (current.revision !== row.revision) throw new RunStoreError('RUN_STORE_CORRUPT');
      // Cancellation closes never-reserved tasks, so report the cause before any capacity/order diagnosis.
      if (current.cancelRequested) throw new RunError('RUN_CANCEL_REQUESTED');
      if (current.state.kind !== 'running') throw new RunError('RUN_TASK_NOT_READY');
      let policy;
      try { policy = runExecutionPolicySchema.parse(JSON.parse(String(row.policy))); } catch { throw new RunStoreError('RUN_POOL_REQUIRED'); }
      let wave;
      try { wave = planSchedulingWave(current.graph, { excludedTaskIds: [...(this.admission?.excluded(current, parsed.actor, parsed.now) ?? []), ...quotaHeldTasks(this.db, current, parsed.now)], schemaVersion: 2, capacity: policy.capacity, ordering: policy.ordering, resourceCapacity: readRunResourceCapacity(this.db, current), snapshot: { graphRevision: current.graph.revision, now: parsed.now, progress: current.progress } }); }
      catch { throw new RunStoreError('RUN_STORE_CORRUPT'); }
      if (parsed.identities.length > wave.selectedTaskIds.length || parsed.identities.some((id, i) => id.taskId !== wave.selectedTaskIds[i])) throw new RunStoreError('RUN_CAPACITY_OR_ORDER', diagnoseReservationWave(wave, 'transaction-wave-mismatch', parsed.identities.length, policy.capacity));
      // Validate every candidate before trimming; an invalid suffix must never disappear silently.
      const verified = new Set<string>();
      const now = current.workerApprovalWaits ? this.timing.now() : parsed.now;
      for (const wait of current.workerApprovalWaits ?? []) {
        if (!parsed.identities.some(id => id.taskId === wait.source.taskId)) continue;
        if (!wait.renewal || !wait.restartGrant || !this.restart || now >= wait.deadline) throw new RunError('RUN_DECISION_NOT_READY');
        const basis = restartEvidence(this.db, current, wait);
        this.restart.source(this.db, basis.proof);
        if (!this.restart.check(this.db, current, wait, basis, now)) {
          const next = updateWorkerApproval(current, wait, { ...wait, status: 'awaiting-decision', restartGrant: undefined, renewal: undefined,
            invalidated: now >= wait.renewal.expiresAt ? 'expired' : 'changed' }, now, this.timing.timeoutMs);
          if (this.db.prepare('UPDATE runs SET list_v1=NULL,revision=?,snapshot=? WHERE scope_id=? AND run_id=? AND revision=?')
            .run(next.revision, JSON.stringify(next), scopeId, runId, current.revision).changes !== 1) throw new RunStoreError('RUN_STORE_CONFLICT');
          return this.record({ commandId: parsed.commandId, command, snapshot: next });
        }
        verified.add(wait.renewal.actionDigest);
      }
      reserveRunTasks(current, parsed.expectedRevision, parsed.identities, now, verified);
      // K5: a held pool admits no new reservation (precedence: cancel, wave, candidates, hold, capacity); nothing is written.
      const pools = new SqliteExecutionPools(this.db); pools.assertNotHeld(policy.poolId);
      const available = pools.available(policy.poolId, this.poolCeiling);
      if (available <= 0) throw new RunStoreError('RUN_POOL_FULL');
      const admitted = parsed.identities.slice(0, available);
      const snapshot = reserveRunTasks(current, parsed.expectedRevision, admitted, verified.size ? this.timing.now() : now, verified);
      for (const identity of admitted) {
        const effort = readWorkerModelPin(current.execution.tasks.find(task => task.taskId === identity.taskId)?.profile.parameters)?.reasoningEffort;
        const attempt = createAttempt(identity, effort);
        const inserted = this.db.prepare('INSERT INTO attempts(scope_id,attempt_id,revision,snapshot) VALUES(?,?,?,?) ON CONFLICT DO NOTHING')
          .run(scopeId, identity.attemptId, attempt.revision, JSON.stringify(attempt));
        if (inserted.changes !== 1) throw new RunStoreError('RUN_STORE_CONFLICT');
      }
      const updated = this.db.prepare('UPDATE runs SET list_v1=NULL,revision=?,snapshot=? WHERE scope_id=? AND run_id=? AND revision=?')
        .run(snapshot.revision, JSON.stringify(snapshot), scopeId, runId, parsed.expectedRevision);
      if (updated.changes !== 1) throw new RunStoreError('RUN_STORE_CONFLICT');
      return this.record({ commandId: parsed.commandId, command, snapshot });
    });
  }
}
