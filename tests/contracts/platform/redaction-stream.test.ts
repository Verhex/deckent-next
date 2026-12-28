import { describe, expect, it } from 'vitest';
import { workerRedactForRecord, workerSnapshotKnownSecrets } from '#adapters/core/native-connection/index.js';
import { EMPTY_RECORD_STREAM, feedRecordStream, finishRecordStream, previewRecordStream, RECORD_STREAM_LOOKBACK,
  redactForRecord, redactForDecision, recordTextField, snapshotKnownSecrets, terminalLineEnd, terminalSafeText } from '#platform/index.js';

const VALUE = 'w12-Fictitious.Q7x8Y9z0', MULTILINE = 'w12-first-line\nsecond-line-012345';
const known = snapshotKnownSecrets([{ name: 'W12', value: VALUE }, { name: 'MULTILINE', value: MULTILINE }]);
function assertNoFragments(text: string, value: string) {
  for (const line of value.split('\n')) for (let at = 0; at + 5 <= line.length; at++) expect(text).not.toContain(line.slice(at, at + 5));
}
function stream(parts: string[], snapshot = known, prepare = (text: string) => text) {
  let state = EMPTY_RECORD_STREAM, committed = '';
  for (const part of parts) {
    const next = feedRecordStream(state, part, snapshot, prepare); state = next.state; committed += next.text;
    expect(state.held.length).toBeLessThanOrEqual(RECORD_STREAM_LOOKBACK);
    for (const value of [VALUE, MULTILINE]) assertNoFragments(committed + previewRecordStream(state, snapshot, prepare), value);
  }
  return committed + finishRecordStream(state, snapshot, prepare);
}
describe('bounded record stream boundary', () => {
  it.each([VALUE, MULTILINE, VALUE.slice(0, 10)+'\n'+VALUE.slice(10), VALUE.slice(0, 5)+'\r\n'+VALUE.slice(5)])('masks every two-chunk split of %s before any irreversible write or live preview', value => {
    const text = `visible before ${value} visible after\n`;
    for (let cut = 0; cut <= text.length; cut++) expect(stream([text.slice(0, cut), text.slice(cut)])).toBe(redactForRecord(text, known));
    expect(stream([...text])).toBe(redactForRecord(text, known));
  });
  it.each(['sk-w12Fictional0123456789', 'Bearer w12Fictional0123456789', 'API_KEY = w12Fictional0123456789',
    'Bearer\nw12Fictional0123456789', 'password\n=\nw12Fictional0123456789', 'https://user:w12Fictional0123456789@example.invalid/p',
    'AKIAABCDEFGHIJKLMNOP', 'eyJfictional.payload.signature'])('masks unknown credential atoms/headers across every split: %s', text => {
    const input = `before ${text} after\n`, empty = snapshotKnownSecrets([]);
    for (let cut = 0; cut <= input.length; cut++) {
      let state = EMPTY_RECORD_STREAM, committed = '';
      for (const part of [input.slice(0, cut), input.slice(cut)]) {
        const next = feedRecordStream(state, part, empty); state = next.state; committed += next.text;
        const visible = committed + previewRecordStream(state, empty);
        for (const fragment of ['Fictional', '0123456789', 'ABCDE', 'fictional', 'payload', 'signature']) expect(visible).not.toContain(fragment);
      }
      expect(committed + finishRecordStream(state, empty)).toBe(redactForRecord(input));
    }
  });
  it('covers line-wrapped known records while keeping DECISION byte-exact and snapshots opaque', () => {
    const wrapped = VALUE.slice(0, 10)+'\n'+VALUE.slice(10);
    expect(redactForRecord(wrapped, known)).toBe('‹secret:W12›');
    expect(workerRedactForRecord(wrapped, workerSnapshotKnownSecrets([{ name: 'W12', value: VALUE }]))).toBe('‹secret:W12›');
    expect(redactForDecision(wrapped, known).text).toBe(wrapped);
    expect(JSON.stringify(known)).toBe('{}');
  });
  it('preserves normal text, newline commits, Unicode, and field/call isolation', () => {
    const plain = 'Hello 🙂 世界\n```ts\nconst a = 1;\n```\n';
    expect(stream([...plain])).toBe(plain);
    const partial = feedRecordStream(EMPTY_RECORD_STREAM, VALUE.slice(0, 10), known);
    assertNoFragments(partial.text + finishRecordStream(partial.state, known), VALUE);
    expect(stream(['different field\n'])).toBe('different field\n');
  });
  it('withholds oversized unresolved text and every later chunk through end, retaining bounded state', () => {
    const long = 'W'.repeat(RECORD_STREAM_LOOKBACK * 3), snapshot = snapshotKnownSecrets([{ name: 'LONG', value: long }]);
    let state = EMPTY_RECORD_STREAM, out = '';
    for (const part of [long.slice(0, RECORD_STREAM_LOOKBACK), long.slice(RECORD_STREAM_LOOKBACK), 'suffix ordinary\n']) {
      const next = feedRecordStream(state, part, snapshot); state = next.state; out += next.text;
      expect(state.held.length).toBeLessThanOrEqual(RECORD_STREAM_LOOKBACK);
      expect(out + previewRecordStream(state, snapshot)).not.toContain('WWWWW');
    }
    expect(state).toEqual({ held: '', withheld: true }); expect(out + finishRecordStream(state, snapshot)).toBe('[REDACTED]');
    expect(feedRecordStream(EMPTY_RECORD_STREAM, VALUE.slice(0, 5)+'\r'.repeat(10_000), known).state.withheld).toBe(true);
    expect(stream(['visible ', 'sk-'+ 'q'.repeat(RECORD_STREAM_LOOKBACK * 3), ' more\n'])).toBe('visible [REDACTED]');
  });
  it('handles overlapping/repeating known suffixes and split controls without releasing raw fragments', () => {
    const repeated = snapshotKnownSecrets([{ name: 'REPEAT', value: 'abcabc' }, { name: 'OVERLAP', value: 'bcabc-tail' }]);
    const input = 'abcabc-tail ';
    expect(stream([...input], repeated)).not.toContain('abcabc');
    const withEscape = VALUE.slice(0, 10) + '\u001b]0;hidden\n\u0007' + VALUE.slice(10) + '\n';
    const crlfValue = 'CRLF-known-first\r\nsecond-012345', crlfKnown = snapshotKnownSecrets([{ name: 'CRLF', value: crlfValue }]);
    for (let cut = 0; cut <= crlfValue.length; cut++) {
      const first = feedRecordStream(EMPTY_RECORD_STREAM, crlfValue.slice(0, cut), crlfKnown, terminalSafeText);
      assertNoFragments(first.text + previewRecordStream(first.state, crlfKnown, terminalSafeText), crlfValue);
      const last = feedRecordStream(first.state, crlfValue.slice(cut), crlfKnown, terminalSafeText);
      expect(first.text + last.text + finishRecordStream(last.state, crlfKnown, terminalSafeText)).toBe('‹secret:CRLF›');
    }
    for (let cut = 0; cut <= withEscape.length; cut++) expect(stream([withEscape.slice(0, cut), withEscape.slice(cut)], known, terminalSafeText)).toBe('‹secret:W12›\n');
  });
});

/** One field fed in `parts` with a tool step after each index of `tools`; the retained text is read before `finish`, as the driver does. */
function toolField(parts: readonly string[], tools: ReadonlySet<number>, prepare?: (text: string) => string) {
  let shown = ''; const field = recordTextField(known, text => { shown += text; }, prepare, prepare && terminalLineEnd), atTool: string[] = [];
  parts.forEach((part, index) => { field.push(part); if (tools.has(index)) { field.settle(); atTool.push(shown); } });
  const kept = field.text(); field.finish();
  return { shown, kept, atTool };
}
/** The filter without any tool step (the main line's algorithm): a tool step may only show text earlier, never change it. */
function plainField(parts: readonly string[], prepare?: (text: string) => string) {
  let state = EMPTY_RECORD_STREAM, shown = '';
  for (const part of parts) { const fed = feedRecordStream(state, part, known, prepare, prepare && terminalLineEnd); state = fed.state; shown += fed.text; }
  return shown + finishRecordStream(state, known, prepare);
}
/** Every two- and three-piece split (empty pieces included) and single characters, with tool steps at every boundary or at the first only. */
function* arrivals(text: string): Generator<readonly [readonly string[], ReadonlySet<number>]> {
  const singles = [...text]; yield [singles, new Set(singles.keys())];
  for (let at = 0; at < singles.length; at++) yield [singles, new Set([at])];
  for (let first = 0; first <= text.length; first++) {
    yield [[text.slice(0, first), text.slice(first)], new Set([0])];
    for (let second = first; second <= text.length; second += 3) for (const tools of [[0], [0, 1], [0, 1, 2]]) yield [[text.slice(0, first), text.slice(first, second), text.slice(second)], new Set(tools)];
  }
}
describe('N1 2026-12-28: a tool step between the pieces of one text field', () => {
  let seed = 20_261_228; const next = (size: number) => { seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff; return (seed >> 8) % size; };
  const words = ['Örnek:', '// açıklama', '/', '//', '://', ':', ' ', '\n', '\n\n', '    if (x) {', '\treturn y;', 'ığüşöç.', 'İstanbul,', '`a.ts`.', '**önemli.**', '…', '(https:', '- ', '| a | b |', '😀.', 'x', '=', '1.', 'eyJ', 'sk', '\r\n'];
  const random = Array.from({ length: 40 }, () => Array.from({ length: 1 + next(7) }, () => words[next(words.length)]!).join(''));
  const ordinary = ['Örnek:// açıklama', 'Örnek:\n    if (x) {\n\treturn 1;\n    }', 'Dizin:/', 'Dizin:/ev/a.', 'Bakıyorum: https://example.invalid/a.', 'edeceğim.  Şimdi', 'a.b.c.', 'Son.', ...random];
  it.each(ordinary)('shows and keeps ordinary text unchanged: %j', text => {
    for (const [parts, tools] of arrivals(text)) {
      const got = toolField(parts, tools), plain = plainField(parts);
      expect(got.kept).toBe(text); expect(got.shown, JSON.stringify([parts, [...tools]])).toBe(plain);
      if (redactForRecord(text, known) === text) expect(got.shown).toBe(text);
    }
  });
  const PEM = '-----BEGIN PRIVATE KEY-----\nTESTFictionalKEY0123456789\n-----END PRIVATE KEY-----';
  it.each(['Basic dTpGaWN0aW9uYWwwMTIz', 'Bearer w12.Fictional0123456789', 'Bearer\nw12Fictional0123456789', 'sk-w12Fictional0123456789.', 'eyJfictional.payload.signature', PEM, 'API_KEY = w12.Fictional0123456789',
    'https://user:w12.Fictional0123456789@example.invalid/p', 'AKIAABCDEFGHIJKLMNOP', 'ghp_Fictional0123456789', 'password: Fictional0123456789', 'Authorization: Bearer Fictional0123456789', '"token": "Fictional0123456789"', VALUE, MULTILINE])('shows no more of a credential than the filter without tool steps, at any time: %j', text => {
    const input = `önce: ${text} sonra.`, safe = redactForRecord(input, known);
    for (const [parts, tools] of arrivals(input)) {
      const got = toolField(parts, tools), plain = plainField(parts);
      expect(got.kept).toBe(input); expect(got.shown, JSON.stringify([parts, [...tools]])).toBe(plain);
      for (const early of got.atTool) expect(plain.startsWith(early)).toBe(true);
      if (safe !== input) for (const fragment of ['Fictional', '0123456789', 'ABCDEFG', 'payload', 'signature', 'Q7x8', 'second-line']) expect(got.shown).not.toContain(fragment);
    }
  });
  it('shows the sentence end at the tool, and holds what may still become a credential', () => {
    const early = (text: string, prepare?: (value: string) => string) => toolField([text, ' x'], new Set([0]), prepare).atTool[0];
    for (const end of ['edeceğim.', 'bakalım:', '`known-limits.md`.', '**önemli.**']) expect(early(`kontrol ${end}`)).toBe(`kontrol ${end}`);
    for (const end of ['AK', 's', 'sk-w12', 'kontrol', 'TOKEN=w12.', 'eyJabc.', 'https://user:', VALUE.slice(0, 5), VALUE.slice(0, 15), 'w12-first-line']) expect(early(`see ${end}`), end).toBe('see ');
    for (const open of ['Bearer', 'Bearer w12.', 'password =']) expect(early(open), open).toBe('');
    expect(early('x.\u001b]0;open.', terminalSafeText)).toBe('');
  });
});
