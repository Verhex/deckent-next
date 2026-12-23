import { cpSync, renameSync, symlinkSync, unlinkSync } from 'node:fs';

/** The two ways one configured name can lead to another folder: the link is repointed, or the folder is moved away and another one takes its path. */
export const TARGET_SWAPS = ['link', 'folder'] as const;
/** `name` leads to `a` from now on; `swap()` makes it lead to `b`, `back()` to `a` again. The returned paths say where each folder lies at that moment. */
export function targetSwap(kind: typeof TARGET_SWAPS[number], name: string, a: string, b: string) {
  if (kind === 'link') {
    symlinkSync(a, name);
    const point = (to: string) => { unlinkSync(name); symlinkSync(to, name); return { a, b }; };
    return { now: { a, b }, swap: () => point(b), back: () => point(a) };
  }
  renameSync(a, name);
  return { now: { a: name, b }, swap: () => { renameSync(name, a); renameSync(b, name); return { a, b: name }; }, back: () => { renameSync(name, b); renameSync(a, name); return { a: name, b }; } };
}
/** The folder at `path` is moved to `path.previous` and an identical copy with another identity takes its place. */
export function replaceFolder(path: string): string { const previous = `${path}.previous`; renameSync(path, previous); cpSync(previous, path, { recursive: true }); return previous; }
