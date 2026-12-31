import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';
import { backgroundWouldRecreate, digestPrivateFile, ErrorRegistry, PrivateFileError, readPrivateFile } from '#platform/index.js';
export const refuse = (code: string, params?: Record<string, string>): never => { throw ErrorRegistry.createError(code, params ? { params } : undefined); };
/** Reject a link or special file at every existing ancestor (owners are checked by each caller). Same-uid path swapping is outside the trusted host boundary. */
export async function safePath(path: string): Promise<string> {
  if (!isAbsolute(path) || path.includes('\0')) return refuse('BACKUP_PATH_UNSAFE');
  const normalized = resolve(path); let cursor = parse(normalized).root;
  for (const part of normalized.slice(cursor.length).split(sep).filter(Boolean)) {
    cursor = join(cursor, part);
    const info = await lstat(cursor).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!info) continue;
    if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile() && !info.isSocket())) return refuse('BACKUP_PATH_UNSAFE');
  }
  return normalized;
}
/**
 * A directory backup writes into: created 0700; an existing one must be this user's and not writable by group/other (S1 D2, the rule of
 * the policy, artifact and installation-file owners). Files inside stay 0600; a loose mode is reported by doctor, never chmod'ed here.
 */
export async function ensurePrivateDirectory(path: string): Promise<void> {
  await safePath(path);
  const found = await lstat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (!found) {
    await privateDirectoryParent(path);
    // A service's background pass never brings its vacated project folder back (each missing parent above is created through here).
    if (backgroundWouldRecreate(path)) refuse('MANAGED_FILE_MISSING');
    await mkdir(path, { mode: 0o700 });
  }
  await ownerOnlyWritable(path);
}
/** Refuses before any write with the exact path and its `chmod 700` next step; an absent directory passes (it is created 0700). */
export async function ownerOnlyWritable(path: string): Promise<void> {
  const info = await lstat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (!info) return;
  if (!info.isDirectory()) return refuse('BACKUP_PATH_UNSAFE');
  if (info.uid !== process.getuid?.() || (info.mode & 0o022)) return refuse('BACKUP_DIRECTORY_UNSAFE', { path });
}
async function privateDirectoryParent(path: string) {
  const parent = dirname(path);
  if (!await lstat(parent).catch(() => null)) await ensurePrivateDirectory(parent);
}
/** Whether two paths name one file, also through a bind mount or another spelling of its folder (the file itself may not exist yet). */
export async function namesOneFile(left: string, right: string): Promise<boolean> {
  const folder = (path: string) => stat(dirname(path), { bigint: true }).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (left === right) return true;
  const [a, b] = [await folder(left), await folder(right)];
  return !!a && !!b && a.dev === b.dev && a.ino === b.ino && basename(left) === basename(right);
}
const PRIVATE_REFUSAL = { unsafe: 'BACKUP_PATH_UNSAFE', 'too-large': 'BACKUP_LIMIT', changed: 'BACKUP_STATE_CHANGED' } as const;
/** The platform private-file read (KG12 F1). An absent file keeps its ENOENT (a vanished set member is a modified set). */
export async function readPrivate(path: string, maxBytes: number): Promise<Buffer> {
  const file = await safePath(path), bytes = await readPrivateFile(file, maxBytes, { mode: 'mask' }).catch((error: unknown) => {
    if (!(error instanceof PrivateFileError)) throw error;
    return refuse(PRIVATE_REFUSAL[error.reason]);
  });
  return bytes ?? lstat(file).then(() => refuse('BACKUP_STATE_CHANGED'));
}
export async function writePrivate(path: string, value: string | Uint8Array): Promise<void> {
  await ensurePrivateDirectory(dirname(path));
  const handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await handle.writeFile(value); await handle.sync(); } finally { await handle.close(); }
  await chmod(path, 0o600); await syncDirectory(dirname(path));
}
export async function syncDirectory(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY);
  try { await handle.sync(); } finally { await handle.close(); }
}
export async function digestFile(path: string): Promise<string> {
  return digestPrivateFile(await safePath(path)).catch((error: unknown) => {
    if (!(error instanceof PrivateFileError)) throw error;
    return refuse(PRIVATE_REFUSAL[error.reason]);
  });
}

export async function canonical(path: string) { await safePath(path); return realpath(path); }
