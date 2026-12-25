import { isCodedError } from '#platform/index.js';
import type { QueueQuery, QueueReadClient, TargetBatchExecution } from '#engine/index.js';

export type PermitDeliveryPort = (query: QueueQuery) => Promise<TargetBatchExecution>;
type Row = Awaited<ReturnType<QueueReadClient['listTargetQueue']>>['records'][number];
/** Owner 373, slice 1: while a person's terminal is open it asks the service, one ticket per beat, to deliver what the person's job permit covers. It
 * decides nothing: the service refuses anything outside the permit (`WORK_PERMIT_HOLD`) and that ticket keeps its card. With the setting off nothing is read. */
export function permitDeliveryWatch(ports: Readonly<{ scopeId: string; pageSize: number; enabled(): Promise<boolean>; list: QueueReadClient['listTargetQueue']; deliver: PermitDeliveryPort;
  delivered(row: Row): string }>) {
  const listeners = new Set<(text: string) => void>(), held = new Set<string>(); let busy = false;
  const beat = async () => {
    if (!await ports.enabled()) return;
    for (let after: string | null = null; ;) {
      const { records } = await ports.list({ schemaVersion: 1, scopeId: ports.scopeId, after, limit: ports.pageSize });
      for (const row of records) {
        const key = `${row.commandId}:${row.revision}`;
        if (row.state !== 'awaiting-confirmation' || row.operation !== 'delivery' || !row.delegation || held.has(key)) continue;
        try {
          const result = await ports.deliver({ schemaVersion: 1, scopeId: ports.scopeId, commandId: row.commandId });
          if (result.items.some(item => item.commandId === row.commandId && item.state === 'settled')) for (const listener of listeners) listener(ports.delivered(row));
          return;
        } catch (error) {
          // A hold is this revision's answer: its card asks. Anything else (an earlier ticket owns the target, the service is away) is tried on a later beat.
          if (isCodedError(error, 'WORK_PERMIT_HOLD')) held.add(key);
        }
      }
      const last = records.at(-1); if (!last || records.length < ports.pageSize) return;
      after = last.commandId;
    }
  };
  return {
    subscribe(listener: (text: string) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async tick() { if (busy) return; busy = true; try { await beat(); } catch { /* read again on the next beat; the queue itself shows every ticket */ } finally { busy = false; } },
  };
}
