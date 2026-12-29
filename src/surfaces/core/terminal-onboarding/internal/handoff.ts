import { useEffect, useRef } from 'react';
import { useApp, useInput, usePaste, useStdin } from 'ink';
import type { FirstTaskIntent, OnboardingFocus } from './contract.js';
import { pasteBegun, watchPaste } from './welcome-input.js';
import presentation from './presentation.json' with { type: 'json' };
type OpeningNotice = Readonly<{ level: 'info' | 'warning'; text: string }>;
const DECLINED = Symbol('declined');
/** alpha.60 B: the opening's setup, prepared after the first frame. `total`: the steps waiting (0: none); `notice`: the line said when no card opens
 * (a deferral, an unreadable observation); `unavailable`: setup could not be read at all (the view then has no setup, as before the frame-first
 * opening); `show` runs the prepared cards and gives the chosen first task and the line said after them. */
type OnboardingOpening = Readonly<{ total: number; welcome?: boolean; notice: OpeningNotice | null; unavailable?: true;
  show(signal: AbortSignal): Promise<Readonly<{ intent: FirstTaskIntent | null; notice: OpeningNotice | null; /** The person typed on a card: the steps left waiting. */ waiting?: number }>> }>;
export type OnboardingHandoff = Readonly<{ initial?: FirstTaskIntent | null; opening?: Promise<OnboardingOpening | null>; open(signal: AbortSignal, focus?: OnboardingFocus): Promise<FirstTaskIntent | null>;
  /** The result lines the cards of a /setup session left (said once, in the workline, when the cards end). */ results?(): OpeningNotice | null;
  /** Said when a message waits as a draft for a model (catalog text; the raw TERMINAL_CHAT_NOT_CONFIGURED is not shown to the person). */
  modelDraft: string;
  /** Owner 2026-10-31 (rule b): the one line said instead of opening the waiting card once the person has typed ("N steps waiting — /setup"). */
  waiting?: (count: number) => string;
  /** Walk B5: said once when the opening has not settled shortly after the frame, so a new project's person knows its setup is coming. */
  preparing?: string;
  /** Astra 2858 B-R2: input the card's reader would take first although the person typed it before the card (bytes already buffered on its stream). */
  pending?: () => boolean }>;
/** Selected intent is submitted once to the ordinary Workline input queue, preserving its /do command identity. The opening's waiting card opens by
 * itself only while the person has typed nothing since the frame; after any key or paste the line is said instead, so typed-ahead keys never answer
 * a card that opened by itself; typing that starts on such a card closes it and goes to the composer (question.tsx `typed`). `opened` follows every open (the status row re-reads the configured model). */
export function useOnboardingHandoff(input: Readonly<{ port?: OnboardingHandoff | undefined; submit(id: string, line: string): boolean;
  release?(): void; reclaim?(): void; hold?(): () => void; /** An unfinished key sequence the host still holds back. */ held?(): string; /** Keys already typed before this view (the launch shell's draft or sent lines). */ typed?: boolean; say?(level: 'info' | 'warning', text: string): void; opened?(): void | Promise<void> }>) {
  const { suspendTerminal } = useApp(), { stdin } = useStdin(), latest = useRef(input), queued = useRef(new Map<string, FirstTaskIntent>()), typed = useRef(input.typed === true);
  latest.current = input;
  useInput(() => { typed.current = true; }); usePaste(() => { typed.current = true; });
  const enqueue = (intent: FirstTaskIntent | null) => {
    if (!intent || queued.current.has(intent.commandId)) return;
    queued.current.set(intent.commandId, intent);
    if (!latest.current.submit(intent.commandId, intent.destination ? intent.intent : `/do ${intent.intent}`)) queued.current.delete(intent.commandId);
  };
  // Ink draws nothing while a card holds the terminal: rows pushed just before are drawn first, rows pushed meanwhile are held and drawn after it.
  // Node stops reading the TTY one tick after the host's hold pauses it; a card that attached its reader before that tick would never be read again.
  // Astra 2858 B-R2: `keep` (the card may open) is checked after keys already received reached the composer and in the same step as the input
  // hand-over (no await between the check and the suspension, where Ink stops reading); `last` again just before the card reads. Declined: no card,
  // the terminal is reclaimed and every buffered key goes to the composer.
  const suspended = async <T>(work: () => Promise<T>, keep = () => true, last = () => true): Promise<T | null | typeof DECLINED> => {
    let result: T | null | typeof DECLINED = DECLINED;
    await new Promise(resolve => setImmediate(resolve));
    if (!keep()) return DECLINED;
    const unhold = latest.current.hold?.();
    try { latest.current.release?.(); await suspendTerminal(async () => { await new Promise(resolve => process.nextTick(resolve)); if (keep() && last()) result = await work(); }); }
    finally { latest.current.reclaim?.(); unhold?.(); }
    return result;
  };
  useEffect(() => {
    enqueue(latest.current.port?.initial ?? null); // a remount (StrictMode) finds it queued already
    // A paste that has begun is typing too, though Ink reports it only when it ends: a card opening now would cut it, and its rest, read as keys,
    // would send a half message at its line break.
    const paste = watchPaste(stdin as NodeJS.ReadStream), typing = () => typed.current || paste.begun() || pasteBegun(latest.current.held?.() ?? '');
    const stop = new AbortController(), say = (notice: OpeningNotice | null) => { if (notice) latest.current.say?.(notice.level, notice.text); };
    const preparing = latest.current.port?.opening && latest.current.port.preparing, early = preparing
      ? setTimeout(() => { if (!stop.signal.aborted) say({ level: 'info', text: preparing }); }, presentation.openingPreparingMs) : undefined;
    void latest.current.port?.opening?.then(async opening => {
      clearTimeout(early);
      if (!opening || stop.signal.aborted) return;
      say(opening.notice);
      const waiting = latest.current.port?.waiting;
      if (!opening.total && !opening.welcome) return;
      const shown = await suspended(() => opening.show(stop.signal), () => !typing() && !stop.signal.aborted, () => !latest.current.port?.pending?.());
      if (shown === DECLINED) { if (waiting && opening.total && !stop.signal.aborted) say({ level: 'info', text: waiting(opening.total) }); return; }
      // `opened` (which may queue the restart card) runs before the handed task, so that card comes first.
      say(shown?.notice ?? null); if (waiting && shown?.waiting) say({ level: 'info', text: waiting(shown.waiting) });
      await Promise.resolve(latest.current.opened?.()).catch(() => undefined); enqueue(shown?.intent ?? null);
    }).catch(() => undefined).finally(paste.stop);
    return () => { clearTimeout(early); paste.stop(); stop.abort(); };
  }, []);
  return {
    intent: (inputId: string) => queued.current.get(inputId),
    settled: (inputId: string) => queued.current.delete(inputId),
    /** Whether this view has setup: a handoff without an opening has; an opening that could not read setup has not. */
    usable: async () => Boolean(latest.current.port) && await (latest.current.port?.opening ?? Promise.resolve(null)).then(opening => opening?.unavailable !== true, () => false),
    async open(signal: AbortSignal, focus?: OnboardingFocus) {
      if (!latest.current.port) return;
      const intent = await suspended(() => latest.current.port!.open(signal, focus)), results = latest.current.port?.results?.();
      if (results) latest.current.say?.(results.level, results.text);
      await Promise.resolve(latest.current.opened?.()).catch(() => undefined);
      enqueue(intent === DECLINED ? null : intent);
    },
  };
}
