import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { shortId, t, type KnownSecretSnapshot, type Locale } from '#platform/index.js';
import type { SensitiveCard, SensitiveDelivery, SensitiveResult } from '#engine/index.js';
import { DECISION_TIMING, decisionKey } from '#surfaces/core/terminal-kit/index.js';
import { span, humanRecordText } from '#surfaces/core/terminal-render/index.js';
import { useFocusOwner, Window } from '#surfaces/core/terminal-window/index.js';

type WindowSlot = { ask(render: (resolve: (answer: string | null) => void) => ReactNode): Promise<string | null>; close(): void };
export type OrderCardReady = (order?: boolean) => boolean;

type HeldDelivery = NonNullable<Awaited<ReturnType<SensitiveDelivery>>> & { session: string; until: number; deferred?: 'card' | 'details'; showDetails?: () => boolean };
type Repeat = { at: number; phase: 'start' | 'single' | 'held'; clearSingle?: () => void };
type Input = Readonly<{ session: string; scopeId: string; read: SensitiveDelivery; held: { current: HeldDelivery | null };
  signal: AbortSignal; slot: WindowSlot; ready(): boolean; drafting(): boolean; delivered(view: SensitiveCard, ids: readonly string[]): void; say(text: string): void; timeoutMs: number;
  current(): boolean; checking(value: boolean): void; repeat: { current: Repeat | null };
  resume: boolean; details: boolean; known: KnownSecretSnapshot | undefined; locale: Locale; position: string }>;

function Card({ card, input, close }: { card: HeldDelivery; input: Input; close(value: string | null): void }) {
  const { view } = card, focus = useFocusOwner();
  const { locale, position } = input;
  const [details, show] = useState(input.details);
  useLayoutEffect(() => {
    card.showDetails = () => {
      if (!focus.composing || !focus.focusTop()) return false;
      show(true);
      return true;
    };
    return () => { delete card.showDetails; };
  }, [card, focus]);
  const lines = cardLines(view, input, details);
  return <Window letterKeys={details ? '' : 'ynd'} title={[span(details ? t('terminal.batch.details', {}, locale) : t('terminal.batch.title', {}, locale))]}
    body={lines.map(line => ({ spans: [span(line)] }))}
    hints={details ? t('terminal.batch.back', {}, locale) : t('terminal.batch.keys', {}, locale)} position={position}
    inputRevision={Number(details)} consent={{ subject: view, resize: t('terminal.decision.hidden', {}, locale) }}
    nonCommit={(text, key) => text === 'd' || key.escape || key.return || text === 'n'}
    answers={details ? null : (text, key) => decisionKey(text, key) === 'yes'}
    onClose={() => details ? show(false) : close(null)}
    onInput={(text, key, meta) => {
      if (meta?.burst) return true;
      if (text === 'd' && !key.ctrl && !key.meta) { show(!details); return true; }
      const decision = decisionKey(text, key);
      if (!decision) return false;
      if (details) { if (key.escape || key.return) show(false); return true; }
      if (decision === 'yes' && !meta?.atEnd) return true;
      const answer = decision === 'yes' || !meta?.unseen && text.toLowerCase() === 'n' ? decision : null;
      if (answer && input.current() && !input.signal.aborted && Date.now() < card.until) input.delivered(view, []);
      close(answer);
      return true;
    }} />;
}

function cardLines(view: SensitiveCard, { locale, known }: Input, details: boolean) {
  const clean = (text: string) => humanRecordText(text, known).replaceAll(/\s+/gu, ' ');
  const reasons: Record<string, string> = {
    packages: t('terminal.batch.packages', {}, locale), build: t('terminal.batch.build', {}, locale),
    hooks: t('terminal.batch.hooks', {}, locale), agents: t('terminal.batch.agents', {}, locale),
    secrets: t('terminal.batch.secrets', {}, locale), access: t('terminal.batch.access', {}, locale),
    delivery: t('terminal.batch.delivery', {}, locale), sandbox: t('terminal.batch.sandbox', {}, locale),
    audit: t('terminal.batch.audit', {}, locale), changed: t('terminal.batch.changed', {}, locale),
  };
  const lines = view.items.flatMap(item => {
    const row = t('terminal.batch.row', { title: clean(item.title), id: shortId(item.runId) + '/' + item.taskId, count: item.paths.length,
      reason: item.reasons.map(key => reasons[key] ?? t('terminal.batch.custom', {}, locale)).join(', ') }, locale);
    if (!details) return [row];
    return [row, ...item.paths.map(path => '  ' + clean(path)), t('terminal.batch.lines', { added: item.added, removed: item.removed }, locale),
      t('terminal.batch.report', { report: item.report ? clean(item.report) : '—' }, locale),
      item.verification === 'accepted' ? t('terminal.batch.accepted', {}, locale)
        : item.verification === 'unknown' ? t('terminal.batch.unknown', {}, locale) : t('terminal.batch.pending', {}, locale)];
  });
  return [t('terminal.batch.target', { target: clean(view.target) }, locale), ...lines];
}

function report(result: SensitiveResult, next: SensitiveCard | undefined, locale: Locale) {
  // The service includes changed parts in stopped. Remove only one occurrence per part asked again.
  const stopped = [...result.stopped];
  for (const item of next?.items ?? []) {
    const index = stopped.indexOf(item.runId);
    if (index >= 0) stopped.splice(index, 1);
  }
  const jobs = (ids: string[]) => ids.map(id => shortId(id)).join(', ');
  return [result.delivered.length && t('terminal.deliveryOrder.delivered', { jobs: jobs(result.delivered) }, locale),
    result.queued.length && t('terminal.deliveryOrder.pending', { jobs: jobs(result.queued) }, locale),
    stopped.length && t('terminal.deliveryOrder.blocked', { jobs: jobs(stopped) }, locale),
    result.unknown.length && t('terminal.deliveryOrder.unknown', { jobs: jobs(result.unknown) }, locale)].filter(Boolean).join(' ');
}

// Leaving a wait releases the turn. Only the service can say what happened to a sent answer.
const stopped = Symbol('stopped');
async function wait<T>(promise: Promise<T>, signal: AbortSignal, until: number): Promise<T | typeof stopped> {
  let leave!: () => void;
  const stop = new Promise<typeof stopped>(resolve => { leave = () => resolve(stopped); });
  const timer = setTimeout(leave, Math.max(0, until - Date.now()));
  signal.addEventListener('abort', leave, { once: true });
  try {
    const result = await Promise.race([promise, stop]);
    return signal.aborted || Date.now() >= until ? stopped : result;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', leave);
  }
}

/** Details stay with the question in this conversation. No turn, message or model can submit an answer. */
async function askSensitiveDelivery(input: Input) {
  const { session, held, slot, locale, signal, say, current, checking, repeat } = input;
  const uncertain = () => say(t('terminal.batch.uncertain', {}, locale));
  let details = input.details, sent: 'yes' | 'no' | undefined, previous: SensitiveResult | undefined;
  let until = Date.now() + input.timeoutMs;
  while (current() && !signal.aborted) {
    if (sent || !details && !input.resume) {
      held.current = null;
      const next = await wait(input.read(input.scopeId).catch(() => undefined), signal, until);
      if (!current()) return;
      if (next === stopped) {
        if (sent === 'yes') return uncertain();
        if (!signal.aborted) say(t('terminal.batch.unsent', {}, locale));
        return;
      }
      if (previous) {
        const summary = report(previous, next?.view, locale);
        if (summary) say(summary);
      }
      if (!next) {
        if (sent) say(t('terminal.batch.missing', {}, locale));
        else if (next === undefined) say(t('terminal.batch.unsent', {}, locale));
        return;
      }
      held.current = { ...next, session, until: Math.min(next.view.expiresAt, Date.now() + input.timeoutMs) };
    }
    const card = held.current;
    if (!card || session !== card.session) return;
    // Wait for the held key to stop before exposing another decision. The composer stays live.
    while (repeat.current) {
      const remaining = repeat.current.at + DECISION_TIMING.singlePressMs - performance.now();
      if (remaining <= 0) break;
      const quiet = new Promise<void>(resolve => setTimeout(resolve, remaining));
      if (await wait(quiet, signal, until) === stopped) {
        if (current()) { held.current = null; uncertain(); }
        return;
      }
    }
    if (!current() || signal.aborted) return;
    checking(false);
    if (Date.now() >= card.until) { held.current = null; return say(t('terminal.batch.expired', {}, locale)); }
    if (!input.ready()) {
      card.deferred = details ? 'details' : 'card';
      if (details) { for (const line of cardLines(card.view, input, true)) say(line); return; }
      const count = new Set(card.view.items.map(item => item.runId)).size;
      return say(input.drafting() ? t('terminal.batch.draft', { count }, locale) : t('terminal.batch.deferred', { count }, locale));
    }
    delete card.deferred;
    if (sent) say(previous ? t('terminal.batch.changedCard', {}, locale) : t('terminal.batch.rejected', {}, locale));
    const answer = await wait(slot.ask(close => <Card input={{ ...input, details }} card={card} close={close} />), signal, card.until);
    if (answer === stopped) slot.close();
    if (!current() || signal.aborted) return;
    if (answer === stopped) { held.current = null; return say(t('terminal.batch.expired', {}, locale)); }
    if (answer !== 'yes' && answer !== 'no') return say(t('terminal.batch.closed', {}, locale));
    held.current = null;
    details = false;
    previous = undefined;
    sent = answer;
    until = card.until;
    checking(true);
    repeat.current = answer === 'yes' ? { at: performance.now(), phase: 'start' } : null;
    try {
      const result = await wait(card.answer(answer), signal, until);
      if (!current()) return;
      if (result === stopped) return answer === 'yes' ? uncertain() : say(t('terminal.batch.unconfirmed', {}, locale));
      input.delivered(card.view, result.delivered);
      previous = result;
    } catch (error) {
      if (!current()) return;
      const code = (error as { code?: string } | null)?.code;
      if (code === 'DELIVERY_CONFIRMATION_DECLINED') return say(t('terminal.batch.no', {}, locale));
      if (code === 'LOCAL_RUNTIME_UNAVAILABLE' || code === 'DELIVERY_INTERACTIVE_REQUIRED') return say(t('terminal.batch.unsent', {}, locale));
      if (answer === 'yes' && code === 'QUEUE_CONFIRMATION_REQUIRED') continue;
      if (answer === 'no' || code && !['LOCAL_RUNTIME_TRANSPORT', 'RUNTIME_SERVICE_TRANSPORT', 'RUNTIME_SERVICE_RESPONSE_LIMIT',
        'RUNTIME_SERVICE_CORRELATION', 'EFFECT_OUTCOME_UNKNOWN', 'QUERY_UNEXPECTED_FAILURE'].includes(code)) return say(t('terminal.batch.unconfirmed', {}, locale));
      return uncertain();
    }
    if (!previous.changed) return say(report(previous, undefined, locale));
  }
}

export function useOrderCard(input: { read: SensitiveDelivery | undefined; scopeId: string | undefined; locale: Locale | undefined;
  resume(): void; slot: WindowSlot; session(): string; ready(): boolean; drafting(): boolean; delivered(view: SensitiveCard, ids: readonly string[]): void; say(text: string): void; timeoutMs: number; known: KnownSecretSnapshot | undefined; position: string }) {
  const held = useRef<HeldDelivery | null>(null);
  const { read, scopeId, locale } = input;
  const repeat = useRef<Repeat | null>(null), ignore = useRef(false), active = useRef<AbortController | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const conversation = input.session();
  // A deferred question returns through the same input owner. No new turn or deadline.
  const [, wake] = useState(0);
  const pending = () => held.current?.deferred !== undefined && !active.current;
  useEffect(() => { if (pending() && input.ready()) input.resume(); });
  useLayoutEffect(() => () => {
    active.current?.abort();
    active.current = null;
    repeat.current = null;
    held.current = null;
  }, [conversation]);
  const details = (line: string) => held.current?.session === input.session() && Date.now() < held.current.until && /^(?:detaylandır|detaylandir|show details|details)[.!?]?$/iu.test(line.trim());
  return {
    details,
    progress: checking === conversation && locale ? t('terminal.batch.checking', {}, locale) : null,
    observe(text: string, key: { ctrl: boolean; meta: boolean; eventType?: string }) {
      const last = repeat.current;
      if (!last) return;
      const at = performance.now();
      const gap = last.phase === 'start' ? DECISION_TIMING.carriedMs : DECISION_TIMING.singlePressMs;
      if (key.ctrl || key.meta || !/^y+$/iu.test(text) || key.eventType === 'press' || key.eventType !== 'repeat' && at - last.at >= gap) {
        repeat.current = null;
        return;
      }
      // A legacy TTY marks no repeats. A lone y may start a word, so only a second pulse proves a hold.
      if (last.phase === 'start' && text.length === 1 && key.eventType === undefined) {
        repeat.current = { at, phase: 'single' };
        return;
      }
      last.clearSingle?.();
      repeat.current = { at, phase: 'held' };
      ignore.current = true;
      queueMicrotask(() => { ignore.current = false; });
    },
    draft(text: string, clear: () => void) {
      if (pending() && !input.drafting()) wake(n => n + 1);
      const last = repeat.current;
      if (last?.phase !== 'single') return;
      if (/^y$/iu.test(text)) last.clearSingle = clear;
      else repeat.current = null;
    },
    repeating: () => ignore.current,
    showDetails: (line: string) => details(line) && held.current?.showDetails?.(),
    async open(signal: AbortSignal, details = false, resume = false) {
      const session = input.session();
      if (!scopeId || !read || !locale) return;
      if (resume) {
        if (held.current?.deferred === undefined) return;
        details = held.current.deferred === 'details';
      }
      const controller = new AbortController();
      active.current = controller;
      const current = () => active.current === controller && input.session() === session;
      try {
        await askSensitiveDelivery({ ...input, session, scopeId, read, locale, signal: AbortSignal.any([signal, controller.signal]),
          details, resume, held, current, repeat, checking: value => setChecking(value ? session : null) });
      } finally {
        if (active.current === controller) { active.current = null; setChecking(null); }
      }
    },
  };
}
