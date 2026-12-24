import { cp, readFile, readdir, rename } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import * as platform from '#platform/index.js';
import { renamed, type Installation, type Project } from './store-upgrade.js';
import { crash } from './store-crash.js';

export const MOVE = 'Move this encrypted store to this computer?', JOIN = 'Join this encrypted store?';
export const identityFile = (p: Pick<Project, 'layout'>) => join(platform.productResourcePath(p.layout, 'installationIdentity'), 'identity.json');
/** The case's whole folder tree arrives at the same path as a copy: every file has its content, none its file number. The original stays beside it. */
export async function arrive(f: Pick<Installation, 'base'>) {
  const left = f.base + '-left'; await rename(f.base, left); await cp(left, f.base, { recursive: true, preserveTimestamps: true }); platform.clearConfigCache(); return left;
}
/** The global folder is kept under another path from now on. */
export async function relocated<T extends Project>(p: T, global: string, move = true): Promise<T> {
  if (move) await rename(p.global, global);
  return renamed({ ...p, global }, global);
}
/** What a decision of an installation rests on beside the store's files: each is put in place anew with the same bytes, as a restore does. */
const anew = async (path: string) => { await rename(path, path + '-shown'); await cp(path + '-shown', path, { recursive: true, preserveTimestamps: true, filter: name => !name.includes('-lock') }); };
export const REPLACED: Record<string, (p: Pick<Project, 'layout' | 'receipt' | 'root'>) => Promise<void>> = {
  'the identity record': p => anew(identityFile(p)), 'the folder of the identity and its receipt': p => anew(dirname(identityFile(p))), 'the receipt': p => anew(p.receipt),
  'the project identity': p => anew(join(platform.productResourcePath(p.layout, 'projectIdentity'), 'identity.json')), 'the project folder': p => anew(p.root),
};
/** Every file below the folders with its content, without the locks of running commands. */
export async function contentOf(...folders: string[]) {
  const all: Record<string, string> = {};
  for (const folder of folders) for (const entry of await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => [])) {
    const path = join(entry.parentPath, entry.name);
    if (entry.isFile() && !path.includes('-lock')) all[relative(dirname(folder), path)] = await readFile(path, 'base64');
  }
  return all;
}
/** Runs `work` until change number `at` below the folders, which never happens; whether all of it was done. */
export async function dies(folders: readonly string[], at: number, work: () => Promise<unknown>) {
  Object.assign(crash, { at, count: 0, within: (path: string) => folders.some(root => path === root || path.startsWith(root + '/')) });
  await work().catch(() => null); const done = crash.count <= at;
  Object.assign(crash, { at: Infinity, within: null }); return done;
}
