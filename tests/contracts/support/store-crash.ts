import { realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** The process "dies" before the n-th change of the trust record, the store or the receipt: that change and every later one fails.
 * Installed by a test file with `vi.mock('node:fs/promises', …)` and `interruptible`. */
export const crash = { within: null as null | ((path: string) => boolean), at: Infinity, count: 0 };
type Files = typeof import('node:fs/promises');
export function interruptible(real: Files): Files {
  const step = (path: unknown) => {
    if (!crash.within || String(path).includes('.write-lock')) return; // a dead process's lock is recovered by its own tested rule
    let at = String(path); try { at = join(realpathSync(dirname(at)), basename(at)); } catch { /* its folder does not exist */ }
    if (crash.within(at) && ++crash.count > crash.at) throw new Error('interrupted');
  };
  const changes = <T extends (path: never, ...rest: never[]) => unknown>(work: T) => (async (...args: Parameters<T>) => { step(args[0]); return await work(...args); }) as unknown as T;
  return { ...real, rename: changes(real.rename as never), mkdir: changes(real.mkdir as never), unlink: changes(real.unlink as never), link: changes(real.link as never),
    open: (async (path: string, flags?: string | number, mode?: number) => {
      if (typeof flags === 'string' ? /[wa+]/u.test(flags) : ((flags ?? 0) & 0o103) !== 0) step(path);
      return real.open(path, flags, mode);
    }) as typeof real.open };
}
