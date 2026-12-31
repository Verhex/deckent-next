import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStdin, useStdout, type Key } from 'ink';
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
/** The quiet time after a confirmed repeat train (registry `decision.json`). */
export const DECISION_REPEAT_MS: number = DECISION.repeatMs;
/** How long to watch for a delayed first repeat after a key answered, paged or opened a question (registry `decision.json`). */
export const DECISION_CARRIED_MS: number = DECISION.carriedMs;
/** The arming delay in force (the test harness may set 0; production keeps the registry value). */
export const DecisionArmContext = createContext<number>(DECISION_ARM_DEFAULT);
/** Only lists opened by a queued command opt in; direct commands and onboarding keep their own opening rules. */
export const QueuedListOpeningContext = createContext<boolean>(false);

/** Decision hint-row words (catalog `terminal.decision.*`): arming, typed text and an unchosen answer; neutral marks without them. */
export type DecisionArmLabels = Readonly<{ arming: string; ignored: string; typedText: string; unchosen: string; scroll?: string; resize?: string; /** Instead of `resize` on a card whose keys decide nothing while it does not fit. */ hidden?: string;
  /** Why an approving answer is unavailable, beside it; and what an approving key did: it showed the last page, one with more after it, or the
   * chosen row again; `quick`: it came too soon after its last press. */ locked?: string; revealed?: string; more?: string; choice?: string; quick?: string; cardInput?: string; selectedYes?: string; selectedNo?: string; selectedKey?: string }>;
export const DecisionArmLabelsContext = createContext<DecisionArmLabels>(Object.freeze({ arming: '…', ignored: '… ×', typedText: '… × ↵ ↑↓', unchosen: '×' }));

/** The reason approving answers are unavailable in the surrounding window (its end was not shown yet); null: they count. */
export const AnswerLockContext = createContext<string | null>(null);

type Press = Readonly<{ key: string; at: number; /** When this key was first pressed, its repeats included. */ since: number;
  /** It answered or showed more. */ took: boolean; repeating: boolean; gap: number }>;
/** The last key of the process, whichever window, list or input took it. One process has one keyboard, but each card may bring its own renderer
 * and input wrapper, so this belongs to the process: a held key must not start clean on the next card. */
let last: Press | null = null;
/** The key event being handled now: several owners (the open window, the window stack) see the same event and must count it once. */
let current: Press | null = null;
/** A second read while a carried press is pending identifies a repeat train. Its tail must not look like a single press. */
let pending: Press | null = null;
/** A key's own identity; a held key whose repeats arrived in one read ("yy", or Enters that Ink hands over as text) is still that key. */
const keyIdentity = (input: string, key: Key) => `${key.ctrl ? 'ctrl+' : ''}${key.meta ? 'meta+' : ''}${key.return || /^\r+$/u.test(input) ? key.shift ? 'shift+enter' : 'enter' : /^(.)\1*$/su.test(input) ? input[0]!.toLowerCase() : input || JSON.stringify(key)}`;
/** Records one key press; every input owner reports its keys here. */
export function notePress(input: string, key: Key): Press {
  const id = keyIdentity(input, key), at = performance.now();
  if (current?.key === id) return current;
  const gap = last?.key === id ? at - last.at : Infinity;
  const carried = last && gap < DECISION_CARRIED_MS ? last : null;
  // A delayed first repeat looks like a new press until the next read. Never accept the tail of that train.
  const repeating = !!carried && (pending === carried || (carried.repeating && gap < DECISION_REPEAT_MS));
  last = current = { key: id, at, gap, since: carried?.since ?? at, took: carried?.took ?? false, repeating };
  pending = null;
  queueMicrotask(() => { current = null; });
  return last;
}
/** For a matching key from before opening or already used on this card, wait for
 * the repeat stream to start. Only a lone press may decide, on the very same drawn question. */
export function useRepeatGuard(opening: unknown, proof: object) {
  const off = useContext(DecisionArmContext) <= 0, opened = useRef<Readonly<{ opening: unknown; at: number }> | null>(null);
  if (opened.current === null || opened.current.opening !== opening) opened.current = { opening, at: performance.now() };
  const { stdout } = useStdout(), { stdin } = useStdin();
  const waiting = useRef<(() => void) | null>(null);
  const cancel = () => waiting.current?.();
  useLayoutEffect(() => cancel, [opening, proof, stdout, stdin]);
  const pressed = (input: string, key: Key) => {
    const press = notePress(input, key);
    cancel();
    return !off && (press.repeating || (press.took && press.gap < DECISION.singlePressMs));
  };
  const defer = (accept: () => void) => {
    const press = last;
    if (off || !press || (!press.took && press.since >= opened.current!.at)) return false;
    pending = press;
    const timer = setTimeout(() => {
      const alone = pending === press;
      cancel();
      if (alone) accept();
    }, DECISION.singlePressMs);
    waiting.current = () => {
      if (pending === press) pending = null;
      clearTimeout(timer);
      stdout.off('resize', cancel); stdin.off('blur', cancel);
      waiting.current = null;
    };
    stdout.on('resize', cancel); stdin.on('blur', cancel);
    return true;
  };
  const carriedWait = () => !off && last && (last.took || last.since < opened.current!.at) ? DECISION.singlePressMs : 0;
  return { pressed, defer, cancel, carriedWait, held: () => { if (last) last = { ...last, repeating: true }; }, took: () => { if (last) last = { ...last, took: true }; } };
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
