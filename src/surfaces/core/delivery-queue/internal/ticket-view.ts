import { ErrorRegistry, messageText, redactForRecord, t, type Locale } from '#platform/index.js';
import type { DeliverySummary, TargetQueueView } from '#engine/index.js';
import { ticketSummaryBlock, type AutonomyShadowView } from '#surfaces/core/delivery-summary/index.js';
import { queueNextWord, queueOutcomeWord } from '#surfaces/core/effect-confirmation/index.js';
/** Catalog lookup for the typed view's enum and adapter-owned keys (the same words as the list table and the terminal queue window). */
const word = (key: string, locale: Locale) => messageText(key, locale) ?? key;
const cell = (value: string) => redactForRecord(value).replace(/[\p{Cc}\p{Cf}]/gu, ' ');
/** TESLIM-KARTI-OZET: a ticket's summary (undefined = not read) and, on inspect only, the rule-off shadow line. */
type TicketExtras = Readonly<{ summary?: DeliverySummary | null; shadow?: AutonomyShadowView | null }>;
const verificationWord = (phase: NonNullable<TargetQueueView['verification']>['phase'], locale: Locale) => ({ accepted: () => t('queue.cli.ticket.verification.accepted', {}, locale),
  failed: () => t('queue.cli.ticket.verification.failed', {}, locale), pending: () => t('queue.cli.ticket.verification.pending', {}, locale),
  cancelled: () => t('queue.cli.ticket.verification.cancelled', {}, locale), unknown: () => t('queue.cli.ticket.verification.unknown', {}, locale) })[phase]();
/**
 * The human view of one queue ticket (inspect, enqueue and rollback results): who and what, where it stands, why it stopped and what
 * comes next. Ids are printed whole (a person copies them into the next command); `--json` never reaches this renderer.
 */
export function renderQueueTicket(view: TargetQueueView, scopeId: string, locale: Locale, extras: TicketExtras = {}): string {
  const state = view.outcome ? queueOutcomeWord(view, locale) : word(`queue.state.${view.state}`, locale), next = queueNextWord(view, locale);
  const step = ErrorRegistry.exitStep(view, locale);
  const lines = [t('queue.cli.ticket.title', { ticket: cell(view.commandId), task: cell(view.identity.taskId), operation: (view.operation === 'delivery' ? t('queue.cli.ticket.operation.delivery', {}, locale) : t('queue.cli.ticket.operation.rollback', {}, locale)) }, locale),
    ...ticketSummaryBlock(extras.summary, extras.shadow, locale, view.state === 'settled'),
    t('queue.cli.ticket.target', { label: word(view.display.labelKey, locale), target: cell(view.target.id) }, locale),
    t('queue.cli.ticket.state', { state }, locale),
    ...(view.position !== null ? [t('queue.cli.ticket.position', { position: view.position }, locale)] : []),
    ...(view.verification ? [t('queue.cli.ticket.verification', { phase: verificationWord(view.verification.phase, locale) }, locale)] : []),
    ...(view.reason ? [t('queue.cli.list.reason', { reason: ErrorRegistry.createError(view.reason, { locale, params: ErrorRegistry.exitParams(view) }).message }, locale).trimStart()] : []),
    t('queue.cli.ticket.next', { next }, locale), ...(step ? [step] : [])];
  if (view.nextAction === 'confirm-batch') lines.push(t('queue.cli.ticket.confirmHint', { scope: cell(scopeId), ticket: cell(view.commandId) }, locale));
  return lines.join('\n');
}
