import type { WorkerEndCause, WorkerEvent } from '#domain/index.js';
import { readFailureReasonText, t, workerDiagnosticText, redactSensitive, terminalSafeText } from '#platform/index.js';

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). MONITOR v1.1 bound for one surfaced line (first failure). */
export const MONITOR_FAILURE_MAX_CHARS = 200;
// Recognised failure lines, any of which counts; the first one in output order wins (stdout before stderr).
const FAILURE_LINES: readonly RegExp[] = Object.freeze([
  /^✗ \[[\w-]+\]/, // lint-arch / deckent gates
  /\berror TS\d+\b/, // tsc
  /^\d+:\d+\s+error\s/, // eslint stylish row (its file is the preceding path line)
  /^FAIL\s+\S/, // vitest failing file/test
  /^AssertionError\b/, // assertion message
  /^\w*Error \[[A-Z][A-Z0-9_]*\]:/, // node coded error
]);
/** Untrusted output → one display line: every escape sequence (CSI, OSC to BEL/ST, other ESC forms) and every C0/C1 control and DEL removed. */
const clean = (line: string) => redactSensitive(terminalSafeText(line)).replace(/\s+/g, ' ').trim();
const bound = (line: string) => line.length > MONITOR_FAILURE_MAX_CHARS ? line.slice(0, MONITOR_FAILURE_MAX_CHARS - 1) + '…' : line;

function firstMatch(text: string): string | null {
  const lines = text.split('\n').map(clean);
  for (const [index, line] of lines.entries()) {
    const pattern = FAILURE_LINES.findIndex(value => value.test(line));
    if (pattern < 0) continue;
    if (pattern !== 2) return line;
    const file = lines.slice(0, index).reverse().find(value => value !== '');
    return file && /^[\w./@-]+\.\w+$/.test(file) ? `${file} ${line}` : line;
  }
  return null;
}
/**
 * The first failing line of a failed attempt's recorded output: a recognised failure line (stdout first, then stderr), else the last
 * non-empty stderr line, else the last non-empty stdout line; ANSI stripped, whitespace collapsed, at most 200 chars. Pure; the
 * output itself is untrusted process text and this is display evidence only, never an outcome.
 */
export function extractFirstFailure(stdout: string, stderr: string): string | null {
  const found = firstMatch(stdout) ?? firstMatch(stderr);
  if (found) return bound(found);
  for (const text of [stderr, stdout]) {
    const last = text.split('\n').map(clean).reverse().find(value => value !== '');
    if (last) return bound(last);
  }
  return null;
}
/** Prefix of the verification reporter's structured failure line (`verify-failed-test: {"file","test","state"|"reason"}`), one per failed test, collection error or unhandled error. */
const FAILED_TEST_PREFIX = 'verify-failed-test: ';
export interface MonitorFailedTests { readonly count: number; readonly names: readonly string[]; readonly truncated: boolean }
/**
 * M3: the failed tests of a failed verification attempt. Pure and display-only: it reads structured failure lines and TAP failures without
 * SKIP/TODO directives from recorded stdout (untrusted process text, same escape stripping and redaction as the first failure), counts every
 * one in output order and keeps the first `limit` names (`file > test` or `tap > name`, bounded), without de-duplication. Null when none;
 * `complete` false (a partial recorded output) marks the list truncated.
 */
export function extractFailedTests(stdout: string, limit: number, complete = true): MonitorFailedTests | null {
  let count = 0; const names: string[] = [];
  for (const line of stdout.split('\n')) {
    if (!line.startsWith(FAILED_TEST_PREFIX)) {
      const tap = /^\s*not ok \d+ - (.+)$/.exec(terminalSafeText(line));
      if (!tap || /(?:^|\s)#\s*(?:SKIP|TODO)\b/i.test(tap[1]!)) continue;
      count++; if (names.length >= limit) continue;
      names.push(bound(`tap > ${clean(tap[1]!)}`));
      continue;
    }
    let value: unknown; try { value = JSON.parse(line.slice(FAILED_TEST_PREFIX.length)); } catch { continue; }
    if (!value || typeof value !== 'object') continue;
    const entry = value as { file?: unknown; test?: unknown; reason?: unknown; state?: unknown };
    count++; if (names.length >= limit) continue;
    const part = (field: unknown) => typeof field === 'string' && field !== '' ? clean(field) : null;
    const file = part(entry.file), test = part(entry.test), reason = part(entry.reason) ?? part(entry.state);
    names.push(bound(test ? (file ? `${file} > ${test}` : test) : `${file ?? '—'}${reason ? ` (${reason})` : ''}`));
  }
  return count === 0 ? null : Object.freeze({ count, names: Object.freeze(names), truncated: count > names.length || !complete });
}
/** The host's recorded worker end in words. An unproven stop is said first, so a bounded summary keeps it; `limit` is the surface's formatted time limit. */
export function workerEndText(cause: WorkerEndCause, locale: Parameters<typeof workerDiagnosticText>[1], limit?: string): string {
  const text = limit !== undefined ? t('cli.worker.timeLimit', { limit }, locale) : cause.code === 'NATIVE_AGENT_LOGIN_REQUIRED' ? t('cli.worker.signIn.lapsed', {}, locale)
    : cause.code === 'NATIVE_WORKER_OUTPUT_LIMIT' ? t('cli.worker.outputLimit', {}, locale) : readFailureReasonText(cause.code, locale) ?? cause.code;
  return cause.termination === 'confirmed' ? text : `${t('cli.worker.stopUnverified', {}, locale)} ${text}`;
}
const SUMMARY_CHARS = 120;
/** A worker-reported event (untrusted) as a short kind + summary for the monitor; no content beyond the redacted fields. */
export function summarizeMonitorEvent(event: WorkerEvent, locale: Parameters<typeof workerDiagnosticText>[1] = 'en'): { readonly kind: string; readonly summary: string } {
  const text = (() => {
    switch (event.kind) {
      case 'cli.error':
      case 'bridge.call':
      case 'bridge.gateway': return workerDiagnosticText(event, locale);
      case 'worker.end': return workerEndText(event, locale);
      case 'tool.call': return [event.toolClass, event.name, event.target].filter(Boolean).join(' ');
      case 'tool.result': return event.status;
      case 'session.started': return [event.provider, event.model].filter(Boolean).join(' ');
      case 'session.ended': return `${event.outcome} ${event.turns} turns`;
      case 'message': return event.excerpt;
      case 'usage': return `in ${event.tokens.input} out ${event.tokens.output}`;
      case 'quota': return `${event.window} ${Math.round(event.utilization * 100)}% ${event.status}`;
      case 'limit': return `${event.limit} ${event.detail}`;
      case 'unmapped': return `${event.nativeType} ×${event.count}`;
      case 'model.verification': return [event.status, event.admitted].filter(Boolean).join(' ');
      case 'dropped': return `${event.reason} ${event.count}`;
      default: return '';
    }
  })();
  return Object.freeze({ kind: event.kind, summary: clean(text).slice(0, SUMMARY_CHARS) });
}
