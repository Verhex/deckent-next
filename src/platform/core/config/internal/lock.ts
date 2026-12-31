import { open, mkdir, unlink, lstat, rename, rmdir, readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { ErrorRegistry } from '#platform/core/errors/index.js';
import { emit } from '#platform/core/output/index.js';
import { t, resolveLocale, type Locale } from '#platform/core/i18n/index.js';
import { SystemTrustedClock, MAX_WALL_SKEW_MS, type ClockSample, type TrustedClock } from '#platform/core/clock/index.js';
import { getConfigFieldDefault } from '#platform/core/config-fields/index.js';
import { makePrivateDirectory } from '#platform/core/utils/index.js';
import { processExists } from '#platform/core/host/index.js';
import type { ConfigWarning } from './validate/issues.js';

const STALE_MS = 10 * 60_000;
interface Owner { pid?: number; hostname?: string; createdAt?: string; nonce?: string }
export interface ConfigLockOptions { onWarning?: (warning: ConfigWarning) => void; locale?: Locale; signal?: AbortSignal }
async function observe(lock: string, clock: TrustedClock, started: ClockSample) {
  const stat = await lstat(lock);
  if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD');
  const ownerPath = stat.isDirectory() ? join(lock, 'owner.json') : lock;
  let owner: Owner = {};
  try {
    const info = await lstat(ownerPath);
    // A legacy lock file can be replaced by a new owner's directory between these observations.
    // Changed generations are contention, not malformed metadata; never reclaim the replacement.
    if (!stat.isDirectory() && (info.ino !== stat.ino || info.dev !== stat.dev || info.birthtimeMs !== stat.birthtimeMs)) return null;
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD');
    const handle = await open(ownerPath, 'r');
    try {
      const opened = await handle.stat();
      if (opened.ino !== info.ino || opened.dev !== info.dev) return null;
      try {
        const parsed: unknown = JSON.parse(await handle.readFile('utf8'));
        if (parsed && typeof parsed === 'object') {
          const value = parsed as Record<string, unknown>;
          owner = { ...(typeof value['pid'] === 'number' ? { pid: value['pid'] } : {}),
            ...(typeof value['hostname'] === 'string' ? { hostname: value['hostname'] } : {}),
            ...(typeof value['nonce'] === 'string' ? { nonce: value['nonce'] } : {}),
            ...(typeof value['createdAt'] === 'string' ? { createdAt: value['createdAt'] } : {}) };
        }
      }
      catch { /* Incomplete publication: grace period via directory mtime. */ }
    } finally { await handle.close(); }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Windows can deny opening metadata while its owner unlinks it. An unreadable
    // owner is contention, never evidence of death: retry within the caller's deadline.
    if (code === 'EPERM' || code === 'EACCES') return null;
    if (code !== 'ENOENT') throw error;
  }
  let empty = false;
  if (stat.isDirectory()) {
    try { empty = (await readdir(lock)).length === 0; }
    catch (error) {
      // A Windows delete-pending directory is unobservable, never proof of a stale or empty lock.
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EPERM' || code === 'EACCES') return null;
      throw error;
    }
  }
  const named = await lstat(lock);
  if (stat.ino !== named.ino || stat.dev !== named.dev || stat.mtimeMs !== named.mtimeMs) return null;
  const validPid = Number.isSafeInteger(owner.pid) && owner.pid! > 0;
  const created = typeof owner.createdAt === 'string' ? Date.parse(owner.createdAt) : NaN;
  const since = Number.isFinite(created) ? Math.min(created, stat.mtimeMs) : stat.mtimeMs;
  // Anchor foreign wall metadata once; elapsed waiting must advance even while the wall floor stalls.
  const now = started.wallMs + clock.sample().monotonicMs - started.monotonicMs;
  const ageSeconds = Math.max(0, (now - since - MAX_WALL_SKEW_MS) / 1000);
  // Legacy pid-only files were local; remote and permission-denied owners are never presumed dead.
  const local = owner.hostname === undefined || owner.hostname === hostname();
  const gone = local && validPid && !processExists(owner.pid!);
  const stale = gone || (local && !validPid && ageSeconds * 1000 > STALE_MS);
  return { stat, owner, ageSeconds, stale, empty };
}
/** Keep generation tombstones: a second rename cannot overwrite a nonempty directory.
 * New owners always use directories, so even legacy FILE tombstones fence delayed reclaimers.
 * This prevents a delayed stale reclaimer from moving a newer live owner's lock (rename has no CAS).
 */
async function reclaim(lock: string, observed: NonNullable<Awaited<ReturnType<typeof observe>>>, options: ConfigLockOptions, clock: TrustedClock, started: ClockSample, display: string): Promise<boolean> {
  const current = await observe(lock, clock, started);
  if (!current?.stale || current.stat.dev !== observed.stat.dev || current.stat.ino !== observed.stat.ino
    || current.stat.birthtimeMs !== observed.stat.birthtimeMs || current.stat.mtimeMs !== observed.stat.mtimeMs
    || current.owner.nonce !== observed.owner.nonce) return false;
  const stalePath = `${lock}.stale-${current.stat.dev}-${current.stat.ino}-${current.stat.birthtimeMs}`;
  try {
    if (current.empty) await rmdir(lock); // Atomic removal only while unpublished; cannot remove a populated live lock.
    else await rename(lock, stalePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'ENOENT', 'EISDIR'].includes(code)) return false;
    // Windows may report an existing protected rename destination as EPERM/EACCES.
    if (['EPERM', 'EACCES'].includes(code) && await lstat(stalePath).catch(() => null)) return false;
    throw error;
  }
  if (!current.empty) {
    // On Windows two racing renames can both resolve for one generation. A successful
    // return alone proves neither movement nor exclusive recovery ownership.
    const moved = await lstat(stalePath).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    });
    if (!moved || moved.dev !== current.stat.dev || moved.ino !== current.stat.ino
      || moved.birthtimeMs !== current.stat.birthtimeMs || moved.isSymbolicLink()) return false;
    const named = await lstat(lock).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    });
    if (named?.dev === current.stat.dev && named.ino === current.stat.ino
      && named.birthtimeMs === current.stat.birthtimeMs) return false;
    // Keep the receipt beside the tombstone: it cannot block a new lock owner.
    // Exclusive creation elects one warning claimant after verified movement.
    try { const receipt = await open(`${stalePath}.reclaimed`, 'wx', 0o600); await receipt.close(); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false; throw error; }
  }
  const displayLock = display + '.write-lock';
  const warning: ConfigWarning = { code: 'CONFIG_LOCK_STALE_RECLAIMED', path: displayLock,
    message: t('config.lockReclaimed', { path: displayLock, pid: current.owner.pid ?? 'unknown', ageSeconds: Math.floor(current.ageSeconds) }, options.locale ?? resolveLocale()) };
  if (options.onWarning) options.onWarning(warning);
  else emit(warning, { level: 'warning', render: value => value.message });
  return true;
}
/** Exclusive directory ownership, private metadata, bounded waiting, and inode-safe release.
 * Without a caller timeout the wait is the registered `configFile.writeLockTimeoutMs` default (single source). */
export async function withConfigWriteLock<T>(path: string, fn: () => Promise<T>, timeoutMs = getConfigFieldDefault('configFile').writeLockTimeoutMs, options: ConfigLockOptions = {}): Promise<T> {
  options.signal?.throwIfAborted();
  await makePrivateDirectory(dirname(path));
  return lockAt(path, path, () => fn(), timeoutMs, options, !options.signal);
}
export interface ConfigLockGuard {
  readonly signal: AbortSignal;
  assertHeld(): Promise<void>;
}

export async function assertLockOwner(path: string, nonce: string, pid: number) {
  const clock = new SystemTrustedClock();
  const current = await observe(path + '.write-lock', clock, clock.sample()).catch(() => null);
  if (!current || current.stale || current.owner.pid !== pid || current.owner.nonce !== nonce)
    throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD');
}

export async function lockAt<T>(path: string, display: string, fn: (nonce: string) => Promise<T>, timeoutMs: number, options: ConfigLockOptions, keepAlive = true): Promise<T> {
  const clock = new SystemTrustedClock(), started = clock.sample();
  const lock = `${path}.write-lock`, deadline = started.monotonicMs + timeoutMs;
  const nonce = randomUUID(), own = join(dirname(path), `.${basename(path)}.${nonce}.write-lock`), ownerOf = (directory: string) => join(directory, 'owner.json');
  const locked = (owner: Awaited<ReturnType<typeof observe>>) => ErrorRegistry.createError('CONFIG_WRITE_LOCKED', { params: {
    path: display + '.write-lock', pid: owner?.owner.pid ?? 'unknown', ageSeconds: Math.floor(owner?.ageSeconds ?? 0) } });
  const hold = (cause: unknown): never => { throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD', { cause }); };
  const discard = async (directory: string) => {
    await unlink(ownerOf(directory)).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; });
    await rmdir(directory);
  };
  // The lock appears with its owner already written, in one rename: a process killed at any instant leaves either no lock or one that names it.
  let identity: Awaited<ReturnType<typeof lstat>> | undefined, taken = false;
  const prepare = async () => {
    await mkdir(own, { mode: 0o700 }).catch(hold);
    identity = await lstat(own);
    const handle = await open(ownerOf(own), 'wx', 0o600);
    try {
      await handle.writeFile(JSON.stringify({ pid: process.pid, nonce, hostname: hostname(), createdAt: new Date(clock.sample().wallMs).toISOString() }));
      await handle.sync();
    } finally { await handle.close(); }
  };
  /** Only for a name seen free: a populated lock refuses the rename. */
  const take = async () => {
    if (!identity) await prepare();
    try { await rename(own, lock); return true; }
    catch (error) {
      if (['EEXIST', 'ENOTEMPTY', 'ENOTDIR', 'EPERM', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) return false; // Windows reports an existing directory as EPERM/EACCES.
      return hold(error);
    }
  };
  let released = false;
  let result: T;
  try {
    while (true) {
      options.signal?.throwIfAborted();
      let owner: Awaited<ReturnType<typeof observe>> = null, free = false;
      try {
        owner = await observe(lock, clock, started).catch((error: NodeJS.ErrnoException) => ['ENOTDIR', 'EACCES', 'EPERM', 'ELOOP', 'ENAMETOOLONG'].includes(error.code ?? '') ? hold(error) : Promise.reject(error));
        if (owner?.stale && await reclaim(lock, owner, options, clock, started, display)) continue;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        free = true;
      }
      if (free && (taken = await take())) break;
      if (clock.sample().monotonicMs >= deadline) throw locked(owner);
      // A one-shot config command may have no other live handles while it waits.
      await sleep(Math.min(25, deadline - clock.sample().monotonicMs), undefined, { signal: options.signal, ref: keepAlive });
    }
    const named = await lstat(lock);
    if (named.ino !== identity!.ino || named.dev !== identity!.dev || named.birthtimeMs !== identity!.birthtimeMs) throw ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD');
    options.signal?.throwIfAborted();
    result = await fn(nonce);
  } finally {
    const mine = (seen: Awaited<ReturnType<typeof lstat>> | undefined) => seen?.ino === identity!.ino && seen?.dev === identity!.dev && seen?.birthtimeMs === identity!.birthtimeMs;
    const look = () => lstat(lock).catch(() => undefined);
    if (taken && mine(await look())) {
      // Freed as it was taken, in one step. Where the rename is refused (Windows, while a waiter reads the owner) or moves nothing, it is emptied in
      // place; once it moved, the shared name may already be the next writer's and only the private one is touched.
      const moved = await rename(lock, own).then(() => true, () => false);
      await discard(moved && !mine(await look()) ? own : lock);
      released = true;
    } else if (!taken && identity) await discard(own).catch(() => undefined);
  }
  if (!released) throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD');
  return result;
}
