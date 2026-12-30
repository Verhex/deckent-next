import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { shortId, t, type KnownSecretSnapshot, type Locale } from '#platform/index.js';
import type { SensitiveCard, SensitiveDelivery, SensitiveResult } from '#engine/index.js';
import { DECISION_TIMING, decisionKey } from '#surfaces/core/terminal-kit/index.js';
import { span, humanRecordText } from '#surfaces/core/terminal-render/index.js';
import { useFocusOwner, useQuietArming, Window } from '#surfaces/core/terminal-window/index.js';

type WindowSlot = { ask(render: (resolve: (answer: string | null) => void) => ReactNode): Promise<string | null>; close(): void };
export type OrderCardReady = (order?: SensitiveCard, replacing?: boolean) => boolean;

type HeldDelivery = NonNullable<Awaited<ReturnType<SensitiveDelivery>>> & { session: string; until: number; showDetails?: () => boolean };
type Input = Readonly<{ session: string; scopeId: string; read: SensitiveDelivery; held: { current: HeldDelivery | null };
  signal: AbortSignal; slot: WindowSlot; ready(view: SensitiveCard, replacing: boolean): boolean; say(text: string): void; timeoutMs: number;
  details: boolean; known: KnownSecretSnapshot | undefined; locale: Locale; position: string }>;

function Card({ card, input, replacing, close }: { card: HeldDelivery; replacing: boolean; input: Input; close(value: string | null): void }) {
  const { view } = card, focus = useFocusOwner();
  const [sending, setSending] = useState(false);
  // Repeats from the last answer must end before the new question starts tracking typed text.
  const quiet = useQuietArming(replacing, DECISION_TIMING.singlePressMs);
  const waiting = sending || replacing && !quiet.shown;
  const { locale, position, known } = input;
  const [details, show] = useState(input.details);
  useLayoutEffect(() => {
    card.showDetails = () => {
      if (waiting || !focus.composing || !focus.focusTop()) return false;
      show(true);
      return true;
    };
    return () => { delete card.showDetails; };
  }, [card, focus, waiting]);
  if (waiting) return <Window title={[span(t('terminal.batch.checking', {}, locale))]} hints="" position={position} decision={false} answers={null} onInput={() => { quiet.touch(); return true; }} />;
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
  return <Window title={[span(details ? t('terminal.batch.details', {}, locale) : t('terminal.batch.title', {}, locale))]}
    body={[t('terminal.batch.target', { target: clean(view.target) }, locale), ...lines].map(line => ({ spans: [span(line)] }))}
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
      if (answer) setSending(true);
      close(answer);
      return true;
    }} />;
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

/** Details stay with the question in this conversation. No turn, message or model can submit an answer. */
async function askSensitiveDelivery(input: Input) {
  const { session, held, slot, locale, signal, say } = input;
  let details = input.details, replacing = false, previous: SensitiveResult | undefined;
  let owner: HeldDelivery | undefined;
  const close = () => { if (owner) slot.close(); };
  signal.addEventListener('abort', close, { once: true });
  try {
    while (!signal.aborted) {
      if (!details) {
        held.current = null;
        const next = await input.read(input.scopeId).catch(() => undefined);
        if (signal.aborted || replacing && !owner) return;
        if (previous) {
          const summary = report(previous, next?.view, locale);
          if (summary) say(summary);
        }
        if (!next) {
          if (replacing) say(t('terminal.batch.missing', {}, locale));
          else if (next === undefined) say(t('terminal.batch.unsent', {}, locale));
          return;
        }
        held.current = { ...next, session, until: Math.min(next.view.expiresAt, Date.now() + input.timeoutMs) };
      }
      const card = held.current;
      if (!card || session !== card.session) return;
      if (Date.now() >= card.until) { held.current = null; return say(t('terminal.batch.expired', {}, locale)); }
      if (!input.ready(card.view, replacing)) return say(t('terminal.batch.deferred', {}, locale));
      // Keep the window in charge of input through the answer and the next read.
      const timer = setTimeout(close, Math.max(0, card.until - Date.now()));
      owner = card;
      const answer = await new Promise<string | null>(resolve => {
        const props = { input: { ...input, details }, card, replacing };
        void slot.ask(() => <Card {...props} close={resolve} />).then(() => {
          if (owner === card) owner = undefined;
          resolve(null);
        });
      });
      clearTimeout(timer);
      replacing = true;
      if (signal.aborted) return;
      if (Date.now() >= card.until) { held.current = null; return say(t('terminal.batch.expired', {}, locale)); }
      if (answer !== 'yes' && answer !== 'no') return say(t('terminal.batch.closed', {}, locale));
      held.current = null;
      details = false;
      previous = undefined;
      try {
        previous = await card.answer(answer);
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        if (code === 'DELIVERY_CONFIRMATION_DECLINED') return say(t('terminal.batch.no', {}, locale));
        if (code === 'LOCAL_RUNTIME_UNAVAILABLE' || code === 'DELIVERY_INTERACTIVE_REQUIRED') return say(t('terminal.batch.unsent', {}, locale));
        if (answer === 'yes' && code === 'QUEUE_CONFIRMATION_REQUIRED') { say(t('terminal.batch.rejected', {}, locale)); continue; }
        if (answer === 'no' || code && !['LOCAL_RUNTIME_TRANSPORT', 'RUNTIME_SERVICE_TRANSPORT', 'RUNTIME_SERVICE_RESPONSE_LIMIT',
          'RUNTIME_SERVICE_CORRELATION', 'EFFECT_OUTCOME_UNKNOWN', 'QUERY_UNEXPECTED_FAILURE'].includes(code)) return say(t('terminal.batch.unconfirmed', {}, locale));
        return say(t('terminal.deliveryOrder.unknown', { jobs: t('terminal.deliveryOrder.group', {}, locale) }, locale));
      }
      if (!previous.changed) return say(report(previous, undefined, locale));
      say(t('terminal.batch.changedCard', {}, locale));
    }
  } finally {
    signal.removeEventListener('abort', close);
    close();
  }
}

export function useOrderCard(input: { read: SensitiveDelivery | undefined; scopeId: string | undefined; locale: Locale | undefined;
  slot: WindowSlot; session(): string; ready(view: SensitiveCard, replacing: boolean): boolean; say(text: string): void; timeoutMs: number; known: KnownSecretSnapshot | undefined; position: string }) {
  const held = useRef<HeldDelivery | null>(null);
  const { read, scopeId, locale } = input;
  const details = (line: string) => held.current?.session === input.session() && Date.now() < held.current.until && /^(?:detaylandır|detaylandir|show details|details)[.!?]?$/iu.test(line.trim());
  return {
    details,
    showDetails: (line: string) => details(line) && held.current?.showDetails?.(),
    async open(signal: AbortSignal, details = false) {
      const session = input.session();
      if (scopeId && read && locale) await askSensitiveDelivery({ ...input, session, scopeId, read, locale, signal, details, held,
        ready: (view, replacing) => session === input.session() && input.ready(view, replacing) });
    },
  };
}
