import { readWorkerModelPin, quotaExhaustedSchema } from '#domain/core/worker-event/index.js';
import { runExecutionSnapshotSchema } from './registry.js';
import { z } from 'zod';
import { runProposalBindingSchema } from './proposal.js';
import { authorityAdmissionSchema, runSafetyHoldSourceSchema } from '#domain/core/audit/index.js';
import { CodedError, persistedString, identitySchema, counterSchema } from '#domain/core/primitives/index.js';
import { attemptIdentitySchema, sameAttemptIdentity } from '#domain/core/attempt/index.js';
import { recoveryEffectGateSchema, recoveryNoteCodeSchema } from '#domain/core/recovery/index.js';
import { taskSlot, taskGraphSchema, taskProgressSchema, inspectTaskReadiness, branchDecisionSchema, assertAdmissionBranch } from '#domain/core/task-graph/index.js';
import { workerReportLimits } from '#domain/core/worker-event/index.js';
import environmentLimits from './environment-requirements.json' with { type: 'json' };
export const runIdentitySchema = z.strictObject({ runId: identitySchema, scopeId: identitySchema, layoutRevision: identitySchema }).readonly();
/** R3 (owner D4a/D5a): why a superseded Attempt was retried by the bounded stall recovery; only on a `stalled` previous binding. */
export const STALL_CAUSES = ['inactivity', 'report-missing', 'report-invalid'] as const;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const renewal = z.strictObject({ approvalId: identitySchema, actionDigest: digest, expiresAt: counterSchema, revision: counterSchema,
  generation: counterSchema.positive(), planDigest: digest, inputDigest: digest, policyDigest: digest, effectsDigest: digest }).readonly();
const restartGrant = z.strictObject({ schemaVersion: z.literal(1), decisionDigest: digest, validUntil: counterSchema, decidedAt: counterSchema }).readonly();
const workerWait = z.strictObject({ schemaVersion: z.literal(1), source: attemptIdentitySchema, approvalId: identitySchema, proofDigest: digest,
  operationKey: digest.nullable(), since: counterSchema, deadline: counterSchema, status: z.enum(['awaiting-decision', 'authorized']),
  invalidatedCard: identitySchema.optional(), renewal: renewal.optional(), restartGrant: restartGrant.optional(), blocked: z.enum(['RUN_RESTART_EFFECT_SETTLED', 'RUN_RESTART_EFFECT_UNCERTAIN']).optional(), invalidated: z.enum(['expired', 'changed']).optional() }).readonly();
export type WorkerApprovalWait = z.infer<typeof workerWait>;
const runBindingSchema = z.strictObject({ identity: attemptIdentitySchema, observedRevision: counterSchema.positive().nullable(),
  observedKind: z.enum(['started', 'exited', 'quota-exhausted', 'cancelled', 'unknown', 'handoff-refused', 'launch-refused', 'stalled', 'lost']).nullable(),
  restartRequired: digest.optional(),
  restartReceipt: workerWait.optional(),
  stallCause: z.enum(STALL_CAUSES).optional(),
  // S6R-4: the sealed recovery decision that continued a lost Attempt's task in a new one; only on a `lost` previous binding.
  recoveryDecisionId: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  // S6R-5: what the next Attempt learns of the lost one — the decision's registry note code and the settled task-idempotent work the gate saw
  // (bounded by the frozen `settledFacts`); present only on a `lost` binding with a note or a fact, never free model text.
  recoveryContext: z.strictObject({ note: recoveryNoteCodeSchema.nullable(), facts: recoveryEffectGateSchema.unwrap().shape.facts }).readonly().optional(),
  // REVISE 2695: the environment probes this unobserved attempt's custody covers (written before the first probe container can start).
  probes: z.array(identitySchema).max(environmentLimits.limits.requirements).readonly().optional(),
}).refine(value => (value.observedKind === 'stalled') === (value.stallCause !== undefined) && (value.observedKind === 'lost') === (value.recoveryDecisionId !== undefined)
  && (value.recoveryContext === undefined || value.observedKind === 'lost') && (value.probes === undefined || value.observedKind === null), 'RUN_SNAPSHOT_INCONSISTENT').readonly();
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). S5b (Auditor owner decision 6): who placed a hold. `operator` is the public Run control and is never written, so earlier releases read every
 * operator hold; each safety source (Nervous pause, Auditor park) is resumed only by a person at a terminal (Y4 floor, ai-floor.ts). */
export const RUN_HOLD_SOURCES = ['operator', 'nervous', 'auditor'] as const;
export const safetyHoldSourceSchema = runSafetyHoldSourceSchema;
export type RunHoldSource = typeof RUN_HOLD_SOURCES[number];
export type SafetyHoldSource = z.infer<typeof safetyHoldSourceSchema>;
export const runStateSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('running') }),
  z.strictObject({ kind: z.literal('parked'), reason: z.enum(['dependency-failed', 'dependency-cancelled', 'awaiting-decision', 'evaluation-not-ready', 'needs-input', 'operator-hold', 'progression-failed', 'quota-exhausted', 'quota-ask', 'environment-not-ready', 'worker-approval-expired']),
    failureCode: identitySchema.optional(), operatorHold: z.strictObject({ schemaVersion: z.literal(1), note: persistedString(z.string().trim().min(1).max(workerReportLimits.handoffOpenQuestionChars)),
      source: safetyHoldSourceSchema.optional() }).optional(),
    note: persistedString(z.string().trim().min(1).max(workerReportLimits.handoffOpenQuestionChars)).optional(), holdSource: safetyHoldSourceSchema.optional(), since: counterSchema, deadline: counterSchema }),
  z.strictObject({ kind: z.literal('terminal'), outcome: z.enum(['completed', 'incomplete', 'failed', 'cancelled']), reason: z.enum(['completed', 'cancelled', 'operator-close', 'park-timeout']) }),
]).readonly();
/** S2-D1: task phases with work in flight; with `unresolvedEffects` they hold a Run in custody (close refuses, a deadline never ends it). */
export const RUN_LIVE_PHASES: ReadonlySet<string> = new Set(['active', 'evaluating', 'reconciling']);
export const runHoldsSlot = (run: { readonly tasks?: readonly Parameters<typeof taskSlot>[0][] }) => !!run.tasks?.some(taskSlot);
export const hasLiveWork = (task: Readonly<{ phase: string; unresolvedEffects: boolean }>) => task.unresolvedEffects || RUN_LIVE_PHASES.has(task.phase);
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Phases that stand only with an attempt binding. */
export const RUN_BOUND_PHASES: ReadonlySet<string> = new Set([...RUN_LIVE_PHASES, 'awaiting-decision']);
/** Every phase that is not final: a terminal Run holds none. */
export const RUN_OPEN_PHASES: ReadonlySet<string> = new Set(['pending', ...RUN_BOUND_PHASES]);
/** S2-D2: park reasons by rule (the variants differ on purpose); a new reason is placed in every set it belongs to. */
export const RUN_PARKS = Object.freeze({
  /** reconcile keeps the park */ kept: new Set(['operator-hold', 'progression-failed', 'quota-exhausted', 'quota-ask', 'environment-not-ready']) as ReadonlySet<string>,
  /** may stand over live work */ live: new Set(['worker-approval-expired', 'operator-hold', 'needs-input', 'progression-failed', 'quota-exhausted', 'quota-ask', 'environment-not-ready']) as ReadonlySet<string>,
  /** its deadline cancels never-run tasks */ deadline: new Set(['worker-approval-expired', 'operator-hold', 'needs-input', 'progression-failed', 'quota-exhausted', 'environment-not-ready']) as ReadonlySet<string>,
  /** a due hold without live work is lifted before the deadline outcome */ due: new Set(['worker-approval-expired', 'operator-hold', 'progression-failed', 'quota-exhausted', 'environment-not-ready']) as ReadonlySet<string>,
  /** resume before the deadline runs again */ resume: new Set(['operator-hold', 'progression-failed']) as ReadonlySet<string>,
  /** a progression turn still serves its live work */ turn: new Set(['worker-approval-expired', 'operator-hold', 'needs-input']) as ReadonlySet<string>,
});
export const runSnapshotSchema = z.strictObject({ schemaVersion: z.literal(4), identity: runIdentitySchema, revision: counterSchema,
  proposal: runProposalBindingSchema.optional(),
  authority: authorityAdmissionSchema.optional(),
  state: runStateSchema, branch: branchDecisionSchema.optional(), graph: taskGraphSchema, execution: runExecutionSnapshotSchema, progress: z.array(taskProgressSchema).readonly(), bindings: z.array(runBindingSchema).readonly(), cancelRequested: z.boolean(),
  quotaWaits: z.array(z.strictObject({ identity: attemptIdentitySchema, channelId: persistedString(z.string().min(1).max(256)), quota: quotaExhaustedSchema,
    evidenceDigest: z.string().regex(/^[a-f0-9]{64}$/), since: counterSchema, deadline: counterSchema, maxResumes: counterSchema, resetBoundExceeded: z.boolean().optional(), releasedAtMs: counterSchema.optional(),
    /* S9: how many times a person chose to keep waiting after the ask; absent on every earlier record. */ rewaits: counterSchema.optional() }).readonly()).readonly().optional(),
  workerApprovalWaits: z.array(workerWait).min(1).readonly().optional(),
  previousBindings: z.array(runBindingSchema).readonly().optional(),
}).superRefine((run, context) => {
  const invalid = () => context.addIssue({ code: z.ZodIssueCode.custom, message: 'RUN_SNAPSHOT_INCONSISTENT' });
  try { inspectTaskReadiness(run.graph, { graphRevision: run.graph.revision, now: 0, progress: run.progress }); } catch { invalid(); return; }
  if (run.branch) { try { assertAdmissionBranch(run.graph, run.branch); } catch { invalid(); return; } }
  if (run.execution.tasks.length !== run.graph.tasks.length || run.execution.criteria.length !== run.graph.criterionDefinitions.length) invalid();
  const selectedTasks = new Set(run.execution.tasks.map(entry => entry.taskId));
  const selectedCriteria = new Set(run.execution.criteria.map(entry => entry.criterionId));
  if (selectedTasks.size !== run.execution.tasks.length || selectedCriteria.size !== run.execution.criteria.length) invalid();
  for (const task of run.graph.tasks) if (!selectedTasks.has(task.id)) invalid();
  for (const criterion of run.graph.criterionDefinitions) {
    const selected = run.execution.criteria.find(entry => entry.criterionId === criterion.id);
    if (!selected || selected.evaluator.id !== criterion.evaluator.id || selected.evaluator.version !== criterion.evaluator.version) invalid();
  }
  if (run.state.kind === 'parked' && (run.state.deadline <= run.state.since || (run.state.reason === 'operator-hold') !== (run.state.note !== undefined)
    || (run.state.holdSource !== undefined && (run.state.reason !== 'operator-hold' || run.state.operatorHold !== undefined))
    || ['progression-failed', 'environment-not-ready'].includes(run.state.reason) !== (run.state.failureCode !== undefined)
    // PRE-7: an environment park names the unmet requirement (failureCode) and holds the attempt its preflight refused.
    || (run.state.reason === 'environment-not-ready' && !run.bindings.some(row => row.observedKind === 'launch-refused'))
    || (!RUN_PARKS.live.has(run.state.reason) && run.progress.some(hasLiveWork)))) invalid();
  if (run.state.kind === 'terminal' && (run.progress.some(task => task.unresolvedEffects || RUN_OPEN_PHASES.has(task.phase)) || (run.state.outcome === 'completed' && run.progress.some(task => task.phase !== 'accepted')) || (run.state.outcome === 'incomplete' && (!run.progress.some(task => task.phase === 'accepted') || run.progress.every(task => task.phase === 'accepted'))) || (['failed', 'cancelled'].includes(run.state.outcome) && run.progress.some(task => task.phase === 'accepted')))) invalid();
  const tasks = new Set(run.graph.tasks.map(task => task.id)); const bound = new Set<string>(); const attempts = new Set<string>();
  for (const binding of run.previousBindings ?? []) {
    const id = binding.identity;
    if (!tasks.has(id.taskId) || attempts.has(id.attemptId) || id.runId !== run.identity.runId || id.scopeId !== run.identity.scopeId
      || id.layoutRevision !== run.identity.layoutRevision || !['exited', 'quota-exhausted', 'stalled', 'launch-refused', 'lost'].includes(binding.observedKind ?? '') || binding.observedRevision === null) invalid();
    attempts.add(id.attemptId);
  }
  for (const binding of run.bindings) {
    const id = binding.identity;
    if (!tasks.has(id.taskId) || bound.has(id.taskId) || attempts.has(id.attemptId) || id.runId !== run.identity.runId || id.scopeId !== run.identity.scopeId || id.layoutRevision !== run.identity.layoutRevision ||
      (binding.observedRevision === null) !== (binding.observedKind === null) || binding.observedKind === 'stalled' || binding.observedKind === 'lost') invalid();
    const prior = run.previousBindings?.filter(b => b.identity.taskId === id.taskId).at(-1), consumed = binding.restartReceipt;
    if (prior?.restartRequired || consumed) {
      if (!prior?.restartRequired || !consumed?.restartGrant || consumed.status !== 'authorized' || !sameAttemptIdentity(prior.identity, consumed.source)
        || prior.restartRequired !== consumed.proofDigest || id.generation !== consumed.source.generation + 1 || consumed.renewal?.generation !== id.generation
        || consumed.restartGrant.validUntil !== consumed.renewal.expiresAt || consumed.restartGrant.validUntil > consumed.deadline) invalid();
    }
    bound.add(id.taskId); attempts.add(id.attemptId);
    if (binding.probes && !run.progress.some(task => task.taskId === id.taskId && task.phase === 'active' && task.unresolvedEffects)) invalid();
  }
  const approvals = run.workerApprovalWaits ?? [];
  if (new Set(approvals.map(w => w.source.taskId)).size !== approvals.length) invalid();
  for (const w of approvals) {
    const last = run.previousBindings?.filter(b => b.identity.taskId === w.source.taskId).at(-1);
    if (!last || !sameAttemptIdentity(last.identity, w.source) || (last.observedKind !== 'exited' && !(last.observedKind === 'launch-refused' && last.restartReceipt?.proofDigest === w.proofDigest)) || last.restartRequired !== w.proofDigest
      || bound.has(w.source.taskId) || run.cancelRequested || !run.progress.some(t => t.taskId === w.source.taskId && t.phase === 'pending')
      || (w.invalidatedCard && (!w.invalidated || w.renewal || w.restartGrant)) || w.deadline <= w.since || (w.status === 'authorized') !== !!w.restartGrant
      || (w.renewal && (w.renewal.generation !== w.source.generation + 1 || w.renewal.expiresAt > w.deadline || w.renewal.expiresAt <= w.since))
      || (w.restartGrant && (!w.renewal || w.restartGrant.validUntil !== w.renewal.expiresAt || w.restartGrant.decidedAt < w.since
        || w.restartGrant.decidedAt >= w.restartGrant.validUntil))) invalid();
  }
  for (const task of run.progress) {
    const last = run.previousBindings?.filter(b => b.identity.taskId === task.taskId).at(-1);
    if (last?.restartRequired && task.phase === 'pending' && !bound.has(task.taskId) && !approvals.some(w => w.source.taskId === task.taskId)) invalid();
  }
  const waits = run.quotaWaits ?? [];
  if (new Set(waits.map(wait => wait.identity.attemptId)).size !== waits.length) invalid();
  for (const wait of waits) {
    const binding = [...run.bindings, ...(run.previousBindings ?? [])].find(row => row.identity.attemptId === wait.identity.attemptId);
    const pin = readWorkerModelPin(run.execution.tasks.find(row => row.taskId === wait.identity.taskId)?.profile.parameters);
    if (!pin || pin.pin.channelId !== wait.channelId || !binding || binding.observedKind !== 'quota-exhausted' || JSON.stringify(binding.identity) !== JSON.stringify(wait.identity) || wait.deadline <= wait.since) invalid();
  }
  for (const binding of [...run.bindings, ...(run.previousBindings ?? [])]) if (binding.observedKind === 'quota-exhausted' && !waits.some(wait => wait.identity.attemptId === binding.identity.attemptId)) invalid();
  if (run.state.kind === 'parked' && run.state.reason === 'quota-exhausted' && !run.bindings.some(row => row.observedKind === 'quota-exhausted')) invalid();
  for (const task of run.progress) {
    if (task.inputAnswer && (task.inputAnswer.source.taskId !== task.taskId || task.inputAnswer.source.runId !== run.identity.runId
      || task.inputAnswer.source.scopeId !== run.identity.scopeId || task.inputAnswer.source.layoutRevision !== run.identity.layoutRevision)) invalid();
    const binding = run.bindings.find(value => value.identity.taskId === task.taskId);
    if (task.phase === 'evaluating' && task.deferredExit && (binding?.observedKind !== 'exited' || binding.identity.attemptId !== task.deferredExit.attemptId)) invalid();
    if (task.inputAnswer && binding && !(run.previousBindings ?? []).some(row => row.identity.taskId === task.taskId && row.identity.generation >= task.inputAnswer!.source.generation) && (binding.identity.generation !== task.inputAnswer.source.generation + 1 || binding.identity.attemptId === task.inputAnswer.source.attemptId)) invalid();
    if (RUN_BOUND_PHASES.has(task.phase) && !bound.has(task.taskId)) invalid();
    if (task.phase === 'awaiting-decision' && run.bindings.find(binding => binding.identity.taskId === task.taskId)?.observedKind !== 'exited') invalid();
  }
}).readonly();
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type RunIdentity = z.infer<typeof runIdentitySchema>;
export type RunSnapshot = z.infer<typeof runSnapshotSchema>;
export class RunError extends CodedError {
  constructor(override readonly code: 'RUN_INVALID' | 'RUN_REVISION_CONFLICT' | 'RUN_CANCEL_REQUESTED' | 'RUN_TASK_NOT_READY' | 'RUN_ATTEMPT_CONFLICT' | 'RUN_OBSERVATION_STALE' | 'RUN_PARKED' | 'RUN_TERMINAL' | 'RUN_NOT_PARKED' | 'RUN_RESTART_EFFECT_SETTLED' | 'RUN_RESTART_EFFECT_UNCERTAIN' | 'RUN_RESTART_NOT_LAUNCHED' | 'RUN_DECISION_NOT_READY' | 'RUN_DECISION_EXPIRED' | 'RUN_QUOTA_WAIT_LIMIT' | 'RUN_QUOTA_PERSON_REQUIRED'
    | 'TASK_ACCEPT_PERSON_REQUIRED' | 'RUN_DECISION_ATTEMPT_STALE') { super(code); this.name = 'RunError'; }
}
const LOADED = new WeakSet<object>();
const deepFreeze = (value: unknown): void => { if (value && typeof value === 'object') { for (const child of Object.values(value)) deepFreeze(child); Object.freeze(value); } };
/** KG13 F1: the producer of a loaded Run (a ledger row decoder): parsed once, deep-frozen and marked, so a later check of that same value skips
 * the parse. Any other value (an Enterprise store's, a spread copy, caller input) is parsed as before; identity, revision and CAS checks stay. */
export const loadedRunSchema = runSnapshotSchema.transform(run => { deepFreeze(run); LOADED.add(run); return run; });
export const safeParseRun = (input: unknown) => LOADED.has(input as object) ? { success: true as const, data: input as RunSnapshot } : runSnapshotSchema.safeParse(input);
export function parseRun(input: unknown): RunSnapshot { const parsed = safeParseRun(input); if (!parsed.success) throw parsed.error; return parsed.data; }
export function checkedRun(input: unknown, expectedRevision: number): RunSnapshot {
  const parsed = safeParseRun(input); if (!parsed.success) throw new RunError('RUN_INVALID');
  if (parsed.data.revision !== expectedRevision || !Number.isSafeInteger(expectedRevision + 1)) throw new RunError('RUN_REVISION_CONFLICT');
  return parsed.data;
}
