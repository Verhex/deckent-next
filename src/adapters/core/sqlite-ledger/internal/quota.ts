import type { DatabaseSync } from 'node:sqlite';
import { readWorkerModelPin, sameAttemptIdentity, type AttemptSnapshot, type RunSnapshot } from '#domain/index.js';
import { RunStoreError } from '#engine/index.js';

// Older wait answers dropped the bound flag from the Run, but never changed the classified Attempt.
// Only matching positive evidence can override a projected hold. Never infer the old limit from today's settings.
const overBound = `EXISTS (SELECT 1 FROM attempts a WHERE a.scope_id=q.scope_id AND a.attempt_id=q.attempt_id
  AND CASE WHEN json_valid(a.snapshot) THEN
    json_extract(a.snapshot,'$.identity.scopeId')=q.scope_id AND json_extract(a.snapshot,'$.identity.runId')=q.run_id
    AND json_extract(a.snapshot,'$.identity.attemptId')=q.attempt_id
    AND json_extract(a.snapshot,'$.lastObservation.result.kind')='quota-exhausted'
    AND json_extract(a.snapshot,'$.lastObservation.result.quota.resetsAtMs')=q.resets_at_ms
    AND json_type(a.snapshot,'$.lastObservation.result.resetBoundExceeded')='true' END)`;

/** Restore the classification inside the lifecycle writer before it decides whether a re-wait may resume automatically. */
export function restoreQuotaBounds(db: DatabaseSync, run: RunSnapshot): RunSnapshot {
  if (!run.quotaWaits?.some(wait => wait.rewaits && !wait.resetBoundExceeded && wait.releasedAtMs === undefined)) return run;
  const ids = new Set(db.prepare(`SELECT attempt_id FROM run_quota_waits q WHERE scope_id=? AND run_id=?
    AND released_at_ms IS NULL AND ${overBound}`).all(run.identity.scopeId, run.identity.runId).map(row => row.attempt_id));
  return ids.size ? { ...run, quotaWaits: run.quotaWaits.map(wait => ids.has(wait.identity.attemptId) ? { ...wait, resetBoundExceeded: true } : wait) } : run;
}

/** Installation ledger is the subscription custody boundary; pool/scope changes never evade a held channel. */
export function readQuotaHolds(db: DatabaseSync, run: RunSnapshot, now: number) {
  return run.execution.tasks.flatMap(task => {
    const pin = readWorkerModelPin(task.profile.parameters);
    if (!pin) return [];
    // A re-wait can outlast the provider reset. Only the intersection is a shared hold.
    const hold = db.prepare(`SELECT since_ms,min(deadline_ms,resets_at_ms) AS held_until,resets_at_ms FROM run_quota_waits q
      WHERE channel_id=? AND deadline_ms>? AND resets_at_ms>? AND released_at_ms IS NULL AND channel_held=1
      AND NOT ${overBound} ORDER BY held_until DESC LIMIT 1`)
      .get(pin.pin.channelId, now, now);
    return hold ? [{ taskId: task.taskId, since: Number(hold.since_ms), deadline: Number(hold.held_until), resetsAtMs: Number(hold.resets_at_ms) }] : [];
  });
}
export function quotaHeldTasks(db: DatabaseSync, run: RunSnapshot, now: number): readonly string[] { return readQuotaHolds(db, run, now).map(row => row.taskId); }
/** Caller owns the evaluation transaction. The definite exit is enriched once, with exact identity and revision custody. */
export function persistQuotaAttempt(db: DatabaseSync, current: AttemptSnapshot, next: AttemptSnapshot) {
  if (!sameAttemptIdentity(current.identity, next.identity) || next.revision !== current.revision + 1 || next.lastObservation?.result.kind !== 'quota-exhausted') throw new RunStoreError('RUN_STORE_CONFLICT');
  const changed = db.prepare('UPDATE attempts SET revision=?,snapshot=? WHERE scope_id=? AND attempt_id=? AND revision=?')
    .run(next.revision, JSON.stringify(next), current.identity.scopeId, current.identity.attemptId, current.revision);
  if (changed.changes !== 1) throw new RunStoreError('RUN_STORE_CONFLICT');
}
