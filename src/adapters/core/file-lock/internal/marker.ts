import { lstat, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { refuseHeadlessDiagnostic as refuse } from '#platform/index.js';
type ReadMarker = (path: string) => Promise<string | null>;
type Holder = Readonly<{ schemaVersion?: 2; pid: number; atMs: number; token: string }>;
export type LegacyBusy = 'legacy-unverified' | 'legacy-process' | 'legacy-process-unverified';
export async function cliLockHeld(configDir: string, names: readonly string[]): Promise<boolean> {
  for (const name of names) if (await lstat(join(configDir, name)).then(() => true, error => {
    if ((error as { code?: unknown }).code === 'ENOENT') return false;
    refuse('HEADLESS_PREFLIGHT_FAILED', { check: 'config-dir', reason: 'lock-unverified' });
  })) return true;
  return false;
}
/** Legacy marker compatibility: only a provably absent PID is reclaimable. Age, malformed records and PID reuse never prove release. */
export async function legacyBusy(path: string, read: ReadMarker, probeProcessExistence: (pid: number) => string): Promise<LegacyBusy | null> {
  const text = await read(path);
  if (text === null) return null;
  const busy = markerBusy(text, probeProcessExistence);
  if (busy) return busy;
  await rm(path).catch(() => refuse('HEADLESS_PREFLIGHT_FAILED', { check: 'lock-marker-remove' }));
  return null;
}

export function markerBusy(text: string, probeProcessExistence: (pid: number) => string): LegacyBusy | null {
  let holder: Partial<Holder>;
  try { holder = JSON.parse(text) as Partial<Holder>; } catch { return 'legacy-unverified'; }
  if (!holder || !Number.isSafeInteger(holder.pid) || holder.pid! <= 0 || typeof holder.token !== 'string' || !holder.token) return 'legacy-unverified';
  // A v2 marker is advisory: acquiring the permanent kernel inode proves its v2 owner no longer holds custody.
  if (holder.schemaVersion === 2) return Number.isSafeInteger(holder.atMs) ? null : 'legacy-unverified';
  if (holder.schemaVersion !== undefined) return 'legacy-unverified';
  const pid = probeProcessExistence(holder.pid!);
  return pid === 'absent' ? null : pid === 'present' ? 'legacy-process' : 'legacy-process-unverified';
}

export async function removeOwnMarker(path: string, token: string, read: ReadMarker): Promise<void> {
  const text = await read(path);
  if (text === null) return;
  let recorded: unknown;
  try { recorded = (JSON.parse(text) as Partial<Holder>).token; }
  catch { refuse('HEADLESS_PREFLIGHT_FAILED', { check: 'lock-marker-parse' }); }
  if (recorded === token) await rm(path).catch(() => refuse('HEADLESS_PREFLIGHT_FAILED', { check: 'lock-marker-remove' }));
}

export async function ensurePrivateLockDirectory(directory: string) {
  await mkdir(directory, { recursive: true, mode: 0o700 }).catch(() => refuse('HEADLESS_PREFLIGHT_FAILED', { check: 'lock-directory-create' }));
  const info = await lstat(directory).catch(() => refuse('HEADLESS_PREFLIGHT_FAILED', { check: 'lock-directory-read' }));
  if (!info.isDirectory()) refuse('HEADLESS_PREFLIGHT_FAILED', { check: 'lock-directory-type' });
  if (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) refuse('HEADLESS_PREFLIGHT_FAILED', { check: 'lock-directory-private' });
}
