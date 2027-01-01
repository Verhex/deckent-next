import { ErrorRegistry, sha256 } from '#platform/index.js';
import { withDatabaseFileLock } from '#adapters/index.js';
import type { EffectTargetCustody } from '#engine/index.js';
/** A target record waits only for another writer of the same record (or, rarely, of one with the same lock file); the ledger itself is never held. */
const POLL_MS = 50, LOCK_NAME_CHARS = 2;
/**
 * One operating-system lock per target record beside the ledger, shared by every process that uses this ledger; the system frees it when its holder dies.
 * It is the same on every host: a sender without a lock could still write after a person elsewhere closed the command.
 */
export const ledgerTargetCustody = (ledger: string, waitMs: number): EffectTargetCustody => ({ async hold(target, work) {
  const lock = await withDatabaseFileLock(`${ledger}-target-${sha256(JSON.stringify([target.kind, target.id])).slice(0, LOCK_NAME_CHARS)}`, { waitMs, pollMs: POLL_MS });
  if (!lock) throw ErrorRegistry.createError('EFFECT_TARGET_BUSY');
  try { return await work(); } finally { lock.release(); }
} });
