import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import { useStdin, useStdout } from 'ink';
import LIMITS from './answer-limits.json' with { type: 'json' };

/** The test renderer can shorten this wait without changing the quiet or drawn-frame guards. */
export const CardLetterDelay = createContext(LIMITS.letterMs);

type Selection = Readonly<{ text: string; accept(): void; stop(): void }>;

/** Keep a letter only for the question that was drawn when it arrived. Take it synchronously
 * on the next key, before the rest of that read is collected. */
export function useCardLetter(proof: object, enabled: boolean) {
  const delay = useContext(CardLetterDelay), { stdin } = useStdin(), { stdout } = useStdout();
  const current = useRef<Selection | null>(null);
  const [selected, show] = useState('');
  const take = () => {
    const choice = current.current;
    if (choice) { choice.stop(); current.current = null; show(''); }
    return choice;
  };
  useLayoutEffect(() => () => { take(); }, [proof, enabled, stdin, stdout]);
  function select(text: string, minimum: number, accept: () => void) {
    take();
    // A listener removed during an emit can still run for that event. Never touch a later selection.
    const pending = () => current.current?.stop === stop;
    const cancel = () => { if (pending()) take(); };
    // A stall can leave bytes in the TTY when timers resume. Cross a full poll
    // before committing, even if the first immediate runs in the current turn.
    let check: NodeJS.Immediate | undefined;
    let timer = setTimeout(() => {
      check = setImmediate(() => { check = setImmediate(() => { if (pending()) take()?.accept(); }); });
    }, Math.max(delay, minimum));
    // A paste or Esc sequence can start before the deadline and finish after it.
    const interrupt = () => { if (!pending()) return; clearTimeout(timer); clearImmediate(check); timer = setTimeout(cancel, LIMITS.answerHoldMs + LIMITS.escapeKeyMs); };
    const stop = () => {
      clearTimeout(timer); clearImmediate(check); stdin.off('readable', interrupt).off('sequence', interrupt);
      stdout.off('resize', cancel);
      stdin.off('blur', cancel).off('close', cancel).off('end', cancel);
    };
    stdin.on('readable', interrupt).on('sequence', interrupt);
    stdout.on('resize', cancel);
    stdin.on('blur', cancel).on('close', cancel).on('end', cancel);
    current.current = { text, accept, stop };
    show(text);
  }
  return { selected, select, take };
}

/** Only the Workline has a message input below its cards. */
export const CardMessageContext = createContext<((text: string, keyed: boolean) => void) | null>(null);
