import { readFailureReasonText } from '#platform/core/errors/index.js';
import { t, type Locale } from '#platform/core/i18n/index.js';

/** The host's recorded worker end in words. An unproven stop is said first, so a bounded summary keeps it; `limit` is the surface's formatted time limit. */
export function workerEndText(cause: Readonly<{ code: string; termination: 'confirmed' | 'unverified' }>, locale: Locale, limit?: string): string {
  const text = limit !== undefined ? t('cli.worker.timeLimit', { limit }, locale) : cause.code === 'NATIVE_AGENT_LOGIN_REQUIRED' ? t('cli.worker.signIn.lapsed', {}, locale)
    : cause.code === 'NATIVE_WORKER_OUTPUT_LIMIT' ? t('cli.worker.outputLimit', {}, locale) : readFailureReasonText(cause.code, locale) ?? cause.code;
  return cause.termination === 'confirmed' ? text : `${t('cli.worker.stopUnverified', {}, locale)} ${text}`;
}
