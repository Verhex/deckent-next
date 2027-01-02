import REDACTION_TABLE from './patterns.json' with { type: 'json' };
import { openMatch } from './open-match.js';
import { invisibleSeparator, EMPTY_KNOWN_SECRETS, RECORD, recordMatches, redactPlain, privateKeyEnd, type KnownSecretSnapshot } from './redact.js';

/** Security invariant, UTF-16 units: unresolved text cannot grow without bound. Overflow masks only the current value. */
export const RECORD_STREAM_LOOKBACK = 4_096;
type ArrayContext = Readonly<{ depth: number; objects: number }>;
// A number counts remaining known units. Other values identify the delimiter to resume at.
type Skip = number | 'block' | 'atom' | 'assignment' | 'pem' | '"' | "'";
export type RecordStreamState = Readonly<{ held: string; withheld: boolean; skip?: Skip | undefined; escaped?: boolean | undefined; array?: ArrayContext | undefined }>;
export const EMPTY_RECORD_STREAM: RecordStreamState = Object.freeze({ held: '', withheld: false });
const MASK = REDACTION_TABLE.knownLabel.anonymous;
const identity = (text: string) => text;
const optional = (source: unknown, flags: string) => typeof source === 'string' ? new RegExp(source, flags) : null;
const PEM = new RegExp('^' + REDACTION_TABLE.recordPatterns.find(row => row.id === 'private-key-block')!.source);
const ARRAY = new RegExp('"' + REDACTION_TABLE.assignment.key + '"\\s*:\\s*\\[', 'gi');
const BREAK = /(?:\r?\n|\r)$/u;
const ELEMENT = /\s+|[:,{}[\]]|"(?:[^"\\\r\n]|\\.)*(")?|[-+.\w]+/gy;
// Carry only array nesting between scalar values of a credential field. Never parse a document here.
function arrayFields(text: string, array?: ArrayContext, pendingOnly = false) {
  let { depth = 0, objects = 0 } = array ?? {};
  let offset = 0, pending = text.length;
  const spans: { start: number; end: number; label: string }[] = [];
  while (offset < text.length) {
    if (!depth) {
      ARRAY.lastIndex = offset;
      if (!ARRAY.exec(text)) break;
      offset = ARRAY.lastIndex;
      depth++;
      continue;
    }
    ELEMENT.lastIndex = offset;
    const match = ELEMENT.exec(text);
    if (!match) { depth = 0; continue; }
    const token = match[0];
    if (token === '{') objects++;
    else if (token === '}') objects = Math.max(0, objects - 1);
    else if (token === '[') depth++;
    else if (token === ']') depth--;
    else if (/^["\d-]/u.test(token)) {
      const quoted = token.startsWith('"');
      if (quoted && !match[1]) pending = offset;
      const start = offset + Number(quoted && !pendingOnly), end = ELEMENT.lastIndex - Number(!!match[1] && !pendingOnly);
      if ((!objects || pendingOnly) && end > start) spans.push({ start, end, label: '' });
    }
    offset = ELEMENT.lastIndex;
  }
  return { spans, array: depth ? Object.freeze({ depth, objects }) : undefined, pending };
}
/** The table's stream rows compiled once (KG8 P11); matchAll and a global replace work from lastIndex 0 on their own. */
const WRAP_PENDING = new RegExp(REDACTION_TABLE.wrappedValue.pending);
const ROWS = RECORD.map(({ row }) => Object.freeze({ replacement: row.replacement, liveOnly: 'liveOnly' in row && row.liveOnly,
  stream: optional('streamSource' in row ? row.streamSource : null, row.flags), preview: optional('streamPreviewSource' in row ? row.streamPreviewSource : null, row.flags) }));
/** Commit at whitespace or a delimited string boundary: credential patterns may extend a token on the next delta.
 * Bearer and assignment headers may cross whitespace/newlines. These potential starts are part of the canonical table. */
function pendingStart(text: string, known: KnownSecretSnapshot, array?: ArrayContext): number {
  let cut = text.length;
  while (cut && !/\s/u.test(text[cut - 1]!)) {
    if (text[cut - 1] === ',' && /(?:["}\]\d]|true|false|null),$/u.test(text.slice(Math.max(0, cut - 'false,'.length), cut))) break;
    cut--;
  }
  const fields = arrayFields(text, array, true);
  cut = Math.min(cut, known.pendingStart(text), fields.pending);
  for (const { stream } of ROWS) if (stream) for (const match of text.matchAll(stream)) cut = Math.min(cut, match.index);
  // Keep pattern context (e.g. Bearer + whitespace) with a still-open value; detaching it would bypass the next match.
  const spans = [...known.recordSpans(text), ...fields.spans];
  for (const rule of RECORD) for (const { index, start, end } of recordMatches(text, rule, true)) {
    const rest = text.slice(end);
    if (rule.row.id === 'key-value' && /^(?:(?:await|new)[ \t]+|(?:true|false);[ \t]*)\S*$/u.test(text.slice(start))) cut = Math.min(cut, index);
    if (end === text.length || rule.wrapped && WRAP_PENDING.test(rest)) cut = Math.min(cut, index);
    spans.push({ start: index, end, label: '' });
  }
  cut = /(?:\b(?:const|let|var|type)|\?)[ \t]+$/u.exec(text.slice(0, cut))?.index ?? cut;
  for (const span of spans.sort((a, b) => b.start - a.start)) if (span.start < cut && span.end > cut) cut = span.start;
  return cut;
}
// An oversized value leaves only its delimiter state behind. Its prefix is still subject to all other rules.
function overflow(text: string, array: ArrayContext | undefined, known: KnownSecretSnapshot): { start: number; skip: Skip } {
  const remaining = known.remaining?.(text);
  if (remaining) return { start: 0, skip: remaining };
  const { pending } = arrayFields(text, array);
  if (pending < text.length) return { start: pending + 1, skip: '"' };
  for (const rule of RECORD) for (const { start, end, mask } of recordMatches(text, rule, true)) {
    if (!mask || end !== text.length) continue;
    if (rule.row.id.startsWith('password-')) return { start, skip: text[start - 1] === '"' ? '"' : "'" };
    if (rule.row.id === 'key-value') return { start, skip: 'assignment' };
    if (rule.row.id === 'password' && /^[|>]/u.test(text.slice(start))) return { start, skip: 'block' };
    return { start, skip: 'atom' };
  }
  const open = /(?:^|":\s*)"(?=[^"\\\r\n]*$)/u.exec(text);
  return open ? { start: open.index + open[0].length, skip: '"' } : { start: 0, skip: 'atom' };
}
/** Pure feed; callers retain state per field/call. Only committed text may enter irreversible sinks or display cuts.
 * `prepare` is the display's existing control projection. A changed raw buffer commits only at a surface-supplied stable boundary, so split escapes cannot reconstruct
 * a secret across commits. Raw storage/history and DECISION projection do not use this record-only adapter. */
export function feedRecordStream(state: RecordStreamState, chunk: string, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS,
  prepare: (text: string) => string = identity, stableEnd?: (text: string) => number): Readonly<{ state: RecordStreamState; text: string }> {
  let { held, skip, escaped, array } = state, out = '';
  for (let offset = 0; offset < chunk.length; offset += RECORD_STREAM_LOOKBACK) {
    let buffer = held + chunk.slice(offset, offset + RECORD_STREAM_LOOKBACK);
    held = '';
    if (typeof skip === 'number') {
      let i = 0;
      while (i < buffer.length && skip) {
        const unit = buffer[i++]!;
        if (!/[\r\n]/u.test(unit) && !invisibleSeparator.test(unit)) skip--;
      }
      if (skip) continue;
      buffer = buffer.slice(i); skip = undefined;
    }
    if (skip === 'block') {
      const end = /\r?\n(?=\S)/u.exec(buffer);
      if (!end) { held = BREAK.exec(buffer)?.[0] ?? ''; continue; }
      buffer = buffer.slice(end.index); skip = undefined;
    }
    if (skip && skip !== 'pem') {
      let i = 0;
      for (; i < buffer.length; i++) {
        const c = buffer[i]!;
        if (skip === 'atom' ? /\s/u.test(c) : skip === 'assignment' ? /[\s;|&$()`'"<>]/u.test(c) : /[\r\n]/u.test(c) || !escaped && c === skip) break;
        escaped = !escaped && c === '\\';
      }
      if (i === buffer.length) continue;
      if (buffer[i] === skip) out += buffer[i++]!;
      buffer = buffer.slice(i); skip = undefined; escaped = false;
    }
    // After the PEM window, keep just the marker and the last undecided line.
    const marker = PEM.exec(buffer)?.[0];
    if (marker) {
      if (!skip && buffer.length < REDACTION_TABLE.pem.lookahead && !buffer.includes(marker.replace('BEGIN', 'END'))) {
        held = buffer; continue;
      }
      const end = privateKeyEnd(buffer, 0, marker, skip ? 'body' : false);
      if (end && !buffer.endsWith(marker.replace('BEGIN', 'END'), end) && !buffer.slice(end + 1).includes('\n')) {
        const last = buffer.lastIndexOf('\n', end - 1);
        held = marker + buffer.slice(Math.max(marker.length, last, buffer.length - RECORD_STREAM_LOOKBACK));
        skip = 'pem'; continue;
      }
      if (end) { out += MASK; buffer = buffer.slice(end); }
      skip = undefined;
    }
    const prepared = prepare(buffer);
    const projectedCut = pendingStart(prepared, known, array);
    let cut = prepared === buffer ? projectedCut : 0, committed = prepared.slice(0, cut);
    if (prepared !== buffer && stableEnd) {
      const end = stableEnd(buffer), prefix = prepare(buffer.slice(0, end));
      // The surface supplies a stable raw boundary (e.g. a surviving newline outside any open escape).
      // It cannot cross a known prefix or detach the context of an open pattern in the projected text.
      if (end <= pendingStart(buffer, known, array) && prefix.length <= projectedCut && prefix + prepare(buffer.slice(end)) === prepared) {
        cut = end; committed = prepare(redactPlain(buffer.slice(0, end), known));
      }
    }
    if (committed) {
      const fields = arrayFields(committed, array);
      out += redactPlain(committed, known, false, fields.spans);
      array = fields.array;
    }
    held = buffer.slice(cut);
    if (held.length > RECORD_STREAM_LOOKBACK && !PEM.test(held)) {
      const value = overflow(held, array, known), prefix = held.slice(0, value.start);
      const fields = arrayFields(prefix, array);
      out += redactPlain(prefix, known, false, fields.spans) + MASK;
      array = fields.array;
      skip = value.skip;
      escaped = (held.match(/\\+$/u)?.[0].length ?? 0) % 2 === 1;
      held = skip === 'block' ? BREAK.exec(held)?.[0] ?? '' : '';
    }
  }
  return { state: Object.freeze({ held, withheld: !!skip, skip, escaped, array }), text: out };
}
/** A live preview never exposes a suffix that could still become a known secret. It is never committed to history. */
function projectStream(state: RecordStreamState, known: KnownSecretSnapshot, prepare: (text: string) => string, live: boolean): string {
  if (live && PEM.test(state.held)) return MASK;
  if (!state.held || state.skip === 'block') return '';
  // Protect original known bytes before control/CRLF normalization, then protect values reconstructed by that projection.
  const protect = (text: string) => {
    let cut = known.pendingStart(text);
    const spans = known.recordSpans(text);
    if (spans.some(span => span.start <= cut && span.end >= text.replace(/(?:\r?\n)+$/g, '').length)) cut = text.length;
    for (const span of [...spans].sort((a, b) => b.start - a.start)) if (span.start < cut && span.end > cut) cut = span.start;
    const part = text.slice(0, cut), fields = arrayFields(part, state.array);
    // Merge open tokens before a shorter complete match (e.g. the first 20 characters of a routed token) can hide their prefix.
    if (live) for (const { preview, replacement, liveOnly } of ROWS) if (liveOnly && preview && replacement === MASK) {
      for (const match of part.matchAll(preview)) fields.spans.push({ start: match.index, end: part.length, label: '' });
    }
    return redactPlain(part, known, live, fields.spans) + (cut < text.length && !(live && /^\d+$/u.test(text.slice(cut))) ? MASK : '');
  };
  const safe = protect(state.held), prepared = prepare(safe);
  // Re-project only changed bytes. A second pass would treat a numeric secret's label as a new string value.
  let out = prepared === safe ? safe : protect(prepared);
  for (const { preview, replacement, liveOnly } of ROWS) if (preview && (live || !liveOnly)) out = out.replace(preview, replacement);
  return out;
}
export function previewRecordStream(state: RecordStreamState, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS,
  prepare: (text: string) => string = identity): string {
  return projectStream(state, known, prepare, true);
}
/** A field end (including cancellation) masks incomplete known prefixes rather than exposing a credential fragment. */
export function finishRecordStream(state: RecordStreamState, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS,
  prepare: (text: string) => string = identity): string {
  return projectStream(state, known, prepare, false);
}
/** One word that ends a sentence, short enough to check against every row. */
const SENTENCE_END = /^\S{0,255}[.!?:;,…]["'’”»)\]*_`]{0,8}$/u;
/** Both expressions of every row that can mask: the record's, and the wider one a field end uses for a value cut short. */
const OPEN = RECORD.flatMap(({ row }) => [openMatch(row), ...('streamPreviewSource' in row && row.streamPreviewSource
  ? [openMatch({ source: row.streamPreviewSource, flags: row.flags, replacement: row.replacement })] : [])]);
/**
 * One shown text field of a turn that tool steps interrupt. The filter runs exactly as without them (its context crosses a tool step, Astra
 * 3030), so the emitted text is always the filter's own output: nothing is added, trimmed or repeated. A tool step only shows the held end
 * of a finished sentence early, and only when the field's end would leave it untouched and no later text could make a row or a known value
 * mask a part of it; what was shown early is taken off when the filter commits it. `text()` is the retained input, verbatim.
 */
export function recordTextField(known: KnownSecretSnapshot, emit: (text: string) => void, prepare: (text: string) => string = identity, stableEnd?: (text: string) => number) {
  let state = EMPTY_RECORD_STREAM, text = '', early = '';
  const commit = (out: string) => {
    if (early.startsWith(out)) { early = early.slice(out.length); return; }
    // A committed text that does not start with the early word cannot come from a word `settle` lets through; the filter's text wins.
    const rest = out.startsWith(early) ? out.slice(early.length) : out;
    early = ''; emit(rest);
  };
  return Object.freeze({
    text: () => text,
    push(part: string) {
      text += part;
      const fed = feedRecordStream(state, part, known, prepare, stableEnd);
      state = fed.state; if (fed.text) commit(fed.text);
    },
    /** A tool step follows. False while the held end may still become a credential (or an escape is open): it stays held. */
    settle(): boolean {
      const { held } = state;
      if (state.withheld) return false;
      if (held === early) return true;
      if (!held.startsWith(early) || !SENTENCE_END.test(held) || prepare(held) !== held || known.pendingStart(held) !== held.length
        || finishRecordStream(state, known, prepare) !== held || OPEN.some(open => open(held))) return false;
      const rest = held.slice(early.length); early = held; emit(rest);
      return true;
    },
    finish() { const out = finishRecordStream(state, known, prepare); state = EMPTY_RECORD_STREAM; if (out) commit(out); early = ''; },
  });
}
