import { messageText, t, type Locale } from '#platform/index.js';
import type { DeliveryWindowLabels } from '#surfaces/core/terminal-delivery/index.js';
import { queueOutcomeWord, queueNextWord, queueReasonText, queueTicketDelivered, renderQueueConsent, renderQueueStatus, renderWindowExecution } from '#surfaces/core/effect-confirmation/index.js';
import { consentSummaryLines, renderDeliverySummary, ticketSummaryBlock } from '#surfaces/core/delivery-summary/index.js';
export function queueWindowLabels(locale: Locale): NonNullable<DeliveryWindowLabels['queue']> {
  return { reprepare: t('queue.window.reprepare', {}, locale), reprepareAsk: t('queue.window.reprepareAsk', {}, locale), hints: t('queue.window.refresh', {}, locale), refreshOnly: t('queue.window.refreshOnly', {}, locale), reask: t('queue.window.reask', {}, locale),
    waiting: t('queue.window.waiting', {}, locale), running: t('queue.window.running', {}, locale), missing: t('queue.window.missing', {}, locale),
    card: view => renderQueueConsent(view, locale),
    notice: (view, title) => {
      if (queueTicketDelivered(view)) return t('queue.window.deliveredPart', { title }, locale);
      if (view.state === 'awaiting-confirmation') return t('queue.window.approval', { title }, locale);
      if (view.nextAction === 'wait-service' && (view.reattempt || view.outcome || view.reason)) return t('queue.window.retrying', { title }, locale);
      if (view.nextAction === 'watch-reconciliation') return t('queue.window.reconciling', { title }, locale);
      const state = queueOutcomeWord(view, locale) || messageText(`queue.state.${view.state}`, locale);
      return [title, state, queueReasonText(view, locale), view.nextAction === 'wait-service' ? '' : queueNextWord(view, locale)].filter(Boolean).join(' · ');
    },
    status: view => renderQueueStatus(view, locale), delivered: queueTicketDelivered, result: (execution, job) => renderWindowExecution(execution, job, locale) };
}
/** TESLIM-KARTI-OZET words of the delivery window: `brief` leaves out the title, operation and files the window shows in its own rows;
 * `ownActions` also the yes/no line, when the window says it in its own sentence (a working-tree delivery, F2-4) or no yes acts there (a ticket not
 * awaiting confirmation). */
export function cardSummaryLabels(locale: Locale): NonNullable<DeliveryWindowLabels['cardSummary']> {
  return { lines: (summary, brief, ownActions) => brief && summary ? renderDeliverySummary(summary, locale, { omit: ['title', 'operation', 'change', ...ownActions ? ['actions' as const] : []] }) : ticketSummaryBlock(summary, undefined, locale, ownActions === true),
    consent: summaries => consentSummaryLines(summaries, locale) };
}
