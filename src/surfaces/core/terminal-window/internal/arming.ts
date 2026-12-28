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
/** The quiet time after which a yes key that counted on the open question is a new press (registry `decision.json`). */
export const DECISION_REPEAT_MS: number = DECISION.repeatMs;
/** The same for a key pressed before the question opened: longer than any usual delay before a held key repeats (registry `decision.json`). */
export const DECISION_CARRIED_MS: number = DECISION.carriedMs;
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

type Press = Readonly<{ key: string; at: number; /** Since the same key came before (Infinity: another key did). */ gap: number; /** When this key was first pressed, its repeats included. */ since: number;
  /** It answered a card or showed more of one, and this may be its repeat. */ took: boolean }>;
/** The last key of the process, whichever window, list or input took it. One process has one keyboard, but each card may bring its own renderer
 * and input wrapper, so this belongs to the process: a held key must not start clean on the next card. */
let last: Press | null = null;
/** The key event being handled now: several owners (the open window, the window stack) see the same event and must count it once. */
let current: Press | null = null;
/** A key's own identity; a held key whose repeats arrived in one read ("yy") is still that key. */
const keyIdentity = (input: string, key: Key) => `${key.ctrl ? 'ctrl+' : ''}${key.meta ? 'meta+' : ''}${key.return ? key.shift ? 'shift+enter' : 'enter' : /^(.)\1*$/su.test(input) ? input[0]!.toLowerCase() : input || JSON.stringify(key)}`;
/** Records one key press; every input owner reports its keys here. */
export function notePress(input: string, key: Key): Press {
  const id = keyIdentity(input, key), at = performance.now();
  if (current?.key === id) return current;
  const gap = last?.key === id ? at - last.at : Infinity;
  last = current = { key: id, at, gap, since: last && gap < DECISION_CARRIED_MS ? last.since : at, took: last !== null && last.took && gap < DECISION_REPEAT_MS };
  queueMicrotask(() => { current = null; });
  return last;
}
/**
 * Whether a key of a card may be the previous one still held (or pressed again too soon). A terminal reports no key release, so time tells:
 * a key first pressed before this question opened (`opening` changes with each question) is carried into it, and stays carried until
 * `carriedMs` without it; a yes key first pressed on the question counts again `repeatMs` after it `took`. Any other key ends both.
 */
export function useRepeatGuard(opening: unknown): Readonly<{ pressed: (input: string, key: Key) => boolean; took: () => void }> {
  const off = useContext(DecisionArmContext) <= 0, opened = useRef<Readonly<{ opening: unknown; at: number }> | null>(null);
  if (opened.current === null || opened.current.opening !== opening) opened.current = { opening, at: performance.now() };
  return { took: () => { if (last) last = { ...last, took: true }; },
    pressed: (input, key) => { const press = notePress(input, key); return !off && (press.took || press.since < opened.current!.at && press.gap < DECISION_CARRIED_MS); } };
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
