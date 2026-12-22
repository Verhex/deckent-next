import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { pathWithin, relativeInside } from '#platform/core/utils/index.js';
import { dirname, join, relative, sep } from 'node:path';

/** Bounded kernel/sysfs text, never a secret. The caller owns the error vocabulary and byte budget. */
export async function readHostMetadata(path: string, maxBytes: number): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const bytes = Buffer.alloc(maxBytes + 1); let offset = 0;
    while (offset < bytes.length) { const result = await file.read(bytes, offset, bytes.length - offset, null); if (!result.bytesRead) break; offset += result.bytesRead; }
    if (offset > maxBytes) throw new Error('HOST_METADATA_LIMIT');
    return bytes.subarray(0, offset).toString('utf8');
  } finally { await file.close(); }
}
const unescapeMount = (value: string) => value.replace(/\\(040|011|012|134)/gu, (_, code: string) => String.fromCharCode(Number.parseInt(code, 8)));
function parseLinuxMounts(text: string) {
  return text.trim().split('\n').map(line => {
    const [left, right] = line.split(' - '), fields = left!.split(' '), type = right?.split(' ')[0];
    return { id: fields[0], parent: fields[1], device: fields[2], base: unescapeMount(fields[3] ?? ''), path: unescapeMount(fields[4] ?? ''), type };
  });
}
/** The same longest enclosing mount selection used by personal custody and installation identity. */
export function linuxMountsAt(root: string, text: string) {
  return parseLinuxMounts(text).filter(row => row.path && (root === row.path || root.startsWith(row.path === sep ? sep : `${row.path}${sep}`)))
    .sort((a, b) => b.path.length - a.path.length);
}
export function linuxDeviceNumber(dev: bigint): string {
  const major = ((dev >> 8n) & 0xfffn) | ((dev >> 32n) & 0xfffff000n), minor = (dev & 0xffn) | ((dev >> 12n) & 0xffffff00n);
  return `${major}:${minor}`;
}

type Mount = ReturnType<typeof parseLinuxMounts>[number];
function enclosing(mounts: Map<string, Mount>, path: string): Mount {
  while (!mounts.has(path)) {
    const parent = dirname(path);
    if (parent === path) throw new Error('MOUNT_UNAVAILABLE');
    path = parent;
  }
  return mounts.get(path)!;
}

// Walk from the namespace root. Stacking hides both the previous mount and any children attached to it.
function visibleMounts(rows: Mount[]) {
  const visible = new Map<string, Mount>(), ids = new Set(rows.map(row => row.id));
  if (ids.size !== rows.length) throw new Error('MOUNT_UNAVAILABLE');
  const stacks = new Map<string, Map<string | undefined, Mount>>();
  for (const row of rows) {
    if (!row.path.startsWith('/') || !row.device || !row.id || !row.base) throw new Error('MOUNT_UNAVAILABLE');
    const stack = stacks.get(row.path) ?? new Map<string | undefined, Mount>();
    const parent = row.id === row.parent || !ids.has(row.parent) ? undefined : row.parent;
    if (stack.has(parent)) throw new Error('MOUNT_UNAVAILABLE');
    stack.set(parent, row);
    stacks.set(row.path, stack);
  }
  for (const [path, stack] of [...stacks].sort(([a], [b]) => a.length - b.length)) {
    let row = stack.get(path === '/' ? undefined : enclosing(visible, dirname(path)).id);
    if (!row) continue;
    while (stack.has(row.id)) row = stack.get(row.id)!;
    visible.set(path, row);
  }
  return visible;
}

/** A protected tree can span filesystems. Project each visible part through other mounts of its parent or subtree. */
export async function linuxMountAliases(roots: readonly string[], within?: string, read = readHostMetadata): Promise<string[]> {
  if (process.platform !== 'linux' || !roots.length) return [];
  const mounts = visibleMounts(parseLinuxMounts(await read('/proc/self/mountinfo', 1_048_576)));
  const sources = new Set(roots), aliases = new Set<string>();
  for (const path of mounts.keys()) if (roots.some(root => pathWithin(root, path))) sources.add(path);
  for (const path of sources) {
    const source = enclosing(mounts, path), location = join(source.base, relative(source.path, path));
    for (const row of mounts.values()) {
      if (row.device !== source.device || row === source) continue;
      const suffix = relativeInside(row.base, location);
      if (suffix === null && !pathWithin(location, row.base)) continue;
      const alias = suffix === null ? row.path : join(row.path, suffix);
      if (within && !pathWithin(within, alias) && !pathWithin(alias, within)) continue;
      if (!pathWithin(path, alias) && enclosing(mounts, alias) === row) aliases.add(alias);
    }
  }
  return [...aliases];
}
