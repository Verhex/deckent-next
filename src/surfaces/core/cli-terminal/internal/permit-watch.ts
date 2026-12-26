import { isCodedError, t, type Locale } from '#platform/index.js';
import WATCH from './permit-watch.json' with { type: 'json' };
import type { DeliveryTarget, TerminalDeliveryPort } from '#surfaces/core/delivery-port/index.js';
import type { QueueQuery, QueueReadClient, TargetBatchExecution } from '#engine/index.js';

export type PermitDeliveryPort = (query: QueueQuery) => Promise<TargetBatchExecution>;
/** What the open terminal learns from the watch: a line to say (with the part it is about), or a finished beat (null). */
export type PermitListener = (text: string | null, part?: Pick<DeliveryTarget, 'scopeId' | 'runId' | 'taskId'>) => void;
type Row = Awaited<ReturnType<QueueReadClient['listTargetQueue']>>['records'][number];
/** Owner 373, slice 1: while a person's terminal is open it asks the service, one ticket per beat, to deliver what the person's job permit covers. It
 * decides nothing: the service refuses anything outside the permit (`WORK_PERMIT_HOLD`) and that ticket keeps its card; it is asked for again after a growing pause, because a job on hold or an unreadable condition passes. Until a permit can exist here
 * (`armed`: the setting was on when the terminal opened, or this terminal showed a card with one) nothing is read, not even the setting. A failure is said once until a beat works. */
export function permitDeliveryWatch(ports: Readonly<{ scopeId: string; /** Never above the queue's own capacity: a larger page is refused. */ pageSize: number; armed: boolean; enabled(): Promise<boolean>; list: QueueReadClient['listTargetQueue']; deliver: PermitDeliveryPort;
  delivered(row: Row): string; failed(error: unknown): string }>) {
  const listeners = new Set<PermitListener>(), held = new Map<string, Readonly<{ pause: number; left: number }>>(), told = new Set<string>(); let busy = false, armed = ports.armed;
  const say: PermitListener = (text, part) => { for (const listener of listeners) listener(text, part); };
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
        const hold = held.get(key); if (hold?.left) { held.set(key, { ...hold, left: hold.left - 1 }); continue; }
        try {
          const result = await ports.deliver({ schemaVersion: 1, scopeId: ports.scopeId, commandId: row.commandId });
          if (result.items.some(item => item.commandId === row.commandId && item.state === 'settled')) say(ports.delivered(row), row.identity);
          return clean;
        } catch (error) {
          // A hold: its card asks, and this revision is tried again later. Another ticket's turn or a moved revision passes by itself; anything else is said. All are tried on a later beat.
          if (isCodedError(error, 'WORK_PERMIT_HOLD')) { const pause = hold ? Math.min(WATCH.heldBeatsMax, hold.pause + hold.pause) : 1; held.set(key, { pause, left: pause }); }
          else if (!isCodedError(error, 'QUEUE_TARGET_BUSY') && !isCodedError(error, 'QUEUE_CONFLICT')) { clean = false; failed(error); }
        }
      }
      const last = records.at(-1); if (!last || records.length < ports.pageSize) return clean;
      after = last.commandId;
    }
  };
  return {
    subscribe(listener: PermitListener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    arm() { armed = true; },
    async tick() { if (busy || !armed) return; busy = true; try { if (await beat()) told.clear(); } catch (error) { failed(error); } finally { busy = false; } say(null); },
  };
}
/** The terminal's whole side of a job permit: the watch, its beat, and the delivery port whose answer "the permit delivers this part" keeps the watch awake. */
export function permitTerminal(context: Readonly<{ permitDeliveryQueue?: PermitDeliveryPort; deliveryQueue?: Pick<QueueReadClient, 'listTargetQueue'> }>, port: TerminalDeliveryPort | undefined,
  input: Readonly<{ scopeId: string; pageSize: number; armed: boolean; enabled(): Promise<boolean>; locale: Locale; errorText(error: unknown): string; /** Null: not a person's terminal. */ beatMs: number | null }>) {
  const { locale } = input, { permitDeliveryQueue: deliver, deliveryQueue: queue } = context;
  const watch = deliver && queue ? permitDeliveryWatch({ scopeId: input.scopeId, pageSize: input.pageSize, armed: input.armed, enabled: input.enabled, list: query => queue.listTargetQueue(query), deliver,
    delivered: row => t('terminal.permit.delivered', { task: row.identity.taskId, target: row.target.id, run: row.identity.runId }, locale), failed: error => t('terminal.permit.waiting', { error: input.errorText(error) }, locale) }) : null;
  const beat = watch && input.beatMs !== null ? setInterval(() => { void watch.tick(); }, input.beatMs).unref() : null;
  return { arm: () => watch?.arm(), stop: () => { if (beat) clearInterval(beat); }, ...(watch ? { subscribe: watch.subscribe } : {}),
    port: port && watch ? { ...port, async ask(target, how) { const answer = await port.ask(target, how); if (answer.state === 'delivering') watch.arm(); return answer; } } satisfies TerminalDeliveryPort : port };
}
