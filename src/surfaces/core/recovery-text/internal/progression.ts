import { runAwaitsExitReconciliation as needsExitReconciliation, runProgressionDiagnosticSchema, runRepeatHold, taskExitEvidenceDeadline as taskExitDeadline, type RunProgressionDiagnostic } from '#domain/index.js';
import type { RunObservation, RunView, TaskWorkerModel } from '#engine/index.js';
import { ErrorRegistry, headlessDiagnosticIdentifier, isCodedError, isHeadlessVersionGap, shellWord, t, terminalSafeText, type Locale } from '#platform/index.js';
/** Private presentation projection; the public RunView and its serialized form are unchanged. */
export type ObservedRun = RunView & { readonly observation?: RunObservation; readonly progression?: RunProgressionDiagnostic | undefined;
  /** The tasks' worker model views, whose `endCause` says why a worker itself ended. */ readonly models?: readonly TaskWorkerModel[] };
export const isModelCapacityRefusal = (error: unknown): boolean => isCodedError(error, 'MODEL_INVOCATION_CAPACITY_EXHAUSTED')
  || (isCodedError(error, 'HEADLESS_LOGIN_BUSY') && error.params?.['holder'] === 'slots');
/** One Run's own read failed because its record is damaged: the other Runs keep theirs. */
export const isDamagedRun = (error: unknown): boolean => isCodedError(error, 'RUN_STORE_CORRUPT');
/** The failure of one Run's read, naming the damaged record and what a person can do; any other failure unchanged. */
export const runReadError = (error: unknown, run: string): unknown => isDamagedRun(error) ? ErrorRegistry.createError('RUN_STORE_CORRUPT', { params: { run }, cause: error }) : error;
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
const LIVE_PHASES = ['active', 'evaluating', 'reconciling'];
/** Why a running Run does not progress, from the service's own diagnosis fields. `stopped`: this service will not take it up again (it could not park the
 * Run, or its session has no start record and nothing of the Run runs). `waiting`: it does not progress now, but may again by itself (an unverified
 * session is checked again) or its cause is not known; a refusal seen while a worker still runs is neither until the service suspends the Run. */
export function runProgressionStand(run: Pick<ObservedRun, 'state' | 'cancellationRequested' | 'tasks' | 'progression'>): 'stopped' | 'waiting' | undefined {
  const value = run.progression;
  if (run.state?.kind !== 'running' || run.cancellationRequested || !value) return undefined;
  const idle = value.state === 'blocked' && !run.tasks.some(task => LIVE_PHASES.includes(task.phase));
  if (value.parkUnavailable || idle && value.session === 'ineligible') return 'stopped';
  return value.suspended || idle && value.missing.length ? 'waiting' : undefined;
}
/** Why a Run stands: the refusal that still holds, else what the service is known to do with it. */
export function runStandReason(run: Pick<ObservedRun, 'state' | 'cancellationRequested' | 'tasks' | 'progression'>, locale: Locale): string {
  const value = run.progression;
  return (!value?.suspended || value.missing.length ? runProgressionWord(value, locale) : runProgressionStand(run) === 'stopped' ? t('run.progression.suspended', {}, locale)
    : value.session === 'unknown' ? t('run.progression.sessionCheck', {}, locale) : t('run.progression.waitUnknown', {}, locale)).replace(/\.$/u, '');
}
/** The permission the service's AI lacks for its next step, as the person's own command, or the administrator when a rule refuses it; none missing: nothing. */
export function runPermissionSteps(run: Pick<ObservedRun, 'progression'>, locale: Locale): string[] {
  const value = run.progression, missing = value?.state === 'blocked' ? value.missing : [];
  if (!missing.length) return [];
  return [missing.every(cell => cell.reason === 'NO_GRANT') && value!.actorClass === 'ai' ? t('run.progression.stalledGrant', { scope: missing[0]!.scope }, locale) : t('run.progression.adminReview', {}, locale)];
}
/** What a person can do about a Run that stands: the missing permission or the administrator, then the next step. Only a Run that is certainly stopped, with
 * settled effects, is cancelled and asked for again; any other is inspected. The commands carry the full id: a short one may name another Run. */
export function runStandSteps(run: ObservedRun, locale: Locale): string[] {
  const again = runProgressionStand(run) === 'stopped' && !needsExitReconciliation(run) && !run.tasks.some(task => task.unresolvedEffects || LIVE_PHASES.includes(task.phase));
  return [...runPermissionSteps(run, locale), again ? t('run.progression.stalledNext', { scope: run.scopeId, run: run.runId }, locale)
    : t('run.progression.inspectNext', { command: `deckent run inspect --scope ${shellWord(run.scopeId)} --id ${shellWord(run.runId)}` }, locale)].map(line => terminalSafeText(line));
}
/** A resume is an authorized operator decision. An old evaluation failure alone cannot prove which task caused it. */
export function workerCheckGuidance(run: RunView, shown: string, locale: Locale) {
  if (run.state.kind !== 'parked' || run.state.reason !== 'progression-failed') return undefined;
  const code = run.state.failureCode, now = Date.now();
  if (code === 'TASK_EVALUATION_NOT_READY' && !run.cancellationRequested && !run.state.operatorHold && run.state.deadline > now
    && run.workerApprovalWaits?.some(wait => wait.status === 'awaiting-decision' && wait.deadline > now)
    && !run.tasks.some(task => task.unresolvedEffects || ['active', 'evaluating', 'reconciling'].includes(task.phase))) {
    return { code, resume: t('run.exitEvidence.resume', { scope: run.scopeId, run: shown }, locale) };
  }
  const expired = code === 'NATIVE_WORKER_RESERVATION_EXPIRED';
  const stale = code === headlessDiagnosticIdentifier('HEADLESS_PREFLIGHT_FAILED', { check: 'agent-observation-identity-unverified' });
  if (!code || (!expired && !stale && !isHeadlessVersionGap(code) && code !== 'NATIVE_AGENT_CAPABILITY_UNSEALED' && code !== 'NATIVE_WORKER_PREPARATION_BUSY' && code !== 'NATIVE_WORKER_VERIFICATION_WAIT')) return undefined;
  const args = { scope: run.scopeId, run: shown };
  return { code, resume: !run.cancellationRequested && run.pool?.activeDispatch === false
    ? expired ? t('run.control.reservationResume', args, locale) : t('run.control.workerCheckResume', args, locale)
    : undefined };
}
export { needsExitReconciliation };
/** What a recorded failure's sentence needs to know of its Run: while exit evidence is missing or an effect is unsettled, no step repeats the work. */
export const runExitParams = (run: RunView) => ErrorRegistry.exitParams({ identity: run, exitReconciliation: runRepeatHold(run) });

/** Closing a failed Run does not settle effects in the target system. */
export function runExitLines(run: RunView, locale: Locale, close?: 'cli' | 'chat' | 'terminal', shown = run.runId): string[] {
  const lines = run.tasks.flatMap(task => {
    const deadline = taskExitDeadline(task);
    return deadline === undefined ? [] : [`${task.id}: ${t('run.exitEvidence.reconcile', { deadline: new Date(deadline).toISOString() }, locale)}`];
  });
  const reconcile = lines.length > 0 || runRepeatHold(run);
  for (const task of run.tasks) {
    const check = task.resultBrief?.preflight;
    if (!check) continue;
    const command = `deckent coding template --docker --kind ${shellWord(task.kind)}`;
    lines.push(terminalSafeText(task.id) + ' · ' + (check === 'version' ? t('task.preflight.version', { command }, locale) : t('task.preflight.failed', { command }, locale)));
  }
  if (run.deliveryRefusal) lines.push(ErrorRegistry.createError(run.deliveryRefusal, { locale }).message);
  if (close) {
    const args = { scope: run.scopeId, run: shown };
    if (reconcile) lines.push(close === 'cli' ? t('run.control.closeOnly', args, locale) : t('run.control.closeOnlyTerminal', {}, locale));
    else lines.push(close === 'cli' ? t('run.control.closeNext', args, locale) : close === 'chat'
      ? t('run.control.closeNextChat', args, locale) : t('run.control.closeNextTerminal', {}, locale));
  }
  if (close === 'chat' || close === 'terminal') for (const task of run.tasks) {
    if (task.resultBrief?.secretRefusal) lines.push(terminalSafeText(task.id) + ' · ' + t('security.workerRefusal', task.resultBrief.secretRefusal, locale));
  }
  return lines;
}
export function workTextLines(source: RunView['workTextHidden'], locale: Locale = 'en'): string[] {
  return !source ? [] : [source === 'deck' ? t('security.workHidden.deck', {}, locale)
    : source === 'main' ? t('security.workHidden.main', {}, locale) : t('security.workHidden.project', {}, locale)];
}
export function runProgressionLines(run: Pick<RunView, 'runId' | 'scopeId' | 'revision'> & Partial<Pick<RunView, 'state' | 'cancellationRequested' | 'tasks' | 'workTextHidden'>> & { readonly needsExitReconciliation?: true }, input: unknown, locale: Locale, shownRunId = run.runId): string[] {
  // The service gives a diagnosis only for a Run under its automatic progression (an AI actor's intent); none given is no claim, never "unavailable".
  const warning = workTextLines(run.workTextHidden, locale);
  if (run.state?.kind === 'terminal' || run.cancellationRequested || input === undefined) return warning;
  const value = readRunProgressionDiagnostic(run, input), scope = shellWord(run.scopeId), id = shellWord(shownRunId);
  const inspect = `deckent run inspect --scope ${scope} --id ${id}`;
  const reconcile = run.needsExitReconciliation || (run.tasks && needsExitReconciliation({ tasks: run.tasks }));
  if (warning.length && value?.state === 'eligible') return warning;
  const lines = [...warning, reconcile && value?.session === 'ineligible' ? t('run.exitEvidence.uncertain', {}, locale) : runProgressionWord(value, locale)];
  if (value) {
    lines.push(t('run.progression.observation', { actor: value.actor?.id ?? '—', scope: value.scopeId, revision: value.revision,
      at: value.observedAtMs, policy: value.policyRevision ?? '—', reason: value.reason }, locale));
    for (const cell of value.missing) lines.push(t('run.progression.cell', { cell: `${cell.kind}/${cell.id}/${cell.action}`, scope: cell.scope, reason: cell.reason, code: cell.code }, locale));
    const missing = value.missing.filter(cell => cell.reason === 'NO_GRANT');
    if (value.actorClass === 'ai' && missing.length && value.missing.every(cell => cell.reason === 'NO_GRANT')) lines.push(t('run.progression.permissionMissing', {
      command: `deckent policy upgrade --template current --only ai-execution --scope ${shellWord(missing[0]!.scope)} --preview` }, locale));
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
