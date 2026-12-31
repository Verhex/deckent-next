import type { DatabaseSync } from 'node:sqlite';
import { TargetQueueError, targetQueueRecordSchema } from '#domain/index.js';

type Run = Readonly<{ scopeId: string; runId: string }>;
const key = ({ scopeId, runId }: Run) => JSON.stringify([scopeId, runId]);
const slot = "(CASE WHEN json_valid(record) THEN json_extract(record,'$.effectCommandIds[3]') END)";
const delivery = "json_extract(record,'$.request.operation') IS NOT 'rollback'";

/** The indexed verification slot belongs to the delivery. Rollbacks copy the original's effect ids. */
export function queueVerificationRow(db: DatabaseSync, scopeId: string, runId: string) {
  const rows = db.prepare(`SELECT * FROM target_queue WHERE scope_id=? AND ${slot}=? AND ${delivery} LIMIT 2`).all(scopeId, runId);
  if (rows.length > 1) throw new TargetQueueError('QUEUE_CORRUPT');
  return rows[0];
}

/** Legacy display and delivery exclusion only. A superseded candidate never supplies execution custody. */
export function readVerificationDelivery(db: DatabaseSync, scopeId: string, runId: string) {
  return verificationLink(db, { scopeId, runId }, queueVerificationRow(db, scopeId, runId));
}

function verificationLink(db: DatabaseSync, { scopeId, runId }: Run, row: ReturnType<typeof queueVerificationRow>) {
  // Rescheduling replaces effect ids. Skip the unindexed history search for ids without a digest.
  if (!row && /-[0-9a-f]{64}$/u.test(runId)) {
    row = db.prepare(`SELECT command_id,record FROM target_queue_events WHERE scope_id=? AND ${slot}=? AND json_extract(record,'$.state')='verifying' LIMIT 1`).get(scopeId, runId);
  }
  if (!row) return undefined;
  const ticket = targetQueueRecordSchema.parse(JSON.parse(String(row.record)));
  if (ticket.request.identity.scopeId !== scopeId || ticket.request.commandId !== row.command_id || ticket.effectCommandIds[3] !== runId || !ticket.effectCommandIds[1])
    throw new TargetQueueError('QUEUE_CORRUPT');
  return ticket.effectCommandIds[1];
}

/** One indexed join per monitor page, independent of the number of completed jobs. */
export function verificationPage(db: DatabaseSync, runs: readonly Run[]) {
  const rows = db.prepare(`SELECT k.key AS position,q.command_id,q.record FROM json_each(?) k CROSS JOIN target_queue q
    WHERE q.scope_id=k.value->>0 AND ${slot}=k.value->>1 AND ${delivery}`).all(JSON.stringify(runs.map(run => [run.scopeId, run.runId])));
  const found = new Map<string, typeof rows[number]>();
  for (const row of rows) {
    const id = key(runs[Number(row.position)]!);
    if (found.has(id)) throw new TargetQueueError('QUEUE_CORRUPT');
    found.set(id, row);
  }
  return (run: Run) => verificationLink(db, run, found.get(key(run)));
}
