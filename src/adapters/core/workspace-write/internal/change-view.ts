import type { WorkspaceEditPlan } from './target.js';
import { REDACTION_GATE_PATTERNS, redactForRecord, terminalSafeText, type KnownSecretSnapshot } from '#platform/index.js';

const HIDDEN = '[REDACTED]';
/** The credential families the record redactor leaves to the delivery gate count here too; a private key runs from its first line to its last (or the end). */
const FAMILIES = REDACTION_GATE_PATTERNS.map(row => new RegExp(row.id === 'private-key-block' ? `${row.source}[\\s\\S]*?(?:-----END [^\\n]*-----|$)` : row.source, `${row.flags}g`));
/** One line without anything a screen acts on. Per line: an unfinished escape sequence never hides the lines after it. */
const plain = (line: string) => terminalSafeText(line.replace(/\r/gu, ''));

/**
 * A planned change as a surface may show it: no secret and no control character (REV-376). A secret may span lines and a diff marks every line, so each
 * line is checked against its whole redacted file version: a line that does not survive there is hidden, never shown in part. Runs before any cut.
 */
export function shownChange(planned: Extract<WorkspaceEditPlan, { ok: true }>, known: KnownSecretSnapshot): string {
  const redact = (text: string) => redactForRecord(FAMILIES.reduce((rest, family) => rest.replace(family, HIDDEN), text), known);
  const surviving = (text: string) => new Set(redact(text.split('\n').map(plain).join('\n')).split('\n'));
  const before = surviving(planned.before ?? ''), after = surviving(planned.after);
  let body = false;
  return planned.preview.split('\n').map(line => {
    if (!body || line.startsWith('@@')) { body ||= line.startsWith('@@'); return redact(plain(line)); }
    const mark = line.slice(0, 1), text = plain(line.slice(1)), own = redact(text);
    return `${mark}${own === '' || (mark === '-' ? before : after).has(own) ? own : HIDDEN}`;
  }).join('\n');
}
