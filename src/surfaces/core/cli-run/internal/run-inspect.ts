import { readFailureReasonText, readHeadlessDiagnosticIdentifier } from '#platform/index.js';
import { currencyAmountText, t, terminalSafeText, type Locale } from '#platform/index.js';
import { acceptanceEvidenceText, runTitle } from '#surfaces/core/cli-human/index.js';
import { poolDriftLine, poolWaitLine } from '#surfaces/core/cli-admin/index.js';
import type { RunView } from '#engine/index.js';
import { hasLiveWork } from '#domain/index.js';
import { authorReviewLines, revisionRequest, renderRunObservation, exitEvidenceText, acceptedLabel, briefQualifiesAcceptance, notAcceptedLabel, notAcceptedNextStep, quotaWaitText, quotaAskLines, renderAcceptanceLine, renderBriefLines, renderCostSummary, renderGraphSummaryLines, renderTaskAgentLines, renderWorkerModelLine, workerEndLines } from '#surfaces/core/monitor/index.js';
import { runExitLines, runExitParams, workerCheckGuidance, restartWaitText, runProgressionLines, workTextLines, runHoldNextText, runHoldReasonText } from '#surfaces/core/recovery-text/index.js';
import { budgetNoticeText } from '#surfaces/core/run-planning/index.js';
import { runStateWord, shownId } from './run-human.js';
import { runHoldsUnknownAttempt, runNeedsClose } from '#surfaces/core/terminal-ledger/index.js';
import type { RunCommandContext } from './context.js';
import REGISTRY from './run.json' with { type: 'json' };

const localTime = (ms: number, locale: Locale) => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'long' }).format(ms);

type TaskView = RunView['tasks'][number];
type InspectData = Pick<Awaited<ReturnType<NonNullable<RunCommandContext['inspectRun']>>>, 'run' | 'models' | 'progression' | 'observation' | 'spending'>;
type ApprovalLeft = Readonly<{ taskId: string; approvalId: string; expired: boolean; expiresAt?: number; tool?: string; denied?: true; resource?: string }>;

function phaseText(phase: TaskView['phase'], locale: Locale): string {
  const phases: Readonly<Record<TaskView['phase'], () => string>> = {
    skipped: () => t('cli.run.inspect.states.skipped', {}, locale), 'awaiting-decision': () => t('cli.run.inspect.states.awaitingDecision', {}, locale),
    pending: () => t('cli.run.inspect.states.pending', {}, locale), active: () => t('cli.run.inspect.states.active', {}, locale),
    evaluating: () => t('cli.run.inspect.states.evaluating', {}, locale), accepted: () => t('cli.run.inspect.states.accepted', {}, locale),
    failed: () => t('cli.run.inspect.states.failed', {}, locale), cancelled: () => t('cli.run.inspect.states.cancelled', {}, locale),
    reconciling: () => t('cli.run.inspect.states.reconciling', {}, locale) };
  return phases[phase]();
}

/** What an accepted task's acceptance rests on (law 1), one line per distinct evaluator of its criteria; a person's accept says so instead. */
function acceptanceEvidenceLines(run: RunView, task: TaskView, locale: Locale): string[] {
  if (task.phase !== 'accepted') return [];
  const accepted = acceptedLabel(task, locale); if (accepted) return [accepted];
  const evaluators = [...new Map(run.criteria.filter(criterion => task.acceptanceCriteria.includes(criterion.id))
    .map(criterion => [`${criterion.evaluator.id}@${criterion.evaluator.version}`, criterion.evaluator])).values()];
  return evaluators.map(evaluator => `  ${acceptanceEvidenceText(evaluator, locale)}`);
}

type Exclusions = NonNullable<TaskView['configExclusions']>;
/** Secret-gate exceptions (CLI review: "64 yol istisnayla geçti, 1'i red listesinden: .npmrc"): a short list whole; a long one in one line, every path under --verbose. */
function exclusionLines(exclusions: Exclusions, locale: Locale, verbose: boolean): string[] {
  if (verbose || exclusions.count <= REGISTRY.inspect.exclusionsListedUpTo) return [t('cli.run.inspect.configExcluded', { count: exclusions.count }, locale),
    ...exclusions.entries.map(entry => t('cli.run.inspect.configExcludedEntry', { path: entry.path, rule: entry.rule, by: entry.by }, locale))];
  const denied = exclusions.entries.filter(entry => entry.by.startsWith(REGISTRY.inspect.denyEntryPrefix)).map(entry => entry.path), shown = REGISTRY.inspect.denyPathsShown;
  const paths = denied.slice(0, shown).join(', ') + (denied.length > shown ? ', …' : '');
  return [denied.length ? t('cli.run.inspect.exclusionsDenied', { count: exclusions.count, denied: denied.length, paths }, locale)
    : t('cli.run.inspect.exclusions', { count: exclusions.count }, locale)];
}

/** f3: what happens to a lost worker's task follows the recovery mode the Run froze at admission (absent: none frozen, recovery off). */
const unresolvedRecoveryText = (mode: RunView['recoveryMode'], locale: Locale) => mode === 'live' ? t('recovery.unresolved.live', {}, locale)
  : mode === 'shadow' ? t('recovery.unresolved.shadow', {}, locale) : t('recovery.unresolved.off', {}, locale);
const clip = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 1)}…` : text;
function reviewLines(run: RunView, task: TaskView, locale: Locale) {
  if (!task.acceptance?.review) return authorReviewLines(run, task, locale);
  const { authorId, corrections, maxCorrections } = task.acceptance.review;
  const lines = [t('agent.review.count', { author: terminalSafeText(authorId), count: corrections, limit: maxCorrections }, locale)];
  if (task.acceptance.review.localCli && !revisionRequest(task.acceptance) && !['accepted', 'cancelled', 'failed', 'skipped'].includes(task.phase)) lines.push(t('agent.review.localCli', {}, locale));
  if (task.acceptance.review.sameModel) lines.push(t('agent.review.sameModel', {}, locale));
  if (task.phase === 'pending' && corrections) lines.push(t('agent.review.returned', {}, locale));
  if (task.phase === 'awaiting-decision' && task.decision?.reason !== 'needs-input') {
    if (!revisionRequest(task.acceptance)) lines.push(t('agent.review.hold', {}, locale));
  }
  return lines;
}
function taskLines(run: RunView, task: TaskView, models: InspectData['models'], locale: Locale, verbose: boolean, approvals: readonly ApprovalLeft[]): string[] {
  const brief = renderBriefLines(task.taskBrief, task.resultBrief, locale, { scope: run.scopeId, run: run.runId, task: task.id }, task.acceptance);
  // With a result, the brief's last line is its delivery line: it closes the task block (request → result → acceptance evidence → delivery).
  const delivery = task.resultBrief ? brief.splice(-1) : [];
  return [t('cli.run.inspect.task', { task: task.id, kind: task.kind }, locale), ...brief,
    t('cli.run.inspect.stateLabel', { phase: acceptedLabel(task, locale) ?? phaseText(task.phase, locale) }, locale),
    ...reviewLines(run, task, locale),
    ...(task.phase === 'failed' ? approvals.filter(row => row.taskId === task.id).map(row => { const approval = verbose ? row.approvalId : shownId(row.approvalId);
      // A5 #14: a denied call names itself; the worker's claims above may report it as a passed check, but it never ran.
      if (row.denied) return t('cli.run.inspect.approvalDenied', { tool: row.tool ?? '-', approval, command: terminalSafeText(clip(row.resource ?? '-', REGISTRY.inspect.deniedCommandChars)) }, locale);
      // B5/A5: an approval closed before its deadline was retired because its worker ended (killed, crashed), not because it expired; only a Run
      // that parked after the deadline shows a real expiry. When the record cannot tell (no park time or deadline), the worker ended without a result.
      const expiredFirst = row.expiresAt !== undefined && run.state.kind === 'parked' && run.state.since >= row.expiresAt;
      return !row.expired ? t('cli.run.inspect.approvalUnanswered', { approval }, locale) : expiredFirst ? t('cli.run.inspect.approvalExpired', { approval }, locale)
        : t('cli.run.inspect.workerEndedFirst', { approval }, locale); }) : []),
    // A5 #14: on a task that did not fail (accepted), a denied call is a note beside the claims, not the cause.
    ...(task.phase !== 'failed' ? approvals.filter(row => row.taskId === task.id && row.denied).map(row => t('cli.run.inspect.approvalDeniedNote', { tool: row.tool ?? '-',
      approval: verbose ? row.approvalId : shownId(row.approvalId), command: terminalSafeText(clip(row.resource ?? '-', REGISTRY.inspect.deniedCommandChars)) }, locale)) : []),
    // A4: a running task waiting for the person's tool approval says so, with where to answer it.
    ...(task.phase === 'active' ? approvals.filter(row => row.taskId === task.id && !row.expired && !row.denied).map(row => t('cli.run.inspect.approvalWaiting',
      { tool: row.tool ?? '-', approval: verbose ? row.approvalId : shownId(row.approvalId) }, locale)) : []),
    // Why the worker itself ended (sign-in, time or output limit) is the cause; it stands before the missing result it led to.
    ...(models ?? []).filter(model => model.taskId === task.id).flatMap(model => workerEndLines(model, locale, runExitParams(run))),
    ...(task.notAcceptedReason ? [notAcceptedLabel(task.notAcceptedReason, locale, task.resultBrief?.report), ...notAcceptedNextStep(task.notAcceptedReason, task.profile, locale, task.resultBrief?.report)] : []),
    ...(task.skippedReason ? [t('cli.run.lifecycle.reason', { reason: task.skippedReason }, locale)] : []),
    ...(task.decision ? [t('cli.run.lifecycle.deadline', { since: localTime(task.decision.since, locale), deadline: localTime(task.decision.deadline, locale) }, locale), t('cli.run.lifecycle.reason', { reason: task.decision.reason }, locale), ...(task.decision.reason === 'worker-check-unknown' ? [t('task.acceptance.workerCheckUnknownNext', {}, locale)] : [])] : []),
    ...(task.decision?.question ? [t('cli.run.lifecycle.question', { question: task.decision.question }, locale)] : []),
    // PRE-1 B3: the brief's evaluation line already names it; printed once.
    ...(acceptedLabel(task, locale) || (task.resultBrief && briefQualifiesAcceptance(task.taskBrief, task.resultBrief.evaluation.verdict)) ? [] : acceptanceEvidenceLines(run, task, locale)),
    ...delivery,
    ...(task.agent ? renderTaskAgentLines(task.agent, locale) : []),
    ...(models ?? []).filter(model => model.taskId === task.id).map(model => t('cli.run.inspect.model', {
      attempt: model.attemptId ? (verbose ? model.attemptId : shownId(model.attemptId)) : '—', line: renderWorkerModelLine(model, locale) }, locale)
      // B5 item 2: failed tool calls with the CLI's own reasons (worker-reported), or that it gave none.
      + (model.toolErrors ? `\n    ${t('cli.run.inspect.toolErrors', { count: model.toolErrors.count, reasons: [...model.toolErrors.reasons.map(reason => terminalSafeText(reason)),
        ...(model.toolErrors.reasons.length < model.toolErrors.count ? [t('cli.task.transcript.toolErrorNoReason', {}, locale)] : [])].join(' · ') }, locale)}` : '')),
    ...(task.handoffs ?? []).map(receipt => (receipt.kind === 'workspace-started-from-patch'
      ? t('cli.run.inspect.workspaceStartedFromPatch', { source: receipt.source.taskId, attempt: receipt.source.attemptId, digest: receipt.digest }, locale)
      : t('cli.run.inspect.handoffReceived', { source: receipt.source.taskId, attempt: receipt.source.attemptId, digest: receipt.digest }, locale))),
    ...(task.configExclusions ? exclusionLines(task.configExclusions, locale, verbose) : []),
    ...(task.unresolvedEffects ? [task.custodyDisposition === 'released' ? t('cli.run.inspect.unresolvedReleased', {}, locale) : t('cli.run.inspect.unresolved', {}, locale), unresolvedRecoveryText(run.recoveryMode, locale)] : []),
    ...(verbose && task.acceptance ? [renderAcceptanceLine(task.acceptance, locale)] : []),
    ...(verbose ? [t('cli.run.inspect.profile', { profile: task.profile.id, version: task.profile.version, criteria: task.acceptanceCriteria.join(', ') }, locale)] : []),
  ];
}

/**
 * The `run inspect` human view (CLI review §run): request → result (Run state, waits) → tasks (each: request, result, state, what an acceptance
 * rests on, delivery) — the order a person reads. Internal records (authority record, cost summary, acceptance metadata, profile and criteria
 * lines, full attempt ids, every secret-gate path) are `--verbose`. Worker-written text (question, model names, notes, paths) reaches the
 * terminal only through `terminalSafeText` (SEC-5S F35).
 */
/** PRE7FU (c): every cancelled task of this Run stopped before launch (no worker was started: never dispatched, no quota-exhausted attempt behind
 * it) and nothing is in flight or unresolved; otherwise worker termination stays "not confirmed". From the recorded view only. */
/** C3: an encoded failure in its diagnosis alone; any other code in the progression line, then the shared reason reader's line. */
function failureLines(code: string, locale: Locale): string[] {
  // The crash-loop and environment-timeout codes keep their own dedicated line below instead.
  const encoded = readHeadlessDiagnosticIdentifier(code, locale), dedicated = code === 'DISPATCH_PREPARATION_ABORTED' || code === 'EXECUTION_ENVIRONMENT_TIMED_OUT' || code === 'EXECUTION_NOT_CONFIGURED';
  const sentence = encoded || dedicated ? undefined : readFailureReasonText(code, locale);
  return encoded ? [encoded] : [t('cli.run.lifecycle.failure', { code }, locale), ...(sentence ? [sentence] : [])];
}
/** What the job's own paid calls cost so far; the limit is named only when it really stops the next one. */
function spendingLine(value: NonNullable<InspectData['spending']>, locale: Locale): string {
  const amount = (minorUnits: number) => currencyAmountText(minorUnits, value.currency, locale), spent = { settled: amount(value.settledMinorUnits), held: amount(value.heldMinorUnits) };
  return value.limitMinorUnits === null || value.remainingMinorUnits === null ? t('cli.run.inspect.spending.unlimited', spent, locale)
    : t('cli.run.inspect.spending', { ...spent, limit: amount(value.limitMinorUnits), remaining: amount(value.remainingMinorUnits) }, locale);
}
function holdLines(run: RunView, locale: Locale): string[] {
  const reason = runHoldReasonText(run.state, locale), next = runHoldNextText(run.state, locale);
  return reason ? [t('cli.run.lifecycle.note', { note: reason }, locale), ...(next ? [`  ${next}`] : [])] : [];
}
function cancelledBeforeLaunch(run: RunView): boolean {
  const waiting = new Set((run.quotaWaits ?? []).map(wait => wait.taskId));
  return run.tasks.some(task => task.phase === 'cancelled') && run.tasks.every(task => !hasLiveWork(task)
    && (task.phase !== 'cancelled' || (task.cancellation?.reason === 'prevented-before-launch' && !waiting.has(task.id))));
}
export function renderRunInspect(data: InspectData, locale: Locale, verbose: boolean, notice: readonly string[] = [], approvals: readonly ApprovalLeft[] = []): string {
  const run = data.run;
  if (!run) return '';
  const observation = renderRunObservation(run, data.observation, locale);
  const current = data.observation?.attempts.filter(row => row.current);
  const ended = observation.length && current?.some(row => row.terminalRecorded)
    && current.every(row => (row.terminalRecorded || row.prevented) && run.tasks.some(task =>
      task.id === row.identity.taskId && task.resultBrief?.attemptId === row.identity.attemptId))
    && run.tasks.every(task => !task.resultBrief?.attemptId || current.some(row => row.identity.attemptId === task.resultBrief?.attemptId));
  const runShown = verbose ? run.runId : shownId(run.runId), resume = workerCheckGuidance(run, runShown, locale)?.resume;
  return terminalSafeText([...notice,
    t('cli.run.inspect.heading', { run: runShown, revision: run.revision }, locale),
    t('cli.run.inspect.request', { title: runTitle(run, locale) }, locale),
    // A4: a not-metered (subscription or local) Run says so, as its plan card did, instead of the API spending notice.
    ...(run.proposal ? [budgetNoticeText(run.proposal.admission?.budgetSemantics, locale)] : []),
    ...(data.spending ? [spendingLine(data.spending, locale)] : []),
    // F6: a dependency-failed park names the failed task (the state word) and carries no progression diagnosis (it cannot progress; its next step is below).
    ...(run.workerApprovalWaits ?? []).map(w => t('approval.restart.inspect', { task: w.taskId, attempt: shownId(w.attemptId), old: shownId(w.approvalId),
      card: w.renewalId ? shownId(w.renewalId) : '—', deadline: new Date(w.validUntil ?? w.expiresAt ?? w.deadline).toISOString(),
      status: w.blocked ? restartWaitText(w, locale) : w.status === 'authorized' ? t('approval.restart.authorized', {}, locale) : w.renewalId ? t('approval.restart.pending', {}, locale)
        : w.invalidated === 'changed' ? t('approval.restart.changed', {}, locale) : t('approval.restart.wait', {}, locale) }, locale)),
    t('cli.run.inspect.status', { state: runStateWord(run, locale) }, locale),
    ...(runNeedsClose(run) || runHoldsUnknownAttempt(run) ? workTextLines(run.workTextHidden, locale) : runProgressionLines(run, data.progression, locale, runShown)),
    ...(run.exitEvidenceWaits ?? []).map(wait => `${wait.taskId}: ${exitEvidenceText({ state: 'waiting', deadline: wait.deadline }, locale)}`),
    ...runExitLines(run, locale, runNeedsClose(run) ? 'cli' : undefined, runShown),
    ...(run.channelWaits ?? []).map(wait => `${wait.taskId}: ${quotaWaitText(wait.deadline, wait.resetsAtMs !== null, locale)}`),
    ...(run.state.kind === 'parked' && run.state.reason === 'quota-exhausted' ? [quotaWaitText(run.state.deadline, (run.quotaWaits ?? []).every(wait => wait.resetsAtMs !== null), locale, (run.quotaWaits ?? []).some(wait => wait.retryLimitReached))] : []),
    ...(run.state.kind === 'parked' && run.state.reason === 'quota-ask' ? quotaAskLines((run.quotaWaits ?? []).map(wait => wait.resetsAtMs), locale) : []),
    ...(run.state.kind === 'parked' && run.state.reason !== 'quota-ask' ? [t('cli.run.lifecycle.deadline', { since: localTime(run.state.since, locale), deadline: localTime(run.state.deadline, locale) }, locale)] : []),
    // PRE-7: an environment park names the unmet requirement as an installation defect and its next step (fix, then resume: the preflight runs again).
    ...(run.state.kind === 'parked' && run.state.failureCode ? [run.state.reason === 'environment-not-ready' ? t('cli.run.lifecycle.environmentNotReady', { requirement: run.state.failureCode, run: runShown }, locale)
      : failureLines(run.state.failureCode, locale)].flat() : []),
    // Crash-loop breaker: the typed park reason in words (the per-attempt count and phase are in the audit event and the service journal).
    ...(run.state.kind === 'parked' && run.state.failureCode === 'DISPATCH_PREPARATION_ABORTED' ? [t('error.DISPATCH_PREPARATION_ABORTED.summary', {}, locale)] : []),
    // E1: a timed-out environment check holds the Run (no answer, not an installation defect); its next step is an explicit re-run.
    ...(run.state.kind === 'parked' && run.state.failureCode === 'EXECUTION_ENVIRONMENT_TIMED_OUT' ? [t('cli.run.lifecycle.environmentTimedOut', { run: runShown }, locale)] : []),
    ...(run.state.kind === 'parked' && run.state.failureCode === 'EXECUTION_NOT_CONFIGURED' ? [t('error.EXECUTION_NOT_CONFIGURED.next', { run: runShown, scope: run.scopeId, revision: run.revision }, locale)] : []),
    // S6R-6: the hold (own park or overlay) in words — a system note is its catalog text with the case reference and next step, never the raw code.
    ...holdLines(run, locale),
    ...(resume ? [resume] : []),
    // B3: "parked" next to "running 1": the attempt's outcome is unknown and it keeps the pool slot; said plainly, no invented step.
    ...(runHoldsUnknownAttempt(run) ? [t('run.control.heldUnknown', { scope: run.scopeId, run: runShown }, locale)] : []),
    ...(run.pool ? [...run.pool.drift.map(drift => poolDriftLine(drift, locale)), ...run.pool.waiting.map(wait => poolWaitLine(wait.taskId, wait.reason, locale))] : []),
    !run.cancellationRequested ? t('cli.run.inspect.cancelAbsent', {}, locale) : cancelledBeforeLaunch(run) ? t('cli.run.inspect.cancelNoWorker', {}, locale)
      // 246a: the person's cancel freed the slot on a machine proof; the outcome stays unknown (the task line says so).
      : run.tasks.some(task => task.custodyDisposition === 'released') ? t('cli.run.inspect.cancelReleased', {}, locale)
        : ended
          ? t('monitor.detail.cancelRequested', {}, locale) : t('cli.run.inspect.cancelRequested', {}, locale),
    ...(run.graphSummary ? renderGraphSummaryLines(run.graphSummary, locale).map(line => `  ${line}`) : []),
    ...observation,
    ...run.tasks.flatMap(task => taskLines(run, task, data.models, locale, verbose, approvals)),
    ...(verbose ? [
      ...(run.authority ? [t('cli.run.inspect.authority', { record: run.authority.decision.eventId, sequence: run.authority.decision.sequence, approval: run.authority.approval?.approvalId ?? '-' }, locale)] : []),
      ...(run.costReport ? [renderCostSummary(run.costReport, locale)] : []),
      ...run.criteria.map(criterion => t('cli.run.inspect.criterion', { criterion: criterion.id, description: criterion.description, evaluator: criterion.evaluator.id, version: criterion.evaluator.version }, locale)),
    ] : [t('cli.run.inspect.more', {}, locale)]),
  ].join('\n'));
}
