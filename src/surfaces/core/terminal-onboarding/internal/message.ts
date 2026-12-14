import { headlessGovernedUseText, messageText, type Locale } from '#platform/index.js';
export function onboardingMessage(key: string, params: Readonly<Record<string, string | number>>, locale: Locale): string {
  if (key === 'headless.governedUse.blocked' || key === 'setup.work.governedUseBlocked') { const { text, next } = headlessGovernedUseText(locale, String(params['connection'])); return `${text} ${next}`; }
  // The readiness reason in words (as setup and doctor render it), never the bare `{reason}` template.
  if (key === 'setup.work.workerMissing') return messageText(key, locale, { ...params,
    reason: messageText(`setup.work.workerReason.${String(params['code'])}`, locale, { cli: params['cli'] ?? '' }) ?? messageText('setup.work.workerReason.unknown', locale, {}) ?? '' }) ?? key;
  return messageText(key, locale, params) ?? key;
}
