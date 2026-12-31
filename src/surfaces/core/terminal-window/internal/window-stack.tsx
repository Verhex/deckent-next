import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useInput, useStdin } from 'ink';
import { CardMessageContext } from './card-letter.js';
import { notePress } from './arming.js';
import type { QuickEscape } from './color-reports.js';

// One input owner per stack. Ink focus navigation would consume Tab and Escape,
// which belong to the card or the reason field.
export const WINDOW_PRIORITY = Object.freeze({ window: 0, approval: 100 } as const);

type Layer = Readonly<{ id: string; priority: number; sequence: number; decision?: boolean; card?: boolean; masked?: boolean }>;
type CardKeys = { current: ((text: string) => void) | null };
type Stack = Readonly<{ cardKeys: CardKeys; register: (id: string, priority: number, foreground: boolean, readOnly?: boolean, decision?: boolean, card?: boolean, masked?: boolean) => () => void; top: string | null; open: number; reservedRows: number | undefined;
  composing: boolean; composerWindows: boolean; accepts: (id: string | null) => boolean; focusTop: () => boolean; focusInput: () => void;
  /** The top layer's priority (null: no window); approval-priority layers in opening order (one shown at a time, "1/3"). */
  letters: boolean; setLetters(id: string | null): void; topPriority: number | null; decisions: readonly string[]; decisionReserve: DecisionReserve | undefined;
  /** The window that takes answers and holds the keyboard now; it is drawn alone in the window area. */ answering: string | null;
  /** That window is a decision card (approval priority, or one that asked for a card's room). */ deciding: boolean }>;
/** Rows to leave free around a decision that holds the keyboard on a terminal `rows` tall (it may take more room than another window). */
type DecisionReserve = (rows: number) => number;

const WindowStackContext = createContext<Stack | null>(null);
/** A window's opening cause, independent of its priority or authority. User-opened windows are the default. */
export const WindowOpeningContext = createContext<'foreground' | 'background'>('foreground');
/** The host input's Escape timing: a stack reports that no decision is open, else a lone ESC waits its whole hold. */
export const QuickEscapeContext = createContext<QuickEscape | null>(null);
/** The catalog sentence a decision window shows while it waits behind the focused composer: how to reach the decision (Ctrl+O). */
export const WindowDecideHintContext = createContext<string | undefined>(undefined);
/** B5 F10: the line a read-only window shows while it waits behind the composer (Ctrl+O reads it). */
export const WindowReadHintContext = createContext<string | undefined>(undefined);

/** The owning layer: highest priority wins; among equals the newest. */
export function topWindowLayer(layers: readonly Layer[]): Layer | null {
  let top: Layer | null = null;
  for (const layer of layers) if (!top || layer.priority > top.priority || (layer.priority === top.priority && layer.sequence > top.sequence)) top = layer;
  return top;
}

/** `reservedRows`: rows the rest of the live area takes now (status, composer, a visible worker panel); windows cap their height to leave them. */
export function WindowStackProvider({ children, reservedRows, decisionReserve, messages, composerDefault = false }: { readonly children: ReactNode; readonly reservedRows?: number | undefined; readonly decisionReserve?: DecisionReserve; readonly messages?: boolean; readonly composerDefault?: boolean }) {
  const [layers, setLayers] = useState<readonly Layer[]>([]);
  const [windowFocused, setWindowFocused] = useState(!composerDefault);
  const focus = useRef(!composerDefault), currentLayers = useRef(layers), cardKeys = useRef<CardKeys['current']>(null);
  currentLayers.current = layers;
  const sequence = useRef(0);
  // B5 F10 (lead, option a): set when a decision closes, cleared by the person's next key: a read-only window (body, scroll and Esc only) that
  // opens in between (a result or error after a card) never takes the keyboard on its own; the composer keeps typing, Ctrl+O reads it.
  const afterDecision = useRef(false);
  const register = useCallback((id: string, priority: number, foreground: boolean, readOnly = false, decision = false, card = false, masked = false) => {
    const layer: Layer = Object.freeze({ id, priority, sequence: ++sequence.current, decision, card, masked });
    if (readOnly && afterDecision.current) foreground = false;
    currentLayers.current = [...currentLayers.current.filter(item => item.id !== id), layer];
    // A new automatic card never inherits the previous window's focus. A foreground picker/card takes it immediately, and so does a decision
    // (approval priority, TERMINAL-SABIT-DUZEN slice 2, owner 2026-10-18): it arms before its keys count, so no Ctrl+O is needed to answer it.
    if (composerDefault && topWindowLayer(currentLayers.current) === layer) { const takes = foreground || priority >= WINDOW_PRIORITY.approval; focus.current = takes; setWindowFocused(takes); }
    if (!composerDefault) { focus.current = true; setWindowFocused(true); } // a new window takes the keyboard again after `focusInput`
    setLayers(currentLayers.current);
    return () => {
      const wasTop = topWindowLayer(currentLayers.current) === layer;
      if (priority >= WINDOW_PRIORITY.approval || decision) afterDecision.current = true;
      currentLayers.current = currentLayers.current.filter(item => item !== layer);
      // Restore a covered masked entry or the next queued decision before returning to the composer.
      if (composerDefault && wasTop) { const next = topWindowLayer(currentLayers.current), takes = next !== null && (next.masked === true || next.priority >= WINDOW_PRIORITY.approval); focus.current = takes; setWindowFocused(takes); }
      setLayers(currentLayers.current);
    };
  }, [composerDefault]);
  const quickEscape = useContext(QuickEscapeContext);
  useLayoutEffect(() => quickEscape?.(() => !currentLayers.current.some(layer => layer.decision || layer.priority >= WINDOW_PRIORITY.approval)), [quickEscape]);
  const topLayer = topWindowLayer(layers), top = topLayer?.id ?? null;
  const decisions = useMemo(() => layers.filter(layer => layer.priority >= WINDOW_PRIORITY.approval).sort((a, b) => a.sequence - b.sequence).map(layer => layer.id), [layers]);
  // Every key counts for the repeat rule, also one no window took (the input, a list of its own): a decision that opens next knows it.
  useInput((input, key) => { afterDecision.current = false; notePress(input, key); }, { isActive: composerDefault });
  useInput((input, key) => {
    if (!key.ctrl || key.meta || input !== 'o' || currentLayers.current.length === 0) return;
    focus.current = !focus.current; setWindowFocused(focus.current);
  }, { isActive: composerDefault || !windowFocused });
  const accepts = useCallback((id: string | null) => {
    const owner = topWindowLayer(currentLayers.current)?.id ?? null;
    return id === null ? owner === null || !focus.current : owner === id && focus.current;
  }, []);
  /** The same explicit transfer as Ctrl+O, from another person-driven key (the active work strip's Enter); never a decision. */
  const focusTop = useCallback(() => {
    if (!composerDefault || currentLayers.current.length === 0) return false;
    focus.current = true; setWindowFocused(true); return true;
  }, [composerDefault]);
  /** The keyboard goes to the input and the window stays open, also where windows normally keep it; Ctrl+O comes back. Never a decision. */
  const focusInput = useCallback(() => { focus.current = false; setWindowFocused(false); }, []);
  const composing = top === null || !windowFocused;
  const topPriority = topLayer?.priority ?? null;
  const answering = topLayer !== null && !composing && (topLayer.priority >= WINDOW_PRIORITY.approval || topLayer.decision === true) ? topLayer.id : null;
  const deciding = topLayer !== null && !composing && (topLayer.priority >= WINDOW_PRIORITY.approval || topLayer.card === true);
  const [letters, setLetters] = useState<string | null>(null);
  const value = useMemo<Stack>(() => ({ cardKeys, register, top, letters: !!top && top === letters, setLetters, open: layers.length, reservedRows, composing, composerWindows: composerDefault, accepts, focusTop, focusInput, topPriority, decisions, decisionReserve, answering, deciding }),
    [register, top, letters, layers.length, reservedRows, composing, composerDefault, accepts, focusTop, focusInput, topPriority, decisions, decisionReserve, answering, deciding]);
  const { stdin } = useStdin();
  // Transfer separate keys synchronously before the next read. Ambiguous text remains a paste.
  const message = useCallback((text: string, keyed: boolean) => {
    if (currentLayers.current.some(layer => layer.masked) || stdin.destroyed || stdin.readableEnded || /\p{Cc}/u.test(text)) return;
    focusInput();
    if (keyed && cardKeys.current) { cardKeys.current(text); return; }
    stdin.unshift('\x1b[200~' + text + '\x1b[201~');
  }, [focusInput, stdin]);
  const canWrite = messages && !layers.some(layer => layer.masked);
  return <WindowStackContext.Provider value={value}><CardMessageContext.Provider value={canWrite ? message : null}>{children}</CardMessageContext.Provider></WindowStackContext.Provider>;
}

/**
 * Registers an open window and answers whether it owns the keyboard now. Outside a provider (a card rendered on its own) an open window
 * owns its input, as every card did before the stack existed.
 */
export function useWindowLayer(id: string, open = true, priority: number = WINDOW_PRIORITY.window, readOnly = false, decision = false, card = false, masked = false): boolean {
  const stack = useContext(WindowStackContext);
  const opening = useContext(WindowOpeningContext), foreground = useRef(opening === 'foreground');
  foreground.current = opening === 'foreground';
  const register = stack?.register;
  // Sample the opening cause only when registering, so a turn ending or a refreshed snapshot cannot steal focus.
  // A decision window that turns into its own read-only result (the delivery card after y) registers anew: the result does not keep the keyboard.
  useLayoutEffect(() => (open && register ? register(id, priority, foreground.current, readOnly, decision, card, masked) : undefined), [id, open, priority, register, readOnly, decision, card, masked]);
  if (!stack) return open;
  return open && stack.top === id && !stack.composing;
}

export function useLetterHint(id: string, letters: boolean) {
  const stack = useContext(WindowStackContext);
  const setLetters = stack?.setLetters, active = stack?.top === id;
  useLayoutEffect(() => { if (active) setLetters?.(letters ? id : null); }, [active, letters, id, setLetters]);
}

/** Synchronous guard as well as isActive: a focus-switch and an answer may arrive in the same input chunk. */
export function useWindowLayerGuard(id: string): () => boolean {
  const stack = useContext(WindowStackContext);
  return () => stack?.accepts(id) ?? true;
}
export const WindowInputContext = createContext<((commit?: boolean) => boolean) | null>(null);
export function useWindowInputGuard(): (commit?: boolean) => boolean { return useContext(WindowInputContext) ?? (() => true); }

/** Rows the live area outside the window needs (the provider's measure, or none given). */
export function useWindowReserve(): number | undefined {
  return useContext(WindowStackContext)?.reservedRows;
}

export function useDecisionReserve(): DecisionReserve | undefined {
  return useContext(WindowStackContext)?.decisionReserve;
}
export function useLetterCard(): boolean {
  const stack = useContext(WindowStackContext);
  return Boolean(stack?.letters && !stack.composing);
}

/** A decision holds the keyboard now: the layout may give it the rows of the input bar and of decoration. */
export function useDeciding(): boolean {
  return useContext(WindowStackContext)?.deciding ?? false;
}

/** The window drawn alone now (null: none). It counts the rows it shows as read, so nothing else may take rows of the area its height was
 * computed for: that area clips from the top, and a clipped row would count as shown. */
export function useAnsweringWindow(): string | null {
  return useContext(WindowStackContext)?.answering ?? null;
}
/** Lines that share the window area (messages waiting to be sent): not drawn while a window that takes answers holds the keyboard; they return after it. */
export function BesideWindows({ children }: { readonly children: ReactNode }) {
  return useAnsweringWindow() === null ? <>{children}</> : null;
}

/** One input owner: the composer listens when no window exists or the person has returned focus to it. */
export function useFocusOwner(): Readonly<{ cardKeys: CardKeys | undefined; idle: boolean; top: string | null; composing: boolean; composerWindows: boolean; inputAllowed: () => boolean; focusTop: () => boolean; focusInput: () => void;
  topPriority: number | null }> {
  const stack = useContext(WindowStackContext);
  return { cardKeys: stack?.cardKeys, idle: !stack || stack.open === 0, top: stack?.top ?? null, composing: stack?.composing ?? true, composerWindows: stack?.composerWindows ?? false,
    inputAllowed: () => stack?.accepts(null) ?? true, focusTop: () => stack?.focusTop() ?? false, focusInput: () => { stack?.focusInput(); }, topPriority: stack?.topPriority ?? null };
}

/** A decision's place in the queue: decisions wait one at a time (the one on top shows, the rest hide behind it), counted "n/total". */
export function useDecisionQueue(id: string, priority: number): Readonly<{ hidden: boolean; position: number; total: number }> {
  const stack = useContext(WindowStackContext), decisions = stack?.decisions ?? [];
  if (priority < WINDOW_PRIORITY.approval || decisions.length < 2) return { hidden: false, position: 1, total: decisions.length };
  const shown = stack?.top !== null && decisions.includes(stack?.top ?? '') ? stack!.top! : decisions.at(-1)!;
  // The shown decision counts as the first of the waiting ones; the others keep their opening order behind it.
  const order = [shown, ...decisions.filter(item => item !== shown)];
  return { hidden: id !== shown, position: order.indexOf(id) + 1, total: decisions.length };
}
