import { StringDecoder } from 'node:string_decoder';
import type { Readable, Writable } from 'node:stream';
import { t, type Locale } from '#platform/index.js';
import { DECISION_TIMING } from '#surfaces/core/terminal-kit/index.js';
import { cells, graphemes } from '#surfaces/core/terminal-render/index.js';
import { lendHeldInput } from './input-hold.js';

type AnswerInput = Readable & { isRaw?: boolean; setRawMode?: (mode: boolean) => unknown };
const ENDS = ['end', 'close', 'error'] as const;
/** An escape sequence that is still waiting for its end (Esc alone, CSI, SS3 or a control string). */
const UNFINISHED = /(?:\u001b+(?:\[\[?[ -?]*|O\d*|[\]P_^X][^\u0007\u001b]*)?|\u009b[ -?]*)$/u; // eslint-disable-line no-control-regex
/** The note a question adds to its own line when earlier keys were discarded; a paged card reserves its width. */
export const earlyKeysNote = (locale: Locale): string => t('cli.answer.earlyKeys', {}, locale) + ' ';

/**
 * Writes one card with its question on a plain terminal and reads one typed line. This is the only reader from before the card's first character:
 * keys that were waiting, or arrive before the card and the question are written and `armMs` passed without a key, are discarded, never kept as an
 * answer. The question's last word (`y/N: `, `> `) is written only then, and answers begin when that write completed; keys during it are early too.
 * An escape sequence begun among those keys keeps the question closed until it ends or `escapeMs` pass; an end that arrives later still counts as
 * typed text, a deliberate limit (nothing tells it from a key).
 * Backspace and Ctrl+U edit the line. Any other control key, escape sequence or invisible character ends its chance to answer, so the text that
 * counts is always the text on the screen. A line counts once `drawnMs` passed after its Enter with nothing following it: pasted lines decide
 * nothing and are read to their end here, so none reaches the next question.
 * `closed`: Ctrl+C, Ctrl+D, end of input, cancellation, a failed write, a paste or a line that does not count; `expired`: `timeoutMs`, counted from the call. The terminal mode is restored.
 */
export function askAnswerLine(card: string, question: string, { input, output, locale, timeoutMs, signal }: Readonly<{ input: AnswerInput; output: Writable; locale: Locale;
  timeoutMs?: number; signal?: AbortSignal }>): Promise<Readonly<{ text: string }> | 'closed' | 'expired'> {
  if (signal?.aborted || input.readableEnded || input.destroyed) return Promise.resolve('closed');
  return new Promise(resolve => {
    const giveBack = lendHeldInput(input), raw = !input.isRaw && typeof input.setRawMode === 'function', decoder = new StringDecoder('utf8');
    const cut = question.search(/\S+\s*$/u), typed: string[] = [];
    let unfinished = '';
    let phase: 'writing' | 'quiet' | 'marking' | 'answer' | 'void' | 'entered' | 'pasted' = 'writing', early = false, noted = false, broken = false, quiet: NodeJS.Timeout | undefined, turn = 0, done = false;
    const finish = (value: Readonly<{ text: string }> | 'closed' | 'expired') => {
      if (done) return;
      done = true; clearTimeout(quiet); clearTimeout(limit);
      input.off('data', read); for (const event of ENDS) input.off(event, close);
      output.off('error', fail);
      signal?.removeEventListener('abort', close);
      if (raw) input.setRawMode!(false);
      input.pause(); giveBack();
      if (phase !== 'entered' && !broken) output.write('\n');
      resolve(value);
    };
    const close = () => finish('closed'), limit = timeoutMs === undefined ? undefined : setTimeout(() => finish('expired'), timeoutMs);
    /** Runs `then` after `ms` without input. Input that waited while the process was busy is read before it (timers, then input, then immediates). */
    const afterQuiet = (ms: number, then: () => void) => {
      const mine = ++turn; clearTimeout(quiet);
      quiet = setTimeout(() => setImmediate(() => { if (!done && mine === turn) then(); }), ms);
    };
    const fail = () => { broken = true; close(); };
    /** Writes `text`, then runs `then`. A failed write closes the question after the stream reported it (its `error` event has a listener until then). */
    const write = (text: string, then: () => void) => output.write(text, error => { if (error) setImmediate(fail); else if (!done) then(); });
    const arm = () => {
      phase = 'quiet'; if (early && !noted) { noted = true; output.write(earlyKeysNote(locale)); }
      early = false;
      afterQuiet(unfinished ? DECISION_TIMING.escapeMs : DECISION_TIMING.armMs, () => { phase = 'marking'; unfinished = ''; write(question.slice(cut), () => { if (early) { noted = false; arm(); } else phase = 'answer'; }); });
    };
    const erase = (count: number) => { const width = typed.splice(-count, count).reduce((sum, key) => sum + cells(key), 0); output.write('\b'.repeat(width) + ' '.repeat(width) + '\b'.repeat(width)); };
    const paste = () => { phase = 'pasted'; afterQuiet(DECISION_TIMING.armMs, close); };
    const read = (chunk: Buffer | string) => {
      const keys = decoder.write(Buffer.from(chunk as string));
      if (/[\u0003\u0004]/u.test(keys)) return close(); // eslint-disable-line no-control-regex
      if (phase === 'writing' || phase === 'quiet' || phase === 'marking') {
        early = true; unfinished = (UNFINISHED.exec(unfinished + keys)?.[0] ?? '').slice(0, 64); // its beginning is enough to recognize it
        if (phase === 'quiet') arm();
        return;
      }
      if ((phase !== 'answer' && phase !== 'void') || keys.includes('\u001b[200~')) return paste();
      const [line = '', ...rest] = keys.split(/\r\n|\r|\n/u);
      for (const key of graphemes(line)) {
        if (phase === 'void') break;
        if (key === '\u007f' || key === '\b') erase(1);
        else if (key === '\u0015') erase(typed.length);
        else if (/\p{Cc}/u.test(key) || cells(key) === 0) { phase = 'void'; output.write(' ' + t('cli.answer.unsupportedKey', {}, locale)); }
        else { typed.push(key); output.write(key); }
      }
      if (rest.length === 0) return;
      if (phase === 'void' || rest.join('') !== '' || rest.length > 1) return paste();
      output.write('\n'); phase = 'entered'; afterQuiet(DECISION_TIMING.drawnMs, () => finish({ text: typed.join('') }));
    };
    input.on('data', read); for (const event of ENDS) input.once(event, close);
    signal?.addEventListener('abort', close, { once: true });
    output.on('error', fail);
    if (raw) input.setRawMode!(true);
    input.resume();
    write(card + question.slice(0, cut), arm);
  });
}
