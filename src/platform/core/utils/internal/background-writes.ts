import { AsyncLocalStorage } from 'node:async_hooks';
import { lstat, mkdir } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { ErrorRegistry } from '#platform/core/errors/index.js';

/** The project folder a service's background pass works for. Only the pass entries enter it (`withBackgroundWrites`); request handlers do not.
 * Work started inside a pass carries it, and it changes nothing while that folder exists. */
const background = new AsyncLocalStorage<string>();
/** Runs one background pass of the service bound to `projectRoot`: below it nothing creates that folder or an ancestor of it again, so a project
 * moved away while the pass runs is refused (`MANAGED_FILE_MISSING`) instead of re-created at its old path. While the folder exists nothing changes. */
export const withBackgroundWrites = <T>(projectRoot: string, work: () => T): T => background.run(resolve(projectRoot), work);
/** True when creating `directory` would bring the vacated project folder of the running background pass (or an ancestor of it) back. */
export function backgroundWouldRecreate(directory: string): boolean {
  const root = background.getStore();
  return root !== undefined && (directory === root || root.startsWith(directory.endsWith(sep) ? directory : directory + sep));
}
/** `mkdir -p` with mode 0700. Inside a background pass each missing segment is created on its own, so a project folder that is gone stays gone. */
export async function makePrivateDirectory(directory: string): Promise<void> {
  if (background.getStore() === undefined) { await mkdir(directory, { recursive: true, mode: 0o700 }); return; }
  const missing: string[] = [];
  for (let at = resolve(directory); !await lstat(at).then(() => true, () => false); at = dirname(at)) {
    missing.unshift(at);
    if (dirname(at) === at) break;
  }
  for (const segment of missing) {
    if (backgroundWouldRecreate(segment)) throw ErrorRegistry.createError('MANAGED_FILE_MISSING');
    await mkdir(segment, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
  }
}
