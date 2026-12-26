import { t, type Locale } from '#platform/index.js';

/** Owner 373: why this delivery asks although its job has a permit, in the person's words. A reason this version does not know still says that the permit did not deliver it. */
export function permitHeldText(reason: string, locale: Locale): string {
  const why = reason === 'sensitive' ? t('terminal.permit.held.sensitive', {}, locale) : reason === 'size' ? t('terminal.permit.held.size', {}, locale)
    : reason === 'task' ? t('terminal.permit.held.task', {}, locale) : reason === 'rule' ? t('terminal.permit.held.rule', {}, locale)
    : reason === 'withdrawn' ? t('terminal.permit.held.withdrawn', {}, locale) : reason === 'expired' ? t('terminal.permit.held.expired', {}, locale)
    : reason === 'ended' ? t('terminal.permit.held.ended', {}, locale) : reason === 'predecessor' ? t('terminal.permit.held.predecessor', {}, locale)
    : reason === 'job-stopped' ? t('terminal.permit.held.stopped', {}, locale) : ['off', 'target', 'policy', 'rule-changed'].includes(reason) ? t('terminal.permit.held.setting', {}, locale)
    : t('terminal.permit.held.unreadable', {}, locale);
  return t('terminal.permit.held', { why }, locale);
}
