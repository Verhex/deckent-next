import { t, terminalSafeText, type Locale } from '#platform/index.js';
import { formatClock, formatDuration } from '#surfaces/core/cli-human/index.js';
import type { RunObservation } from '#engine/index.js';

/** The same detail for the terminal Run window, monitor and CLI. A stale attachment cannot describe a newer revision. */
export function renderRunObservation(run: Pick<RunObservation, 'scopeId' | 'runId' | 'revision'> & { cancellationRequested: boolean },
  observation: RunObservation | undefined, locale: Locale): string[] {
  if (!observation || run.scopeId !== observation.scopeId || run.runId !== observation.runId || run.revision !== observation.revision) return [];
  const label = (key: string) => {
    switch (key) {
      case 'current': return t('monitor.observation.current', {}, locale);
      case 'previous': return t('monitor.observation.previous', {}, locale);
      case 'slot.held': return t('monitor.observation.slot.held', {}, locale);
      case 'slot.released': return t('monitor.observation.slot.released', {}, locale);
      case 'slot.unknown': return t('monitor.observation.slot.unknown', {}, locale);
      case 'read-call-unanswered': return t('monitor.observation.read-call-unanswered', {}, locale);
      case 'item-error': return t('monitor.observation.item-error', {}, locale);
      case 'inactivity': return t('monitor.observation.inactivity', {}, locale);
      case 'deadline': return t('monitor.observation.deadline', {}, locale);
      case 'cancelled': return t('monitor.observation.cancelled', {}, locale);
      case 'seal-refused': return t('monitor.observation.seal-refused', {}, locale);
      case 'fresh': return t('monitor.observation.fresh', {}, locale);
      case 'stale': return t('monitor.observation.stale', {}, locale);
      case 'future': return t('monitor.observation.future', {}, locale);
      case 'warning': return t('monitor.observation.warning', {}, locale);
      case 'quiet': return t('monitor.observation.quiet', {}, locale);
      case 'delivery.claimed': return t('monitor.observation.delivery.claimed', {}, locale);
      case 'delivery.queued': return t('monitor.observation.delivery.queued', {}, locale);
      case 'delivery.terminal': return t('monitor.observation.delivery.terminal', {}, locale);
      case 'delivery.prevented': return t('monitor.observation.delivery.prevented', {}, locale);
      case 'delivery.exhausted': return t('monitor.observation.delivery.exhausted', {}, locale);
      case 'prevented': return t('monitor.observation.prevented', {}, locale);
      case 'terminal': return t('monitor.observation.terminal', {}, locale);
      case 'unresolved': return t('monitor.observation.unresolved', {}, locale);
      case 'unavailable': return t('monitor.observation.unavailable', {}, locale);
      case 'denied': return t('monitor.observation.denied', {}, locale);
      case 'unconfirmed': return t('monitor.observation.unconfirmed', {}, locale);
      default: return t('monitor.observation.unknown', {}, locale);
    }
  };
  const time = (value: number | null) => value === null || !Number.isFinite(new Date(value).getTime()) ? label('unknown')
    : formatClock(value, locale);
  const lines = observation.stopReason === 'unknown' ? [] : [label(observation.stopReason)];
  for (const row of observation.attempts) {
    const { identity, delivery } = row;
    const id = terminalSafeText(identity.attemptId);
    lines.push(t('monitor.observation.attempt', { task: terminalSafeText(identity.taskId), attempt: id,
      binding: label(row.current ? 'current' : 'previous'), slot: label('slot.' + row.slot) }, locale));
    if (row.prevented) lines.push(label('prevented'));
    else {
      if (row.terminalRecorded) lines.push(label('terminal'));
      if (row.stopReason !== 'unknown' || (row.terminalRecorded && run.cancellationRequested))
        lines.push(t('monitor.observation.stop', { reason: label(row.stopReason) }, locale));
    }
    if (row.current && row.warnAfterMs !== null && !row.terminalRecorded && !row.prevented) {
      lines.push(t('monitor.observation.activity', { grant: time(row.grantedAtMs), signal: time(row.receivedAt), at: time(observation.observedAt),
        duration: formatDuration(row.warnAfterMs, locale), freshness: label(row.freshness), warning: label(row.silent === null ? 'unknown' : row.silent ? 'warning' : 'quiet') }, locale));
    }
    if (delivery) {
      lines.push(t('monitor.observation.delivery', { state: label('delivery.' + delivery.state), count: delivery.attempts,
        outcome: label(delivery.lastOutcome ?? 'unknown') }, locale));
      if (delivery.claimUntil !== null) lines.push(t('monitor.observation.claim', { time: time(delivery.claimUntil) }, locale));
      if (delivery.nextEligibleAt !== null) lines.push(t('monitor.observation.next', { time: time(delivery.nextEligibleAt) }, locale));
    } else if (run.cancellationRequested && !row.prevented) lines.push(label('unconfirmed'));
  }
  return lines;
}
