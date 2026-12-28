import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { AttemptIdentity } from '#domain/index.js';
import { WorkspacePatchError, type PatchLimits } from '#engine/index.js';
import { GitWorkspaceBroker, runBaseRepository, type GitWorkspaceOptions } from '#adapters/core/git-workspace/index.js';
import { applyWorkspacePatchChanges } from './patch-apply.js';
import { GIT_LOCAL_ENV, localGitArgs } from './local-git.js';
import { completeHiddenBase, diffAgainstBase, hashAlgorithmOf, listBase, readWorkspace, snapshotDigest, SnapshotBudget } from './snapshot.js';

const exec = promisify(execFile);
/** What a running attempt changed so far, on a full checkout of its base: the tree a delivery of it would hold, never the worker's own (that one
 * may lack hidden paths). The copy lives below the attempt's own directory, so one a crash left behind goes with the attempt. */
export async function withAttemptCopy<T>(identity: AttemptIdentity, configured: GitWorkspaceOptions, limits: PatchLimits, hiddenPaths: readonly string[] | null,
  use: (copy: Readonly<{ workspace: string; identity: AttemptIdentity; digest: string; changed: readonly string[]; inBase(path: string): boolean }>) => Promise<T>, signal?: AbortSignal): Promise<T> {
  const lease = await new GitWorkspaceBroker(configured).openRecorded(identity);
  if (!lease) throw new WorkspacePatchError('PATCH_UNAVAILABLE');
  const options = lease.sourceBase.adapter.version === 2 ? { ...configured, runBase: runBaseRepository(configured.workspaceRoot, identity) } : configured;
  const budget = () => new SnapshotBudget(limits, Date.now() + options.timeoutMs, signal), algorithm = hashAlgorithmOf(lease.baseCommit);
  const listing = await listBase(lease, options, budget()), read = () => readWorkspace(lease.workspace, budget(), { listing, algorithm });
  const tree = await read();
  if (snapshotDigest(tree) !== snapshotDigest(await read())) throw new WorkspacePatchError('PATCH_CONFLICT');
  const after = await completeHiddenBase(lease, options, budget(), { listing, algorithm }, hiddenPaths, tree), changed = diffAgainstBase(listing, after, algorithm);
  const workspaceRoot = join(dirname(lease.workspace), 'checks'); await mkdir(workspaceRoot, { recursive: true, mode: 0o700 });
  const broker = new GitWorkspaceBroker({ ...options, workspaceRoot }), request = { schemaVersion: 1 as const, identity: { ...identity, attemptId: randomUUID() }, baseCommit: lease.baseCommit };
  try {
    signal?.throwIfAborted(); const copy = await broker.allocate(request, undefined, signal); signal?.throwIfAborted();
    await applyWorkspacePatchChanges(copy.workspace, changed.map(path => ({ path, before: listing.has(path) ? { mode: '100644' as const, text: '', digest: '' } : null, after: after.get(path) ?? null })));
    // Staged, so a check that asks Git for its files sees the new ones, as it would on the delivered commit.
    if (changed.length) await exec(options.gitExecutable, localGitArgs(copy.workspace, ['--literal-pathspecs', 'add', '-f', '-A', '--', ...changed]), { env: GIT_LOCAL_ENV, timeout: options.timeoutMs, maxBuffer: options.outputBytes, ...(signal ? { signal } : {}) });
    return await use({ workspace: copy.workspace, identity: request.identity, digest: snapshotDigest(after), changed, inBase: path => listing.has(path) });
  } finally { await broker.release(request, true).catch(() => undefined); }
}
