import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath, lstat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fingerprintGitSource, type GitWorkspaceOptions } from '#adapters/core/git-workspace/index.js';
import { changesOnStarts, remainingChanges, type PatchFile, type IntegrationDeliveryPlan, type PatchStarts, patchFile, patchDigest, workingTreeSource, WorkspacePatchError, PATCH_SCOPE_ERROR_PATHS, type WorkspacePatch, type PatchLimits } from '#engine/index.js';
import { gitFailure, SnapshotBudget } from './snapshot.js';
import { GitWorkingTreeDelivery, readTreeFile } from './working-tree.js';
import { filteredBasePaths } from './working-tree-base.js';
import { GIT_LOCAL_ENV, localGitArgs } from './local-git.js';
import { assertIntegrationBase } from './integration-base.js';
const exec = promisify(execFile);
export async function observeIntegration(options: GitWorkspaceOptions, limits: PatchLimits, patch: WorkspacePatch, starts: PatchStarts | null = null, queue?: 'queue', landed: readonly { start: WorkspacePatch; plan: IntegrationDeliveryPlan }[] = []) {
  const budget = new SnapshotBudget(limits, Date.now() + options.timeoutMs);
  const source = options.sourceRoot;
  if (process.platform !== 'linux' || await realpath(source) !== source) throw new WorkspacePatchError('PATCH_UNSAFE');
  const stat = await lstat(source);
  if (!stat.isDirectory() || stat.uid !== process.getuid!() || (stat.mode & 0o022)) throw new WorkspacePatchError('PATCH_UNSAFE');
  const git = async (args: string[]) => {
    budget.time();
    try { return (await exec(options.gitExecutable, localGitArgs(source, args),
      { env: GIT_LOCAL_ENV, timeout: Math.max(1, budget.deadline - Date.now()), maxBuffer: options.outputBytes, encoding: 'utf8' })).stdout; }
    catch (error) {
      if (args[0] === 'merge-base' && (error as { code?: unknown }).code === 1) throw new WorkspacePatchError('PATCH_BASE_ADVANCED');
      throw gitFailure(error);
    }
  };
  const repository = (await git(['rev-parse', '--show-toplevel'])).trim();
  if (options.baseRef !== undefined) {
    // Ref-only delivery checks the named branch and its touched tree identities, never the detached checkout or index.
    const tip = (await git(['rev-parse', '--verify', `${options.baseRef}^{commit}`])).trim();
    if (source !== repository || fingerprintGitSource({ schemaVersion: 1, sourceRoot: source, repositoryRoot: repository }) !== patch.source.sourceFingerprint)
      throw new WorkspacePatchError('PATCH_CONFLICT');
    const effective = await assertIntegrationBase(git, patch, tip, budget, starts, queue && 'preflight');
    return Object.freeze({ ...(starts ? { effective } : {}), source, head: tip, digest: patchDigest(JSON.stringify({ source, baseRef: options.baseRef, head: tip })) });
  }
  // Working-tree Run (pinned by its patch's source): the base is the Run's own commit of the files (never compared with HEAD), the index is not consulted.
  const files = workingTreeSource(patch.source), head = files ? patch.baseCommit : (await git(['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
  if (source !== repository || fingerprintGitSource({ schemaVersion: 1, sourceRoot: source, repositoryRoot: repository }) !== patch.source.sourceFingerprint)
    throw new WorkspacePatchError('PATCH_CONFLICT');
  const effective = await assertIntegrationBase(git, patch, head, budget, starts); patch = effective.patch;
  // K-1 (owner 2026-11-08): a filtered path (Git LFS, git-crypt) kept its HEAD blob in the Run's base; a patch writing it is refused, never delivered.
  const filtered = files ? await filteredBasePaths(options.workspaceRoot, patch.identity) : new Set<string>(), touched = [...patch.changes.map(change => change.path), ...starts?.undone?.keys() ?? []].filter(path => filtered.has(path));
  if (touched.length) throw new WorkspacePatchError('PATCH_WORKING_TREE_FILTERED', undefined, { count: touched.length, paths: touched.slice(0, PATCH_SCOPE_ERROR_PATHS).join(', '), omitted: Math.max(0, touched.length - PATCH_SCOPE_ERROR_PATHS) });
  const index = new Map<string, string>();
  for (const entry of files ? [] : (await git(['ls-files', '--stage', '-z'])).split('\0').filter(Boolean)) {
    budget.time();
    const tab = entry.indexOf('\t'); const path = entry.slice(tab + 1);
    if (!patch.changes.some(change => path === change.path || path.startsWith(change.path + '/') || change.path.startsWith(path + '/'))) continue;
    const match = /^(100644|100755) ([a-f0-9]{40}|[a-f0-9]{64}) 0$/.exec(entry.slice(0, tab));
    if (!match || index.has(path)) throw new WorkspacePatchError('PATCH_CONFLICT');
    index.set(path, match[1] + ' ' + match[2]);
  }
  const arrived = new Map<string, PatchFile | null>(), reversals = new Map<string, PatchFile | null>(), permissions = new Map<string, number>();
  const delivered = new Map<string, { file: PatchFile | null; bits: number | undefined }>();
  if (landed.length) {
    const writer = new GitWorkingTreeDelivery(options, limits);
    for (const { start, plan } of landed) {
      budget.time();
      const paths = new Map(start.changes.map(row => [row.path, row.after]));
      for (const { path, after } of await writer.writtenFiles(plan)) {
        budget.entry();
        const file = paths.get(path);
        if (file === undefined) { delivered.delete(path); continue; } // this start reversed an earlier one
        if (after?.digest !== file?.digest || after?.mode !== file?.mode) throw new WorkspacePatchError('PATCH_CORRUPT');
        delivered.set(path, { file, bits: after?.permissions });
      }
    }
  }
  const root = await open(source, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const check = async (path: string, before: PatchFile | null, after?: PatchFile | null) => {
      const read = await readTreeFile(root, path, budget);
      if (files && read && read.permissions & 0o7000) throw new WorkspacePatchError('PATCH_UNSAFE');
      const file = read && patchFile(read.bytes, read.mode);
      const holds = (value: PatchFile | null) => file?.mode === value?.mode && file?.digest === value?.digest && file?.text === value?.text;
      if (holds(before)) return;
      const previous = delivered.get(path);
      if (previous && holds(previous.file) && previous.bits === read?.permissions) {
        arrived.set(path, previous.file);
        if (previous.bits !== undefined) permissions.set(path, previous.bits);
        if (after === undefined) reversals.set(path, before);
        return;
      }
      // An unrelated postimage still goes to the writer for interrupted-delivery detection.
      if (!files || previous || after === undefined || !holds(after)) throw new WorkspacePatchError('PATCH_CONFLICT');
    };
    if (files) for (const [path, { first }] of starts?.undone ?? []) await check(path, first);
    for (const change of patch.changes) {
      const expected = change.before ? change.before.mode + ' ' + createHash(head.length === 40 ? 'sha1' : 'sha256')
        .update(`blob ${Buffer.byteLength(change.before.text)}\0`).update(change.before.text).digest('hex') : undefined;
      if (!files && (index.get(change.path) !== expected || [...index.keys()].some(path => path !== change.path && (path.startsWith(change.path + '/') || change.path.startsWith(path + '/')))))
        throw new WorkspacePatchError('PATCH_CONFLICT');
      await check(change.path, change.before, change.after);
    }
  } finally { await root.close(); }
  // Preserve legacy observations that only skipped inherited paths. New preimages (including mode-only ones) bind the proposal.
  const result = arrived.size ? { ...remainingChanges(patch, changesOnStarts(patch, arrived, reversals), effective.startsProven, reversals), permissions } : effective;
  const bases = result.patch.changes.filter(change => arrived.has(change.path)).map(({ path, before }) =>
    ({ path, before: before?.digest ?? null, mode: before?.mode ?? null, permissions: permissions.get(path) }));
  return Object.freeze({ ...(starts ? { effective: result } : {}), source, head, digest: patchDigest(JSON.stringify({ source, head, index: [...index].sort(), ...(bases.length && { bases }),
    files: patch.changes.map(change => ({ path: change.path, before: change.before?.digest ?? null, mode: change.before?.mode ?? null })) })) });
}
