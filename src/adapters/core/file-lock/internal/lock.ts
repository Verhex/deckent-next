import { isCodedError } from '#platform/index.js';
import { setTimeout as delay } from 'node:timers/promises';
import { acquireSharedFileLock, acquireLedgerLock, type LedgerLock } from '#adapters/core/local-runtime-socket/index.js';

export type ExclusiveFileLock = LedgerLock;
/** X11 (KG7 F5) [floor]: the one exclusive file lock, an exclusive kernel `flock` on a private companion file. The kernel frees it when its holder
 * dies; a live holder is never displaced. Polls every `pollMs` until `waitMs` (0 = one try); `null` = still held then. An unsafe file or a
 * missing native addon throws (`acquireLedgerLock` codes). Release never unlinks: another waiter must not lock a different inode. */
export type Bounds = Readonly<{ waitMs: number; pollMs: number; signal?: AbortSignal | undefined; onWait?: (() => void | Promise<void>) | undefined }>;
export const withExclusiveFileLock = (path: string, bounds: Bounds) => waitForLock(path, bounds, acquireLedgerLock);
export const withSharedFileLock = (path: string, bounds: Bounds) => waitForLock(path, bounds, acquireSharedFileLock);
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
