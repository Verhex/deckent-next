import { t, type Locale } from '#platform/index.js';
import type { DeliveryWindowLabels } from '#surfaces/core/terminal-delivery/index.js';
import { renderQueueConsent, renderQueueExecution, renderQueueStatus } from '#surfaces/core/effect-confirmation/index.js';
import { consentSummaryLines, renderDeliverySummary, ticketSummaryBlock } from '#surfaces/core/delivery-summary/index.js';
export function queueWindowLabels(locale: Locale): NonNullable<DeliveryWindowLabels['queue']> {
  return { reprepare: t('queue.window.reprepare', {}, locale), reprepareAsk: t('queue.window.reprepareAsk', {}, locale), hints: t('queue.window.refresh', {}, locale), refreshOnly: t('queue.window.refreshOnly', {}, locale), reask: t('queue.window.reask', {}, locale),
    waiting: t('queue.window.waiting', {}, locale), running: t('queue.window.running', {}, locale), missing: t('queue.window.missing', {}, locale),
    card: view => renderQueueConsent(view, locale),
    // DW: the window says only what a ticket's result proves: `published: false` is "publication not confirmed", and its count is of the returned
    // outcomes (an early stop returns none for the rest), never the confirmed batch, and (round 8) a settled ticket keeps the reason it returned with (the
    // CLI keeps its own wording).
    status: view => renderQueueStatus(view, locale), result: execution => renderQueueExecution(execution, locale, t('queue.window.unconfirmed', {}, locale),
      t('queue.window.returned', { settled: execution.settledPrefix, total: execution.items.length }, locale), params => t('queue.window.settledReason', params, locale)) };
}
/** TESLIM-KARTI-OZET words of the delivery window: `brief` leaves out the title, operation and files the window shows in its own rows;
 * `ownActions` also the yes/no line, when the window says it in its own sentence (a working-tree delivery, F2-4) or no yes acts there (a ticket not
 * awaiting confirmation). */
export function cardSummaryLabels(locale: Locale): NonNullable<DeliveryWindowLabels['cardSummary']> {
  return { lines: (summary, brief, ownActions) => brief && summary ? renderDeliverySummary(summary, locale, { omit: ['title', 'operation', 'change', ...ownActions ? ['actions' as const] : []] }) : ticketSummaryBlock(summary, undefined, locale, ownActions === true),
    consent: summaries => consentSummaryLines(summaries, locale) };
}
