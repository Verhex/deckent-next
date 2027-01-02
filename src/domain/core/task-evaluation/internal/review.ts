import { z } from 'zod';
import { workerPromptDeliveryShape, readWorkerFinalReport, workerReportEvidence, workerReportLimits } from '#domain/core/worker-event/index.js';
import { correctionRounds, reviewStep, reconcileRunLifecycle, taskAttemptCeilingReached, type RunLifecycleTiming, type RunSnapshot } from '#domain/core/run/index.js';
import { taskModelConclusion, TaskEvaluationError, type TaskEvaluation } from './evaluation.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const reason = z.string().trim().min(1).max(workerReportLimits.openIssueChars);
const result = z.strictObject({ outputDigest: digest, patchDigest: digest.optional() });
const delivery = z.strictObject({ schemaVersion: z.literal(1), kind: z.literal('native-prompt-delivery'), phase: z.literal('spawned'),
  ...workerPromptDeliveryShape, sha256: digest, argvSha256: digest, coreSha256: digest, taskSha256: digest, dependencyContextSha256: digest.optional() });
const successfulExit = z.strictObject({ schemaVersion: z.literal(1), kind: z.literal('native-coding-exit'), code: z.literal(0),
  signal: z.null(), outputBytes: z.number().int().nonnegative(), failure: z.null() });
const verdict = z.discriminatedUnion('verdict', [
  result.extend({ verdict: z.literal('accept') }),
  result.extend({ verdict: z.literal('revise'), reason }),
  result.extend({ verdict: z.literal('cannot-judge'), reason: reason.optional() }),
]);

/** CLI report, legacy report + exit, or the complete bootstrap sequence. Never search through prose. */
export function readReviewVerdict(stdout: string, standalone = false) {
  if (stdout.length > workerReportLimits.recordChars) return null;
  try {
    const lines = stdout.trim().split('\n');
    if (lines.length === 3) delivery.parse(uniqueRecord(lines.shift()!));
    const [line, exit, ...extra] = lines;
    if (!line || extra.length) return null;
    if (exit !== undefined) successfulExit.parse(uniqueRecord(exit));
    const raw = uniqueRecord(line);
    if (!raw || typeof raw !== 'object') return null;
    // Existing non-template reviewers have a dedicated, flat verdict as their entire output.
    if (standalone && !exit && !('kind' in raw)) return verdict.safeParse(raw).data ?? null;
    const result = readWorkerFinalReport(line);
    if (result.status !== 'reported' || result.report.exit) return null;
    const decision = verdict.parse(result.report.review);
    if (decision.verdict === 'accept' && workerReportEvidence(result).acceptanceChecks) return null;
    return decision;
  } catch { return null; }
}

function uniqueRecord(line: string): unknown {
  const value = JSON.parse(line);
  return members(line) === members(JSON.stringify(value)) ? value : null;
}

// Count object members outside strings. JSON.parse drops duplicate keys, including escaped spellings.
function members(text: string) {
  let quoted = false, count = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === ':') count++;
  }
  return count;
}

export function reviewSource(run: RunSnapshot, taskId: string) {
  const step = reviewStep(run.graph, taskId);
  if (!step) return undefined;
  const author = run.bindings.find(row => row.identity.taskId === step.authorId), reviewer = run.bindings.find(row => row.identity.taskId === taskId);
  const agent = (id: string) => run.execution.tasks.find(row => row.taskId === id)?.agent;
  if (!author || !reviewer || author.observedKind !== 'exited' || author.identity.attemptId === reviewer.identity.attemptId
    || !agent(step.authorId) || agent(taskId)?.workClass !== 'review' || agent(taskId)?.agentId === agent(step.authorId)?.agentId
    || run.progress.find(row => row.taskId === step.authorId)?.phase !== 'accepted') throw new TaskEvaluationError('TASK_EVALUATION_STALE');
  return { ...step, author, reviewer };
}

export function applyReviewCorrection(run: RunSnapshot, evaluation: TaskEvaluation, timing: RunLifecycleTiming) {
  const step = reviewSource(run, evaluation.identity.taskId);
  if (!step) return;
  const criterion = evaluation.criteria[0]!, refs = criterion.evidenceReferences ?? [];
  if (criterion.verdict === 'pass' && !refs.some(row => row.id === 'reviewed-output')) throw new TaskEvaluationError('TASK_EVALUATION_INVALID');
  if (criterion.verdict !== 'unknown' || !refs.some(row => row.id === 'revision-request') || evaluation.workerExit || evaluation.stall
    || taskModelConclusion(evaluation.model) || run.state.kind !== 'running') return;
  const { author, reviewer, task, authorId } = step;
  const pair = [authorId, task.id];
  if (author.restartReceipt || reviewer.restartReceipt || correctionRounds(run, authorId, task.id).length >= step.maxCorrections || pair.some(id => taskAttemptCeilingReached(run, id))
    || run.progress.some(row => pair.includes(row.taskId) && (row.unresolvedEffects || row.inputAnswer || row.acceptedEvidence || row.workerCustody))
    || run.graph.tasks.some(row => pair.includes(row.id) && row.acceptanceCriteria.some(id =>
      run.execution.criteria.find(c => c.criterionId === id)?.evaluator.implementation.id === 'operation-evidence'))) return;
  return reconcileRunLifecycle({ ...run, revision: run.revision + 1,
    bindings: run.bindings.filter(row => !pair.includes(row.identity.taskId)), previousBindings: [...run.previousBindings ?? [], author, reviewer],
    progress: run.progress.map(row => pair.includes(row.taskId) ? { taskId: row.taskId, phase: 'pending', unresolvedEffects: false, eligibility: { kind: 'immediate' } } : row),
  }, timing.now, timing.timeoutMs);
}
