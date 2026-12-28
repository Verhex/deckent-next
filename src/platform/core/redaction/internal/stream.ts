import REDACTION_TABLE from './patterns.json' with { type: 'json' };
import { EMPTY_KNOWN_SECRETS, REDACTION_PATTERNS, redactForRecord, type KnownSecretSnapshot } from './redact.js';

/** Security invariant, UTF-16 units: unresolved text cannot grow without bound. Overflow withholds the rest of this field. */
export const RECORD_STREAM_LOOKBACK = 4_096;
export type RecordStreamState = Readonly<{ held: string; withheld: boolean }>;
export const EMPTY_RECORD_STREAM: RecordStreamState = Object.freeze({ held: '', withheld: false });
const MASK = REDACTION_TABLE.knownLabel.anonymous;
const identity = (text: string) => text;
const optional = (source: unknown, flags: string) => typeof source === 'string' ? new RegExp(source, flags) : null;
/** The table's stream rows compiled once (KG8 P11); matchAll and a global replace work from lastIndex 0 on their own. */
const ROWS = REDACTION_PATTERNS.map(row => Object.freeze({ record: new RegExp(row.recordSource ?? row.source, row.flags), replacement: row.replacement,
  stream: optional('streamSource' in row ? row.streamSource : null, row.flags), preview: optional('streamPreviewSource' in row ? row.streamPreviewSource : null, row.flags) }));
/** Only a whitespace-terminated atom can be committed: credential patterns may extend a token on the next delta.
 * Bearer and assignment headers may cross whitespace/newlines. These potential starts are part of the canonical table. */
function pendingStart(text: string, known: KnownSecretSnapshot): number {
  let cut = Math.min(known.pendingStart(text), text.search(/\S*$/u));
  for (const { stream } of ROWS) if (stream) for (const match of text.matchAll(stream)) cut = Math.min(cut, match.index);
  // Keep pattern context (e.g. Bearer + whitespace) with a still-open value; detaching it would bypass the next match.
  const spans = [...known.recordSpans(text)];
  for (const { record } of ROWS) for (const match of text.matchAll(record)) {
    spans.push({ start: match.index, end: match.index + match[0].length, label: '' });
  }
  for (const span of spans.sort((a, b) => b.start - a.start)) if (span.start < cut && span.end > cut) cut = span.start;
  return cut;
}
/** Pure feed; callers retain state per field/call. Only committed text may enter irreversible sinks or display cuts.
 * `prepare` is the display's existing control projection. A changed raw buffer commits only at a surface-supplied stable boundary, so split escapes cannot reconstruct
 * a secret across commits. Raw storage/history and DECISION projection do not use this record-only adapter. */
export function feedRecordStream(state: RecordStreamState, chunk: string, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS,
  prepare: (text: string) => string = identity, stableEnd?: (text: string) => number): Readonly<{ state: RecordStreamState; text: string }> {
  if (state.withheld) return { state, text: '' };
  let held = state.held, out = '';
  for (let offset = 0; offset < chunk.length; offset += RECORD_STREAM_LOOKBACK) {
    const buffer = held + chunk.slice(offset, offset + RECORD_STREAM_LOOKBACK), prepared = prepare(buffer);
    const projectedCut = pendingStart(prepared, known);
    let cut = prepared === buffer ? projectedCut : 0, committed = prepared.slice(0, cut);
    if (prepared !== buffer && stableEnd) {
      const end = stableEnd(buffer), prefix = prepare(buffer.slice(0, end));
      // The surface supplies a stable raw boundary (e.g. a surviving newline outside any open escape).
      // It cannot cross a known prefix or detach the context of an open pattern in the projected text.
      if (end <= pendingStart(buffer, known) && prefix.length <= projectedCut && prefix + prepare(buffer.slice(end)) === prepared) {
        cut = end; committed = prepare(redactForRecord(buffer.slice(0, end), known));
      }
    }
    out += redactForRecord(committed, known);
    held = buffer.slice(cut);
    if (held.length > RECORD_STREAM_LOOKBACK) return { state: Object.freeze({ held: '', withheld: true }), text: out + MASK };
  }
  return { state: Object.freeze({ held, withheld: false }), text: out };
}
/** A live preview never exposes a suffix that could still become a known secret. It is never committed to history. */
export function previewRecordStream(state: RecordStreamState, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS,
  prepare: (text: string) => string = identity): string {
  if (state.withheld) return '';
  // Protect original known bytes before control/CRLF normalization, then protect values reconstructed by that projection.
  const protect = (text: string) => {
    let cut = known.pendingStart(text);
    const spans = known.recordSpans(text);
    if (spans.some(span => span.start <= cut && span.end >= text.replace(/(?:\r?\n)+$/g, '').length)) cut = text.length;
    for (const span of [...spans].sort((a, b) => b.start - a.start)) if (span.start < cut && span.end > cut) cut = span.start;
    return redactForRecord(text.slice(0, cut), known) + (cut < text.length ? MASK : '');
  };
  let out = protect(prepare(protect(state.held)));
  for (const { preview, replacement } of ROWS) if (preview) out = out.replace(preview, replacement);
  return out;
}
/** A field end (including cancellation) masks incomplete known prefixes rather than exposing a credential fragment. */
export function finishRecordStream(state: RecordStreamState, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS,
  prepare: (text: string) => string = identity): string {
  return previewRecordStream(state, known, prepare);
}
/** One word that ends a sentence. No credential of the table continues after such an end, except the kinds excluded here: an assignment's
 * value, a URL's user part and a JWT; a value after a header (`Bearer x.`) is held together with its header, so it is not one word. */
const SENTENCE_END = /^(?!.*(?:=|:\/\/|eyJ))\S*[.!?:;,…]["'’”»)\]*_`]*$/u;
/** The held end of a sentence that a tool step is about to follow; null while it may still be the start of a credential (a known value's
 * prefix, a header, a word without sentence punctuation), which keeps its context across the tool (Astra 3030). The caller drops the state
 * when it writes the text, and feeds the field's next text through `resumeRecordStream`, so nothing continues the released word. */
export function breakRecordStream(state: RecordStreamState, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS,
  prepare: (text: string) => string = identity, stableEnd?: (text: string) => number): string | null {
  if (state.withheld) return null;
  if (!state.held) return '';
  if (!SENTENCE_END.test(state.held)) return null;
  const next = feedRecordStream(state, '\n\n', known, prepare, stableEnd), text = next.text + next.state.held;
  return next.state.withheld || next.state.held.trim() || !text.endsWith('\n\n') ? null : text.slice(0, -2);
}
/** The field's next text after `breakRecordStream` released `word`: it starts a new paragraph. Only `//` right after a colon could make the
 * word a URL's scheme (`https:` then `//user:value@`): the word is then repeated, so the user part is masked as in one piece. Null: a lone
 * `/` may still become that; the caller holds it until more text comes, or passes `end` when the field ends. */
export function resumeRecordStream(word: string, next: string, end = false): string | null {
  if (word.endsWith(':') && next === '/' && !end) return null;
  if (word.endsWith(':') && next.startsWith('//')) return `\n\n${word}${next}`;
  return /^[^\S\n]*\n/u.test(next) ? next : `\n\n${next.trimStart()}`;
}
/** One shown text field of a turn that tool steps interrupt. `text()` is the retained raw text; what is emitted is its record projection. */
export function recordTextField(known: KnownSecretSnapshot, emit: (text: string) => void) {
  let state = EMPTY_RECORD_STREAM, text = '', released = '', early = '';
  const push = (part: string, end = false) => {
    if (!part) return;
    const next = released ? resumeRecordStream(released, early + part, end) : part;
    if (next === null) { early += part; return; }
    const fed = feedRecordStream(state, next, known);
    released = early = ''; text += next; state = fed.state; emit(fed.text);
  };
  return Object.freeze({
    text: () => text,
    push: (part: string) => push(part),
    /** A tool is about to start: the sentence before it is written whole. */
    settle() { const tail = breakRecordStream(state, known); if (tail) { state = EMPTY_RECORD_STREAM; released = tail; emit(tail); } },
    finish() { const last = early; early = ''; push(last, true); emit(finishRecordStream(state, known)); },
  });
}
