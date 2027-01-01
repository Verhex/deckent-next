import { isCodedError, shortId, t, type Locale } from '#platform/index.js';
import WATCH from './permit-watch.json' with { type: 'json' };
import type { DeliveryTarget, TerminalDeliveryPort } from '#surfaces/core/delivery-port/index.js';
import type { QueueQuery, QueueReadClient, TargetBatchExecution, WaitingDelivery } from '#engine/index.js';

export type PermitDeliveryPort = (query: QueueQuery) => Promise<TargetBatchExecution>;
/** What the open terminal learns from the watch: a line to say (with the part it is about), or a finished beat (null). `waits`: the part's ticket that stands for the person's answer; said on every beat, the listener keeps it to once; null: a ready part that has no ticket. */
export type PermitListener = (text: string | null, part?: Pick<DeliveryTarget, 'scopeId' | 'runId' | 'taskId'>, waits?: string | null) => void;
/** The holds that name a question of this person: the service gives them only after it verified that the permit is theirs, and only the answer to its card ends them.
 * Every other one stays silent: no proof of whose it is (`unreadable`, `off`, none given, one added later), or the permit may deliver the part again by itself (`job-stopped`; a setting, policy or rule put back: `target`, `policy`, `rule`, `rule-changed`). */
const THEIRS: readonly unknown[] = ['withdrawn', 'ask-each', 'expired', 'restored', 'task', 'refused', 'predecessor', 'returns', 'size', 'scope', 'sensitive'];
type Row = Awaited<ReturnType<QueueReadClient['listTargetQueue']>>['records'][number];
/** Owner 373, slice 1: while a person's terminal is open it asks the service, one ticket per beat, to deliver what the person's job permit covers. It
 * decides nothing: the service refuses anything outside the permit (`WORK_PERMIT_HOLD`) and that ticket keeps its card; it is asked for again after a growing pause, because a job on hold or an unreadable condition passes. Until a permit can exist here
 * (`armed`: the setting was on when the terminal opened, or this terminal showed a card with one) nothing is read, not even the setting. A failure is said once until a beat works. */
export function permitDeliveryWatch(ports: Readonly<{ scopeId: string; /** Never above the queue's own capacity: a larger page is refused. */ pageSize: number; armed: boolean; enabled(): Promise<boolean>; list: QueueReadClient['listTargetQueue']; deliver: PermitDeliveryPort;
  delivered(row: Row): string; waiting(row: Row): string; failed(error: unknown): string }>) {
  const listeners = new Set<PermitListener>(), held = new Map<string, Readonly<{ pause: number; left: number; theirs: boolean }>>(), told = new Set<string>(); let busy = false, armed = ports.armed;
  const say: PermitListener = (...args) => { for (const listener of listeners) listener(...args); };
  const failed = (error: unknown) => { const code = String((error as { code?: unknown } | null)?.code); if (!told.has(code)) { told.add(code); say(ports.failed(error)); } };
  /** Whether every step of this beat worked. */
  const beat = async (): Promise<boolean> => {
    if (!await ports.enabled()) return true;
    let clean = true;
    for (let after: string | null = null; ;) {
      const { records } = await ports.list({ schemaVersion: 1, scopeId: ports.scopeId, after, limit: ports.pageSize });
      for (const row of records) {
        const key = `${row.commandId}:${row.revision}`;
        if (row.state !== 'awaiting-confirmation' || row.operation !== 'delivery' || !row.delegation) continue;
        const hold = held.get(key); if (hold?.left) { held.set(key, { ...hold, left: hold.left - 1 }); if (hold.theirs) say(ports.waiting(row), row.identity, row.commandId); continue; } // a beat later, so the terminal that opens its card has done so
        try {
          const result = await ports.deliver({ schemaVersion: 1, scopeId: ports.scopeId, commandId: row.commandId });
          if (result.items.some(item => item.commandId === row.commandId && item.state === 'settled')) say(ports.delivered(row), row.identity);
          return clean;
        } catch (error) {
          // A hold: its card asks, and this revision is tried again later. Another ticket's turn or a moved revision passes by itself; anything else is said. All are tried on a later beat.
          if (isCodedError(error, 'WORK_PERMIT_HOLD')) { const pause = hold ? Math.min(WATCH.heldBeatsMax, hold.pause + hold.pause) : 1; held.set(key, { pause, left: pause, theirs: THEIRS.includes(error.params?.['reason']) }); }
          else if (!isCodedError(error, 'QUEUE_TARGET_BUSY') && !isCodedError(error, 'QUEUE_CONFLICT')) { clean = false; failed(error); }
        }
      }
      const last = records.at(-1); if (!last || records.length < ports.pageSize) return clean;
      after = last.commandId;
    }
  };
  return {
    say, subscribe(listener: PermitListener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    arm() { armed = true; },
    async tick() { if (busy || !armed) return; busy = true; try { if (await beat()) told.clear(); } catch (error) { failed(error); } finally { busy = false; } say(null); },
  };
}
/** What waits for this person whatever the setting says, and whoever made the ticket: read from the service, which names only this person's own deliveries. Each state is said once in this
 * terminal, several new ones as one line. Reading changes nothing, and a service that is away or older says nothing. */
export function waitingDeliveriesNotice(ports: Readonly<{ /** This installation delivers through the queue. */ queued(): Promise<boolean>; read(): Promise<readonly WaitingDelivery[]>; unseen?(keys: readonly string[]): Promise<readonly string[]>; summary?(count: number): string; text(part: WaitingDelivery): string; many(count: number): string }>, say: PermitListener) {
  const said = new Set<string>(); let busy = false, initial = true;
  return async (): Promise<void> => {
    if (busy) return; busy = true;
    try {
      if (!await ports.queued()) return;
      const key = (part: WaitingDelivery) => JSON.stringify([part.scopeId, part.runId, part.taskId, part.commandId, part.reason]);
      const fresh = (await ports.read()).filter(part => !said.has(key(part)) && said.add(key(part)));
      const keys = fresh.filter(part => part.reason?.startsWith('order-')).map(key);
      const unseen = keys.length && ports.unseen ? await ports.unseen(keys).catch(() => keys) : keys;
      const orders = fresh.filter(part => unseen.includes(key(part)));
      for (const batch of new Set(orders.map(part => part.batch).filter(Boolean))) {
        const members = orders.filter(part => part.batch === batch);
        say(members.map(part => ports.text(part)).join(' '));
      }
      const done = orders.filter(part => !part.batch && part.reason === 'order-done'), rest = fresh.filter(part => !part.reason?.startsWith('order-'));
      if (initial && done.length && ports.summary) say(ports.summary(done.length));
      for (const part of orders) if (!part.batch && !(initial && ports.summary && part.reason === 'order-done')) say(ports.text(part));
      initial = false;
      if (rest.length > WATCH.waitingLinesMax) say(ports.many(rest.length)); else for (const part of rest) say(ports.text(part), part, part.commandId);
    } catch { return; } finally { busy = false; }
  };
}
/** The terminal's whole side of a job permit: the watch, its beat, and the delivery port whose answer "the permit delivers this part", or a question about a permitted part that failed, keeps the watch awake. */
export function permitTerminal(context: Readonly<{ permitDeliveryQueue?: PermitDeliveryPort; unseenOrders?(scopeId: string, keys: readonly string[]): Promise<readonly string[]>; waitingDeliveries?: (scopeId: string) => Promise<readonly WaitingDelivery[]>; deliveryQueue?: Pick<QueueReadClient, 'listTargetQueue'> }>, port: TerminalDeliveryPort | undefined,
  input: Readonly<{ scopeId: string; pageSize: number; armed: boolean; enabled(): Promise<boolean>; queued(): Promise<boolean>; locale: Locale; errorText(error: unknown): string; /** Null: not a person's terminal. */ beatMs: number | null }>) {
  const { locale } = input, { permitDeliveryQueue: deliver, deliveryQueue: queue, waitingDeliveries } = context;
  const unanswered = ({ runId, taskId }: Pick<WaitingDelivery, 'scopeId' | 'runId' | 'taskId'>) => t('terminal.permit.notice', { title: shortId(taskId), run: shortId(runId) }, locale);
  const watch = deliver && queue ? permitDeliveryWatch({ scopeId: input.scopeId, pageSize: input.pageSize, armed: input.armed, enabled: input.enabled, list: query => queue.listTargetQueue(query), deliver,
    delivered: row => t('terminal.permit.delivered', { title: shortId(row.identity.taskId), run: shortId(row.identity.runId) }, locale),
    waiting: row => unanswered(row.identity), failed: error => t('terminal.permit.waiting', { error: input.errorText(error) }, locale) }) : null;
  const notice = watch && waitingDeliveries ? waitingDeliveriesNotice({ queued: input.queued, read: () => waitingDeliveries(input.scopeId), many: count => t('terminal.permit.waitingMany', { count }, locale),
    unseen: async keys => context.unseenOrders?.(input.scopeId, keys) ?? keys,
    summary: count => t('terminal.deliveryOrder.recent', { count }, locale),
    text: part => part.reason === 'order-done' ? t('terminal.deliveryOrder.delivered', { jobs: part.runId }, locale)
      : part.reason === 'order-failed' ? t('terminal.deliveryOrder.failed', { jobs: part.runId }, locale)
      : part.reason === 'order-timeout' ? t('terminal.deliveryOrder.timeout', { jobs: part.runId }, locale)
      : part.reason === 'order-expired' ? t('terminal.deliveryOrder.expired', { jobs: part.runId }, locale)
      : part.reason === 'order-held' ? t('terminal.deliveryOrder.blocked', { jobs: part.runId }, locale) : part.commandId !== null ? unanswered(part) : t('terminal.permit.ready', { title: shortId(part.taskId), run: shortId(part.runId) }, locale) }, watch.say) : null;
  // The delivery beat first: what the permit just delivered no longer waits.
  const beat = watch && input.beatMs !== null ? setInterval(() => { void watch.tick().then(notice); }, input.beatMs).unref() : null;
  return { arm: () => watch?.arm(), stop: () => { if (beat) clearInterval(beat); }, ...(watch ? { subscribe: watch.subscribe } : {}),
    port: port && watch ? { ...port, async ask(target, how) { try { const answer = await port.ask(target, how); if (answer.state === 'delivering') watch.arm(); return answer; } catch (error) { if (isCodedError(error, 'QUEUE_ASK_NOT_RECORDED')) watch.arm(); throw error; } } } satisfies TerminalDeliveryPort : port };
}
