import type { CarriedRefusals, PartAhead, QueueConsent } from '#engine/index.js';
import { t, type Locale } from '#platform/index.js';

/** Owner 373: why this delivery asks although its job has a permit, in the person's words. A reason this version does not know still says that the permit did not deliver it. */
export function permitHeldText(reason: string, locale: Locale): string {
  if (reason === 'merge-verification') return t('terminal.permit.held.mergeVerification', {}, locale);
  const why = reason === 'sensitive' ? t('terminal.permit.held.sensitive', {}, locale) : reason === 'size' ? t('terminal.permit.held.size', {}, locale)
    : reason === 'scope' ? t('terminal.permit.held.scope', {}, locale) : reason === 'ask-each' ? t('terminal.permit.held.askEach', {}, locale)
    : reason === 'limit' ? t('terminal.permit.held.limit', {}, locale) : reason === 'task' ? t('terminal.permit.held.task', {}, locale) : reason === 'rule' ? t('terminal.permit.held.rule', {}, locale)
    : reason === 'withdrawn' ? t('terminal.permit.held.withdrawn', {}, locale) : reason === 'expired' ? t('terminal.permit.held.expired', {}, locale) : reason === 'restored' ? t('terminal.permit.held.restored', {}, locale)
    : reason === 'ended' ? t('terminal.permit.held.ended', {}, locale) : reason === 'returns' ? t('terminal.permit.held.returns', {}, locale) : reason === 'predecessor' ? t('terminal.permit.held.predecessor', {}, locale)
    : reason === 'job-stopped' ? t('terminal.permit.held.stopped', {}, locale) : ['off', 'target', 'policy', 'rule-changed'].includes(reason) ? t('terminal.permit.held.setting', {}, locale)
    : t('terminal.permit.held.unreadable', {}, locale);
  return t('terminal.permit.held', { why }, locale);
}
/** The other part whose answer this one stands behind. `asked`: this part has its own card too; otherwise the permit delivers it after that answer. */
export function permitBehindText({ scopeId, runId, taskId }: PartAhead, asked: boolean, locale: Locale): string {
  const params = { task: taskId, run: runId, scope: scopeId };
  return asked ? t('terminal.permit.behind.asked', params, locale) : t('cli.permit.behind', params, locale);
}
/** A card that was left without an answer: the part waits (and others behind it), or its state could not be read, and then nothing is claimed. */
export function permitLeftText({ scopeId, runId, taskId }: Pick<PartAhead, 'scopeId' | 'runId' | 'taskId'>, state: 'waits' | 'holds' | 'unread', locale: Locale): string {
  const params = { task: taskId, run: runId, scope: scopeId }; return state === 'holds' ? t('terminal.permit.unanswered', params, locale) : state === 'waits' ? t('terminal.permit.left', params, locale) : t('terminal.permit.leftUnread', params, locale);
}
/** Before the yes: this part's patch carries the change of parts the person said no to or set aside, or its own change comes back after a part delivered earlier had put it back. An unreadable record is said too. */
export function permitCarriesText(carries: CarriedRefusals | undefined, locale: Locale): string[] {
  if (!carries) return [];
  if (carries === 'unknown') return [t('terminal.permit.carries.unknown', {}, locale)];
  const named = (how: 'declined' | 'set-aside' | 'undone') => carries.filter(part => part.how === how).map(part => part.taskId).join(', '), declined = named('declined'), aside = named('set-aside'), undone = named('undone');
  return [...(declined ? [t('terminal.permit.carries.declined', { parts: declined }, locale)] : []), ...(aside ? [t('terminal.permit.carries.aside', { parts: aside }, locale)] : []), ...(undone ? [t('terminal.permit.carries.undone', { parts: undone }, locale)] : [])];
}
/** The same for the queue's exact batch card, above everything else on it. */
export const consentCarriesText = (view: Pick<QueueConsent, 'items'>, locale: Locale): string[] => view.items.flatMap(item => permitCarriesText(item.carries, locale));
