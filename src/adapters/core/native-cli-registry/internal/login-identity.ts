import type { BigIntStats } from 'node:fs';
import { lstat, stat } from 'node:fs/promises';
import { join } from 'node:path';

// Only the login directory's listing can change independently of the visible files. Bind both a link and its target.
function metadata(s: BigIntStats, directory = false) {
  const stable = [s.dev, s.ino, s.birthtimeNs, s.uid, s.gid, s.mode];
  return (directory ? stable : [...stable, s.size, s.mtimeNs, s.ctimeNs, s.nlink]).join(':');
}
async function stamp(path: string, directoryOwner?: number) {
  const entry = await lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (directoryOwner === undefined && error.code === 'ENOENT') return null;
    throw error;
  });
  if (!entry) return null;
  const link = entry.isSymbolicLink();
  const target = link ? await stat(path, { bigint: true }) : entry;
  if (directoryOwner !== undefined && (!target.isDirectory() || target.uid !== BigInt(directoryOwner))) throw new Error('LOGIN_DIRECTORY_UNVERIFIED');
  return [link ? metadata(entry) : null, metadata(target, directoryOwner !== undefined)];
}

export async function nativeLoginIdentity(configDir: string, ownerUid: number, visible: readonly string[], marker: string) {
  return [await stamp(configDir, ownerUid), await Promise.all(visible.map(name => stamp(join(configDir, name)))), await stamp(marker)];
}
