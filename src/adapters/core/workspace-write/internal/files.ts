import { withToolErrorClass } from '#capabilities/index.js';
import { CodedError } from '#platform/index.js';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, readlink, rename, rmdir, unlink, type FileHandle } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { posix } from 'node:path';
import type { WorkspaceScope } from '#adapters/core/workspace-read/index.js';
import { isDirectoryWriteApprovalFloored } from './floor.js';

/** Largest file an agent edit reads or writes (the effect input must also fit its catalog bound). */
export const WORKSPACE_WRITE_MAX_FILE_BYTES = 900_000;
/** Record version of a file that does not exist; every other version is the sha256 of the file's bytes. */
export const ABSENT_FILE_VERSION = 'absent';
export const fileContentVersion = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export type WriteScope = WorkspaceScope & { readonly editDenied?: (workspace: string, rel: string) => Promise<boolean> };
export type WritablePath = { readonly ok: true; readonly rel: string; readonly parentRel: string; readonly name: string } | { readonly ok: false; readonly error: string };
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type CurrentFile = { readonly ok: true; readonly version: string; readonly bytes: Buffer | null; readonly mode: number } | { readonly ok: false; readonly error: string };
export class WorkspaceWriteError extends CodedError {
  constructor(override readonly code: 'precondition' | 'rejected' | 'changed', message: string) { super(code, { message }); this.name = 'WorkspaceWriteError'; }
}

const proc = (handle: FileHandle, name: string) => `/proc/self/fd/${handle.fd}/${name}`;

/** The lexical part of `resolveWritable`: normalized, inside the root, not denied, a plain file name; nothing on disk is looked at. */
export function writablePath(scope: WorkspaceScope, requested: unknown): WritablePath {
  if (typeof requested === 'string' && requested.length > 4096) return withToolErrorClass({ ok: false as const, error: 'invalid-path' }, 'limit');
  if (typeof requested !== 'string' || !requested || requested.includes('\0')) return { ok: false, error: 'invalid-path' };
  let path = posix.normalize(requested.replace(/\\/g, '/'));
  if (path.startsWith('/')) {
    if (!path.startsWith(`${scope.root}/`)) return { ok: false, error: 'outside-workspace' };
    path = path.slice(scope.root.length + 1);
  }
  path = path.replace(/^(\.\/)+/, '');
  if (path === '' || path === '.' || path === '..' || path.startsWith('../') || path.endsWith('/')) return { ok: false, error: 'invalid-path' };
  const name = posix.basename(path), parent = posix.dirname(path), parentRel = parent === '.' ? '' : parent;
  if (scope.denied(path)) return { ok: false, error: 'denied' };
  return { ok: true, rel: path, parentRel, name };
}

/**
 * A workspace path an edit may write: normalized, inside the root, not denied, a plain file name under an existing parent that is
 * its own real path (no symlinked directory). The file itself may not exist yet.
 */
export async function resolveWritable(scope: WriteScope, requested: unknown): Promise<WritablePath> {
  const target = writablePath(scope, requested);
  if (!target.ok) return target;
  if (await scope.editDenied?.(scope.root, target.rel)) return { ok: false, error: 'protected-state' };
  if (!target.parentRel) return target;
  const resolved = await scope.resolve(target.parentRel);
  if (!resolved.ok) return { ok: false, error: `parent-${resolved.error}` };
  if (resolved.rel !== target.parentRel) return { ok: false, error: 'parent-is-link' };
  return target;
}

async function openParent(scope: WorkspaceScope, target: Extract<WritablePath, { ok: true }>) {
  const opened = await scope.open(target.parentRel, 'dir');
  if (!opened.ok) throw new WorkspaceWriteError('rejected', `parent ${opened.error}`);
  return opened.handle;
}

/** The current bytes and version of the file under an opened parent: absent, or a single-link regular file within the size limit. */
async function currentUnder(dir: FileHandle, name: string, maxBytes = WORKSPACE_WRITE_MAX_FILE_BYTES): Promise<CurrentFile> {
  let info;
  try { info = await lstat(proc(dir, name)); } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { ok: true, version: ABSENT_FILE_VERSION, bytes: null, mode: 0o644 } : withToolErrorClass({ ok: false as const, error: 'unreadable' }, 'ordinary');
  }
  if (info.isSymbolicLink()) return withToolErrorClass({ ok: false as const, error: 'is-link' }, 'ordinary');
  if (!info.isFile()) return withToolErrorClass({ ok: false as const, error: 'not-a-file' }, 'ordinary');
  if (info.nlink > 1) return withToolErrorClass({ ok: false as const, error: 'hard-linked' }, 'ordinary');
  if (info.size > maxBytes) return withToolErrorClass({ ok: false as const, error: 'too-large' }, 'limit');
  const handle = await open(proc(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat();
    if (before.ino !== info.ino || !before.isFile()) return withToolErrorClass({ ok: false as const, error: 'changed' }, 'ordinary');
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (after.size !== bytes.length || after.mtimeMs !== before.mtimeMs) return withToolErrorClass({ ok: false as const, error: 'changed' }, 'ordinary');
    return { ok: true, version: fileContentVersion(bytes), bytes, mode: before.mode & 0o777 };
  } finally { await handle.close(); }
}

export async function readWritableFile(scope: WorkspaceScope, target: Extract<WritablePath, { ok: true }>, maxBytes = WORKSPACE_WRITE_MAX_FILE_BYTES): Promise<CurrentFile> {
  const dir = await openParent(scope, target);
  try { return await currentUnder(dir, target.name, maxBytes); } finally { await dir.close(); }
}

/** Phases of one write attempt, reported to its effect journal in order (T-L4, Astra 2094 R1/R2). `escaped`: the rename happened but
 * the parent was no longer under the workspace root afterwards (moved by another process); `where` is its path then. */
export type WritePhase = { readonly state: 'prepared' | 'committed' | 'aborted' } | { readonly state: 'escaped'; readonly where: string | null };
interface WriteAttempt {
  /** Unique temporary file name of this attempt (its presence is evidence that the rename did not happen). */
  readonly temporary: string;
  /** A temporary file an earlier attempt of the same effect may have left; removed before this attempt starts. */
  readonly stale?: string | null;
  /** Permission bits of a file this attempt creates (an existing file keeps its own); absent: 0644, the project default. */
  readonly createMode?: number;
  /** Largest file read or written; absent: WORKSPACE_WRITE_MAX_FILE_BYTES. */
  readonly maxFileBytes?: number;
  /** SHELL-OVERLAY: permission bits the written file gets whether it existed or not (a sandbox write set carries the mode the command
   * left, e.g. an executable bit); absent: an existing file keeps its own, a new one gets `createMode`. */
  readonly mode?: number;
  readonly phase: (phase: WritePhase) => Promise<void>;
}
export const writeAttemptTemporary = (name: string) => `.${name}.deckent-${randomBytes(6).toString('hex')}.tmp`;

/**
 * Conditional atomic write: the file must still be at `expectedVersion`; the attempt is journaled `prepared` (with its temporary name)
 * before the temporary file exists; the new bytes go to that exclusive file in the same directory (fsync), the directory is
 * re-verified, the version is checked once more, and a rename replaces the file (directory fsync), then `committed`. Any failure
 * before the rename journals `aborted`, and only once that is durable is the temporary file removed (a temporary file that could not
 * be journaled away stays as evidence). After the rename the parent is verified again: a
 * directory moved out of the workspace meanwhile is journaled `escaped` and reported as `changed` (the write happened outside; it is
 * never reported as done, and nothing is written again to undo it). A program that wrote into the file in place between the last check and
 * the rename keeps its content: it is put back and the write is refused. Not excluded: a writer that replaces the file by a rename of its
 * own, or creates a new one, in the instant before ours, one that goes on writing into the replaced file, or a same-user process moving
 * the directory during the write (no advisory locks; Node has no openat2/renameat).
 */
export async function writeWorkspaceFile(scope: WriteScope, target: Extract<WritablePath, { ok: true }>, expectedVersion: string, content: Buffer,
  attempt: WriteAttempt = { temporary: writeAttemptTemporary(target.name), phase: async () => undefined }): Promise<string> {
  const maxBytes = attempt.maxFileBytes ?? WORKSPACE_WRITE_MAX_FILE_BYTES;
  if (content.length > maxBytes) throw new WorkspaceWriteError('rejected', 'too-large');
  const dir = await openParent(scope, target);
  const temporary = attempt.temporary;
  let pending = false, held: FileHandle | null = null;
  try {
    if (attempt.stale) await unlink(proc(dir, attempt.stale)).catch(() => undefined);
    const current = await currentUnder(dir, target.name, maxBytes);
    if (!current.ok) throw new WorkspaceWriteError('rejected', current.error);
    if (current.version !== expectedVersion) throw new WorkspaceWriteError('precondition', 'file changed since it was read');
    if (await scope.editDenied?.(scope.root, target.rel)) throw new WorkspaceWriteError('rejected', 'protected-state');
    await attempt.phase({ state: 'prepared' });
    pending = true;
    const mode = attempt.mode ?? (current.version === ABSENT_FILE_VERSION ? attempt.createMode ?? current.mode : current.mode);
    const out = await open(proc(dir, temporary), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
    // The umask narrows `open`'s mode; an explicit mode is the file's mode exactly.
    try { await out.writeFile(content); if (attempt.mode !== undefined) await out.chmod(attempt.mode); await out.sync(); } finally { await out.close(); }
    if (!(await scope.verify(dir, target.parentRel))) throw new WorkspaceWriteError('changed', 'directory moved during the write');
    const again = await currentUnder(dir, target.name, maxBytes);
    if (!again.ok || again.version !== expectedVersion) throw new WorkspaceWriteError('precondition', 'file changed during the write');
    held = again.bytes === null ? null : await open(proc(dir, target.name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      .catch(() => { throw changedLate(); });
    if (await scope.editDenied?.(scope.root, target.rel)) throw new WorkspaceWriteError('rejected', 'protected-state');
    if (!await stillAt(dir, target.name, held)) throw changedLate();
    await rename(proc(dir, temporary), proc(dir, target.name));
    pending = false;
    // What another program wrote into the replaced file after the last check is still readable through its open handle: it goes back. A failure here
    // leaves `prepared` without a temporary file, which reads as unknown.
    const late = await held?.readFile();
    if (late && fileContentVersion(late) !== expectedVersion && await restoreLate(dir, target.name, fileContentVersion(content), late, again.mode, maxBytes)) {
      await attempt.phase({ state: 'aborted' });
      throw changedLate();
    }
    await dir.sync();
    if (!(await scope.verify(dir, target.parentRel))) {
      await attempt.phase({ state: 'escaped', where: await readlink(`/proc/self/fd/${dir.fd}`).catch(() => null) });
      throw new WorkspaceWriteError('changed', 'directory moved out of the workspace during the write; the file was written there');
    }
    await attempt.phase({ state: 'committed' });
    return fileContentVersion(content);
  } finally {
    if (pending) {
      // Journal first: once `aborted` is durable, a missing temporary file can no longer be mistaken for a completed rename. If
      // `aborted` cannot be made durable, the temporary file stays as the evidence that the rename did not happen (Astra 2100);
      // the next attempt of the same effect removes it as stale.
      let aborted = false;
      try { await attempt.phase({ state: 'aborted' }); aborted = true; } catch { /* the temporary file is the evidence */ }
      if (aborted) await unlink(proc(dir, temporary)).catch(() => undefined);
    }
    await held?.close();
    await dir.close();
  }
}

const changedLate = () => new WorkspaceWriteError('precondition', 'changed-before-rename');
/** Whether the name still leads to the opened file (null: to nothing) right before the rename. */
async function stillAt(dir: FileHandle, name: string, held: FileHandle | null): Promise<boolean> {
  const at = await lstat(proc(dir, name)).catch((error: unknown) => { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; });
  if (!held || !at) return !held && !at;
  const info = await held.stat();
  return at.dev === info.dev && at.ino === info.ino;
}
/** Puts `late` back over this attempt's own just-renamed content; false when a newer writer has replaced that already. Its temporary name is its own: a
 * crash here must not leave the attempt's name as evidence that the rename did not happen. */
async function restoreLate(dir: FileHandle, name: string, ours: string, late: Buffer, mode: number, maxBytes: number): Promise<boolean> {
  const now = await currentUnder(dir, name, maxBytes);
  if (!now.ok || now.version !== ours) return false;
  const temporary = writeAttemptTemporary(name);
  const out = await open(proc(dir, temporary), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
  try { await out.writeFile(late); await out.chmod(mode); await out.sync(); } finally { await out.close(); }
  await rename(proc(dir, temporary), proc(dir, name));
  await dir.sync();
  return true;
}

/** Whether an attempt's temporary file is still in the target's parent: true, false, or null when the parent cannot be opened. */
export async function temporaryPresent(scope: WorkspaceScope, target: Extract<WritablePath, { ok: true }>, temporary: string): Promise<boolean | null> {
  const opened = await scope.open(target.parentRel, 'dir');
  if (!opened.ok) return null;
  try { await lstat(proc(opened.handle, temporary)); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? false : null; }
  finally { await opened.handle.close(); }
}

/**
 * SHELL-OVERLAY: conditional removal of one workspace file (a sandbox write set's deletion). The file must still be at
 * `expectedVersion` (a single-link regular file); the attempt is journaled `prepared` before the unlink and `committed` after it
 * (directory fsync). A crash between the two leaves `prepared`, which its effect reads as unknown: an absent file is not evidence of who
 * removed it (Astra 2100). The parent is re-verified before the unlink; a moved parent refuses (`changed`), nothing is removed.
 */
export async function deleteWorkspaceFile(scope: WriteScope, target: Extract<WritablePath, { ok: true }>, expectedVersion: string,
  attempt: Pick<WriteAttempt, 'phase' | 'maxFileBytes'>): Promise<void> {
  const maxBytes = attempt.maxFileBytes ?? WORKSPACE_WRITE_MAX_FILE_BYTES;
  const dir = await openParent(scope, target);
  try {
    const current = await currentUnder(dir, target.name, maxBytes);
    if (!current.ok) throw new WorkspaceWriteError('rejected', current.error);
    if (current.version !== expectedVersion || expectedVersion === ABSENT_FILE_VERSION) throw new WorkspaceWriteError('precondition', 'file changed since it was read');
    if (!(await scope.verify(dir, target.parentRel))) throw new WorkspaceWriteError('changed', 'directory moved before the removal');
    await attempt.phase({ state: 'prepared' });
    const again = await currentUnder(dir, target.name, maxBytes);
    if (!again.ok || again.version !== expectedVersion) {
      await attempt.phase({ state: 'aborted' });
      throw new WorkspaceWriteError('precondition', 'file changed during the removal');
    }
    await checkRemoval(scope, target.rel, attempt);
    await unlink(proc(dir, target.name));
    await dir.sync();
    await attempt.phase({ state: 'committed' });
  } finally { await dir.close(); }
}

/**
 * F1 (B5): the folders missing above a write target (outermost first), each opened from the workspace root with no link followed:
 * [] when the parent exists; null when a component is denied, is not a real directory (a symlink included) or cannot be opened, or
 * when a missing one is a write-floor name (Astra 2182 R3: no edit tool makes a floor-named directory, card or not).
 */
export async function missingWorkspaceParents(scope: WorkspaceScope, rel: string): Promise<string[] | null> {
  const segments = posix.dirname(rel) === '.' ? [] : posix.dirname(rel).split('/'), missing: string[] = [];
  for (let i = 0; i < segments.length; i++) {
    const directory = segments.slice(0, i + 1).join('/');
    if (scope.denied(directory) || scope.denied(`${directory}/`)) return null;
    if (missing.length) { if (isDirectoryWriteApprovalFloored(directory)) return null; missing.push(directory); continue; }
    const existing = await scope.open(directory, 'dir');
    if (existing.ok) { await existing.handle.close(); continue; }
    if (existing.error !== 'not-found' || isDirectoryWriteApprovalFloored(directory)) return null;
    missing.push(directory);
  }
  return missing;
}

/**
 * SHELL-OVERLAY: creates the missing directories above `rel` (a workspace-relative file path) one component at a time, each from its
 * opened parent (no link followed), with `modeOf(directoryRel)`. A denied component, a component that exists but is not a real
 * directory, or a parent that moved refuses (false); nothing above the first missing component is touched. The missing directories are
 * created only when every one of them was decided by the caller (`admit`, Astra 2182 R3: each new parent is classified and decided like
 * the entry itself) and none is a write-floor name (`package.json/`, `.github/…`); otherwise none is made — checked before the first
 * `mkdir`, so a directory the decision did not see stays uncreated.
 */
export async function ensureWorkspaceParents(scope: WriteScope, rel: string, modeOf: (directoryRel: string) => number,
  admit: (directoryRel: string) => boolean): Promise<boolean> {
  const segments = posix.dirname(rel) === '.' ? [] : posix.dirname(rel).split('/');
  const at = (i: number) => segments.slice(0, i + 1).join('/');
  const refused = (directory: string) => scope.denied(directory) || scope.denied(`${directory}/`);
  let first = segments.length;
  for (let i = 0; i < segments.length; i++) {
    if (refused(at(i))) return false;
    const existing = await scope.open(at(i), 'dir');
    if (existing.ok) { await existing.handle.close(); continue; }
    if (existing.error !== 'not-found') return false;
    first = i;
    break;
  }
  // Every directory from the first missing one down is new: all of them are checked before the first is made (none, or all decided ones).
  for (let i = first; i < segments.length; i++) if (refused(at(i)) || isDirectoryWriteApprovalFloored(at(i)) || !admit(at(i))) return false;
  for (let i = first; i < segments.length; i++) {
    const directory = at(i), parentRel = segments.slice(0, i).join('/');
    const parent = await scope.open(parentRel, 'dir');
    if (!parent.ok) return false;
    try {
      if (await scope.editDenied?.(scope.root, rel)) return false;
      await mkdir(proc(parent.handle, segments[i]!), { mode: 0o700 });
      const made = await open(proc(parent.handle, segments[i]!), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      try { await made.chmod(modeOf(directory) & 0o777); } finally { await made.close(); }
      if (!(await scope.verify(parent.handle, parentRel))) return false;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return false; }
    finally { await parent.handle.close(); }
  }
  return true;
}

/** SHELL-OVERLAY record versions of a directory (a write set's directory removal is conditional on the directory being empty). */
export const EMPTY_DIRECTORY_VERSION = 'empty-directory';
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const NON_EMPTY_DIRECTORY_VERSION = 'non-empty-directory';
/** The version of `target` when it is a real directory (opened from its parent with no link followed): empty or not; null when it is not a
 * directory (absent, a file, a link — the file rules apply). A denied directory is refused like a denied file. */
export async function readWritableDirectory(scope: WorkspaceScope, target: Extract<WritablePath, { ok: true }>): Promise<string | null> {
  if (scope.denied(`${target.rel}/`)) throw new WorkspaceWriteError('rejected', 'denied');
  const dir = await openParent(scope, target);
  try {
    const info = await lstat(proc(dir, target.name)).catch(() => null);
    if (!info?.isDirectory()) return null;
    const opened = await open(proc(dir, target.name), constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { return (await readdir(`/proc/self/fd/${opened.fd}`)).length === 0 ? EMPTY_DIRECTORY_VERSION : NON_EMPTY_DIRECTORY_VERSION; }
    finally { await opened.close(); }
  } finally { await dir.close(); }
}
/**
 * SHELL-OVERLAY: conditional removal of one empty workspace directory (a sandbox write set's directory removal), journaled like a file
 * removal: `prepared` before the `rmdir`, `committed` after it (parent fsync); a directory that is not empty (or not there) refuses as a
 * changed precondition and nothing is removed; a crash between the two phases is unknown.
 */
export async function removeWorkspaceDirectory(scope: WriteScope, target: Extract<WritablePath, { ok: true }>, attempt: Pick<WriteAttempt, 'phase'>): Promise<void> {
  if (await readWritableDirectory(scope, target) !== EMPTY_DIRECTORY_VERSION) throw new WorkspaceWriteError('precondition', 'the directory is not empty or not there');
  const dir = await openParent(scope, target);
  try {
    if (!(await scope.verify(dir, target.parentRel))) throw new WorkspaceWriteError('changed', 'directory moved before the removal');
    await attempt.phase({ state: 'prepared' });
    await checkRemoval(scope, target.rel, attempt);
    try { await rmdir(proc(dir, target.name)); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOTEMPTY' || code === 'EEXIST' || code === 'ENOENT' || code === 'ENOTDIR') {
        await attempt.phase({ state: 'aborted' });
        throw new WorkspaceWriteError('precondition', 'the directory changed during the removal');
      }
      throw error;
    }
    await dir.sync();
    await attempt.phase({ state: 'committed' });
  } finally { await dir.close(); }
}

async function checkRemoval(scope: WriteScope, rel: string, attempt: Pick<WriteAttempt, 'phase'>) {
  if (await scope.editDenied?.(scope.root, rel)) {
    await attempt.phase({ state: 'aborted' });
    throw new WorkspaceWriteError('rejected', 'protected-state');
  }
}
