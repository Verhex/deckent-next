import { lstat, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
/** Owner-only file mode: a private file or directory has none of these bits. */
export const PRIVATE_PERMISSION_MASK = 0o077;
/** Lexical containment of absolute paths (`relative` normalizes both; a name such as `..x` is a child): `child`'s path below `parent`
 * (`''` for `parent` itself), or null when it is not `parent` or below it. */
export const relativeInside = (parent: string, child: string): string | null => {
  const path = relative(parent, child);
  return path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path) ? null : path;
};
export const pathWithin = (parent: string, child: string) => relativeInside(parent, child) !== null;

async function existingPrefix(root: string): Promise<string> {
  for (let path = resolve(root); ; path = dirname(path)) {
    try { await lstat(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' && path !== dirname(path)) continue;
      throw error;
    }
    return path;
  }
}

// Resolve the existing prefix, including a relocated HOME. A dangling link is not a missing directory.
export async function canonicalLocation(root: string): Promise<string> {
  const path = await existingPrefix(root);
  return join(await realpath(path), relative(path, root));
}

async function identity(path: string): Promise<string> {
  const info = await stat(path, { bigint: true });
  return `${info.dev}:${info.ino}`;
}
async function chain(path: string) {
  const real = await realpath(path), paths = new Map<string, string>(), id = await identity(real);
  for (let current = real; ; current = dirname(current)) {
    paths.set(current === real ? id : await identity(current), current);
    if (dirname(current) === current) return { real, paths, id };
  }
}
/**
 * Whether two host paths share a tree (one is the other or lies inside it), judged by device and inode along each real path's ancestors: a
 * case-folded, Unicode-normalized or bind-aliased spelling of the same directory counts as the same directory. A path that cannot be
 * resolved counts as sharing (fail closed: the caller keeps its stricter rule).
 */
export async function pathsShareTree(a: string, b: string): Promise<boolean> {
  try {
    const [left, right] = await Promise.all([chain(a), chain(b)]);
    return left.paths.has(right.id) || right.paths.has(left.id);
  } catch { return true; }
}

/** Match canonical state roots against the existing ancestors of an edit, retaining missing suffixes on either side. */
export async function physicalAncestors(target: string) {
  const leaf = await existingPrefix(target), ancestors = await chain(leaf);
  const real = join(ancestors.real, relative(leaf, target));
  return async (root: string) => {
    const parent = await existingPrefix(root), match = ancestors.paths.get(await identity(parent));
    return match !== undefined && pathWithin(join(match, relative(parent, root)), real);
  };
}
/** A location whose existing part is canonical (no link anywhere on its real path) and which, when it exists, is a directory private to this
 * user; the deepest existing ancestor of a missing one is canonical too. */
export async function privateLocationSafe(path: string): Promise<boolean> {
  for (let current = path; ; current = dirname(current)) {
    const info = await lstat(current).catch(() => null);
    if (info) return info.isDirectory() && await realpath(current).catch(() => '') === current
      && (current !== path || info.uid === process.getuid?.() && !(info.mode & PRIVATE_PERMISSION_MASK));
    if (dirname(current) === current) return false;
  }
}
