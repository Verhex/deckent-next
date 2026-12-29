import { t, type Locale } from '#platform/index.js';
import { monitorDeliveryStatus, runDeliveryStatus, taskDeliveryStatus, type DeliveryStatus, type RunView, projectHumanState, type HumanState, type HumanStateCode, type HumanNextAction, type MonitorRun, type MonitorSnapshot } from '#engine/index.js';
import { blockerDetailText, blockerLabel, clockText } from './labels.js';
import { span, type MonitorLine, type MonitorRole, type MonitorSpan } from '#surfaces/core/monitor-view/index.js';

export function globalStateLabel(state: HumanStateCode, locale: Locale): string {
  const labels: Record<HumanStateCode, string> = { queued: t('monitor.global.queued', {}, locale), running: t('monitor.global.running', {}, locale),
    checking: t('monitor.global.checking', {}, locale), held: t('monitor.global.held', {}, locale), done: t('monitor.global.done', {}, locale), stopped: t('monitor.global.stopped', {}, locale) };
  return labels[state];
}
const ROLES: Readonly<Record<HumanStateCode, MonitorRole>> = { queued: 'muted', running: 'info', checking: 'info', held: 'warning', done: 'success', stopped: 'error' };
export const globalStateCell = (value: HumanState, locale: Locale): MonitorSpan => span(value.state === 'held' ? t('monitor.global.heldBy', { state: globalStateLabel(value.state, locale), waitingOn: waitLabel(value.waitingOn, locale) }, locale) : globalStateLabel(value.state, locale), ROLES[value.state]);
const waitLabel = (waitingOn: 'you' | 'operator' | 'system', locale: Locale) => waitingOn === 'you' ? t('monitor.global.you', {}, locale)
  : waitingOn === 'operator' ? t('monitor.global.operator', {}, locale) : t('monitor.global.system', {}, locale);
function actionLabel(action: HumanNextAction, locale: Locale): string {
  const labels: Record<HumanNextAction, string> = { 'inspect-run': t('monitor.global.inspectRun', {}, locale), 'inspect-worker': t('monitor.global.inspectWorker', {}, locale),
    'inspect-approvals': t('monitor.global.inspectApprovals', {}, locale), 'inspect-pool': t('monitor.global.inspectPool', {}, locale), 'inspect-task': t('monitor.global.inspectTask', {}, locale) };
  return labels[action];
}
/** All five held fields remain visible; absent times say unknown, never "no expiry". */
export function globalStateLines(value: HumanState, locale: Locale): MonitorLine[] {
  if (value.state !== 'held' || value.deliveryStatus) return [];
  const time = (at: number | null) => at === null ? t('monitor.time.unknown', {}, locale) : clockText(at);
  return [[span(t('monitor.global.hold', { waitingOn: waitLabel(value.waitingOn, locale), reason: `${blockerLabel(value.reason, locale)}${value.detail ? ` (${blockerDetailText(value.detail, locale)})` : ''}`,
    since: time(value.since), deadline: time(value.deadline), nextAction: actionLabel(value.nextAction, locale) }, locale), 'warning')]];
}
function deliveryWord(status: DeliveryStatus, locale: Locale): string {
  switch (status) {
    case 'none': return t('monitor.global.done', {}, locale);
    case 'delivered': return t('monitor.result.delivered', {}, locale);
    case 'reference-only': return t('monitor.result.reference', {}, locale);
    case 'awaiting-delivery': return t('monitor.result.pending', {}, locale);
    case 'patch-not-prepared': return t('monitor.result.missing', {}, locale);
    case 'partial': return t('monitor.result.partial', {}, locale);
    case 'unknown': return t('monitor.result.unknown', {}, locale);
    case 'set-aside': return t('monitor.result.aside', {}, locale);
    case 'rolled-back': return t('monitor.result.rollback', {}, locale);
    case 'not-visible': return t('monitor.result.hidden', {}, locale);
  }
}
function next(status: DeliveryStatus, locale: Locale, context?: MonitorRun | 'short'): string {
  const state = context && context !== 'short' ? projectHumanState({ kind: 'run', value: context }) : undefined;
  if (status === 'awaiting-delivery' || (status !== 'reference-only' && state?.state === 'held' && state.waitingOn === 'you'))
    return t('monitor.result.decide', {}, locale);
  switch (status) {
    case 'reference-only': return t('monitor.result.adopt', {}, locale);
    case 'patch-not-prepared': return context === 'short' ? t('monitor.result.details', {}, locale) : t('monitor.result.noPatch', {}, locale);
    case 'partial': case 'unknown': return t('monitor.result.details', {}, locale);
    default: return '';
  }
}
export function runResultText(run: RunView | ReturnType<typeof runResult> | DeliveryStatus, locale: Locale, hint: boolean | 'short' = true): string | undefined {
  const { status, pending } = typeof run === 'string' ? { status: run, pending: false } : 'status' in run ? run : runResult(run);
  return status && [deliveryWord(status, locale), hint && next(pending ? 'awaiting-delivery' : status, locale, hint === 'short' ? hint : undefined)].filter(Boolean).join(' · ');
}
export function runResult(run: RunView) {
  const status = runDeliveryStatus(run);
  const pending = !!status && status !== 'not-visible' && run.tasks?.some(task => task.phase === 'accepted' && task.resultBrief && taskDeliveryStatus(task.resultBrief) === 'awaiting-delivery');
  return { status, pending, complete: status === 'none' || status === 'delivered' };
}
export function deliveryContext(run: MonitorRun, locale: Locale): MonitorLine[] {
  const status = monitorDeliveryStatus(run);
  const hint = status && next(status, locale, run);
  return hint ? [[span(hint, 'warning')]] : [];
}
export function globalRunCell(run: MonitorRun, locale: Locale): MonitorSpan {
  const value = projectHumanState({ kind: 'run', value: run }), status = monitorDeliveryStatus(run);
  return status ? span(deliveryWord(status, locale), ROLES[value.state]) : globalStateCell(value, locale);
}
export function scopeRunSummary(snapshot: MonitorSnapshot, scopeId: string, locale: Locale): string[] {
  const install = snapshot.installs.find(row => row.id === 'current');
  if (install?.status !== 'available' || (!install.scopeIds.includes(scopeId) && install.diagnostics.some(note =>
    /^(scopes-denied|scopes-unavailable|ledger-version-unsupported):/u.test(note) || /^scope-(refused|failed):/u.test(note) && note.split(':').slice(2).join(':') === scopeId)))
    return [t('monitor.result.unavailable', {}, locale)];
  const runs = install.runs.filter(run => run.scopeId === scopeId);
  if (!runs.length && install.diagnostics.some(note => note.startsWith(`run-corrupt:${scopeId}/`))) return [t('monitor.result.unavailable', {}, locale)];
  const counts = new Map<string, number>();
  for (const run of runs) {
    const status = monitorDeliveryStatus(run);
    if (!status) continue;
    const line = [deliveryWord(status, locale), next(status, locale, run)].filter(Boolean).join(' · ');
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  return [globalSummary({ installs: [{ ...install, runs }] }, locale),
    ...Array.from(counts, ([line, count]) => count + ' ' + line)];
}
export function globalSummary(snapshot: Pick<MonitorSnapshot, 'installs'>, locale: Locale): string {
  const counts: Record<HumanStateCode, number> = { queued: 0, running: 0, checking: 0, held: 0, done: 0, stopped: 0 };
  for (const install of snapshot.installs) for (const run of install.runs) counts[projectHumanState({ kind: 'run', value: run }).state]++;
  return t('monitor.global.counts', counts, locale);
}
