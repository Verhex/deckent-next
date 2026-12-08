import { EXIT_CODES, t, type ExitCode, type Locale } from '#platform/index.js';
import type { RunCancellationDeliveryHandler } from '#surfaces/core/cli-terminal/index.js';

type RunCancellationResult = Awaited<ReturnType<RunCancellationDeliveryHandler>>;

/** 246a: the attempts whose slot the person's cancel freed on a machine proof (their reconciliation names the attempt). */
function releasedAttempts(data: RunCancellationResult): ReadonlySet<string> {
  return new Set((data.released ?? []).map(item => (item as Readonly<{ identity?: Readonly<{ attemptId?: unknown }> }>).identity?.attemptId).filter((id): id is string => typeof id === 'string'));
}
function unconfirmedCancellations(data: RunCancellationResult): number {
  const released = releasedAttempts(data);
  return data.delivery.outcomes.filter(item => item.status !== 'terminal' && item.status !== 'not-dispatched' && item.status !== 'prevented' && !released.has(item.attemptId)).length;
}

export function runCancellationExitCode(data: RunCancellationResult): ExitCode {
  return unconfirmedCancellations(data) ? EXIT_CODES.error : EXIT_CODES.success;
}

/** Human rendering of a typed cancellation delivery; shared by `run cancel` and the terminal `/cancel` card. */
export function renderRunCancellation(data: RunCancellationResult, commandId: string, scopeId: string, runId: string, locale: Locale): string {
  const labels = {
    terminal: t('cli.run.cancel.terminal', {}, locale), unresolved: t('cli.run.cancel.unresolved', {}, locale),
    denied: t('cli.run.cancel.denied', {}, locale), unavailable: t('cli.run.cancel.unavailable', {}, locale),
    prevented: t('cli.run.cancel.prevented', {}, locale),
    'not-dispatched': t('cli.run.cancel.notDispatched', {}, locale),
  };
  const deliveryLabels = { queued: t('cli.run.cancel.deliveryQueued', {}, locale), claimed: t('cli.run.cancel.deliveryClaimed', {}, locale), exhausted: t('cli.run.cancel.deliveryExhausted', {}, locale), terminal: labels.terminal, prevented: labels.prevented };
  const unconfirmed = unconfirmedCancellations(data), released = releasedAttempts(data);
  return [t('cli.run.cancel.heading', { run: data.delivery.runId, command: commandId }, locale),
    ...(unconfirmed ? [t('cli.run.cancel.unconfirmed', { count: unconfirmed, total: data.delivery.outcomes.length }, locale)] : []),
    // 246a: one truthful line per outcome: a released attempt says its slot was freed, an unresolved one that its slot stays held.
    ...data.delivery.outcomes.flatMap(item => [t('cli.run.cancel.outcome', { task: item.taskId, attempt: item.attemptId,
      status: released.has(item.attemptId) ? t('cli.run.cancel.released', {}, locale) : labels[item.status] }, locale),
      ...(!released.has(item.attemptId) && item.delivery && ['queued', 'claimed', 'exhausted'].includes(item.delivery.state)
        ? [t('cli.run.cancel.delivery', { count: item.delivery.attempts, state: deliveryLabels[item.delivery.state] }, locale)] : [])]),
    ...(data.delivery.outcomes.length ? [] : [t('cli.run.cancel.empty', {}, locale)]),
    t('cli.run.cancel.notice', { scope: scopeId, run: runId }, locale),
  ].join('\n');
}
