import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, stat, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { ErrorRegistry } from '#platform/core/errors/index.js';
import { readJsonFile, type JsonRead } from '#platform/core/utils/index.js';
import { productResourcePath, resolveGlobalConfigPaths, resolveProductLayout, type Environment } from '#platform/core/host/index.js';
import { assertWindowsOwner } from './windows-owner.js';

// Filesystem capabilities belong to the running host, independent of the requested layout.
export const nativePlatform = process.platform;
export interface ConfigTarget {
  readonly path: string;
  readonly identity: string | null;
  readonly stamp: string;
}
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const id = (s: BigIntStats) => `${s.dev}:${s.ino}`;
const targetId = (s: BigIntStats, path: string) => `${id(s)}/${basename(path)}`;
export function changed(): never { throw ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD'); }
function unsafe(): never { throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD'); }
function owned(s: BigIntStats) {
  if (!s.ino || (nativePlatform !== 'win32' && s.uid !== BigInt(process.getuid!()))) unsafe();
}
export async function openConfigParent(path: string): Promise<{ handle: FileHandle; identity: string; bound: string }> {
  const parent = dirname(path);
  const handle = await open(parent, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0));
  try {
    const info = await handle.stat({ bigint: true });
    owned(info);
    if (!info.isDirectory() || (info.mode & 0o002n) !== 0n && nativePlatform !== 'win32') unsafe();
    const directory = nativePlatform === 'linux' ? `/proc/self/fd/${handle.fd}` : parent;
    return { handle, identity: targetId(info, path), bound: join(directory, basename(path)) };
  } catch (error) { await handle.close(); throw error; }
}

async function fileStamp(path: string) {
  const look = () => lstat(path, { bigint: true }).catch(error => { if (missing(error)) return null; throw error; });
  let file = await look();
  // No link left: an atomic replacement took the name while this look was under way. The name is looked up once more.
  if (file?.nlink === 0n) file = await look();
  if (!file) return 'absent';
  owned(file);
  if (!file.isFile() || file.nlink !== 1n) unsafe();
  return `${id(file)}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`;
}

/** A missing parent has no authority or physical identity. Reads never create it. */
export async function inspectConfigTarget(path: string): Promise<ConfigTarget> {
  try {
    const parent = await openConfigParent(path).catch(async error => {
      if (!missing(error)) throw error;
      const named = await lstat(dirname(path)).catch(reason => { if (missing(reason)) return null; throw reason; });
      // Another process's first use made the folder since: open it with every check. A dangling parent link still leads nowhere and is refused.
      return named && await openConfigParent(path);
    });
    if (!parent) return { path, identity: null, stamp: 'absent' };
    try {
      const stamp = await fileStamp(parent.bound);
      if (nativePlatform === 'win32') await assertWindowsOwner(path, stamp !== 'absent');
      if (parent.identity !== targetId(await stat(dirname(path), { bigint: true }), path)) changed();
      return { path, identity: parent.identity, stamp };
    } finally { await parent.handle.close(); }
  } catch (cause) { throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD', { cause }); }
}
export async function assertConfigTarget(target: ConfigTarget) {
  const parent = await openConfigParent(target.path).catch(error => {
    if (missing(error)) return null;
    throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD', { cause: error });
  });
  try { if ((parent?.identity ?? null) !== target.identity) changed(); }
  finally { await parent?.handle.close(); }
}
export async function readConfigTarget(target: ConfigTarget): Promise<JsonRead> {
  if (!target.identity) return { kind: 'absent' };
  const parent = await openConfigParent(target.path).catch(cause => { throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD', { cause }); });
  try {
    if (parent.identity !== target.identity) changed();
    const result = await readJsonFile(parent.bound);
    if (result.kind === 'io') throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD', { cause: result.error });
    if (await fileStamp(parent.bound) !== target.stamp) changed();
    return result;
  } finally { await parent.handle.close(); }
}

export interface TargetOptions { readonly env?: Environment; readonly platform?: string; readonly globalOnly?: boolean }
export function configPaths(projectRoot: string, options: TargetOptions) {
  const platform = options.platform ?? process.platform;
  const layout = resolveProductLayout({ projectRoot: resolve(projectRoot), platform: platform === 'win32' ? 'win32' : 'posix' });
  return { project: productResourcePath(layout, 'config'), global: resolveGlobalConfigPaths(options.env, platform).platformPath };
}
/** Compatibility hint for the synchronous model connection caller. No write decision uses this. */
export function configNamesMatch(projectRoot: string, options: TargetOptions) {
  const paths = configPaths(projectRoot, options);
  return paths.project === paths.global;
}
export async function configTargets(projectRoot: string, options: TargetOptions) {
  const paths = configPaths(projectRoot, options);
  const global = await inspectConfigTarget(paths.global);
  const project = options.globalOnly ? undefined : paths.project === paths.global ? global : await inspectConfigTarget(paths.project);
  const shared = project === global || (global.identity !== null && global.identity === project?.identity);
  if (shared && global.stamp !== project?.stamp) changed();
  return { global, project, shared };
}
