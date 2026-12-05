import { CodedError } from '#platform/core/errors/index.js';
import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import { dirname, join, parse, relative, resolve, sep } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { productResourcePath, type ProductLayout, type ProductResource } from '#platform/core/host/index.js';
import companionLimits from './companion-limits.json' with { type: 'json' };
import { backgroundWouldRecreate } from '#platform/core/utils/index.js';

/** R6 registry: how often, and how far apart, a private companion seen mid-unlink is re-observed before it fails closed. */
export const COMPANION_LIMITS = Object.freeze({ ...companionLimits });
interface ManagedFileContext { readonly resource: ProductResource; readonly companion: string; readonly stage: 'path' | 'handle' }
interface ManagedFileDiagnostic extends ManagedFileContext {
  readonly reason: 'file-type' | 'link-count' | 'owner' | 'mode'; readonly mode: number; readonly links: number;
}
export class ManagedFileError extends CodedError {
  constructor(override readonly code: 'MANAGED_FILE_UNSUPPORTED' | 'MANAGED_FILE_UNSAFE' | 'MANAGED_FILE_OUTSIDE_ROOT' | 'MANAGED_FILE_MISSING',
    readonly diagnostic?: Readonly<ManagedFileDiagnostic>) {
    super(code); this.name = 'ManagedFileError';
  }
}
function missing(error: unknown): boolean { return !!error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'; }
async function inspect(path: string) {
  try { return await lstat(path); } catch (error) { if (missing(error)) return null; throw error; }
}
function privateFile(stat: Stats, uid: number, context: ManagedFileContext): void {
  const reason = !stat.isFile() || stat.isSymbolicLink() ? 'file-type' : stat.nlink !== 1 ? 'link-count'
    : stat.uid !== uid ? 'owner' : (stat.mode & 0o777) !== 0o600 ? 'mode' : null;
  if (reason) throw new ManagedFileError('MANAGED_FILE_UNSAFE', Object.freeze({ ...context, reason,
    mode: stat.mode & 0o777, links: stat.nlink }));
}
/** SQLite and other trusted writers may unlink a private companion during stat (each last close unlinks -wal/-shm). Under CPU load the
 * unlinking process can be descheduled mid-unlink, so the same zero-link inode stays visible for several observations (R6: up to 9 in
 * 6.6 ms on one loaded core). Re-observe only a fully private zero-link generation, at most `companionReobservations` times, each after
 * `companionReobservationDelayMs` (`companion-limits.json`); a current unsafe file fails closed at once, one still zero-link after the bound as before.
 */
async function inspectCompanion(path: string, uid: number, context: ManagedFileContext): Promise<void> {
  let stat = await inspect(path);
  for (let left = COMPANION_LIMITS.companionReobservations; left > 0 && stat?.isFile() && !stat.isSymbolicLink() && stat.uid === uid
    && (stat.mode & 0o777) === 0o600 && stat.nlink === 0; left--) { await wait(COMPANION_LIMITS.companionReobservationDelayMs); stat = await inspect(path); }
  if (stat) privateFile(stat, uid, context);
}
/** Trusted-host preflight. This is NOT openat custody or a sandbox against concurrent same-UID workers.
 * Composition must keep this tree outside the writable worker sandbox; no permissions are silently repaired.
 */
export async function prepareProductFile(layout: ProductLayout, resource: ProductResource, companions: readonly string[] = []): Promise<string> {
  const path = await prepareLocation(layout, resource, false);
  const uid = process.getuid!();
  for (const suffix of companions) {
    if (!/^-[a-z]+$/.test(suffix)) throw new ManagedFileError('MANAGED_FILE_UNSAFE');
    await inspectCompanion(path + suffix, uid, { resource, companion: suffix, stage: 'path' });
  }
  const existing = await inspect(path); if (existing) privateFile(existing, uid, { resource, companion: '', stage: 'path' });
  let handle;
  try { handle = await open(path, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW, 0o600); }
  catch (error) {
    if (!(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error;
    handle = await open(path, constants.O_RDWR | constants.O_NOFOLLOW);
  }
  try {
    const opened = await handle.stat(); privateFile(opened, uid, { resource, companion: '', stage: 'handle' });
    const linked = await lstat(path);
    if (linked.ino !== opened.ino || linked.dev !== opened.dev || linked.isSymbolicLink()) throw new ManagedFileError('MANAGED_FILE_UNSAFE');
  } finally { await handle.close(); }
  return path;
}

async function prepareLocation(layout: ProductLayout, resource: ProductResource, asDirectory: boolean, create = true): Promise<string> {
  if (process.platform === 'win32' || layout.platform !== 'posix' || !process.getuid) throw new ManagedFileError('MANAGED_FILE_UNSUPPORTED');
  const uid = process.getuid(); const root = resolve(layout.root); const path = productResourcePath(layout, resource);
  if (root === parse(root).root) throw new ManagedFileError('MANAGED_FILE_UNSAFE');
  const within = relative(root, path);
  if (!within || within.startsWith(`..${sep}`) || within === '..' || resolve(path) !== path) throw new ManagedFileError('MANAGED_FILE_OUTSIDE_ROOT');
  const directory = asDirectory ? path : dirname(path);
  // Validate existing ancestors before creating anything through them; reject symlink ancestors as well.
  let cursor = parse(directory).root;
  for (const segment of directory.slice(cursor.length).split(sep).filter(Boolean)) {
    cursor = join(cursor, segment);
    let stat = await inspect(cursor);
    if (!stat) {
      if (!create) throw new ManagedFileError('MANAGED_FILE_MISSING');
      if (backgroundWouldRecreate(cursor)) throw new ManagedFileError('MANAGED_FILE_MISSING');
      try { await mkdir(cursor, { mode: 0o700 }); } catch (error) {
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error;
      }
      stat = await lstat(cursor);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new ManagedFileError('MANAGED_FILE_UNSAFE');
    if ((cursor === root || cursor.startsWith(root + sep)) && (stat.uid !== uid || (stat.mode & 0o022) !== 0)) {
      throw new ManagedFileError('MANAGED_FILE_UNSAFE');
    }
  }
  if (await realpath(root) !== root || await realpath(directory) !== directory) throw new ManagedFileError('MANAGED_FILE_UNSAFE');
  return path;
}

/** Validate an existing managed directory without creating or repairing it. */
export async function inspectProductDirectory(layout: ProductLayout, resource: ProductResource): Promise<string> {
  return prepareLocation(layout, resource, true, false);
}

export async function prepareProductDirectory(layout: ProductLayout, resource: ProductResource): Promise<string> {
  return prepareLocation(layout, resource, true);
}

/** Validate an existing managed file without creating directories/files or repairing permissions.
 * Same trusted-host preflight limitation as prepareProductFile; the returned path is not an open lease.
 */
export async function inspectProductFile(layout: ProductLayout, resource: ProductResource, companions: readonly string[] = []): Promise<string> {
  const path = await prepareLocation(layout, resource, false, false);
  const uid = process.getuid!();
  for (const suffix of companions) {
    if (!/^-[a-z]+$/.test(suffix)) throw new ManagedFileError('MANAGED_FILE_UNSAFE');
    await inspectCompanion(path + suffix, uid, { resource, companion: suffix, stage: 'path' });
  }
  const existing = await inspect(path);
  if (!existing) throw new ManagedFileError('MANAGED_FILE_MISSING');
  privateFile(existing, uid, { resource, companion: '', stage: 'path' });
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = await handle.stat(); privateFile(opened, uid, { resource, companion: '', stage: 'handle' });
    const linked = await lstat(path);
    if (linked.ino !== opened.ino || linked.dev !== opened.dev || linked.isSymbolicLink()) throw new ManagedFileError('MANAGED_FILE_UNSAFE');
  } finally { await handle.close(); }
  return path;
}

/** The path of a managed file's private companion (`<file><suffix>`), its parents validated and created as for the file
 * itself, whether or not the file exists yet; the companion is opened and checked by its owner, never here. */
export async function prepareProductCompanionPath(layout: ProductLayout, resource: ProductResource, suffix: string): Promise<string> {
  if (!/^-[a-z]+$/.test(suffix)) throw new ManagedFileError('MANAGED_FILE_UNSAFE');
  return await prepareLocation(layout, resource, false) + suffix;
}

/** Resolve a managed local socket location; never create or replace the socket itself. */
export async function prepareProductSocket(layout: ProductLayout, resource: ProductResource, createParents = true): Promise<string> {
  const path = await prepareLocation(layout, resource, false, createParents);
  const stat = await inspect(path);
  if (stat && (!stat.isSocket() || stat.isSymbolicLink() || stat.uid !== process.getuid!() || (stat.mode & 0o777) !== 0o600)) {
    throw new ManagedFileError('MANAGED_FILE_UNSAFE');
  }
  return path;
}
