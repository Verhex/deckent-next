import { lstat, open, mkdir, rename, stat, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { sha256 } from '#platform/core/integrity/index.js';
import { ErrorRegistry } from '#platform/core/errors/index.js';
import { HOST_LIMITS_REGISTRY } from '#platform/core/common/index.js';

export type JsonRecord = Record<string, unknown>;
export function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value) as object | null);
}
export function assertSafeKeys(value: unknown): void {
  if (Array.isArray(value)) { value.forEach(assertSafeKeys); return; }
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) throw ErrorRegistry.createError('CONFIG_UNSAFE_KEY');
    assertSafeKeys(child);
  }
}
export function deepMerge<T>(base: T, override: Partial<T>): T {
  assertSafeKeys(base); assertSafeKeys(override);
  const out = structuredClone(base) as JsonRecord;
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    out[key] = isRecord(out[key]) && isRecord(value) ? deepMerge(out[key], value) : structuredClone(value);
  }
  return out as T;
}
/** @deprecated Use sha256; retained for one release. */
export const digestText = sha256;
export type JsonRead = { kind: 'absent' } | { kind: 'corrupt'; text: string; digest: string }
  | { kind: 'ready'; value: unknown; text: string; digest: string } | { kind: 'io'; error: unknown };
export async function readJsonFile(path: string): Promise<JsonRead> {
  let handle;
  try {
    const before = await lstat(path);
    if (!before.isFile() || before.isSymbolicLink() || before.size > HOST_LIMITS_REGISTRY.jsonDocumentReadBytes) return { kind: 'io', error: ErrorRegistry.createError('CONFIG_READ_IO_HOLD') };
    handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stat = await handle.stat();
    if (stat.ino !== before.ino || stat.dev !== before.dev) return { kind: 'io', error: ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD') };
    const text = await handle.readFile('utf8');
    const digest = digestText(text);
    try { return { kind: 'ready', value: JSON.parse(text) as unknown, text, digest }; }
    catch { return { kind: 'corrupt', text, digest }; }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'absent' } : { kind: 'io', error };
  } finally { await handle?.close(); }
}
/** The exact text every JSON document of this module is written as (2-space indent, `undefined` as null, trailing newline). A writer that
 * bounds its document measures this text and writes the same string with `writeTextAtomic`, so the admitted bytes are the written bytes. */
export function serializeJsonDocument(value: unknown): string {
  return `${JSON.stringify(value, (_key, item: unknown) => item === undefined ? null : item, 2)}\n`;
}
export async function writeJsonAtomic(path: string, value: unknown, beforeRename?: () => Promise<void>): Promise<void> {
  await writeTextAtomic(path, serializeJsonDocument(value), beforeRename);
}
/** Whether two paths name one directory entry, the one `writeTextAtomic` replaces (the reader refuses a final symlink, so only a directory can be
 * reached two ways). Each path's folder is named by its nearest existing folder (device and inode, so a symlinked or bind-mounted ancestor
 * counts) and the missing names below it: `same` for equal paths, or the same name in one such folder whose entries are both missing or one
 * file; `different` when that is disproven (another name or folder, another file); `unknown` when nothing is proven (a stat error other than a
 * missing entry, a file id of 0, a parent name that is a file, a missing name that is a link, missing names differing only by letter case, one entry seen and the other not).
 * Two hard links are two entries: the first atomic write splits them. */
export async function configFileIdentity(a: string, b: string): Promise<'same' | 'different' | 'unknown'> {
  if (a === b) return 'same';
  if (basename(a) !== basename(b)) return 'different';
  const identity = (path: string, read: typeof stat) => read(path, { bigint: true }).then(found => found.ino === 0n ? 'unknown' as const : found,
    (error: NodeJS.ErrnoException) => error.code === 'ENOENT' ? 'absent' as const : 'unknown' as const);
  const anchor = async (folder: string) => {
    for (const missing: string[] = []; ; folder = dirname(folder)) {
      const found = await identity(folder, stat);
      // A parent name that is not a folder (a file) proves no folder entry: unproven, as the leaf below it is never measured.
      if (found !== 'absent') return found === 'unknown' || !found.isDirectory() ? 'unknown' as const : { found, missing: JSON.stringify(missing) };
      if (dirname(folder) === folder || await identity(folder, lstat) !== 'absent') return 'unknown' as const;
      missing.unshift(basename(folder));
    }
  };
  const [left, right] = await Promise.all([anchor(dirname(a)), anchor(dirname(b))]);
  if (left === 'unknown' || right === 'unknown') return 'unknown';
  if (left.found.dev !== right.found.dev || left.found.ino !== right.found.ino) return 'different';
  if (left.missing !== right.missing) return left.missing.toLowerCase() === right.missing.toLowerCase() ? 'unknown' : 'different';
  // One folder seen twice: a file mounted over one of its views is a different entry.
  const [first, second] = await Promise.all([identity(a, lstat), identity(b, lstat)]);
  if (first === 'unknown' || second === 'unknown' || (first === 'absent') !== (second === 'absent')) return 'unknown';
  return first === 'absent' || second !== 'absent' && first.dev === second.dev && first.ino === second.ino ? 'same' : 'different';
}
/** One file only when proven (`configFileIdentity` is `same`); anything unproven keeps two files, as the path comparison would. */
export async function sameConfigFile(a: string, b: string): Promise<boolean> { return await configFileIdentity(a, b) === 'same'; }
/** Atomic replace: a 0600 temporary file in the same directory, fsync, rename, directory fsync; the temporary file never survives. */
export async function writeTextAtomic(path: string, text: string | Uint8Array, beforeRename?: () => Promise<void>): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temp = join(directory, `.${basename(path)}.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await open(temp, 'wx', 0o600);
    await handle.writeFile(text);
    await handle.sync(); await handle.close(); handle = undefined;
    await beforeRename?.();
    await rename(temp, path);
    if (process.platform !== 'win32') { const dir = await open(directory, 'r'); try { await dir.sync(); } finally { await dir.close(); } }
  } finally {
    await handle?.close();
    await unlink(temp).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; });
  }
}
/** One small JSON record per name under a private directory: absent-tolerant read, atomic replace, absent-tolerant removal. Names are
 * caller-chosen file stems (`[A-Za-z0-9_-]`, at most 128); the directory is created 0700 on the first write. */
export interface JsonRecordFile { read(): Promise<JsonRead>; write(value: unknown): Promise<void>; remove(): Promise<void> }
export function jsonRecordDirectory(directory: string): (name: string) => JsonRecordFile {
  return name => {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(name)) throw ErrorRegistry.createError('CONFIG_UNSAFE_KEY');
    const path = join(directory, `${name}.json`);
    return { read: () => readJsonFile(path), write: value => writeJsonAtomic(path, value),
      remove: () => unlink(path).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }) };
  };
}
/** Omit only undefined; zero, false, empty text and null are supplied values. */
export const optionalField = <K extends PropertyKey, V>(key: K, value: V): Partial<Record<K, Exclude<V, undefined>>> =>
  value === undefined ? {} : { [key]: value } as Record<K, Exclude<V, undefined>>;
