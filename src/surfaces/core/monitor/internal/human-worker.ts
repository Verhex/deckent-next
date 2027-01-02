import { evaluationText, renderBriefLines } from './brief.js';
import { renderWorkerModelLine } from './worker-model.js';
import { redactSensitive, t, terminalSafeText, type Locale } from '#platform/index.js';
import { resolveWorkerUsage, type MonitorWorker, type MonitorTask } from '#engine/index.js';
import { span, type MonitorLine } from '#surfaces/core/monitor-view/index.js';
import { clockText, reportAbsentText } from './labels.js';
import { formatUsd, safeCell } from '#surfaces/core/cli-human/index.js';
const safe = (text: string) => redactSensitive(terminalSafeText(text));
/** Human hierarchy from the shared snapshot. Reports are claims; only the engine's evaluation line states acceptance. */
/** F2-8 (owner): a pinned native worker (its model row) runs on the person's subscription, so its usage names no price. */
export function usageText(subscription: boolean, form: 'human' | 'detail', params: Readonly<Record<string, string | number>>, locale: Locale): string {
  if (form === 'human') return subscription ? t('monitor.human.usage.subscription', params, locale) : t('monitor.human.usage', params, locale);
  return subscription ? t('monitor.detail.usage.subscription', params, locale) : t('monitor.detail.usage', params, locale);
}
export function humanWorkerLines(worker: MonitorWorker, locale: Locale, fallbackTitle?: string, acceptance?: MonitorTask['acceptance']): MonitorLine[] {
  const h = worker.human; if (!h) return [];
  const line = (text: string, role?: 'strong' | 'warning' | 'muted'): MonitorLine => [span(text, role)];
  const sources = { title: t('monitor.human.titleShort', {}, locale), task: t('monitor.human.titleTask', {}, locale),
    acceptance: t('monitor.human.titleAcceptance', {}, locale), missing: t('monitor.human.titleMissing', {}, locale) };
  const usage = ['denied', 'unavailable'].includes(h.transcript.state) ? null : resolveWorkerUsage(worker);
  const reportEvidence = h.resultBrief ? h.resultBrief.report : h.finalReport;
  const report = reportEvidence?.status === 'reported' ? reportEvidence.report : null;
  const checks = { passed: t('monitor.human.passed', {}, locale), failed: t('monitor.human.failed', {}, locale),
    'not-run': t('monitor.human.notRun', {}, locale), unknown: t('monitor.human.unknown', {}, locale) };
  const patchMissing = h.patch.state === 'denied' ? t('monitor.human.patchDenied', {}, locale)
    : h.patch.state === 'unavailable' ? t('monitor.human.patchUnavailable', {}, locale) : t('monitor.human.patchMissing', {}, locale);
  const evaluationReason = h.resultBrief ? h.resultBrief.evaluation.reason : h.evaluationReason;
  const verifiedNoChange = evaluationReason === 'no-change-produced' && h.patch.state === 'recorded' && h.patch.fileCount === 0;
  const reportedNotRun = verifiedNoChange && report?.checks.length ? report.checks.filter(check => check.outcome === 'not-run').length : null;
  const patchLine = h.patch.state !== 'recorded' ? line(patchMissing, 'muted')
    : h.patch.fileCount !== 0 ? line(t('monitor.human.patch', { count: h.patch.fileCount ?? '—', files: h.patch.files.map(safe).join(', ') }, locale))
    : line(verifiedNoChange ? t('monitor.human.verifiedNoFileChanges', { files: h.patch.fileCount }, locale) : t('monitor.human.emptyPatch', {}, locale),
      h.evaluation === 'rejected' ? 'warning' : undefined);
  const transcriptMissing = h.transcript.state === 'denied' ? t('monitor.human.transcriptDenied', {}, locale)
    : h.transcript.state === 'unavailable' ? t('monitor.human.transcriptUnavailable', {}, locale)
    : h.transcript.state === 'unverified' ? t('cli.task.transcript.logUnverified', {}, locale) : t('monitor.human.transcriptMissing', {}, locale);
  return [
    line(t('monitor.human.title', { title: h.title ? safeCell(h.title, undefined, true) : fallbackTitle ? safe(fallbackTitle) : t('monitor.human.noTitle', {}, locale), source: sources[h.titleEvidence] }, locale), 'strong'),
    ...renderBriefLines(h.taskBrief, h.resultBrief, locale, worker.identity ? { scope: worker.identity.scopeId, run: worker.identity.runId, task: worker.identity.taskId } : undefined, acceptance).map(text => line(text)),
    ...(worker.model?.reasoningEffort ? [line(renderWorkerModelLine(worker.model, locale))] : []),
    ...(h.resultBrief ? [] : [line(evaluationText(h.taskBrief, { verdict: h.evaluation, ...(h.evaluationReason ? { reason: h.evaluationReason } : {}) }, locale),
      h.evaluation === 'rejected' ? 'warning' : undefined)]),
    patchLine,
    ...(reportedNotRun === null ? [] : [line(t('monitor.human.reportedChecksNotRun', { count: reportedNotRun }, locale))]),
    ...(h.patch.truncated ? [line(t('monitor.human.bounded', {}, locale), 'muted')] : []),
    usage ? line(usageText(Boolean(worker.model), 'human', { source: worker.usageEvidence === 'sealed' ? t('monitor.human.sealed', {}, locale) : t('monitor.human.live', {}, locale),
      turns: usage.turns ?? '—', input: usage.tokenUsageRecorded === true ? usage.tokens.input : '—', output: usage.tokenUsageRecorded === true ? usage.tokens.output : '—', cost: usage.costUsd === null ? '—' : formatUsd(usage.costUsd, locale) }, locale))
      : worker.usageEvidence === 'invalid' || worker.usageEvidence === 'unavailable'
        ? line(t('cli.workers.usageRejected', { reason: worker.usageEvidence === 'invalid' ? t('cli.workers.usageEvidence.invalid', {}, locale) : t('cli.workers.usageEvidence.unavailable', {}, locale) }, locale), 'warning')
        : line(t('monitor.human.usageMissing', {}, locale), 'muted'),
    h.startedAtMs === null ? line(t('monitor.human.startMissing', {}, locale), 'muted') : line(t('monitor.human.start', { time: clockText(h.startedAtMs) }, locale), 'muted'),
    h.endedAtMs === null ? line(t('monitor.human.endMissing', {}, locale), 'muted') : line(h.endedAtSource === 'sealed'
      ? t('monitor.human.endSealed', { time: clockText(h.endedAtMs) }, locale) : t('monitor.human.endObserved', { time: clockText(h.endedAtMs) }, locale), 'muted'),
    ...(h.resultBrief ? [] : report ? [line(t('monitor.human.report', { summary: safe(report.summary) }, locale)), ...report.checks.map(check => line(t('monitor.human.check', { command: safe(check.command), outcome: checks[check.outcome] }, locale)))]
      : [line(h.endedAtMs === null ? t('monitor.human.reportPending', {}, locale) : reportAbsentText(reportEvidence, locale), 'muted')]), // F-W5: a worker still running has no report yet
    ...(h.transcript.state === 'sealed' ? [line(t('monitor.human.transcript', {}, locale), 'muted'), ...h.transcript.excerpt.map(event => [span(`${event.kind}: ${safe(event.summary)}`)])] : [line(transcriptMissing, 'muted')]),
    ...(h.transcript.truncated ? [line(t('monitor.human.bounded', {}, locale), 'muted')] : []),
    line(t('monitor.human.technical', { task: worker.taskId, attempt: worker.identity?.attemptId ?? '—', generation: worker.identity?.generation ?? '—', sha: h.patch.baseCommit ?? '—' }, locale), 'muted'),
  ];
}
