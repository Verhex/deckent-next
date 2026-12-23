import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { sep } from 'node:path';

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
    return { id: fields[0], device: fields[2], base: unescapeMount(fields[3] ?? ''), path: unescapeMount(fields[4] ?? ''), type, source: unescapeMount(source ?? '') };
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
  const enclosing = (path: string) => rows.filter(row => inside(row.path, path)).sort((a, b) => b.path.length - a.path.length);
  const location = (path: string) => {
    const [mount, next] = enclosing(path);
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
