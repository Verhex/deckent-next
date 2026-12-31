import { ErrorRegistry, sha256 } from '#platform/index.js';
import { withExclusiveFileLock } from '#adapters/index.js';
import type { EffectTargetCustody } from '#engine/index.js';
/** A target record waits only for another writer of the same record (or, rarely, of one with the same lock file); the ledger itself is never held. */
const POLL_MS = 50, LOCK_NAME_CHARS = 2;
/**
 * One operating-system lock per target record beside the ledger, shared by every process that uses this ledger; the system frees it when its holder dies.
 * The probe refuses before any intent is recorded when this host cannot lock (the native lock is missing), instead of leaving a claim nobody can finish.
 */
export async function ledgerTargetCustody(ledger: string, waitMs: number, probe: boolean): Promise<EffectTargetCustody> {
  const enter = (name: string, wait: number) => withExclusiveFileLock(`${ledger}-target-${name}`, { waitMs: wait, pollMs: POLL_MS });
  if (probe) (await enter('probe', 0))?.release();
  return { async hold(target, work) {
    const lock = await enter(sha256(JSON.stringify([target.kind, target.id])).slice(0, LOCK_NAME_CHARS), waitMs);
    if (!lock) throw ErrorRegistry.createError('EFFECT_TARGET_BUSY');
    try { return await work(); } finally { lock.release(); }
  } };
}
