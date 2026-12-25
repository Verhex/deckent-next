import { isCodedError } from '#platform/index.js';
import type { QueueQuery, QueueReadClient, TargetBatchExecution } from '#engine/index.js';

export type PermitDeliveryPort = (query: QueueQuery) => Promise<TargetBatchExecution>;
type Row = Awaited<ReturnType<QueueReadClient['listTargetQueue']>>['records'][number];
/** Owner 373, slice 1: while a person's terminal is open it asks the service, one ticket per beat, to deliver what the person's job permit covers. It
 * decides nothing: the service refuses anything outside the permit (`WORK_PERMIT_HOLD`) and that ticket keeps its card. Until a permit can exist here
 * (`armed`: the setting was on when the terminal opened, or this terminal showed a card with one) nothing is read, not even the setting. A failure is said once until a beat works. */
export function permitDeliveryWatch(ports: Readonly<{ scopeId: string; /** Never above the queue's own capacity: a larger page is refused. */ pageSize: number; armed: boolean; enabled(): Promise<boolean>; list: QueueReadClient['listTargetQueue']; deliver: PermitDeliveryPort;
  delivered(row: Row): string; failed(error: unknown): string }>) {
  const listeners = new Set<(text: string) => void>(), held = new Set<string>(), told = new Set<string>(); let busy = false, armed = ports.armed;
  const say = (text: string) => { for (const listener of listeners) listener(text); };
  const failed = (error: unknown) => { const code = String((error as { code?: unknown } | null)?.code); if (!told.has(code)) { told.add(code); say(ports.failed(error)); } };
  /** Whether every step of this beat worked. */
  const beat = async (): Promise<boolean> => {
    if (!await ports.enabled()) return true;
    let clean = true;
    for (let after: string | null = null; ;) {
      const { records } = await ports.list({ schemaVersion: 1, scopeId: ports.scopeId, after, limit: ports.pageSize });
      for (const row of records) {
        const key = `${row.commandId}:${row.revision}`;
        if (row.state !== 'awaiting-confirmation' || row.operation !== 'delivery' || !row.delegation || held.has(key)) continue;
        try {
          const result = await ports.deliver({ schemaVersion: 1, scopeId: ports.scopeId, commandId: row.commandId });
          if (result.items.some(item => item.commandId === row.commandId && item.state === 'settled')) say(ports.delivered(row));
          return clean;
        } catch (error) {
          // A hold is this revision's answer: its card asks. Another ticket's turn or a moved revision passes by itself; anything else is said. All are tried on a later beat.
          if (isCodedError(error, 'WORK_PERMIT_HOLD')) held.add(key);
          else if (!isCodedError(error, 'QUEUE_TARGET_BUSY') && !isCodedError(error, 'QUEUE_CONFLICT')) { clean = false; failed(error); }
        }
      }
      const last = records.at(-1); if (!last || records.length < ports.pageSize) return clean;
      after = last.commandId;
    }
  };
  return {
    subscribe(listener: (text: string) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    arm() { armed = true; },
    async tick() { if (busy || !armed) return; busy = true; try { if (await beat()) told.clear(); } catch (error) { failed(error); } finally { busy = false; } },
  };
}
