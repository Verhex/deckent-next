import { useRef, useState, type ReactNode } from 'react';
import { shortId, t, type KnownSecretSnapshot, type Locale } from '#platform/index.js';
import type { SensitiveCard, SensitiveDelivery } from '#engine/index.js';
import { decisionKey } from '#surfaces/core/terminal-kit/index.js';
import { span, humanRecordText } from '#surfaces/core/terminal-render/index.js';
import { Window } from '#surfaces/core/terminal-window/index.js';

type WindowSlot = { ask(render: (resolve: (answer: string | null) => void) => ReactNode): Promise<string | null>; close(): void };
export type OrderCardReady = (order?: SensitiveCard) => boolean;

type HeldDelivery = NonNullable<Awaited<ReturnType<SensitiveDelivery>>> & { session: string; until: number };
type Input = Readonly<{ session: string; scopeId: string; read: SensitiveDelivery; held: { current: HeldDelivery | null };
  signal: AbortSignal; slot: WindowSlot; ready(view: SensitiveCard): boolean; say(text: string): void; timeoutMs: number;
  details: boolean; known: KnownSecretSnapshot | undefined; locale: Locale; position: string }>;

function Card({ view, input, close }: { view: SensitiveCard; input: Input; close(value: string | null): void }) {
  const { locale, position, known } = input;
  const [details, show] = useState(input.details);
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
      if (decision === 'yes') { if (meta?.atEnd) close('yes'); }
      else close(!meta?.unseen && text.toLowerCase() === 'n' ? 'no' : null);
      return true;
    }} />;
}

/** Details stay with the question in this conversation. No turn, message or model can submit an answer. */
async function askSensitiveDelivery(input: Input) {
  const { session, held, slot, locale, signal, say } = input;
  let details = input.details;
  try {
    for (;;) {
      if (!details) {
        held.current = null;
        const next = await input.read(input.scopeId);
        if (!next) return;
        held.current = { ...next, session, until: Math.min(next.view.expiresAt, Date.now() + input.timeoutMs) };
      }
      const card = held.current;
      if (!card || session !== card.session || signal.aborted) return;
      if (Date.now() >= card.until) { held.current = null; return say(t('terminal.batch.expired', {}, locale)); }
      if (!input.ready(card.view)) return say(t('terminal.batch.deferred', {}, locale));
      const close = () => slot.close(), timer = setTimeout(close, Math.max(0, card.until - Date.now()));
      signal.addEventListener('abort', close, { once: true });
      const choice = await slot.ask(resolve => <Card input={{ ...input, details }} view={card.view} close={resolve} />)
        .finally(() => { clearTimeout(timer); signal.removeEventListener('abort', close); });
      if (signal.aborted) return;
      if (Date.now() >= card.until) { held.current = null; return say(t('terminal.batch.expired', {}, locale)); }
      if (choice !== 'yes' && choice !== 'no') return say(t('terminal.batch.closed', {}, locale));
      held.current = null;
      const result = await card.answer(choice);
      const jobs = (ids: string[]) => ids.map(id => shortId(id)).join(', ');
      say([result.delivered.length && t('terminal.deliveryOrder.delivered', { jobs: jobs(result.delivered) }, locale),
        result.queued.length && t('terminal.deliveryOrder.pending', { jobs: jobs(result.queued) }, locale),
        result.stopped.length && t('terminal.deliveryOrder.blocked', { jobs: jobs(result.stopped) }, locale),
        result.unknown.length && t('terminal.deliveryOrder.unknown', { jobs: jobs(result.unknown) }, locale)].filter(Boolean).join(' '));
      if (!result.changed) return;
      details = false;
    }
  } catch (error) {
    say((error as { code?: string } | null)?.code === 'DELIVERY_CONFIRMATION_DECLINED' ? t('terminal.batch.no', {}, locale)
      : t('terminal.deliveryOrder.unknown', { jobs: t('terminal.deliveryOrder.group', {}, locale) }, locale));
  }
}

export function useOrderCard(input: { read: SensitiveDelivery | undefined; scopeId: string | undefined; locale: Locale | undefined;
  slot: WindowSlot; session(): string; ready(view: SensitiveCard): boolean; say(text: string): void; timeoutMs: number; known: KnownSecretSnapshot | undefined; position: string }) {
  const held = useRef<HeldDelivery | null>(null);
  const { read, scopeId, locale } = input;
  return {
    details: (line: string) => held.current?.session === input.session() && /^(?:detaylandır|detaylandir|show details|details)[.!?]?$/iu.test(line.trim()),
    async open(signal: AbortSignal, details = false) {
      const session = input.session();
      if (scopeId && read && locale) await askSensitiveDelivery({ ...input, session, scopeId, read, locale, signal, details, held,
        ready: view => session === input.session() && input.ready(view) });
    },
  };
}
