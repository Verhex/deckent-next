import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ModelCapacityNotice } from '#engine/index.js';
import { loginWaitObserver, loginOccupancy, timedLoginWait, loginTransition, loginGuardPath, workerLogin, type LoginUse } from '#adapters/core/native-cli-registry/index.js';
import { ensurePrivateLockDirectory, cliLockHeld, legacyBusy, removeOwnMarker, type LegacyBusy, withSharedFileLock, withExclusiveFileLock, type ExclusiveFileLock, barrier, enterSharedFile, releaseGuard, acquisitionFailed, runUnderGuard } from '#adapters/core/file-lock/index.js';
import { DeckentError, PinnedFileError, probeProcessExistence, readPinnedFile } from '#platform/index.js';
import { refuse } from './contract.js';
import type { HeadlessEntry } from './env.js';

const read = async (path: string) => {
  try { return (await readPinnedFile(path))?.bytes.toString('utf8') ?? null; }
  catch (error) {
    if (error instanceof PinnedFileError && error.reason === 'changed')
      refuse('HEADLESS_PREFLIGHT_FAILED', { check: 'lock-marker-read-changed' });
    refuse('HEADLESS_PREFLIGHT_FAILED', { check: 'lock-marker-read' });
  }
};
/** Permanent guard inode protects both legacy markers and shared slots. */
const reserved = new WeakSet<LoginUse>();
type LoginRelease = (() => Promise<void>) & { markTerminationUnconfirmed?(): Promise<void> };
/** The same non-serializable use object carries custody across preflight and the actual CLI. */
export async function reserveWorkerLogin(entry: HeadlessEntry, worker: LoginUse, signal: AbortSignal): Promise<LoginRelease | null> {
  const policy = workerLogin(worker);
  if (!policy) return async () => {};
  if (policy.state !== 'ready') return null;
  try {
    const held = await acquireLogin(entry, worker.configDir, worker.stateDir, Date.now, signal, worker, false, true);
    reserved.add(worker);
    return Object.assign(async () => {
      if (!reserved.delete(worker)) return;
      try { await held.cleanup(); } finally { releaseGuard(held.lock); }
    }, { markTerminationUnconfirmed: async () => { if (reserved.has(worker)) await held.custody?.markTerminationUnconfirmed?.(); } });
  } catch (error) {
    if (error instanceof DeckentError && error.code === 'HEADLESS_LOGIN_BUSY' && (error.params?.['holder'] === 'legacy-unverified' || error.params?.['holder'] === 'legacy-process-unverified')) throw error;
    if (error instanceof DeckentError && (error.code === 'HEADLESS_LOGIN_BUSY' || error.code === 'HEADLESS_LOGIN_REQUIRED')) return null;
    throw error;
  }
}
export async function withLoginLock<T>(entry: HeadlessEntry, configDir: string, stateDir: string, now: () => number, run: () => Promise<T>, signal?: AbortSignal, worker?: LoginUse, voluntary: boolean | ((active: number) => void) = false, notify?: ModelCapacityNotice): Promise<T> {
  if (worker && reserved.has(worker) && worker.configDir === configDir && worker.stateDir === stateDir) {
    signal?.throwIfAborted();
    if (workerLogin(worker)?.state !== 'ready') refuse('HEADLESS_LOGIN_REQUIRED', { reason: 'worker-stopped' });
    return run();
  }
  const held = await acquireLogin(entry, configDir, stateDir, now, signal, worker, voluntary, false, notify);
  return runUnderGuard(held.lock, run, held.cleanup, signal);
}
async function acquireLogin(entry: HeadlessEntry, configDir: string, stateDir: string, now: () => number, signal: AbortSignal | undefined,
  worker: LoginUse | undefined, voluntary: boolean | ((active: number) => void), immediate = false, notify?: ModelCapacityNotice) {
  const { names, waitMs, pollMs } = entry.headless.isolation.refreshLock, path = loginGuardPath(configDir, stateDir), directory = dirname(path);
  await ensurePrivateLockDirectory(directory);
  const token = randomUUID(), deadline = performance.now() + (immediate ? 0 : waitMs);
  const share = worker && worker.configDir === configDir && worker.stateDir === stateDir && workerLogin(worker) ? worker : undefined;
  let lock: Pick<ExclusiveFileLock, 'release'> | null, custody: Awaited<ReturnType<typeof enterSharedFile>> = null;
  const intent = voluntary ? await withExclusiveFileLock(path + '.intent-' + token, { waitMs: 0, pollMs, signal }) : null;
  const onWait = notify && loginWaitObserver(entry, configDir, path, deadline, notify);
  let announced = -1;
  try {
    for (;;) {
      let holder: 'cli' | 'guard' | 'slots' | LegacyBusy = 'guard';
      const serial = share && workerLogin(share)?.unobservable;
      lock = await (share && !serial ? withSharedFileLock : withExclusiveFileLock)(`${path}.guard`, { waitMs: voluntary ? 0 : Math.max(0, deadline - performance.now()), pollMs, signal, onWait })
        .catch((error: unknown) => acquisitionFailed(error, signal));
      if (lock) {
        try {
          if (share || await read(path) === barrier) {
            custody = await enterSharedFile(path, share?.resourceKey, { waitMs: immediate ? waitMs : Math.max(0, deadline - performance.now()), pollMs, signal, onWait }, read, waitMs, () => {
              const policy = share && workerLogin(share);
              if (!policy || policy.path !== path || policy.state === 'conflict') refuse('HEADLESS_LOGIN_BUSY', { holder: 'ledger-conflict' });
              if (policy.state === 'stopped') refuse('HEADLESS_LOGIN_REQUIRED', { reason: 'worker-stopped' });
              const occupancy = loginOccupancy(path);
              if (timedLoginWait(path) || occupancy.pending) return 0;
              return occupancy.unobservable ? entry.headless.connect.maxInFlight : policy.limit;
            }, malformed => loginTransition(path, malformed ? 'malformed-recovered' : 'recovered'), probeProcessExistence, () => loginTransition(path, 'unsafe-temporary'));
            if (custody) break;
            holder = 'slots';
          } else {
            const legacy = await legacyBusy(path, read, probeProcessExistence);
            if (legacy) holder = legacy;
            else if (await cliLockHeld(configDir, names)) holder = 'cli';
            else {
              await writeFile(path, JSON.stringify({ schemaVersion: 2, pid: process.pid, atMs: now(), token }), { mode: 0o600, flag: 'wx' })
                .catch(() => refuse('HEADLESS_PREFLIGHT_FAILED', { check: 'lock-marker-write' }));
              break;
            }
          }
        } catch (error) {
          try { releaseGuard(lock); } catch { /* Keep the acquisition failure. */ }
          throw error;
        }
        releaseGuard(lock);
      }
      if (voluntary && holder === 'guard') {
        const active = loginOccupancy(path).execution;
        if (typeof voluntary === 'function' && announced !== active) voluntary(active);
        announced = active;
      } else if (performance.now() >= deadline) refuse('HEADLESS_LOGIN_BUSY', { holder });
      if (onWait) await onWait();
      await delay(pollMs, undefined, signal ? { signal } : undefined);
    }
    return { lock, custody, cleanup: () => custody ? custody.release() : removeOwnMarker(path, token, read) };
  } finally { await intent?.remove(); }
}
