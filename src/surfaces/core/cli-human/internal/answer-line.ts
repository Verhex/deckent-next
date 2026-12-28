import { StringDecoder } from 'node:string_decoder';
import type { Readable, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import { t, type Locale } from '#platform/index.js';
import { DECISION_TIMING } from '#surfaces/core/terminal-kit/index.js';
import { cells, graphemes } from '#surfaces/core/terminal-render/index.js';
import { lendHeldInput } from './input-hold.js';

type AnswerInput = Readable & { isRaw?: boolean; setRawMode?: (mode: boolean) => unknown };
const ENDS = ['end', 'close', 'error'] as const;
/** The note a question adds to its own line when earlier keys were discarded; a paged card reserves its width. */
export const earlyKeysNote = (locale: Locale): string => t('cli.answer.earlyKeys', {}, locale) + ' ';

/**
 * Writes one card with its question on a plain terminal and reads one typed line. This is the only reader from before the card's first character:
 * keys that were waiting, or arrive before the card and the question are written and `armMs` passed without a key, are discarded, never kept as an
 * answer. The question's last word (`y/N: `, `> `) is written only then, so its appearance is where answers begin. A line counts once `drawnMs`
 * passed after its Enter with nothing following it: pasted lines decide nothing and are read to their end here, so none reaches the next question.
 * `closed`: Ctrl+C, Ctrl+D, end of input, cancellation or a paste; `expired`: `timeoutMs`, counted from the call. The terminal mode is restored.
 */
export function askAnswerLine(card: string, question: string, { input, output, locale, timeoutMs, signal }: Readonly<{ input: AnswerInput; output: Writable; locale: Locale;
  timeoutMs?: number; signal?: AbortSignal }>): Promise<Readonly<{ text: string }> | 'closed' | 'expired'> {
  if (signal?.aborted || input.readableEnded || input.destroyed) return Promise.resolve('closed');
  return new Promise(resolve => {
    const giveBack = lendHeldInput(input), raw = !input.isRaw && typeof input.setRawMode === 'function', decoder = new StringDecoder('utf8');
    const cut = question.search(/\S+\s*$/u), typed: string[] = [];
    let phase: 'writing' | 'quiet' | 'answer' | 'entered' | 'pasted' = 'writing', early = false, quiet: NodeJS.Timeout | undefined, turn = 0, done = false;
    const finish = (value: Readonly<{ text: string }> | 'closed' | 'expired') => {
      if (done) return;
      done = true; clearTimeout(quiet); clearTimeout(limit);
      input.off('data', read); for (const event of ENDS) input.off(event, close);
      signal?.removeEventListener('abort', close);
      if (raw) input.setRawMode!(false);
      input.pause(); giveBack();
      if (phase !== 'entered') output.write('\n');
      resolve(value);
    };
    const close = () => finish('closed'), limit = timeoutMs === undefined ? undefined : setTimeout(() => finish('expired'), timeoutMs);
    /** Runs `then` after `ms` without input. Input that waited while the process was busy is read before it (timers, then input, then immediates). */
    const afterQuiet = (ms: number, then: () => void) => {
      const mine = ++turn; clearTimeout(quiet);
      quiet = setTimeout(() => setImmediate(() => { if (!done && mine === turn) then(); }), ms);
    };
    const arm = () => afterQuiet(DECISION_TIMING.armMs, () => { phase = 'answer'; output.write(question.slice(cut)); });
    const paste = () => { phase = 'pasted'; afterQuiet(DECISION_TIMING.armMs, close); };
    const read = (chunk: Buffer | string) => {
      const keys = decoder.write(Buffer.from(chunk as string));
      if (/[\u0003\u0004]/u.test(keys)) return close(); // eslint-disable-line no-control-regex
      if (phase === 'writing' || phase === 'quiet') {
        if (!early && phase === 'quiet') output.write(earlyKeysNote(locale));
        early = true;
        if (phase === 'quiet') arm();
        return;
      }
      if (phase !== 'answer' || keys.includes('\u001b[200~')) return paste();
      const [line = '', ...rest] = keys.split(/\r\n|\r|\n/u);
      for (const key of graphemes(stripVTControlCharacters(line))) {
        if (key === '\u007f' || key === '\b') { const width = cells(typed.pop() ?? ''); output.write('\b'.repeat(width) + ' '.repeat(width) + '\b'.repeat(width)); }
        else if (!/\p{Cc}/u.test(key)) { typed.push(key); output.write(key); }
      }
      if (rest.length === 0) return;
      output.write('\n');
      if (rest.join('') !== '' || rest.length > 1) return paste();
      phase = 'entered'; afterQuiet(DECISION_TIMING.drawnMs, () => finish({ text: typed.join('') }));
    };
    input.on('data', read); for (const event of ENDS) input.once(event, close);
    signal?.addEventListener('abort', close, { once: true });
    if (raw) input.setRawMode!(true);
    input.resume();
    output.write(card + question.slice(0, cut), error => {
      if (done) return;
      if (error) return close();
      phase = 'quiet'; if (early) output.write(earlyKeysNote(locale)); arm();
    });
  });
}
