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
  /** Record attribution only; raw known values take priority over this snapshot's own label lookalikes. */
  readonly recordSpans: (text: string) => readonly KnownSecretSpan[];
  readonly apply: (text: string, redactRest: (text: string) => string) => { readonly text: string; readonly matches: number };
}
const label = (name: string | null) => name === null ? REDACTION_TABLE.knownLabel.anonymous : REDACTION_TABLE.knownLabel.prefix + name + REDACTION_TABLE.knownLabel.suffix;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Every exact UTF-16 start is covered; longest value wins at the same start, duplicate values use the first canonical name. */
export function snapshotKnownSecrets(input: readonly NamedKnownSecret[]): KnownSecretSnapshot {
  if (input.some(entry => entry.name !== null && !/^[A-Z_][A-Z0-9_]{0,127}$/.test(entry.name))) throw new Error('REDACTION_KNOWN_NAME_INVALID');
  const entries = input.filter(entry => entry.value.length >= 6)
    .map(entry => ({ ...entry })).sort((a, b) => b.value.length - a.value.length || ((a.name ?? '') < (b.name ?? '') ? -1 : (a.name ?? '') > (b.name ?? '') ? 1 : 0));
  const names = new Map<string, string | null>();
  for (const entry of entries) if (!names.has(entry.value)) names.set(entry.value, entry.name);
  const source = [...names.keys()].map(escape).join('|'), sourcePattern = new RegExp(`(?=(${source}))`, 'g');
  const spans = (text: string): readonly KnownSecretSpan[] => Object.freeze(source ? [...text.matchAll(sourcePattern)]
    .map(match => Object.freeze({ start: match.index, end: match.index + match[1]!.length, label: label(names.get(match[1]!) ?? null) })) : []);
  // RECORD also covers a known value deliberately line-wrapped by its producer. DECISION still uses exact source bytes.
  const foldLines = (text: string) => {
    const offsets: number[] = [];
    for (let at = 0; at < text.length; at++) if (text[at] !== '\n' && !(text[at] === '\r' && text[at + 1] === '\n')) offsets.push(at);
    return { text: text.replace(/\r?\n/g, ''), offsets };
  };
  const lineSpans = (text: string): readonly KnownSecretSpan[] => {
    if (!source || !text.includes('\n')) return [];
    const flat = foldLines(text);
    return spans(flat.text).flatMap(span => {
      const start = flat.offsets[span.start]!, end = flat.offsets[span.end - 1]! + 1;
      return end - start > span.end - span.start ? [Object.freeze({ ...span, start, end })] : [];
    });
  };
  const recordSource = [...new Set([...names.values()].filter(name => name !== null).map(label))].map(escape).join('|'), recordPattern = new RegExp(`(?=(${recordSource}))`, 'g');
  const recordSpans = (text: string): readonly KnownSecretSpan[] => {
    const raw = [...spans(text), ...lineSpans(text)].sort((a, b) => a.start - b.start || b.end - a.end), records: KnownSecretSpan[] = [];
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
    const exact = suffixStart(text);
    // A trailing CR may be the first byte of a CRLF split across deltas; it cannot release a known prefix.
    if (text.endsWith('\r')) {
      const candidate = text.replace(/\r+$/g, ''), before = pendingStart(candidate);
      return Math.min(exact, before < candidate.length ? before : text.length);
    }
    if (!text.includes('\n')) return exact;
    const flat = foldLines(text), start = suffixStart(flat.text);
    return Math.min(exact, start < flat.text.length ? flat.offsets[start]! : text.length);
  };
  return Object.freeze({ spans, recordSpans, pendingStart, apply(text: string, redactRest: (text: string) => string) {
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
const pemLine = new RegExp(pem.line, 'y'), pemEnd = new RegExp(pem.end, 'y');
const at = (pattern: RegExp, text: string, offset: number) => {
  pattern.lastIndex = offset;
  return pattern.exec(text)?.[0].length ?? 0;
};
const inlineBody = /[A-Za-z0-9+/]+=*/y;
function privateKeyEnd(text: string, end: number) {
  end += at(inlineBody, text, end);
  for (;;) {
    const close = at(pemEnd, text, end);
    if (close) return end + close;
    const line = at(pemLine, text, end);
    if (!line || end + line === text.length && !text.slice(end).trim() && !text.endsWith('-----', end)) return end;
    end += line;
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
  // A token can also be a word in prose, a schema binding or a callback in an object literal.
  return /^[a-z]+$/iu.test(value) && /^(?:[ \t]+[\p{L}{]|\r?\n[ \t]*\*[ \t])/u.test(text.slice(end))
    || /^[a-z_$][\w$]*[},]?$/iu.test(value) && /[a-z][A-Z]/u.test(value) && (/[},]$/u.test(value) || /^[ \t]*[},]/u.test(text.slice(end)))
    || /^[a-z_$][\w$]*,$/iu.test(value) && /^[ \t]+[a-z_$][\w$]*\s*:/iu.test(text.slice(end))
    || value === 'async' && /^[ \t]+\(/u.test(text.slice(end))
    || /^\$\{[\w$.]+\([^{}]*\)\}$/u.test(value) || value === '()';
}
function basicPair(value: string) {
  try { return /^[^:\r\n]+:[^\r\n]+$/u.test(atob(value)); } catch { return false; }
}
/** Keep raw candidates until the stream can decide whether a partial expression is a credential. */
export function* recordMatches(text: string, rule: typeof RECORD[number], live = false) {
  const { row, record, wrapped } = rule;
  let through = 0;
  for (const match of text.matchAll(record)) {
    if (match.index < through) continue;
    const prefix = row.replacement.startsWith('$1') ? match[1]!.length : 0;
    const start = match.index + prefix, value = match[0].slice(prefix);
    let end = match.index + match[0].length, mask = true;
    if (row.id === 'private-key-block') {
      // A literal marker in documentation has no body.
      mask = /^(?:[ \t]*(?:\r?\n|\\[rn])|[A-Za-z0-9+/])/u.test(text.slice(end));
      if (mask) end = through = privateKeyEnd(text, end);
    } else if (row.id === 'basic-token') mask = basicPair(value);
    else if (row.id === 'password' && yamlBlock.test(value)) {
      end = through = blockEnd(text, start, end);
    } else {
      if (row.id === 'password' || row.id === 'key-value') {
        mask = /\n\s*\n/u.test(match[1]!) || !ordinaryAssignment(text, value, end, /^token\b/iu.test(match[0]));
      }
      end = recordEnd(text, end, wrapped, value, live);
    }
    if (row.id.startsWith('password-') && text[match.index - 1] === match[1]!.at(-1) && !/["']\s*:/u.test(match[1]!)) mask = false;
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
/** Project keys and string values before encoding. JSON delimiters never enter a field's match. */
export function redactJsonFields(input: unknown, project: (text: string) => string, key = ''): unknown {
  if (typeof input === 'string') return maskField(key, input, project);
  if (Array.isArray(input)) return input.map(value => redactJsonFields(value, project));
  if (input && typeof input === 'object') return Object.fromEntries(Object.entries(input)
    .map(([name, value]) => [project(name), redactJsonFields(value, project, name)]));
  return input;
}
/** A file or tool text may itself be JSON. Keep formatting, escapes and duplicate keys outside changed scalars. */
export function redactForRecord(text: string, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS, live = false): string {
  if (/^\s*[[{"]/u.test(text) && /[\]}"]\s*$/u.test(text)) {
    try { JSON.parse(text); } catch { return redactPlain(text, known, live); }
    const whole = known.spans(text).find(span => span.start === 0 && span.end === text.length);
    if (whole) return JSON.stringify(whole.label);
    let field = '';
    const project = (part: string) => redactForRecord(part, known, live);
    return text.replace(/"(?:[^"\\]|\\.)*"|[{}[\]]|[-+.\w]+/gu, (token: string, offset: number) => {
      if (!token.startsWith('"')) {
        const hide = fieldKey.test(field) && /^[-\d]/u.test(token);
        field = '';
        if (hide) return JSON.stringify(REDACTION_TABLE.knownLabel.anonymous);
        return known.spans(token).length ? JSON.stringify(project(token)) : token;
      }
      const value = JSON.parse(token) as string;
      const key = /^\s*:/u.test(text.slice(offset + token.length));
      const safe = key ? project(value) : maskField(field, value, project);
      field = key ? value : '';
      return safe === value ? token : JSON.stringify(safe);
    });
  }
  const result = redactPlain(text, known, live);
  return result !== text && /^\s*-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?\s*$/u.test(text) ? JSON.stringify(result) : result;
}
/** Derived record text only: recordSource keeps legacy record coverage (Bearer); counters/standing use source (jwt's is linear, SEC-6/6b F39).
 * Merge original-text coverage before replacing. This snapshot's generated labels retain attribution without
 * exempting any pattern coverage or raw known value, including literal marker lookalikes. */
function redactPlain(text: string, known: KnownSecretSnapshot, live = false): string {
  const spans: { start: number; end: number; labels: string[] }[] = known.recordSpans(text).map(match => ({ start: match.start, end: match.end, labels: [match.label] }));
  for (const rule of RECORD) for (const { start, end, mask, suffix } of recordMatches(text, rule, live)) {
    if (mask) spans.push({ start, end: end - suffix, labels: [] });
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: typeof spans = [];
  for (const span of spans) {
    const previous = merged.at(-1);
    if (previous && span.start < previous.end) { previous.end = Math.max(previous.end, span.end); previous.labels.push(...span.labels); }
    else merged.push({ ...span, labels: [...span.labels] });
  }
  let cursor = 0, out = '';
  for (const span of merged) {
    out += text.slice(cursor, span.start) + (span.labels.length ? [...new Set(span.labels)].join('') : REDACTION_TABLE.knownLabel.anonymous);
    cursor = span.end;
  }
  return out + text.slice(cursor);
}
/** Unknown credential-shaped text stays byte-for-byte visible in decision mode; counts contain no values. */
export function redactForDecision(text: string, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS): RedactionResult {
  const result = known.apply(text, part => part);
  return Object.freeze({ text: result.text, knownMatches: result.matches, patternMatches: patterns(text) });
}
export function hasSecret(text: string, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS): boolean {
  return known.apply(text, part => part).matches > 0 || COMPILED.some(row => row.test.test(text));
}
