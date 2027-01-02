import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { workerRedactForRecord, workerSnapshotKnownSecrets } from '#adapters/core/native-connection/index.js';
import { EMPTY_RECORD_STREAM, feedRecordStream, finishRecordStream, openMatch, previewRecordStream, RECORD_STREAM_LOOKBACK,
  redactWorkText, redactForDiagnostic, redactForRecord, redactJsonFields, hasDistributionAssignment, redactForDecision, recordTextField, snapshotKnownSecrets, terminalLineEnd, terminalSafeText } from '#platform/index.js';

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
  it('covers invisible separators at original offsets while keeping unrelated Unicode intact', () => {
    const controls = '\u200B\u200C\u200D\u2060\uFEFF\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069';
    const side = '👩‍💻 أهلاً بكم', split = VALUE.slice(0, 9) + controls + VALUE.slice(9), input = side + split + side;
    expect(redactWorkText(input, known)).toBe(side + '[REDACTED]' + side);
    expect(redactForDecision(input, known).text).toBe(side + '‹secret:W12›' + side);
    expect(workerRedactForRecord(input, workerSnapshotKnownSecrets([{ name: 'W12', value: VALUE }]))).toBe(side + '‹secret:W12›' + side);
    expect(stream([...input])).toBe(side + '‹secret:W12›' + side);
  });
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
  it('masks unregistered credentials before every preview, through CRLF, chunk and tool boundaries', () => {
    const body = btoa(['Fictitious', 'fixture'].join(':')), mask = '[REDACTED]';
    for (const [input, expected] of [
      [`Authorization: Basic\r\n${body}`, 'Authorization: Basic\r\n' + mask],
      [`Basic ${body}`, 'Basic ' + mask],
      [`password: ${body}`, 'password: ' + mask],
      [`"password": "${body} with spaces"`, `"password": "${mask}"`],
      [`${['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ')}\r\n${body}\n${body}\n-----END RSA PRIVATE KEY-----`, mask],
    ] as const) {
      const text = 'before ' + input + ' after\n', safe = 'before ' + expected + ' after\n';
      expect.soft(redactForRecord(text)).toBe(safe);
      for (let i = 0; i <= text.length; i++) {
        const first = feedRecordStream(EMPTY_RECORD_STREAM, text.slice(0, i));
        const preview = first.text + previewRecordStream(first.state);
        expect(preview).not.toContain(body.slice(0, 4));
        const last = feedRecordStream(first.state, text.slice(i));
        expect(first.text + last.text + finishRecordStream(last.state)).toBe(safe);
      }
      expect(toolField([...text], new Set([...text].keys())).shown).toBe(safe);
      expect(redactForDecision(text).text).toBe(text);
    }
  });
  it('keeps a wrapped value private at each split and stops at a separate field or prose', () => {
    const body = btoa(['Fictitious', 'fixture'].join(':'));
    for (const header of ['Authorization: Basic ', 'password: ']) {
      for (let cut = 1; cut < body.length; cut++) {
        const input = header + body.slice(0, cut) + '\r\n' + body.slice(cut);
        let state = EMPTY_RECORD_STREAM, shown = '';
        for (const part of input) {
          const step = feedRecordStream(state, part); state = step.state; shown += step.text;
          const preview = shown + previewRecordStream(state);
          expect(preview).not.toContain(body.slice(0, 4));
          if (body.length - cut >= 4) expect(preview).not.toContain(body.slice(cut, cut + 4));
        }
        expect(shown + finishRecordStream(state)).toBe(header + '[REDACTED]');
      }
      const after = '\nNext line\nStatus: OK';
      expect(stream([...(header + body + after)])).toBe(header + '[REDACTED]' + after);
    }
  });
  it('protects standalone continuation lines even without a digit or mixed case', () => {
    for (const [header, value] of [['password: ', ['fic', 'tional'].join('')], ['password: ', ['uydurma', 'Şifre'].join('')], ['password: ', ['first', 'second'].join('\n')], ['Authorization: Basic ', ['T', 'pi'].join('')]] as const) {
      const text = header + 'Y\r\n' + value + '\r\nStatus: OK', expected = header + '[REDACTED]\r\nStatus: OK';
      let state = EMPTY_RECORD_STREAM, shown = '';
      for (const part of text) {
        const step = feedRecordStream(state, part); state = step.state; shown += step.text;
        for (const line of value.split('\n')) expect(shown + previewRecordStream(state)).not.toContain(line);
      }
      expect(redactForRecord(text)).toBe(expected);
      expect(shown + finishRecordStream(state)).toBe(expected);
    }
  });
  it('handles repeated unclosed blocks and escaped quoted values within the stream bound', () => {
    const start = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ') + '\n', many = start.repeat(20_000);
    expect(redactForRecord(many)).toBe('[REDACTED]');
    const repeated = feedRecordStream(EMPTY_RECORD_STREAM, many);
    expect(repeated.state.held.length).toBeLessThanOrEqual(RECORD_STREAM_LOOKBACK);
    expect(repeated.text + finishRecordStream(repeated.state)).toBe('[REDACTED]');
    expect(redactForRecord('password: "' + '\\'.repeat(400_000))).toBe('password: "[REDACTED]');
    expect(redactForRecord('before ' + start + 'abc\n-----END PRIVATE KEY----- after ' + start + 'def')).toBe('before [REDACTED] after [REDACTED]');
  });
  it('preserves type annotations, documentation, empty fields and ordinary sentences', () => {
    for (const text of ['password: string;', 'password: string | null', 'password: ...', 'password: " "', 'password: <your-password>', 'password: ${PASSWORD}', 'password: example',
      "'password: ', next", 'password: ""', 'password:  \nnext: value', 'password: ', 'Basic authentication', 'Basic example', 'Basic auth', 'Basic base64(user:pass)', ['-----BEGIN', 'PRIVATE KEY-----'].join(' ')]) {
      expect(redactForRecord(text)).toBe(text); expect(stream([...text])).toBe(text);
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
  it('withholds only an oversized value and resumes with bounded state', () => {
    const long = 'W'.repeat(RECORD_STREAM_LOOKBACK * 3), snapshot = snapshotKnownSecrets([{ name: 'LONG', value: long }]);
    let state = EMPTY_RECORD_STREAM, out = '';
    for (const part of [long.slice(0, RECORD_STREAM_LOOKBACK), long.slice(RECORD_STREAM_LOOKBACK), 'suffix ordinary\n']) {
      const next = feedRecordStream(state, part, snapshot); state = next.state; out += next.text;
      expect(state.held.length).toBeLessThanOrEqual(RECORD_STREAM_LOOKBACK);
      expect(out + previewRecordStream(state, snapshot)).not.toContain('WWWWW');
    }
    expect(state.withheld).toBe(false); expect(out + finishRecordStream(state, snapshot)).toBe('[REDACTED]suffix ordinary\n');
    expect(feedRecordStream(EMPTY_RECORD_STREAM, VALUE.slice(0, 5)+'\r'.repeat(10_000), known).state.withheld).toBe(true);
    expect(stream(['visible ', 'sk-'+ 'q'.repeat(RECORD_STREAM_LOOKBACK * 3), ' more\n'])).toBe('visible [REDACTED] more\n');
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
/** The rule of every case: the field may close after any prefix of the text, with tool steps anywhere up to that very end, and the output is
 * the one without tool steps; nothing shown at a tool is ever outside it. */
function expectSameAsWithoutTools(text: string, prepare?: (value: string) => string) {
  for (let end = 0; end <= text.length; end++) {
    const check = (parts: readonly string[], tools: readonly number[], plain: string) => {
      const got = toolField(parts, new Set(tools), prepare), why = JSON.stringify([parts, tools]);
      expect(got.kept, why).toBe(text.slice(0, end)); expect(got.shown, why).toBe(plain);
      for (const early of got.atTool) expect(plain.startsWith(early), why).toBe(true);
    };
    for (let cut = 0; cut <= end; cut++) {
      const parts = [text.slice(0, cut), text.slice(cut, end)], plain = plainField(parts, prepare);
      check(parts, [0], plain); check(parts, [0, 1], plain);
    }
    const singles = [...text.slice(0, end)]; check(singles, [...singles.keys()], plainField(singles, prepare));
  }
}
describe('N1 2026-12-28: a tool step between the pieces of one text field', () => {
  let seed = 20_261_228; const next = (size: number) => { seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff; return (seed >> 8) % size; };
  const words = ['Örnek:', '// açıklama', '/', '//', '://', ':', ' ', '\n', '\n\n', '    if (x) {', '\treturn y;', 'ığüşöç.', 'İstanbul,', '`a.ts`.', '**önemli.**', '…', '(https:', '- ', '| a | b |', '😀.', 'x', '=', '1.', 'eyJ', 'sk', '\r\n'];
  const random = Array.from({ length: 40 }, () => Array.from({ length: 1 + next(7) }, () => words[next(words.length)]!).join(''));
  const ordinary = ['Örnek:// açıklama', 'Örnek:\n    if (x) {\n\treturn 1;\n    }', 'Dizin:/', 'Dizin:/ev/a.', 'Bakıyorum: https://example.invalid/a.', 'edeceğim.  Şimdi', 'a.b.c.', 'Son.', ...random];
  it.each(ordinary)('shows and keeps ordinary text unchanged: %j', text => {
    expectSameAsWithoutTools(text); expectSameAsWithoutTools(text, terminalSafeText);
    for (const [parts, tools] of arrivals(text)) {
      const got = toolField(parts, tools), plain = plainField(parts);
      expect(got.kept).toBe(text); expect(got.shown, JSON.stringify([parts, [...tools]])).toBe(plain);
      if (redactForRecord(text, known) === text) expect(got.shown).toBe(text);
    }
  });
  const PEM = '-----BEGIN PRIVATE KEY-----\nTESTFictionalKEY0123456789\n-----END PRIVATE KEY-----';
  it.each(['Basic dTpGaWN0aW9uYWwwMTIz', 'Bearer w12.Fictional0123456789', 'Bearer\nw12Fictional0123456789', 'sk-w12Fictional0123456789.', 'eyJfictional.payload.signature', PEM, 'API_KEY = w12.Fictional0123456789',
    'https://user:w12.Fictional0123456789@example.invalid/p', 'AKIAABCDEFGHIJKLMNOP', 'ghp_Fictional0123456789', 'password: Fictional0123456789', 'Authorization: Bearer Fictional0123456789', '"token": "Fictional0123456789"', VALUE, MULTILINE])('shows no more of a credential than the filter without tool steps, at any time: %j', text => {
    expectSameAsWithoutTools(text); expectSameAsWithoutTools(`önce: (${text}.`);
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
    for (const end of ['AK', 's', 'sk-w12', 'kontrol', 'TOKEN=w12.', 'eyJabc.', 'https://user:w12.', VALUE.slice(0, 5), VALUE.slice(0, 15), 'w12-first-line']) expect(early(`see ${end}`), end).toBe('see ');
    for (const open of ['Bearer', 'Bearer w12.', 'password =']) expect(early(open), open).toBe('');
    expect(early('x.\u001b]0;open.', terminalSafeText)).toBe('');
  });

  type Row = { id: string; source: string; recordSource?: string; flags: string; replacement?: string };
  const table = JSON.parse(readFileSync(new URL('../../../src/platform/core/redaction/internal/patterns.json', import.meta.url), 'utf8')) as Record<'patterns' | 'recordPatterns' | 'gatePatterns' | 'diagnosticPatterns', Row[]>;
  /** Texts the row's own expression matches, made from that expression: a row added to the table is covered without touching this test. */
  function samples(row: Row, count = 12): string[] {
    const source = row.recordSource ?? row.source, flags = row.flags.replace('g', ''), pool = [...'aB7_-./+=~@:;,!Q z"\n'];
    const make = (): string => {
      let at = 0;
      const all = (): string => {
        const options = [''];
        while (at < source.length && source[at] !== ')') {
          const from = at;
          if (source[at] === '|') { at++; options.push(''); continue; }
          let one: () => string;
          if (source[at] === '(') {
            const kind = /^\((?:\?(?:<?[=!]|:))?/u.exec(source.slice(at))![0]; at += kind.length; const start = at;
            all(); const end = at++; one = /[=!]$/u.test(kind) ? () => '' : () => { const back = at; at = start; const text = all(); at = back; return text; };
            void end;
          } else {
            const atom = /^(?:\\x[\da-f]{2}|\\.|\[(?:\\.|[^\]\\])*\]|[^])/iu.exec(source.slice(at))![0]; at += atom.length;
            if (/^(?:\\[bB]|[\^$])$/u.test(atom)) continue;
            const literal = /^\\?[^]$/u.test(atom) && !/^(?:\\[a-z]|\.)$/iu.test(atom) ? atom.at(-1)! : null, fits = literal ? [] : pool.filter(char => new RegExp(`^${atom}$`, flags).test(char));
            one = () => literal ?? fits[next(fits.length)] ?? '';
          }
          const quantifier = /^(?:([*+?])|\{(\d+)(?:,(\d*))?\})\??/u.exec(source.slice(at)); at += quantifier?.[0].length ?? 0;
          const least = !quantifier ? 1 : quantifier[2] ? Number(quantifier[2]) : quantifier[1] === '+' ? 1 : 0, extra = !quantifier ? 0 : quantifier[1] === '?' || quantifier[3] === undefined && quantifier[2] ? Number(quantifier[1] === '?') : 6;
          for (let left = least + next(extra + 1); left > 0; left--) options[options.length - 1] += one();
          expect(at).toBeGreaterThan(from);
        }
        return options[next(options.length)]!;
      };
      return all();
    };
    const found = new Set<string>();
    for (let tries = 0; tries < 6_000 && found.size < count; tries++) { const text = make(); if (new RegExp(source, flags).exec(text)?.[0] === text) found.add(text); }
    return [...found];
  }
  const EXTRA: Row[] = [ // Shapes a later row may bring: an address, a random run with punctuation, a password with punctuation.
    { id: 'email', source: '[\\w.!+-]+@[\\w.-]+', flags: 'gi', replacement: '[REDACTED]' }, { id: 'random run', source: '[A-Za-z0-9.,:;!?/+=-]{24,}', flags: 'g', replacement: '[REDACTED]' },
    { id: 'colon password', source: '(\\bpass(?:word)?:)(?!//)\\S{6,}', flags: 'gi', replacement: '$1[REDACTED]' }, { id: 'any url', source: '\\b[a-z]+://\\S+', flags: 'gi', replacement: '[REDACTED]' }];
  it.each([...table.patterns, ...table.recordPatterns, ...table.gatePatterns, ...table.diagnosticPatterns, ...EXTRA].map(row => [row.id, row] as const))('table row %s: a tool step at any point shows nothing the filter alone would not', (_id, row) => {
    const open = openMatch({ ...row, replacement: row.replacement ?? '' }), found = samples(row); expect(found.length).toBeGreaterThan(0);
    for (const text of found) {
      expectSameAsWithoutTools(text);
      const match = new RegExp(row.recordSource ?? row.source, row.flags.replace('g', '')).exec(text)!, masked = row.replacement?.startsWith('$1') ? match[1]!.length : 0;
      // Whatever part of the masked value has arrived, the word is known to be open.
      for (let cut = masked + 1; cut < text.length; cut++) expect(open(text.slice(0, cut)), JSON.stringify(text.slice(0, cut))).toBe(true);
      for (const input of [text, `Bak: ${text} son.`]) for (let cut = 0; cut <= input.length; cut++) for (const parts of [[input.slice(0, cut), input.slice(cut)], [input.slice(0, cut), ...input.slice(cut)]]) {
        const got = toolField(parts, new Set([0])), plain = plainField(parts);
        expect(got.kept).toBe(input); expect(got.shown, JSON.stringify(parts)).toBe(plain); expect(plain.startsWith(got.atTool[0]!)).toBe(true);
      }
    }
  });
  it.each(['eyJ.', 'eyJ:', 'x-eyJ.', 'eyJa..', 'sk-.', 'AKIA.', 'https://u:.', 'ghp_.', '(eyJ.)', '"eyJ,"'])('a cut credential start that the field end masks is not shown at the tool: %s', text => {
    expectSameAsWithoutTools(text); expectSameAsWithoutTools(`${text}abc.def.ghi son.`);
  });
  it('an expression the check cannot read never lets a word out', () => {
    for (const source of ['(a)\\1', '(?<name>a)', 'a(', '\\k<x>']) expect(openMatch({ source, flags: '', replacement: '' })('edeceğim.')).toBe(true);
    for (const row of [...table.patterns, ...table.recordPatterns]) expect(openMatch({ ...row, replacement: row.replacement! })('edeceğim.'), row.id).toBe(false);
  });
});

it('preserves subsequent lines after unfinished values in records and streams', () => {
  const rest = '\n(cut)\n' + 'Next line of the answer.\n'.repeat(265);
  for (const word of ['Done', 'Step1']) {
    const body = ('\n' + word).repeat(1200), head = ['pass', 'word: '].join('') + ['fake', '123'].join('');
    expect(plainField([head, body])).toBe('password: [REDACTED]' + body);
    expect(redactForRecord(head + body)).toBe('password: [REDACTED]' + body);
  }
  for (const head of ["password: '" + ['a', 'bc'].join(''), 'password: "' + ['a', 'bc'].join(''), ['-----BEGIN', 'PRIVATE KEY-----'].join(' ') + '\n' + btoa(['ABC', 'DEF'].join(''))]) {
    expect.soft(redactForRecord(head + rest).endsWith(rest), head).toBe(true);
    expect.soft(plainField([head, rest]).endsWith(rest), head).toBe(true);
  }
});
it('keeps ordinary code editable in records and streams', () => {
  const lines = ["keep(token) ? token : 'none'", 'token = getToken()', 'const nextToken = lexer.next()', 'Basic TypeScript', 'Basic HTTP', 'Basic 2026',
    ' * Documentation for an access token: the\n * encoded value.', 'token: "error.headless.request.token",', 'token: async () => {', 'const x = { ...a, token: t3, waitUntil: f };',
    'an unknown token: ${JSON.stringify(notification)}'];
  for (const key of ['password', 'dbPassword', 'token', 'api_key']) {
    for (const rhs of ['process.env.DB_PASSWORD', 'config.password', 'z.string().min(8)', 'hash(x)', 'true', 'false', 'null',
      '{ type: String }', '[String]', 'str', 'string', 'number', 'boolean', 'undefined', 'readonly string[]']) lines.push(key + ': ' + rhs);
  }
  expect(hasDistributionAssignment("token: '" + ['no', 'ne'].join('') + "'")).toBe(true);
  expect(lines.length).toBeGreaterThanOrEqual(40);
  for (const line of lines) {
    expect.soft(redactForRecord(line)).toBe(line);
    expect.soft(hasDistributionAssignment(line), line).toBe(false);
    expect.soft(plainField([...line])).toBe(line);
  }
});
it('preserves valid JSON and siblings for randomized keys, values and nested tool text', () => {
  const example = ['de', 'ger'].join(''), nested = JSON.stringify({ password: example }).replace(':', ': ');
  const parts = ['Enter password: ', "password: '" + ['a', 'bc'].join(''), 'password: "' + ['a', 'bc'].join(''), ['-----BEGIN', 'PRIVATE KEY-----'].join(' ') + '\n' + btoa(['ABC', 'DEF'].join('')) + '\n(cut)',
    'Bearer ' + ['te', 'st'].join(''), nested, 'Basic HTTP', '\r\n', '\t', 'λ🙂', '"', '\\', '\0', '},', '[]', VALUE];
  let seed = 289;
  const pick = () => parts[((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 16) % parts.length]!;
  for (let i = 0; i < 500; i++) {
    const text = pick() + pick() + pick() + String.fromCharCode(seed & 65535);
    const data = { [pick()]: [null, false, i, { text, password: example }], sibling: 'kept' };
    const encoded = JSON.stringify(data, null, i % 3);
    for (const result of [redactForRecord(encoded, known), JSON.stringify(redactJsonFields(data, part => redactForRecord(part, known)))]) {
      expect(JSON.parse(result).sibling).toBe('kept');
      expect(result).not.toContain(VALUE);
      expect(result).not.toContain(example);
    }
  }
  for (const raw of [['1234', '5678'].join(''), JSON.stringify({ value: ['secret', 'as', 'json'].join('-') })]) {
    const registered = snapshotKnownSecrets([{ name: null, value: raw }]);
    expect(JSON.parse(redactForRecord(raw, registered))).toBe('[REDACTED]');
  }
  expect(redactJsonFields({ text: nested }, redactForRecord)).toEqual({ text: '{"password": "[REDACTED]"}' });
});
it('leaves representative repository source, catalog, YAML and documentation byte-identical', () => {
  for (const file of ['src/engine/core/cancellation-delivery/internal/delivery-port.ts', 'src/composition/core/runs/internal/recover-cancellation.ts',
    'src/platform/core/i18n/locales/tr/monitor.json', '.github/ISSUE_TEMPLATE/config.yml', 'docs/known-limits.md']) {
    const text = readFileSync(new URL('../../../' + file, import.meta.url), 'utf8');
    expect(redactForRecord(text) === text, file).toBe(true);
  }
});
it('masks aliases, punctuation tails and indented block scalars before preview and distribution', () => {
  const fake = ['fa', 'ke'].join('');
  for (const input of ['db_password: ' + fake + ',TAIL', 'dbPassword: ' + fake + ';TAIL', 'passwd: ' + fake + '|TAIL', 'token: ' + fake + '<TAIL', 'api_key: ' + fake + '}TAIL',
    'password: |\n  ' + fake + '\n  TAIL', 'password: >-\r\n  ' + fake + ' TAIL', 'Proxy-Authorization: Basic ' + fake + 'TAIL', 'Basic ' + btoa(['user', 'TAIL'].join(':'))]) {
    const after = '\nNext line\nStatus: OK', text = input + after, safe = redactForRecord(text);
    expect(hasDistributionAssignment(input), input).toBe(true);
    expect(safe, input).toContain('[REDACTED]');
    expect(safe, input).not.toMatch(/fake|TAIL|dXNl/u);
    expect(safe.endsWith(after)).toBe(true);
    let state = EMPTY_RECORD_STREAM, shown = '';
    for (const part of text) {
      const step = feedRecordStream(state, part); state = step.state; shown += step.text;
      expect(shown + previewRecordStream(state), input).not.toMatch(/fake|TAIL|dXNl/u);
    }
    expect(shown + finishRecordStream(state), input).toBe(safe);
  }
  for (const text of ['password: true', 'password: z.string()', 'Basic HTTP', 'Basic ' + btoa('user')]) {
    expect(hasDistributionAssignment(text)).toBe(false);
    expect(redactForRecord(text)).toBe(text);
  }
});

// Golden coverage from a8c805f41: RECORD for assignments, Bearer and known numbers,
// DIAGNOSTIC for PEM and Basic. Require exact replacement even for one-character values.
describe('a8c805f41 coverage across every record split', () => {
  const mask = '[REDACTED]', pin = snapshotKnownSecrets([{ name: 'PIN', value: ['8374', '6291'].join('') }]);
  function check(text: string, expected: string, protectedFrom: number) {
    expect(redactForRecord(text, pin), text).toBe(expected);
    expect(workerRedactForRecord(text, pin), text).toBe(expected);
    for (let i = 0; i <= text.length; i++) {
      const first = feedRecordStream(EMPTY_RECORD_STREAM, text.slice(0, i), pin);
      const visible = first.text + previewRecordStream(first.state, pin);
      if (i > protectedFrom) expect(visible === mask || expected.startsWith(visible), text + ' at ' + i + ': ' + visible).toBe(true);
      const last = feedRecordStream(first.state, text.slice(i), pin);
      expect(first.text + last.text + finishRecordStream(last.state, pin), text + ' at ' + i).toBe(expected);
    }
  }
  it('covers prefixed PEM through its matching end and stops before the next record line', () => {
    const begin = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' '), end = '-----END RSA PRIVATE KEY-----', after = '\nNext line of output.';
    for (const prefix of ['12 | ', '12\t', '+', '- ', '> ', '# ', '// ', ' * ', '[12:34:56] ', '2026-12-29T03:10:02Z ', '2026-12-29 12:34:56 INFO ']) {
      const body = begin + '\r\n' + prefix + ['MIIxyz', 'ABC123=='].join('');
      for (const block of [body, body + '\nopaque ! lines\n' + prefix + end]) {
        expect(redactForDiagnostic(block + after)).toBe(mask + (block === body ? '' : after));
        check(block + after, mask + after, begin.length);
      }
    }
    check(begin + '\n-----END PRIVATE KEY-----\nopaque ! lines\n' + end + after, mask + after, begin.length);
  });
  it('covers env, shell, URL, header and literal-shaped values without the colon exceptions', () => {
    for (const [left, value, right] of [
      ['PASSWORD=', ['my', 'secret', 'pass'].join('.'), ''], ['tool --token=', ['abc', 'def'].join('.'), ' --more'], ['?secret=', ['fo', 'o'].join(''), '&ok=1'],
      ['token=', 'true', ''], ['password=', 'string', ''], ['token=', ['ab', 'c[0]'].join(''), ''], ['secret=', ['=x', 'yz'].join(''), ''],
      ['token = ', ['abc', 'def'].join('.'), ''], ['password = ', 'false', ''], ['token=', ['fo', 'o'].join(''), ' next word'],
      ['Authorization: Bearer ', ['abc', 'def'].join('.'), ''], ['Authorization: Basic ', btoa(['user', 'pass'].join(':')), ''],
    ] as const) check(left + value + right, left + mask + right, left.length);
    expect(redactForRecord('node_modules/pkg/token:/' + ['8374', '6291'].join(''), pin)).toBe('node_modules/pkg/token:/‹secret:PIN›');
    expect(redactForRecord('token:/' + ['abc', 'def'].join('.'))).toBe('token:[REDACTED]');
    for (const code of ['token = getToken()', 'const nextToken = lexer.next()', 'token = items[i]', 'const token = config.value',
      'if (token === other) {}', 'secret = true; capture.block()', 'token = await resolver(key)', 'token = new Foo()', 'type GlobToken = { kind: string }', 'node_modules/pkg/token:/ok']) {
      expect(redactForRecord(code)).toBe(code);
      expect(plainField([...code])).toBe(code);
    }
  });
  it('projects numeric secrets and array elements without changing unrelated types or token counts', () => {
    const data = { id: 83_746_291, password: ['ax', ['by', 73, 83_746_291]], token: 95, flag: false, tokens: 321, maxTokens: 456, token_count: 9 };
    const safe = { ...data, id: '‹secret:PIN›', password: [mask, [mask, mask, '‹secret:PIN›']], token: mask };
    expect(redactJsonFields(data, part => redactForRecord(part, pin))).toEqual(safe);
    expect(redactJsonFields([true, false, 42], part => part === 'true' ? mask : part)).toEqual([mask, false, 42]);
    for (const indent of [0, 2]) check(JSON.stringify(data, null, indent), JSON.stringify(safe, null, indent), 0);
  });
});

it('streams structured examples without losing the explanation or waiting for a document', () => {
  const pkg = (n: number, indent = 2) => JSON.stringify({ name: 'demo', dependencies: Object.fromEntries(
    Array.from({ length: n }, (_, i) => ['paket-' + i, '^' + i + '.0.0'])) }, null, indent);
  const tail = '\nSonraki açıklama burada. '.repeat(250);
  const examples = [pkg(200), pkg(800), pkg(900, 0), '```json\n' + pkg(200) + '\n```', 'const a = {\n  "a": 1, b: f()\n};',
    '[\n {"a": None},\n]', 'headers = {\n "Accept": "x", # yorum\n}', '{"i":1,"ad":"satır"}\n'.repeat(300)];
  for (const size of [1, 2, 3, 4, 5, 12, 64, 400]) {
    const text = examples.join(tail) + tail;
    let out = '', lag = 0;
    const field = recordTextField(snapshotKnownSecrets([]), part => { out += part; });
    for (let i = 0; i < text.length; i += size) {
      field.push(text.slice(i, i + size));
      lag = Math.max(lag, Math.min(text.length, i + size) - out.length);
    }
    field.finish();
    expect(out === text, size + ': ' + out.length + '/' + text.length).toBe(true);
    expect(lag).toBeLessThan(64);
  }
}, 30_000);

it('resumes at the end of an oversized credential and keeps the next field', () => {
  const value = ['fi', 'xture'].join('').repeat(900), after = '\nNext line of prose. '.repeat(320);
  const block = 'password: |\n  ' + (value.slice(0, 10) + ' more\n  ').repeat(300);
  const list = JSON.stringify({ password: [value + ' more', { ok: true }, 'two ' + value], ok: true });
  for (const text of [block + after, list]) expect(plainField(text.match(/[^]{1,64}/gu)!)).toBe(redactForRecord(text));
  for (const [left, right] of [['"password": "', '", "ok": true'], ['token=', '; echo done'], ["password: '", "' ok"]] as const) {
    const text = left + value + right + after;
    expect(plainField(text.match(/[^]{1,64}/gu)!)).toBe(left + '[REDACTED]' + right + after);
  }
});
it('distinguishes type and prose from assigned credentials and private diagnostics', () => {
  for (const line of ['token: Token', 'token: next.']) {
    expect.soft(redactForRecord(line)).toBe(line);
    expect.soft(plainField([...line])).toBe(line);
  }
  const line = 'const password = ' + ['my', 'secret', 'pass'].join('.');
  expect.soft(redactForRecord(line)).toBe('const password = [REDACTED]');
  expect.soft(plainField([...line])).toBe('const password = [REDACTED]');
  expect.soft(redactForDiagnostic('Basic ' + btoa('no-pair'))).toBe('[REDACTED]');
});
it('covers decorated PEM inside and beyond the lookahead and resumes at prose', () => {
  const begin = ['-----BEGIN', 'PRIVATE KEY-----'].join(' '), end = begin.replace('BEGIN', 'END');
  const body = '\napp[12]: ' + btoa('sample'.repeat(8)), after = '\nNext line of output.';
  for (const block of ['\nopaque line!' + body.repeat(140) + '\n' + end, body.repeat(260)]) {
    const input = begin + block + after;
    expect.soft(redactForRecord(input) === '[REDACTED]' + after).toBe(true);
    expect.soft(plainField(input.match(/[^]{1,64}/gu)!) === '[REDACTED]' + after).toBe(true);
  }
});
