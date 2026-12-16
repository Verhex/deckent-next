import { runProgressionDiagnosticSchema, type RunProgressionDiagnostic } from '#domain/index.js';
import type { RunView } from '#engine/index.js';
import { t, terminalSafeText, type Locale } from '#platform/index.js';
/** Private presentation projection; the public RunView and its serialized form are unchanged. */
export type ObservedRun = RunView & { readonly progression?: RunProgressionDiagnostic | undefined };
export function readRunProgressionDiagnostic(run: Pick<RunView, 'runId' | 'scopeId' | 'revision'>, input: unknown, now = Date.now()): RunProgressionDiagnostic | undefined {
  const parsed = runProgressionDiagnosticSchema.safeParse(input);
  if (!parsed.success) return undefined;
  const value = parsed.data;
  return value.runId === run.runId && value.scopeId === run.scopeId && value.revision === run.revision
    && value.observedAtMs <= now && now <= value.validUntilMs ? value : undefined;
}
export function runProgressionWord(input: RunProgressionDiagnostic | undefined, locale: Locale): string {
  if (input?.state === 'unknown' && input.reason === 'RUN_PROGRESSION_EVALUATION_UNVERIFIED') return t('run.progression.evaluationUnknown', {}, locale);
  if (input?.state === 'unknown' && input.reason === 'RUN_PROGRESSION_COVERAGE_UNVERIFIED') return t('run.progression.coverageUnknown', {}, locale);
  if (!input || input.state === 'unknown') return t('run.progression.unknown', {}, locale);
  if (input.state === 'maintenance-only') return t('run.progression.maintenance', {}, locale);
  if (input.missing.some(cell => cell.reason === 'DENIED')) return t('run.progression.denied', {}, locale);
  if (input.missing.some(cell => cell.reason === 'APPROVAL_REQUIRED')) return t('run.progression.approvalRequired', {}, locale);
  if (input.missing.length) return input.missing.every(cell => cell.reason === 'NO_GRANT') ? t('run.progression.blocked', {}, locale) : t('run.progression.restricted', {}, locale);
  if (input.session === 'ineligible') return t('run.progression.repropose', {}, locale);
  return input.state === 'eligible' ? t('run.progression.eligible', {}, locale) : t('run.progression.suspended', {}, locale);
}
const commandArgument = (value: string) => /^[A-Za-z0-9._/:@%+=,-]+$/u.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
/** A resume is an authorized operator decision. An old evaluation failure alone cannot prove which task caused it. */
export function workerCheckGuidance(run: RunView, shown: string, locale: Locale) {
  if (run.state.kind !== 'parked' || run.state.reason !== 'progression-failed') return undefined;
  const code = run.state.failureCode, now = Date.now();
  if (code === 'TASK_EVALUATION_NOT_READY' && !run.cancellationRequested && !run.state.operatorHold && run.state.deadline > now
    && run.workerApprovalWaits?.some(wait => wait.status === 'awaiting-decision' && wait.deadline > now)
    && !run.tasks.some(task => task.unresolvedEffects || ['active', 'evaluating', 'reconciling'].includes(task.phase))) {
    return { code, resume: t('run.exitEvidence.resume', { scope: commandArgument(run.scopeId), run: commandArgument(shown) }, locale) };
  }
  const expired = code === 'NATIVE_WORKER_RESERVATION_EXPIRED';
  if (!expired && code !== 'NATIVE_AGENT_CAPABILITY_UNSEALED' && code !== 'NATIVE_WORKER_PREPARATION_BUSY' && code !== 'NATIVE_WORKER_VERIFICATION_WAIT') return undefined;
  const args = { scope: commandArgument(run.scopeId), run: commandArgument(shown) };
  return { code, resume: !run.cancellationRequested && run.pool?.activeDispatch === false
    ? expired ? t('run.control.reservationResume', args, locale) : t('run.control.workerCheckResume', args, locale)
    : undefined };
}
const exitDeadline = (task: RunView['tasks'][number]) => task.decision?.exitEvidenceDeadline ?? task.unreconciledExitDeadline;
export const needsExitReconciliation = (run: Pick<RunView, 'tasks'>) => run.tasks.some(task => exitDeadline(task) !== undefined);

/** Closing a failed Run does not settle effects in the target system. */
export function runExitLines(run: RunView, locale: Locale, close?: 'cli' | 'chat' | 'terminal', shown = run.runId): string[] {
  const lines = run.tasks.flatMap(task => {
    const deadline = exitDeadline(task);
    return deadline === undefined ? [] : [`${task.id}: ${t('run.exitEvidence.reconcile', { deadline: new Date(deadline).toISOString() }, locale)}`];
  });
  if (close) {
    const args = { scope: commandArgument(run.scopeId), run: commandArgument(shown) };
    if (lines.length) lines.push(close === 'cli' ? t('run.control.closeOnly', args, locale) : t('run.control.closeOnlyTerminal', {}, locale));
    else lines.push(close === 'cli' ? t('run.control.closeNext', args, locale) : close === 'chat'
      ? t('run.control.closeNextChat', args, locale) : t('run.control.closeNextTerminal', {}, locale));
  }
  return lines;
}
export function runProgressionLines(run: Pick<RunView, 'runId' | 'scopeId' | 'revision'> & Partial<Pick<RunView, 'state' | 'cancellationRequested' | 'tasks'>> & { readonly needsExitReconciliation?: true }, input: unknown, locale: Locale, shownRunId = run.runId): string[] {
  // The service gives a diagnosis only for a Run under its automatic progression (an AI actor's intent); none given is no claim, never "unavailable".
  if (run.state?.kind === 'terminal' || run.cancellationRequested || input === undefined) return [];
  const value = readRunProgressionDiagnostic(run, input), scope = commandArgument(run.scopeId), id = commandArgument(shownRunId);
  const inspect = `deckent run inspect --scope ${scope} --id ${id}`;
  const reconcile = run.needsExitReconciliation || (run.tasks && needsExitReconciliation({ tasks: run.tasks }));
  const lines = [reconcile && value?.session === 'ineligible' ? t('run.exitEvidence.uncertain', {}, locale) : runProgressionWord(value, locale)];
  if (value) {
    lines.push(t('run.progression.observation', { actor: value.actor?.id ?? '—', scope: value.scopeId, revision: value.revision,
      at: value.observedAtMs, policy: value.policyRevision ?? '—', reason: value.reason }, locale));
    for (const cell of value.missing) lines.push(t('run.progression.cell', { cell: `${cell.kind}/${cell.id}/${cell.action}`, scope: cell.scope, reason: cell.reason, code: cell.code }, locale));
    const missing = value.missing.filter(cell => cell.reason === 'NO_GRANT');
    if (value.actorClass === 'ai' && missing.length && value.missing.every(cell => cell.reason === 'NO_GRANT')) lines.push(t('run.progression.permissionMissing', {
      command: `deckent policy upgrade --template current --only ai-execution --scope ${commandArgument(missing[0]!.scope)} --preview` }, locale));
    if (value.missing.some(cell => cell.reason !== 'NO_GRANT')) lines.push(t('run.progression.adminReview', {}, locale));
    if (value.parkUnavailable) lines.push(t('run.progression.parkUnavailable', {}, locale));
    if (!reconcile && value.state === 'blocked' && (value.reason === 'RUN_PROGRESSION_REPROPOSE_REQUIRED' || value.session === 'ineligible' || value.parkUnavailable)) lines.push(t('run.progression.reproposeNext', {}, locale));
  }
  lines.push(t('run.progression.inspectNext', { command: inspect }, locale));
  if (value && value.state !== 'eligible') lines.push(t('run.progression.controls', { hold: `deckent run hold --scope ${scope} --id ${id}`,
    cancel: `deckent run cancel --scope ${scope} --id ${id}` }, locale));
  return lines.map(line => terminalSafeText(line));
}

type Wait = NonNullable<RunView['workerApprovalWaits']>[number];
export function restartWaitText(wait: Wait | undefined, locale: Locale, key = false) {
  if (wait?.blocked === 'RUN_RESTART_EFFECT_SETTLED') return t('error.RUN_RESTART_EFFECT_SETTLED', {}, locale);
  if (wait?.blocked === 'RUN_RESTART_EFFECT_UNCERTAIN') return t('error.RUN_RESTART_EFFECT_UNCERTAIN', {}, locale);
  if (wait?.renewalId) return t('approval.restart.pending', {}, locale);
  return key ? t('approval.restart.key', {}, locale) : t('approval.restart.wait', {}, locale);
}
