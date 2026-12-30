import { t, type Locale } from '#platform/index.js';
import { monitorDeliveryStatus, projectHumanState, runDeliveryStatus, taskDeliveryStatus, type DeliveryStatus, type HumanStateCode, type MonitorRun, type MonitorSnapshot, type RunView } from '#engine/index.js';

// Its own unit: these words read the engine at run time, and the monitor barrel is on the path of every `deckent --version` (STARTUP-COST).
export function deliveryWord(status: DeliveryStatus, locale: Locale): string {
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
export function deliveryNext(status: DeliveryStatus, locale: Locale, context?: MonitorRun | 'short'): string {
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
  const { status, pending, queued } = typeof run === 'string' ? { status: run, pending: false, queued: false } : 'status' in run ? run : runResult(run);
  if (queued && status === 'awaiting-delivery') return t('monitor.global.queued', {}, locale);
  return status && [deliveryWord(status, locale), hint && deliveryNext(pending && !queued ? 'awaiting-delivery' : status, locale, hint === 'short' ? hint : undefined)].filter(Boolean).join(' · ');
}
export function runResult(run: RunView) {
  const status = runDeliveryStatus(run);
  const parts = status && status !== 'not-visible' ? run.tasks?.filter(task => task.phase === 'accepted' && task.resultBrief && taskDeliveryStatus(task.resultBrief) === 'awaiting-delivery') ?? [] : [];
  const pending = parts.length > 0;
  // Only the latest ticket for this attempt counts. A mixed job still needs its person's decision.
  const queue = run.targetQueue;
  const latest = pending && queue && !queue.truncated ? new Map(queue.records.map(row => [row.identity.taskId, row])) : null;
  const queued = !!latest && parts.every(task => {
    const ticket = latest.get(task.id);
    return ticket?.operation === 'delivery' && ticket.identity.attemptId === task.resultBrief?.attemptId
      && ticket.responsibility === 'service' && ticket.nextAction === 'wait-service';
  });
  return { status, pending, queued, complete: status === 'none' || status === 'delivered' };
}
export function scopeRunSummary(snapshot: MonitorSnapshot, scopeId: string, locale: Locale): string[] {
  const install = snapshot.installs.find(row => row.id === 'current');
  if (install?.status !== 'available' || (!install.scopeIds.includes(scopeId) && install.diagnostics.some(note =>
    /^(scopes-denied|scopes-unavailable|ledger-version-unsupported):/u.test(note) || /^scope-(refused|failed):/u.test(note) && note.split(':').slice(2).join(':') === scopeId)))
    return [t('monitor.result.unavailable', {}, locale)];
  const runs = install.runs.filter(run => run.scopeId === scopeId);
  const unreadable = install.diagnostics.filter(note => note.startsWith(`run-corrupt:${scopeId}/`)).length;
  if (!runs.length && unreadable) return [t('monitor.result.unavailable', {}, locale)];
  const counts = new Map<string, number>();
  for (const run of runs) {
    const status = monitorDeliveryStatus(run);
    if (!status) continue;
    const line = [deliveryWord(status, locale), deliveryNext(status, locale, run)].filter(Boolean).join(' · ');
    counts.set(line, (counts.get(line) ?? 0) + 1);
  }
  const lines = [globalSummary({ installs: [{ runs }] }, locale), ...Array.from(counts, ([line, count]) => count + ' ' + line)];
  if (unreadable) {
    const jobs = unreadable === 1 ? '1 ' + t('terminal.ledger.runCard', {}, locale).toLocaleLowerCase(locale) : t('cli.pool.slots', { n: unreadable }, locale);
    lines.push(jobs + ' ' + t('terminal.info.chip.notRead', {}, locale));
  }
  return lines;
}
export function globalSummary(snapshot: { readonly installs: readonly { readonly runs: readonly MonitorRun[] }[] }, locale: Locale): string {
  const counts: Record<HumanStateCode, number> = { queued: 0, running: 0, checking: 0, held: 0, done: 0, stopped: 0 };
  for (const install of snapshot.installs) for (const run of install.runs) counts[projectHumanState({ kind: 'run', value: run }).state]++;
  return t('monitor.global.counts', counts, locale);
}
