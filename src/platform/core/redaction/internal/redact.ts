import REDACTION_TABLE from './patterns.json' with { type: 'json' };

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface NamedKnownSecret { readonly name: string | null; readonly value: string }
export interface RedactionMatch { readonly kind: string; readonly count: number }
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface RedactionResult { readonly text: string; readonly knownMatches: number; readonly patternMatches: readonly RedactionMatch[] }
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Opaque, per-operation snapshot of values already resolved by an authorized producer. JSON never exposes the values. */
export interface KnownSecretSpan { readonly start: number; readonly end: number; readonly label: string }
export interface KnownSecretSnapshot {
  readonly spans: (text: string) => readonly KnownSecretSpan[];
  /** Earliest suffix that can still grow into an exact known value; never exposes the values. */
  readonly pendingStart: (text: string) => number;
  /** Unmatched units of an oversized registered prefix, without copying its value into stream state. */
  readonly remaining?: (prefix: string) => number;
  /** Record attribution only; raw known values take priority over this snapshot's own label lookalikes. */
  readonly recordSpans: (text: string) => readonly KnownSecretSpan[];
  readonly apply: (text: string, redactRest: (text: string) => string) => { readonly text: string; readonly matches: number };
}
const label = (name: string | null) => name === null ? REDACTION_TABLE.knownLabel.anonymous : REDACTION_TABLE.knownLabel.prefix + name + REDACTION_TABLE.knownLabel.suffix;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const invisibleSeparator = /[\u200B-\u200D\u2060\uFEFF\u202A-\u202E\u2066-\u2069]/u;
const separators = new RegExp(invisibleSeparator.source, 'gu');
/** Every exact UTF-16 start is covered; longest value wins at the same start, duplicate values use the first canonical name. */
export function snapshotKnownSecrets(input: readonly NamedKnownSecret[]): KnownSecretSnapshot {
  if (input.some(entry => entry.name !== null && !/^[A-Z_][A-Z0-9_]{0,127}$/.test(entry.name))) throw new Error('REDACTION_KNOWN_NAME_INVALID');
  const entries = input.filter(entry => entry.value.length >= 6)
    .map(entry => ({ ...entry })).sort((a, b) => b.value.length - a.value.length || ((a.name ?? '') < (b.name ?? '') ? -1 : (a.name ?? '') > (b.name ?? '') ? 1 : 0));
  const names = new Map<string, string | null>();
  for (const entry of entries) if (!names.has(entry.value)) names.set(entry.value, entry.name);
  const source = [...names.keys()].map(escape).join('|'), sourcePattern = new RegExp(`(?=(${source}))`, 'g');
  const exactSpans = (text: string): readonly KnownSecretSpan[] => Object.freeze(source ? [...text.matchAll(sourcePattern)]
    .map(match => Object.freeze({ start: match.index, end: match.index + match[1]!.length, label: label(names.get(match[1]!) ?? null) })) : []);
  // Search a folded copy only. Project matches back to the original UTF-16 range, including all interior separators.
  const fold = (text: string, lines: boolean) => {
    const offsets: number[] = [];
    for (let at = 0; at < text.length; at++) {
      if (lines ? text[at] === '\n' || text[at] === '\r' && text[at + 1] === '\n' : invisibleSeparator.test(text[at]!)) continue;
      offsets.push(at);
    }
    return { text: text.replace(lines ? /\r?\n/g : separators, ''), offsets };
  };
  const foldedSpans = (text: string, lines: boolean): readonly KnownSecretSpan[] => {
    const flat = fold(text, lines);
    return (lines ? spans : exactSpans)(flat.text).flatMap(span => {
      const start = flat.offsets[span.start]!, end = flat.offsets[span.end - 1]! + 1;
      return end - start > span.end - span.start ? [Object.freeze({ ...span, start, end })] : [];
    });
  };
  const order = (a: KnownSecretSpan, b: KnownSecretSpan) => a.start - b.start || b.end - a.end;
  const spans = (text: string): readonly KnownSecretSpan[] => !source || !invisibleSeparator.test(text) ? exactSpans(text)
    : Object.freeze([...exactSpans(text), ...foldedSpans(text, false)].sort(order));
  const recordSource = [...new Set([...names.values()].filter(name => name !== null).map(label))].map(escape).join('|'), recordPattern = new RegExp(`(?=(${recordSource}))`, 'g');
  const recordSpans = (text: string): readonly KnownSecretSpan[] => {
    const raw = [...spans(text), ...(source && text.includes('\n') ? foldedSpans(text, true) : [])].sort(order), records: KnownSecretSpan[] = [];
    let rawIndex = 0, rawEnd = 0;
    if (recordSource) for (const match of text.matchAll(recordPattern)) {
      const start = match.index, end = start + match[1]!.length;
      while (rawIndex < raw.length && raw[rawIndex]!.start < end) { rawEnd = Math.max(rawEnd, raw[rawIndex]!.end); rawIndex++; }
      // A literal label containing an actual registered value is still raw secret text, never a masking exemption.
      if (rawEnd <= start) records.push(Object.freeze({ start, end, label: match[1]! }));
    }
    return Object.freeze([...raw, ...records]);
  };
  const suffixStart = (text: string): number => {
    let start = text.length;
    for (const value of names.keys()) for (let length = Math.min(text.length, value.length - 1); length > text.length - start; length--) {
      if (value.startsWith(text.slice(-length))) { start = text.length - length; break; }
    }
    return start;
  };
  const pendingStart = (text: string): number => {
    if (!source) return text.length;
    let exact = suffixStart(text);
    if (invisibleSeparator.test(text)) {
      const flat = fold(text, false), start = pendingStart(flat.text);
      if (start < flat.text.length) exact = Math.min(exact, flat.offsets[start]!);
    }
    // A trailing CR may be the first byte of a CRLF split across deltas; it cannot release a known prefix.
    if (text.endsWith('\r')) {
      const candidate = text.replace(/\r+$/g, ''), before = pendingStart(candidate);
      return Math.min(exact, before < candidate.length ? before : text.length);
    }
    if (!text.includes('\n')) return exact;
    const flat = fold(text, true), start = suffixStart(flat.text);
    return Math.min(exact, start < flat.text.length ? flat.offsets[start]! : text.length);
  };
  const remaining = (prefix: string) => {
    const flat = prefix.replace(separators, '').replace(/\r?\n|\r+$/g, '');
    for (const value of names.keys()) if (value.startsWith(prefix) || flat && value.startsWith(flat)) {
      return value.replace(separators, '').replace(/\r?\n/g, '').length - flat.length;
    }
    return 0;
  };
  return Object.freeze({ spans, recordSpans, pendingStart, remaining, apply(text: string, redactRest: (text: string) => string) {
    const matches = spans(text), merged: { start: number; end: number; labels: string[] }[] = [];
    for (const match of matches) {
      const previous = merged.at(-1);
      if (previous && match.start < previous.end) { previous.end = Math.max(previous.end, match.end); previous.labels.push(match.label); }
      else merged.push({ start: match.start, end: match.end, labels: [match.label] });
    }
    let cursor = 0, out = '';
    for (const match of merged) {
      out += redactRest(text.slice(cursor, match.start)) + [...new Set(match.labels)].join('');
      cursor = match.end;
    }
    return { text: out + redactRest(text.slice(cursor)), matches: matches.length };
  } });
}
export const EMPTY_KNOWN_SECRETS = snapshotKnownSecrets([]);
/** One canonical versioned table; the standalone worker mirror is generated from this table and implementation. */
export const REDACTION_PATTERNS = Object.freeze(REDACTION_TABLE.patterns.map(row => Object.freeze({ ...row })));
// RECORD-only rules never change standing approvals, decision counters or worker tree admission.
const RECORD_PATTERNS = Object.freeze([...REDACTION_PATTERNS, ...REDACTION_TABLE.recordPatterns.map(row => Object.freeze({ ...row }))]);
const wrappedValue = new RegExp(REDACTION_TABLE.wrappedValue.source, 'y');
const continuation = new RegExp(REDACTION_TABLE.wrappedValue.continuation);
/** A live preview protects an undecided final word. Never extend that uncertainty over completed lines. */
function recordEnd(text: string, end: number, wrapped: boolean, value: string, live: boolean): number {
  while (wrapped && (text[end] === '\n' || text[end] === '\r')) {
    wrappedValue.lastIndex = end;
    const line = wrappedValue.exec(text);
    if (!line || value.length > 1 && !(live && wrappedValue.lastIndex === text.length) && !continuation.test(line[0].trim())) break;
    end = wrappedValue.lastIndex;
  }
  return end;
}
/** S6 gate-only row of the same table: the key-value vocabulary narrowed to config-like files and non-placeholder values (redaction ignores it). */
export const REDACTION_CONFIG_SECRET = Object.freeze(REDACTION_TABLE.configSecret);
/** S6 gate-only rows of the same table (credential families the record redactor does not mask yet; redaction ignores them). */
export const REDACTION_GATE_PATTERNS = Object.freeze(REDACTION_TABLE.gatePatterns.map(row => Object.freeze({ ...row })));
/** Compiled once per table (KG8 P11); matchAll and a global replace work on their own copy, `.test` uses the non-global one (a global regex keeps lastIndex). */
const COMPILED = REDACTION_PATTERNS.map(row => Object.freeze({ row, source: new RegExp(row.source, row.flags), test: new RegExp(row.source, row.flags.replace('g', '')) }));
export const RECORD = Object.freeze(RECORD_PATTERNS.map(row => Object.freeze({ row, wrapped: 'wrapped' in row && !!row.wrapped,
  record: new RegExp('recordSource' in row ? row.recordSource ?? row.source : row.source, row.flags) })));
const patterns = (text: string) => Object.freeze(COMPILED.map(row => ({ kind: row.row.id, count: [...text.matchAll(row.source)].length })).filter(row => row.count > 0).map(row => Object.freeze(row)));
const { assignment, pem } = REDACTION_TABLE;
const fieldKey = new RegExp('^' + assignment.key + '$', 'i'), literal = new RegExp(assignment.literal, 'i');
const expression = new RegExp(assignment.expression, 'i'), yamlBlock = new RegExp(assignment.yamlBlock);
const pemLine = new RegExp(pem.line, 'y'), longLine = new RegExp(pem.longLine, 'y');
const at = (pattern: RegExp, text: string, offset: number) => {
  pattern.lastIndex = offset;
  return pattern.exec(text)?.[0].length ?? 0;
};
const inlineBody = /[A-Za-z0-9+/]+=*/y;
const workDisplay = Symbol('accepted work');
type RecordMode = boolean | 'diagnostic' | typeof workDisplay;
const localeCode = new RegExp(REDACTION_PATTERNS.find(row => row.locale)!.locale!, 'y');
/** Human work display only. Preserve all other record coverage, including overlapping known values. */
export function displayWorkText(text: string, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS): string {
  return hasSecret(text, known, 'work') ? REDACTION_TABLE.knownLabel.anonymous : redactForRecord(text, known, workDisplay);
}
export function privateKeyEnd(text: string, start: number, marker: string, mode: RecordMode | 'body') {
  let end = start + marker.length;
  const close = marker.replace('BEGIN', 'END');
  // A diff or log may decorate every line differently. Never detach an undecided block in a live preview.
  const limit = start + pem.lookahead;
  const offset = mode === 'body' ? -1 : text.slice(end, limit).indexOf(close);
  if (offset >= 0) return end + offset + close.length;
  if (mode === 'diagnostic' || mode === true && text.length < limit) return text.length;
  if (!/^(?:[ \t]*(?:\r?\n|\\[rn])|[A-Za-z0-9+/])/u.test(text.slice(end))) return start;
  end += at(inlineBody, text, end);
  for (;;) {
    const line = at(pemLine, text, end) || at(longLine, text, end);
    if (!line || end + line === text.length && !text.slice(end).trim() && !text.endsWith('-----', end)) return end;
    end += line;
    if (mode === 'body' || end >= limit - close.length) {
      const next = /^(?:\r?\n|\\r\\n|\\n)[ \t]*/u.exec(text.slice(end));
      if (next && text.startsWith(close, end + next[0].length)) return end + next[0].length + close.length;
    }
  }
}
const blockLine = /\r?\n([ \t]*)([^\r\n]*)/y;
function blockEnd(text: string, start: number, end: number) {
  if (text[end] !== '\n' && text[end] !== '\r') return end;
  const parent = /^[ \t]*/u.exec(text.slice(text.lastIndexOf('\n', start) + 1, start))![0].length;
  let indent = 0;
  for (;;) {
    blockLine.lastIndex = end;
    const line = blockLine.exec(text);
    if (!line || !line[2] && blockLine.lastIndex === text.length) return end;
    if (line[2]) {
      const spaces = line[1]!.length;
      if (spaces <= parent || spaces < indent) return end;
      indent ||= spaces;
    }
    end += line[0].length;
  }
}
function ordinaryAssignment(text: string, value: string, end: number, token: boolean) {
  if (literal.test(value) || expression.test(value) || value.startsWith('=')) return true;
  if (/^[a-z_$][\w$]*$/iu.test(value) && text[end] === '(') return true;
  if (!token) return false;
  if (/^(?:[A-Z][a-z]+|[a-z]+\.)$/u.test(value)) return true;
  // A token can also be a word in prose, a schema binding or a callback in an object literal.
  return /^[a-z]+$/iu.test(value) && /^(?:[ \t]+[\p{L}{]|\r?\n[ \t]*\*[ \t])/u.test(text.slice(end))
    || /^[a-z_$][\w$]*[},]?$/iu.test(value) && /[a-z][A-Z]/u.test(value) && (/[},]$/u.test(value) || /^[ \t]*[},]/u.test(text.slice(end)))
    || /^[a-z_$][\w$]*,$/iu.test(value) && /^[ \t]+[a-z_$][\w$]*\s*:/iu.test(text.slice(end))
    || value === 'async' && /^[ \t]+\(/u.test(text.slice(end))
    || /^\$\{[\w$.]+\([^{}]*\)\}$/u.test(value) || value === '()';
}
function codeAssignment(text: string, index: number, prefix: string, value: string, end: number) {
  if (!/[ \t]=/u.test(prefix)) return false;
  if (/^={1,2}$/u.test(value) && /\s/u.test(text[end] ?? '')) return true; // Spaced equality comparison.
  if (!/=[ \t]/u.test(prefix)) return false;
  if (/^[a-z_$][\w$]*(?:\??\.[a-z_$][\w$]*)*(?:\??\.?[([])/iu.test(value + (text[end] ?? ''))) return true;
  if (/password[ \t]+=/iu.test(prefix) && !literal.test(value)) return false;
  const before = text.slice(Math.max(0, index - 256), index);
  return /\b(?:const|let|var|type)[ \t]+(?:[^;\r\n]*,[ \t]*)?$/u.test(before) && (expression.test(value) || literal.test(value))
    || /^(?:await|new)$/u.test(value) && /^[ \t]+[\w$.]+\(/u.test(text.slice(end))
    || /^(?:true|false)$/u.test(value) && /^;[ \t]+\w+\.\w+\(/u.test(text.slice(end));
}
function basicPair(value: string) {
  try { return /^[^:\r\n]+:[^\r\n]+$/u.test(atob(value)); } catch { return false; }
}
/** Keep raw candidates until the stream can decide whether a partial expression is a credential. */
export function* recordMatches(text: string, rule: typeof RECORD[number], mode: RecordMode = false) {
  const { row, record, wrapped } = rule;
  let through = 0;
  for (const match of text.matchAll(record)) {
    if (match.index < through) continue;
    const prefix = row.replacement.startsWith('$1') ? match[1]!.length : 0;
    const start = match.index + prefix, value = match[0].slice(prefix);
    let end = match.index + match[0].length, mask = true;
    if (mode === workDisplay && (row.id === 'provider-token' && at(localeCode, text, start) === value.length
      || row.id === 'key-value' && /^secret[ \t]*=[ \t]*(?:true|false|null)$/iu.test(match[0]))) continue;
    if (row.id === 'private-key-block') {
      const stop = privateKeyEnd(text, start, value, mode);
      mask = stop > start;
      if (mask) end = through = stop;
    } else if (row.id === 'bearer-token') {
      const delimiter = /"(?=\s*[,}\]])/u.exec(value);
      if (delimiter) end = start + delimiter.index;
    } else if (row.id === 'basic-token') mask = basicPair(value);
    else if (row.id === 'password' && yamlBlock.test(value)) {
      end = through = blockEnd(text, start, end);
    } else {
      if (row.id === 'key-value') mask = !codeAssignment(text, match.index, match[1]!, value, end);
      else if (row.id === 'password') {
        const scalar = match[1]!.includes('"') && /^(-?\d[.\deE+-]*|true|false|null)(?=[,}\]])/u.exec(value);
        if (scalar) { end = start + scalar[0].length; mask = /^-?\d/u.test(scalar[0]); }
        else {
          // A directory named "token:" between slashes is not a field. Known values still cover the entire path.
          const directory = text[match.index - 1] === '/' && /^token:\//iu.test(match[0]);
          mask = !directory && (/\n\s*\n/u.test(match[1]!) || !ordinaryAssignment(text, value, end, /^token\b/iu.test(match[0])));
        }
      }
      end = recordEnd(text, end, wrapped, value, mode === true);
    }
    if (row.id.startsWith('password-') && text[match.index - 1] === match[1]!.at(-1) && !/["']\s*:/u.test(match[1]!)) mask = false;
    // The fallback in a conditional such as keep(token) ? token : 'none' is not an assignment.
    if (row.id.startsWith('password-') && value === 'none' && /^token[ \t]*:/iu.test(match[0])
      && /\?[ \t]*$/u.test(text.slice(0, match.index)) && text[end] === match[1]!.at(-1)) mask = false;
    // Translation catalogs use dotted paths ending in the field's name.
    if (row.id.startsWith('password-') && /^token[ \t]*:/iu.test(match[0]) && /^[a-z]+(?:\.[a-z]+)+\.token$/u.test(value) && text[end + 1] === ',') mask = false;
    const index = row.id.startsWith('password') && /["']/u.test(text[match.index - 1] ?? '') ? match.index - 1 : match.index;
    yield { index, start, end, mask, suffix: row.replacement.endsWith('$2') ? match[2]!.length : 0 };
  }
}
export function hasDistributionAssignment(text: string): boolean {
  for (const rule of RECORD) if ('distribution' in rule.row && rule.row.distribution) {
    for (const match of recordMatches(text, rule)) if (match.mask) return true;
  }
  return false;
}
const placeholder = /^(?:\s*|example|placeholder|\.\.\.|\$\{[\w.-]+\}|<[^<>\r\n]*>|\{\{\s*[\w.-]+\s*\}\})$/iu;
const maskField = (key: string, value: string, project: (text: string) => string) =>
  fieldKey.test(key) && !placeholder.test(value) ? REDACTION_TABLE.knownLabel.anonymous : project(value);
function maskPrimitive(key: string, input: number | boolean, project: (text: string) => string) {
  const raw = String(input), safe = project(raw);
  if (safe === raw) return typeof input === 'number' && fieldKey.test(key) ? REDACTION_TABLE.knownLabel.anonymous : input;
  // A record projector quotes a masked top-level JSON number. The enclosing serializer adds its own quotes.
  return safe.startsWith('"') && safe.endsWith('"') ? JSON.parse(safe) as string : safe;
}
/** Project keys and scalar values before encoding. JSON delimiters never enter a field's match. */
export function redactJsonFields(input: unknown, project: (text: string) => string, key = ''): unknown {
  if (typeof input === 'string') return maskField(key, input, project);
  if (typeof input === 'number' || typeof input === 'boolean') return maskPrimitive(key, input, project);
  if (Array.isArray(input)) return input.map(value => redactJsonFields(value, project, key));
  if (input && typeof input === 'object') return Object.fromEntries(Object.entries(input)
    .map(([name, value]) => [project(name), redactJsonFields(value, project, name)]));
  return input;
}
/** Already validated JSON. Walk string delimiters without a regex backtracking frame per character or escape. */
function* jsonTokens(text: string) {
  const token = /["{}[\]]|[-+.\w]+/gu, delimiter = /["\\]/gu;
  for (let match; (match = token.exec(text));) {
    if (match[0] === '"') {
      delimiter.lastIndex = token.lastIndex;
      while (delimiter.test(text) && text[delimiter.lastIndex - 1] === '\\') delimiter.lastIndex++;
      token.lastIndex = delimiter.lastIndex;
    }
    yield { lexeme: text.slice(match.index, token.lastIndex), offset: match.index };
  }
}
/** Project JSON string values in place. Preserve whitespace, keys, duplicate members and all unchanged evidence bytes. */
export function projectJsonStrings(text: string, project: (value: string, field: string, parent: string) => string): string {
  const arrays: string[] = [], parents: string[] = [];
  let field = '', output = '', cursor = 0;
  for (const { lexeme, offset } of jsonTokens(text)) {
    if (lexeme === '[' || lexeme === '{') { parents.push(field); arrays.push(lexeme === '[' ? field : ''); }
    else if (lexeme === ']' || lexeme === '}') { parents.pop(); arrays.pop(); }
    else if (lexeme.startsWith('"')) {
      const value = JSON.parse(lexeme) as string;
      if (/^\s*:/u.test(text.slice(offset + lexeme.length))) { field = value; continue; }
      const safe = project(value, field, parents.at(-1) ?? '');
      if (safe !== value) {
        output += text.slice(cursor, offset) + JSON.stringify(safe);
        cursor = offset + lexeme.length;
      }
    }
    field = arrays.at(-1) ?? '';
  }
  return output + text.slice(cursor);
}
/** Raw scanning already sees unescaped strings. Decode the others individually, including keys and duplicate fields, without recursion. */
export function* escapedJsonFields(text: string): Generator<string> {
  if (!text.includes('\\') || !/^\s*[[{"]/u.test(text)) return;
  try { JSON.parse(text); } catch { return; }
  for (const { lexeme } of jsonTokens(text)) if (lexeme.includes('\\')) yield JSON.parse(lexeme) as string;
}
/** A file or tool text may itself be JSON. Keep formatting, escapes and duplicate keys outside changed scalars. */
export function redactForRecord(text: string, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS, mode: RecordMode = false): string {
  if (/^\s*[[{"]/u.test(text) && /[\]}"]\s*$/u.test(text)) {
    try { JSON.parse(text); } catch { return redactPlain(text, known, mode); }
    const whole = known.spans(text).find(span => span.start === 0 && span.end === text.length);
    if (whole) return JSON.stringify(whole.label);
    const arrays: string[] = [];
    let field = '';
    const project = (part: string) => redactForRecord(part, known, mode);
    const replace = (token: string, offset: number) => {
      if (token === '[' || token === '{') {
        arrays.push(token === '[' ? field : '');
        field = arrays.at(-1)!;
        return token;
      }
      if (token === ']' || token === '}') {
        arrays.pop();
        field = arrays.at(-1) ?? '';
        return token;
      }
      if (!token.startsWith('"')) {
        const scalar = JSON.parse(token) as number | boolean | null;
        const safe = scalar === null ? null : maskPrimitive(field, scalar, project);
        field = arrays.at(-1) ?? '';
        if (typeof safe === 'string') return JSON.stringify(safe);
        return known.spans(token).length ? JSON.stringify(redactPlain(token, known, mode)) : token;
      }
      const value = JSON.parse(token) as string;
      const key = /^\s*:/u.test(text.slice(offset + token.length));
      const safe = key ? project(value) : maskField(field, value, project);
      field = key ? value : arrays.at(-1) ?? '';
      return safe === value ? token : JSON.stringify(safe);
    };
    let output = '', cursor = 0;
    for (const { lexeme, offset } of jsonTokens(text)) {
      const safe = replace(lexeme, offset);
      if (safe === lexeme) continue;
      output += text.slice(cursor, offset) + safe;
      cursor = offset + lexeme.length;
    }
    return output + text.slice(cursor);
  }
  const result = redactPlain(text, known, mode);
  return result !== text && /^\s*-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?\s*$/u.test(text) ? JSON.stringify(result) : result;
}
/** Derived record text only: recordSource keeps legacy record coverage (Bearer); counters/standing use source (jwt's is linear, SEC-6/6b F39).
 * Merge original-text coverage before replacing. This snapshot's generated labels retain attribution without
 * exempting any pattern coverage or raw known value, including literal marker lookalikes. */
export function redactPlain(text: string, known: KnownSecretSnapshot, mode: RecordMode = false, elements?: readonly KnownSecretSpan[]): string {
  const spans: { start: number; end: number; labels: string[] }[] = known.recordSpans(text).map(match => ({ start: match.start, end: match.end, labels: [match.label] }));
  for (const { start, end } of elements ?? []) spans.push({ start, end, labels: [] });
  for (const rule of RECORD) for (const { start, end, mask, suffix } of recordMatches(text, rule, mode)) {
    if (mask) spans.push({ start, end: end - suffix, labels: [] });
  }
  return replaceSpans(text, spans, elements);
}
function replaceSpans(text: string, spans: { start: number; end: number; labels: string[] }[], elements?: readonly KnownSecretSpan[]) {
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: typeof spans = [];
  for (const span of spans) {
    const previous = merged.at(-1);
    if (previous && span.start < previous.end) { previous.end = Math.max(previous.end, span.end); previous.labels.push(...span.labels); }
    else merged.push({ ...span, labels: [...span.labels] });
  }
  let cursor = 0, out = '';
  for (const span of merged) {
    const replacement = span.labels.length ? [...new Set(span.labels)].join('') : REDACTION_TABLE.knownLabel.anonymous;
    const raw = text.slice(span.start, span.end);
    const quoted = /^-?\d[\d.eE+-]*$/u.test(raw) && (span.start === 0 || /[:[,\s]/u.test(text[span.start - 1]!))
      && /^(?:[,}\]\s]|$)/u.test(text.slice(span.end))
      && (elements?.length || elements && span.labels.length || /"\s*:\s*$/u.test(text.slice(cursor, span.start)));
    out += text.slice(cursor, span.start) + (quoted ? JSON.stringify(replacement) : replacement);
    cursor = span.end;
  }
  return out + text.slice(cursor);
}
/** Unknown credential-shaped text stays byte-for-byte visible in decision mode; counts contain no values. */
export function redactForDecision(text: string, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS): RedactionResult {
  const result = known.apply(text, part => part);
  return Object.freeze({ text: result.text, knownMatches: result.matches, patternMatches: patterns(text) });
}
/** Work uses only opted-in rows. A string narrows that row without changing record, Hub or file checks. */
export const WORK_TEXT_PATTERNS = Object.freeze([...REDACTION_PATTERNS, ...REDACTION_GATE_PATTERNS].filter(row => row.work)
  .map(row => Object.freeze({ id: row.id, source: typeof row.work === 'string' ? row.work : row.source, flags: row.flags.replace('g', ''),
    replacement: 'replacement' in row ? row.replacement : REDACTION_TABLE.knownLabel.anonymous })));
const WORK = WORK_TEXT_PATTERNS.map(row => ({ ...row, test: new RegExp(row.source, row.flags), matches: new RegExp(row.source, row.flags + 'g') }));
/** Mask text a model wrote before it is stored or handed on: known values first (never naming a configuration entry), then the whole record mask,
 * so an assignment hides its complete value, then the longer work rows. A stored note is never masked less than any other record. */
export function redactWorkText(raw: string, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS): string {
  const text = redactForRecord(replaceSpans(raw, known.recordSpans(raw).map(({ start, end }) => ({ start, end, labels: [] }))), known);
  const spans: { start: number; end: number; labels: string[] }[] = [];
  for (const rule of WORK) for (const match of text.matchAll(rule.matches)) {
    const start = match.index + (rule.replacement.startsWith('$1') ? match[1]!.length : 0);
    const end = rule.id === 'private-key-block' ? Math.max(privateKeyEnd(text, start, match[0], false), start + match[0].length + match[1]!.length)
      : match.index + match[0].length - (rule.replacement.endsWith('$2') ? match[2]!.length : 0);
    spans.push({ start, end, labels: [] });
  }
  if (text.includes('\\') && /^\s*[[{"]/u.test(text)) {
    try { JSON.parse(text); } catch { return replaceSpans(text, spans); }
    for (const { lexeme, offset } of jsonTokens(text)) if (lexeme.includes('\\') && hasSecret(JSON.parse(lexeme) as string, known, 'work')) {
      spans.push({ start: offset + 1, end: offset + lexeme.length - 1, labels: [] });
    }
  }
  return replaceSpans(text, spans);
}
const GATES = REDACTION_GATE_PATTERNS.map(row => new RegExp(row.source, row.flags.replace('g', '')));
// Only a stable rule id crosses the refusal boundary, never the matching text or configuration name.
export function secretRule(text: string, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS, mode?: 'gate' | 'work'): string | null {
  const match = (part: string) => {
    if (known.apply(part, value => value).matches) return 'known-secret';
    if (mode === 'work') {
      const hit = WORK.find(rule => rule.test.test(part));
      return hit ? 'pattern:' + hit.id : null;
    }
    const row = COMPILED.find(entry => entry.test.test(part));
    if (row) return 'pattern:' + row.row.id;
    const gate = mode === 'gate' ? GATES.findIndex(pattern => pattern.test(part)) : -1;
    return gate < 0 ? null : 'pattern:' + REDACTION_GATE_PATTERNS[gate]!.id;
  };
  const direct = match(text);
  if (direct) return direct;
  for (const field of escapedJsonFields(text)) {
    const rule = match(field);
    if (rule) return rule;
  }
  return null;
}
export function hasSecret(text: string, known?: KnownSecretSnapshot, mode?: 'gate' | 'work'): boolean {
  return secretRule(text, known, mode) !== null;
}
