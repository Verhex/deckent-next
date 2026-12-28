import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { Key } from 'ink';
import { DECISION_TIMING as DECISION } from '#surfaces/core/terminal-kit/index.js';

/**
 * Decision arming (TERMINAL-SABIT-DUZEN slice 2, owner 2026-10-18; security review "unintended approval (keystroke race)"): a decision window
 * that holds the keyboard counts keys only after `armMs` (registry `decision.json`) with no key at all, measured from the moment it became
 * the visible input owner. Every key that arrives before that is swallowed and restarts the wait, so keys typed for the input, a held
 * (auto-repeated) key, a paste burst, a key carried over from the previous card of a queue or from a focus switch never decide it.
 */
export const DECISION_ARM_DEFAULT: number = DECISION.armMs;
/** How long a drawn decision must stay unchanged before an approval counts (registry `decision.json`). */
export const DECISION_DRAWN_MS: number = DECISION.drawnMs;
/** The quiet time the same yes key needs after its last press, also across cards (registry `decision.json`). */
export const DECISION_REPEAT_MS: number = DECISION.repeatMs;
/** The arming delay in force (the test harness may set 0; production keeps the registry value). */
export const DecisionArmContext = createContext<number>(DECISION_ARM_DEFAULT);
/** Only lists opened by a queued command opt in; direct commands and onboarding keep their own opening rules. */
export const QueuedListOpeningContext = createContext<boolean>(false);

/** Decision hint-row words (catalog `terminal.decision.*`): arming, typed text and an unchosen answer; neutral marks without them. */
export type DecisionArmLabels = Readonly<{ arming: string; ignored: string; typedText: string; unchosen: string; scroll?: string; resize?: string; /** Instead of `resize` on a card whose keys decide nothing while it does not fit. */ hidden?: string;
  /** Why an approving answer is unavailable, beside it; and what an approving key did: it showed the last page, one with more after it, or the
   * chosen row again; `quick`: it came too soon after its last press. */ locked?: string; revealed?: string; more?: string; choice?: string; quick?: string }>;
export const DecisionArmLabelsContext = createContext<DecisionArmLabels>(Object.freeze({ arming: '…', ignored: '… ×', typedText: '… × ↵ ↑↓', unchosen: '×' }));

/** The reason approving answers are unavailable in the surrounding window (its end was not shown yet); null: they count. */
export const AnswerLockContext = createContext<string | null>(null);

/** The last key that answered yes on a card (or showed more of one). One process has one keyboard, but each card may bring its own renderer
 * and input wrapper, so this belongs to the process: a held key must not start clean on the next card. */
let lastYes: { readonly key: string; at: number } | null = null;
/** A key's own identity; a held key whose repeats arrived in one read ("yy") is still that key. */
const keyIdentity = (input: string, key: Key) => `${key.ctrl ? 'ctrl+' : ''}${key.meta ? 'meta+' : ''}${key.return ? key.shift ? 'shift+enter' : 'enter' : /^(.)\1*$/su.test(input) ? input[0]!.toLowerCase() : input || JSON.stringify(key)}`;
/**
 * A yes key still held (or pressed again too soon) after it was `took` on this card or an earlier one. Every key of a card goes through
 * `pressed` once: the same key within `repeatMs` is only that repeat and restarts the wait; any other key ends it.
 */
export function useRepeatGuard(): Readonly<{ pressed: (input: string, key: Key) => boolean; took: (input: string, key: Key) => void }> {
  const ms = useContext(DecisionArmContext) <= 0 ? 0 : DECISION_REPEAT_MS;
  return { took: (input, key) => { lastYes = { key: keyIdentity(input, key), at: performance.now() }; },
    pressed: (input, key) => {
      const now = performance.now();
      if (lastYes?.key === keyIdentity(input, key) && now - lastYes.at < ms) { lastYes.at = now; return true; }
      lastYes = null; return false;
    } };
}

/**
 * `touch`: a key arrived while unarmed (restart the wait; Window owns the hint words). `restart`: drop the armed state now and wait again (a
 * rejected burst). `shown`: the armed state as render state, so the window shows its keys only once they count (CI 2026-10-18: a key sent
 * right after a card appeared was swallowed silently and the flow looked hung; the visible state is both the person's and a test's signal).
 */
export function useQuietArming(active: boolean, ms: number, revision?: number | string): Readonly<{ armed: () => boolean; touch: () => void; restart: () => void; shown: boolean }> {
  const armed = useRef(ms <= 0 && active), timer = useRef<ReturnType<typeof setTimeout> | null>(null), live = useRef(active);
  const [shown, setShown] = useState(ms <= 0 && active), seen = useRef(revision);
  live.current = active;
  // A new question is unarmed from its first render: the effect below restarts the wait only after that frame is drawn, and the previous
  // question's armed state must neither show its keys nor count one in between (e2e 2026-11-14: an Enter sent on that frame was lost).
  if (ms > 0 && seen.current !== revision) armed.current = false;
  seen.current = revision;
  const stop = () => { if (timer.current !== null) clearTimeout(timer.current); timer.current = null; };
  const set = (value: boolean) => { armed.current = value; setShown(value); };
  const start = () => {
    stop(); set(false);
    if (!live.current) return;
    if (ms <= 0) { set(true); return; }
    timer.current = setTimeout(() => { timer.current = null; set(live.current); }, ms);
  };
  useEffect(() => { start(); return () => { stop(); armed.current = false; }; }, [active, ms, revision]);
  return { armed: () => armed.current && live.current, touch: () => { if (!armed.current) start(); }, restart: start, shown: shown && active && armed.current };
}
