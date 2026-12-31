import { useEffect, useRef, useState } from 'react';

type TextKey = Readonly<{ ctrl: boolean; meta: boolean; escape: boolean; tab: boolean }>;

/** Printable text, including spaces; control chords and terminal key sequences are never text. */
export function printable(input: string, key: TextKey): boolean {
  return !key.ctrl && !key.meta && !key.escape && !key.tab && /[^\p{C}]/u.test(input);
}

/** Owner 109: a read that is exactly one printable character (never a paste, a multi-key or an ambiguous read). */
export function loneKey(events: ReadonlyArray<readonly [string, TextKey]>): string | null {
  const [input, key] = events[0]!;
  return events.length === 1 && printable(input, key) && [...input].length === 1 ? input : null;
}

// Choice-only windows retain ambiguous text until Enter or navigation. A lone early
// key can be retried after arming, but never identifies a new answer on its own.
export function useCardText(burstText: boolean, delay: number) {
  const expiry = useRef<NodeJS.Timeout | undefined>(undefined);
  useEffect(() => () => clearTimeout(expiry.current), []);
  const typed = useRef(false), early = useRef<string | null>(null), [hint, setHint] = useState<'early' | 'text' | 'unchosen' | null>(null);
  const set = (value: boolean, unchosen = false) => {
    clearTimeout(expiry.current);
    early.current = null;
    typed.current = value;
    setHint(value ? 'text' : unchosen ? 'unchosen' : null);
  };
  useEffect(() => { if (burstText) set(false); }, [burstText]);
  return { typed, early, hint, set,
    remember: (input: string, invalid = false) => {
      clearTimeout(expiry.current);
      early.current = input;
      setHint(invalid ? 'text' : 'early');
      // An invalid key leaves feedback until the next action, but never owns that action.
      expiry.current = setTimeout(() => {
        early.current = null;
        if (!invalid) setHint(null);
      }, delay);
    },
    /** Drops the feedback once it is stale; text and a remembered key stay. */
    settle: () => { if (!typed.current && early.current === null) setHint(null); },
  };
}
