import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, mkdtemp, open, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { promisify } from 'node:util';
import { GIT_LISTING_MAX_BYTES, GIT_LISTING_TIMEOUT_MS } from '#adapters/core/host-shell/index.js';
import type { ShellRealmRequest, ShellRealmResult } from '#domain/index.js';
import { GIT_LOCAL_ENV, localGitArgs } from '#engine/index.js';
import { privateDirectory } from '#platform/index.js';
import { BUBBLEWRAP_ARGUMENT_MAX_COUNT, bubblewrapArguments, type BubblewrapView } from './arguments.js';
import { withinByteBound } from './process.js';

const execute = promisify(execFile);

/** Git reads the clone's metadata only inside bubblewrap. Its private gitdir owns the copy and lock. */
async function markedIndex(launcher: string, view: BubblewrapView, dir: string, paths: string[], request: ShellRealmRequest) {
  const metadata = join(view.projectRoot, '.git'), index = join(dir, 'index');
  const inside = (path: string) => path.startsWith(metadata + '/');
  const prefix = bubblewrapArguments({ projectRoot: metadata, projectReadOnly: true, scratchDir: dir, home: null,
    systemPaths: view.systemPaths, toolchainPaths: [], readOnlyPaths: [],
    maskedDirectories: view.maskedDirectories.filter(inside), maskedFiles: view.maskedFiles.filter(inside) });
  for (const name of ['index', 'HEAD']) {
    const path = join(metadata, name);
    if (view.maskedFiles.includes(path)) return undefined;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || info.size > GIT_LISTING_MAX_BYTES) return undefined;
      await copyFile(`/proc/self/fd/${file.fd}`, join(dir, name));
    } finally { await file.close(); }
  }
  await writeFile(join(dir, 'commondir'), metadata + '\n');
  const timeout = AbortSignal.timeout(Math.min(request.timeoutMs ?? GIT_LISTING_TIMEOUT_MS, GIT_LISTING_TIMEOUT_MS));
  const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
  const git = (...args: string[]) => {
    const argv = [...prefix, '--', '/usr/bin/git', ...localGitArgs(dir, [`--git-dir=${dir}`, `--work-tree=${dir}`, ...args])];
    if (argv.length > BUBBLEWRAP_ARGUMENT_MAX_COUNT || !withinByteBound(argv)) return null;
    return execute(launcher, argv, { env: GIT_LOCAL_ENV, signal, maxBuffer: GIT_LISTING_MAX_BYTES });
  };
  const listed = await git('--literal-pathspecs', 'ls-files', '-z', '--', ...paths);
  if (!listed) return undefined;
  // Even a literal pathspec can select descendants of a directory replaced by a file.
  const tracked = new Set(listed.stdout.split('\0'));
  const exact = paths.filter(path => tracked.has(path));
  if (!exact.length || !await git('update-index', '--assume-unchanged', '--', ...exact)) return undefined;
  return index;
}

export async function withWorkerIndex(launcher: string, view: BubblewrapView, denied: (path: string) => boolean, request: ShellRealmRequest,
  run: (current: BubblewrapView) => Promise<ShellRealmResult>): Promise<ShellRealmResult> {
  const root = view.projectRoot, metadata = join(root, '.git'), custody = dirname(root);
  if (!view.containedWorkspaceRoot || !view.readOnlyPaths.includes(metadata) || view.maskedDirectories.includes(metadata) || !view.maskedFiles.length) return run(view);
  // A hard link alone masks both names for safety. It must never hide a worker edit from status.
  const paths = view.maskedFiles.map(file => relative(root, file)).filter(path => !path.startsWith('.git/') && denied(path));
  if (!paths.length) return run(view);
  let dir: string | undefined, workerIndex: string | undefined;
  try {
    if (await privateDirectory(custody) && await realpath(metadata) === metadata) {
      dir = await mkdtemp(join(custody, 'worker-index-'));
      workerIndex = await markedIndex(launcher, view, dir, paths, request);
    }
  } catch { /* Keep the original read-only index and every mask if preparation fails. */ }
  try { return await run(workerIndex ? { ...view, workerIndex } : view); }
  finally {
    if (dir) {
      for (const name of ['index', 'index.lock', 'HEAD', 'commondir']) await unlink(join(dir, name)).catch(() => undefined);
      await rmdir(dir).catch(() => undefined);
    }
  }
}
