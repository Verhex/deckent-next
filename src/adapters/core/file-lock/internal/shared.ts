import { randomUUID } from 'node:crypto';
import { lstat, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, basename, join } from 'node:path';
import { markerBusy } from './marker.js';
import { withExclusiveFileLock } from './lock.js';
import { isCodedError, refuseHeadlessDiagnostic as refuse } from '#platform/index.js';

export const barrier = JSON.stringify({ schemaVersion: 3, shared: true });
type Bounds = { waitMs: number; pollMs: number; signal?: AbortSignal | undefined };
const warnedTemporary = new Map<string, string>();
async function persist(path: string, text: string) {
  const temp = join(dirname(path), '.tmp-' + process.pid + '-' + randomUUID());
  await writeFile(temp, text, { flag: 'wx', mode: 0o600, flush: true });
  await rename(temp, path);
  const dir = await open(dirname(path), 'r');
  try { await dir.sync(); } finally { await dir.close(); }
}
/** Only a successful kernel lock proves that a published slot has no owner. */
export async function enterSharedFile(path: string, key: string | undefined, bounds: Bounds, read: (file: string) => Promise<string | null>,
  releaseWaitMs: number, capacity: () => number, recovered: (malformed: boolean) => void, probeProcessExistence: (pid: number) => string, unsafeTemporary: () => void) {
  const metadata = await withExclusiveFileLock(path + '.metadata', bounds);
  if (!metadata) return null;
  try {
    const existing = await read(path);
    // The caller holds the permanent guard. Serialize the first readers here and
    // replace a proven orphan atomically only when a slot can actually be issued.
    if (existing !== null && existing !== barrier) {
      const holder = markerBusy(existing, probeProcessExistence);
      if (holder === 'legacy-process') return null;
      if (holder) refuse('HEADLESS_LOGIN_BUSY', { holder });
    }
    let held = 0;
    const directory = dirname(path), previousWarnings = new Map(warnedTemporary), names = new Set(await readdir(directory));
    for (const [file, identity] of previousWarnings)
      if (dirname(file) === directory && !names.has(basename(file)) && warnedTemporary.get(file) === identity) warnedTemporary.delete(file);
    const intentPrefix = path + '.intent-', pendingPrefix = path + '.pending-', slotPrefix = path + '.use-';
    for (const name of names) {
      const file = join(directory, name), intent = file.startsWith(intentPrefix);
      const suffix = intent ? file.slice(intentPrefix.length) : file.startsWith(pendingPrefix) ? file.slice(pendingPrefix.length) : name.startsWith('.tmp-') ? name.slice(5) : '';
      const temp = /^(?:(\d+)-)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.exec(suffix);
      if (temp && !(intent && temp[1])) {
        if (temp[1] && probeProcessExistence(Number(temp[1])) !== 'absent') continue;
        const info = await lstat(file, { bigint: true, throwIfNoEntry: false });
        if (!info) continue;
        const safe = info.isFile() && Number(info.uid) === process.getuid?.() && info.nlink === 1n && (info.mode & 0o777n) === 0o600n;
        const abandoned = safe ? await withExclusiveFileLock(file, { ...bounds, waitMs: 0 }).catch((error: unknown) => {
          if (!isCodedError(error, 'LOCAL_RUNTIME_ENDPOINT_UNSAFE')) throw error;
          return 'unsafe' as const;
        }) : 'unsafe';
        if (abandoned === 'unsafe') {
          const stat = safe ? await lstat(file, { bigint: true, throwIfNoEntry: false }) : info;
          if (!stat) continue;
          const identity = `${stat.dev}:${stat.ino}:${stat.ctimeNs}`;
          if (![...warnedTemporary.values()].includes(identity)) unsafeTemporary();
          warnedTemporary.set(file, identity);
        } else if (intent && key && !abandoned) return null;
        else if (intent) await abandoned?.remove();
        else if (abandoned) { try { await rm(file, { force: true }); } finally { abandoned.release(); } }
        continue;
      }
      if (!file.startsWith(slotPrefix)) continue;
      const stale = await withExclusiveFileLock(file, { ...bounds, waitMs: 0 });
      if (!stale) { held++; continue; }
      try {
        const bytes = await read(file);
        let malformed = true;
        try {
          const row = JSON.parse(bytes ?? '');
          malformed = row?.schemaVersion !== 1 || !Number.isSafeInteger(row.pid) || row.pid <= 0 || typeof row.resourceKey !== 'string';
        } catch { /* A torn record is reclaimable under the same kernel proof. */ }
        recovered(malformed);
        await rm(file);
      } finally { stale.release(); }
    }
    if (!key) return held ? null : { release: async () => {} };
    if (held >= capacity()) return null;
    if (existing !== barrier) await persist(path, barrier);
    let record = slotPrefix + randomUUID();
    await persist(record, JSON.stringify({ schemaVersion: 1, resourceKey: key, pid: process.pid }));
    const owner = await withExclusiveFileLock(record, { ...bounds, signal: undefined, waitMs: 0 });
    if (!owner) return null;
    const update = async (change: () => Promise<void>) => {
      const writer = await withExclusiveFileLock(path + '.metadata', { waitMs: releaseWaitMs, pollMs: bounds.pollMs });
      if (!writer) refuse('HEADLESS_LOGIN_BUSY', { holder: 'metadata' });
      try { await change(); } finally { writer.release(); }
    };
    const marked = record + '.termination-unconfirmed';
    const markTerminationUnconfirmed = () => update(async () => { await rename(record, marked); record = marked; });
    return { async release() { try { await update(() => rm(record)); } finally { owner.release(); } }, markTerminationUnconfirmed };
  } finally { metadata.release(); }
}

export function releaseGuard(lock: Guard): void {
  try { lock.release(); }
  catch { refuse('HEADLESS_PREFLIGHT_FAILED', { check: 'lock-guard-release' }); }
}

export function acquisitionFailed(error: unknown, signal: AbortSignal | undefined): never {
  if (signal?.aborted && (error === signal.reason || error instanceof Error && error.name === 'AbortError')) throw error;
  const code = (error as { code?: unknown } | null)?.code;
  switch (code) {
    case 'LOCAL_RUNTIME_OPTIONS': return refuse('HEADLESS_ISOLATION_UNAVAILABLE', { check: 'login-lock', reason: 'guard-path' });
    case 'LOCAL_RUNTIME_NATIVE_UNAVAILABLE': return refuse('HEADLESS_ISOLATION_UNAVAILABLE', { check: 'login-lock', reason: 'native-unavailable' });
    case 'LOCAL_RUNTIME_ENDPOINT_UNSAFE': return refuse('HEADLESS_ISOLATION_UNAVAILABLE', { check: 'login-lock', reason: 'guard-unsafe' });
    default: return refuse('HEADLESS_ISOLATION_UNAVAILABLE', { check: 'login-lock', reason: 'guard-acquire' });
  }
}

type Guard = { release(): void };
export async function runUnderGuard<T>(lock: Guard, run: () => Promise<T>, cleanup: () => Promise<void>, signal?: AbortSignal) {
  let failed = false;
  try { signal?.throwIfAborted(); return await run(); }
  catch (error) { failed = true; throw error; }
  finally {
    await cleanup().catch((error: unknown) => {
      if (!failed) { failed = true; throw error; }
    }).finally(() => {
      try { releaseGuard(lock); }
      catch (error) { if (!failed) throw error; }
    });
  }
}
