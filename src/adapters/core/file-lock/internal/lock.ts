import { isCodedError } from '#platform/index.js';
import { closeSync, lstatSync, openSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { openLedgerDatabase } from '#adapters/core/sqlite-ledger/index.js';
import { LocalRuntimeSocketError, acquireSharedFileLock, acquireLedgerLock, type LedgerLock } from '#adapters/core/local-runtime-socket/index.js';

export type ExclusiveFileLock = LedgerLock;
/** X11 (KG7 F5) [floor]: the one exclusive file lock, an exclusive kernel `flock` on a private companion file. The kernel frees it when its holder
 * dies; a live holder is never displaced. Polls every `pollMs` until `waitMs` (0 = one try); `null` = still held then. An unsafe file or a
 * missing native addon throws (`acquireLedgerLock` codes). Release never unlinks: another waiter must not lock a different inode. */
export type Bounds = Readonly<{ waitMs: number; pollMs: number; signal?: AbortSignal | undefined; onWait?: (() => void | Promise<void>) | undefined }>;
export const withExclusiveFileLock = (path: string, bounds: Bounds) => waitForLock(path, bounds, acquireLedgerLock);
export const withSharedFileLock = (path: string, bounds: Bounds) => waitForLock(path, bounds, acquireSharedFileLock);
/** The same exclusion where the native addon may be missing: SQLite's own exclusive lock on an empty companion file, which needs nothing the ledger beside
 * it does not already need. The system frees it when its holder dies. It does not see a `withExclusiveFileLock` holder of the same path, nor the reverse. */
export const withDatabaseFileLock = (path: string, bounds: Bounds): Promise<{ release(): void } | null> => waitForLock(path, bounds, acquireDatabaseLock);
function acquireDatabaseLock(path: string) {
  // Only ever creates: closing a second descriptor of an existing lock file would drop a lock this process holds on it.
  try { closeSync(openSync(path, 'wx', 0o600)); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  const file = lstatSync(path); // the same refusal as the native lock: a link, another owner, a wider mode or a second name could be swapped under a holder
  if (!file.isFile() || file.nlink !== 1 || process.getuid && (file.uid !== process.getuid() || (file.mode & 0o777) !== 0o600)) throw new LocalRuntimeSocketError('LOCAL_RUNTIME_ENDPOINT_UNSAFE', undefined, undefined, 'ledger-lock');
  const db = openLedgerDatabase(path);
  try { db.exec('PRAGMA busy_timeout=0; PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE'); }
  catch (error) { db.close(); throw (error as { errcode?: unknown }).errcode === 5 ? new LocalRuntimeSocketError('LOCAL_RUNTIME_ALREADY_RUNNING', { cause: error }) : error; }
  return { release: () => { if (db.isOpen) db.close(); } };
}
async function waitForLock<T>(path: string, bounds: Bounds, acquire: (path: string) => T): Promise<T | null> {
  let onWait = bounds.onWait;
  const deadline = performance.now() + bounds.waitMs;
  for (;;) {
    bounds.signal?.throwIfAborted();
    try { return acquire(path); }
    catch (error) { if (!isCodedError(error, 'LOCAL_RUNTIME_ALREADY_RUNNING')) throw error; }
    if (performance.now() >= deadline) return null;
    if (onWait) { await onWait(); onWait = undefined; }
    await delay(bounds.pollMs, undefined, bounds.signal ? { signal: bounds.signal } : undefined);
  }
}
