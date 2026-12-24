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
    const [left, right] = line.split(' - '), fields = left!.split(' '), [type, source] = right?.split(' ') ?? [];
    return { id: fields[0], parent: fields[1], device: fields[2], base: unescapeMount(fields[3] ?? ''), path: unescapeMount(fields[4] ?? ''), type, source: unescapeMount(source ?? '') };
  });
}
/** The same longest enclosing mount selection used by personal custody and installation identity. */
export function linuxMountsAt(root: string, text: string) {
  return enclosingMounts(root, text).map(({ id, device, base, path, type }) => ({ id, device, base, path, type }));
}
function enclosingMounts(root: string, text: string) {
  return parseLinuxMounts(text).filter(row => row.path && (root === row.path || root.startsWith(row.path === sep ? sep : `${row.path}${sep}`)))
    .sort((a, b) => b.path.length - a.path.length);
}
/** Every mount stacked at the deepest mount point of `root`, the last one on top, with the source the kernel names. A caller that must not miss a
 * hidden or covering one (autofs under NFS) reads them all. */
export function linuxMountStack(root: string, text: string) {
  const rows = enclosingMounts(root, text);
  return rows.filter(row => row.path === rows[0]!.path);
}
export function linuxDeviceNumber(dev: bigint): string {
  const major = ((dev >> 8n) & 0xfffn) | ((dev >> 32n) & 0xfffff000n), minor = (dev & 0xffn) | ((dev >> 12n) & 0xffffff00n);
  return `${major}:${minor}`;
}

/** Compare filesystem-relative coordinates, including mounts nested inside a copied tree. Unknown or stacked mounts cannot prove separation. */
export function linuxMountOverlap(root: string, text: string, copies: readonly string[] = []): boolean {
  const all = parseLinuxMounts(text);
  const inside = (parent: string, path: string) => path === parent || path.startsWith(parent === '/' ? '/' : parent + '/');
  // A namespace file (nsfs, `net:[...]`) holds no directory, and an autofs trigger is not what its covering mount shows.
  const rows = all.filter(row => !(row.type === 'nsfs' && !inside(root, row.path)) && !(row.type === 'autofs' && all.some(other => other !== row && other.path === row.path && other.type !== 'autofs')));
  const covering = (path: string) => rows.filter(row => inside(row.path, path)).sort((a, b) => b.path.length - a.path.length);
  const location = (path: string) => {
    const [mount, next] = covering(path);
    if (!mount?.device || !mount.base.startsWith('/') || next?.path === mount.path) return null;
    return { device: mount.device, path: (mount.base + '/' + path.slice(mount.path.length)).replace(/\/+/gu, '/').replace(/\/$/u, '') || '/' };
  };
  const target = location(root);
  if (!target || rows.some(row => !row.path.startsWith('/') || !row.base.startsWith('/') || !row.device || !row.type || inside(root, row.path))) return true;
  const overlaps = (device: string | undefined, path: string) =>
    target.device === device && (inside(target.path, path) || inside(path, target.path));
  return copies.some(copy => {
    const source = location(copy);
    return !source || overlaps(source.device, source.path) || rows.some(row => inside(copy, row.path) && overlaps(row.device, row.base));
  });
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
