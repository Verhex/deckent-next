import { flagWords, shellCommand, t, type Locale } from '#platform/index.js';
import { unchangedCommandId, monitorDeliveryStatus, projectHumanState, runDeliveryStatus, taskDeliveryStatus, type DeliveryStatus, type HumanStateCode, type MonitorRun, type MonitorSnapshot, type RunView } from '#engine/index.js';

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
// Only file receipts name delivery commands. A branch rollback names an adoption instead.
export function fileRollbacksFor(task: RunView['tasks'][number], deliveryId?: string) {
  const view = task.resultBrief?.runDelivery;
  return (view?.receipts ?? (view ? [view] : [])).filter(row => 'application' in row && row.application === 'working-tree'
    && (row.state === 'delivered' || row.state === 'rolling-back' || deliveryId && row.state === 'rolled-back')
    && (!deliveryId || row.commandId === deliveryId));
}
export function rollbackNotice(run: RunView, locale: Locale, taskId?: string) {
  const tasks = run.tasks?.filter(task => (!taskId || task.id === taskId) && task.resultBrief?.runDelivery?.state === 'rolling-back');
  if (!tasks?.length) return;
  const commands = tasks.flatMap(task => {
    const candidates = fileRollbacksFor(task);
    const command = t('terminal.delivery.rollbackFiles', { scope: run.scopeId, run: run.runId, task: task.id }, locale);
    return candidates.filter(row => row.state === 'rolling-back').map(row => candidates.length > 1 && row.commandId
      ? command + ' ' + shellCommand(flagWords('--delivery-command-id', row.commandId)) : command);
  });
  return commands.length ? t('monitor.result.rollbackFilesUnknown', { commands: commands.join('\n') }, locale) : t('monitor.result.rollbackUnknown', {}, locale);
}
export function runResultText(run: RunView | ReturnType<typeof runResult> | DeliveryStatus, locale: Locale, hint: boolean | 'short' = true): string | undefined {
  const { status, pending, queued, rollbackUnknown } = typeof run === 'string' ? { status: run, pending: false, queued: false, rollbackUnknown: undefined } : 'status' in run ? run : runResult(run);
  if (rollbackUnknown) return rollbackNotice(rollbackUnknown, locale);
  if (queued && status === 'awaiting-delivery') return t('monitor.global.queued', {}, locale);
  return status && [deliveryWord(status, locale), hint && deliveryNext(pending && !queued ? 'awaiting-delivery' : status, locale, hint === 'short' ? hint : undefined)].filter(Boolean).join(' · ');
}
export function runResult(run: RunView) {
  const status = runDeliveryStatus(run);
  const parts = status && status !== 'not-visible' ? run.tasks?.filter(task => task.phase === 'accepted' && task.resultBrief && (taskDeliveryStatus(task.resultBrief) === 'awaiting-delivery' || task.resultBrief.runDelivery?.state === 'rolled-back' && task.resultBrief.deliveryOutlook === 'awaiting-delivery' && !task.resultBrief.setAside)) ?? [] : [];
  const pending = parts.length > 0;
  // Only the latest ticket for this attempt counts. A mixed job still needs its person's decision.
  const queue = run.targetQueue;
  const latest = pending && queue && !queue.truncated ? new Map(queue.records.map(row => [row.identity.taskId, row])) : null;
  const queued = !!latest && parts.every(task => {
    const ticket = latest.get(task.id);
    return ticket?.operation === 'delivery' && ticket.identity.attemptId === task.resultBrief?.attemptId
      && ticket.responsibility === 'service' && ticket.nextAction === 'wait-service';
  });
  return { status, pending, queued, ...(run.tasks?.some(task => task.resultBrief?.runDelivery?.state === 'rolling-back') ? { rollbackUnknown: run } : {}), complete: status === 'none' || status === 'delivered' };
}
// The scope summary has the delivery's exact command ID but no task binding.
function scopeRollback(run: MonitorRun, locale: Locale) {
  const row = run.delivery;
  if (!row || !('application' in row) || row.application !== 'working-tree' || !row.commandId || !unchangedCommandId(row.commandId)
    || row.commandId.includes('[REDACTED]')) return t('monitor.result.rollbackUnknown', {}, locale);
  const commands = shellCommand(['deckent', 'task', 'integration-rollback', ...flagWords('--scope', run.scopeId),
    ...flagWords('--run', run.runId), ...flagWords('--delivery-command-id', row.commandId)]);
  return t('monitor.result.rollbackFilesUnknown', { commands }, locale);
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
    const line = run.delivery?.state === 'rolling-back' && status !== 'not-visible' ? scopeRollback(run, locale) : [deliveryWord(status, locale), deliveryNext(status, locale, run)].filter(Boolean).join(' · ');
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
