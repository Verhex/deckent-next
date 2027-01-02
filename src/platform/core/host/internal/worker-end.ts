import { readFailureReasonText } from '#platform/core/errors/index.js';
import { t, type Locale } from '#platform/core/i18n/index.js';

/** Only a stream guard's two codes name the check that stopped the worker: a fixed key of the guard, never CLI output. */
const STREAM_CHECK = /^(NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED|HEADLESS_WORKER_RESULT__REASON_GUARD)__CHECK_([A-Z_]{1,40})$/u;
/** The recorded end code with its check, in the encoded diagnostics' spelling; `code` alone for any other code. */
export function workerEndCode(code: string, check: string | undefined): string {
  const named = `${code}__CHECK_${check?.replaceAll('-', '_').toUpperCase()}`;
  return check && STREAM_CHECK.test(named) ? named : code;
}
/** The host's recorded worker end in words. An unproven stop is said first, so a bounded summary keeps it; `limit` is the surface's formatted time limit. */
export function workerEndText(cause: Readonly<{ code: string; termination: 'confirmed' | 'unverified' }>, locale: Locale, limit?: string, exit?: Parameters<typeof readFailureReasonText>[2]): string {
  const stream = STREAM_CHECK.exec(cause.code);
  if (stream) return `${workerEndText({ ...cause, code: stream[1]! }, locale, limit, exit)} (${stream[2]!.replaceAll('_', '-').toLowerCase()})`;
  const text = limit !== undefined ? t('cli.worker.timeLimit', { limit }, locale) : cause.code === 'NATIVE_AGENT_LOGIN_REQUIRED' ? t('cli.worker.signIn.lapsed', {}, locale)
    : cause.code === 'NATIVE_WORKER_OUTPUT_LIMIT' ? t('cli.worker.outputLimit', {}, locale) : readFailureReasonText(cause.code, locale, exit) ?? cause.code;
  return cause.termination === 'confirmed' ? text : `${t('cli.worker.stopUnverified', {}, locale)} ${text}`;
}
