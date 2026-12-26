import { changedHistoryPaths, assertDisjointHistory } from './path-history.js';
import { WorkspacePatchError, patchPathSchema, type PatchFile, type WorkspacePatch } from '#engine/core/workspace-patch-contract/index.js';
import { gitBlobOid, hashAlgorithmOf, type SnapshotBudget } from './snapshot.js';
/** A forward base move is safe only when every touched path still has its approved before identity.
 * `starts`: the accepted patches this one was built on, in their order. A commit on the way may then write a path of this patch, but only with exactly the
 * content one of them left there and never back to an earlier one's: anything else, a rollback or a foreign change, is still an advanced base. Returns
 * the patch as it applies on `head`: what the branch already has of its starts is its `before`, and a change that is there already is dropped. */
export async function assertIntegrationBase(git: (args: string[]) => Promise<string>, patch: WorkspacePatch, head: string, budget: SnapshotBudget, starts: readonly WorkspacePatch[] = []): Promise<WorkspacePatch> {
  // The patch's own write rule comes first: a path it may never write (e.g. `.deckent/`) is PATCH_UNSAFE, whatever history touched.
  if (patch.changes.some(change => !patchPathSchema.safeParse(change.path).success)) throw new WorkspacePatchError('PATCH_UNSAFE');
  if (head === patch.baseCommit) return patch;
  // The caller disables replacement objects and grafts: ancestry must come from the actual immutable commits.
  await git(['merge-base', '--is-ancestor', patch.baseCommit, head]);
  // Compare every intervening commit, including merge parents: a changed-then-restored path is still stale input.
  const identify = (file: PatchFile | null) => file ? `${file.mode} blob ${gitBlobOid(Buffer.from(file.text), hashAlgorithmOf(head))}` : undefined;
  const entry = async (commit: string, path: string) => { const row = await git(['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', commit, '--', path]); return row ? row.slice(0, row.indexOf('\t')) : undefined; };
  const stages = new Map(patch.changes.map(change => [change.path, starts.flatMap(start => start.baseCommit !== patch.baseCommit ? [] : start.changes.filter(row => row.path === change.path).map(row => row.after))]));
  const arrived = new Map<string, number>();
  const commits = (await git(['rev-list', ...(starts.length ? ['--reverse', '--topo-order'] : []), `${patch.baseCommit}..${head}`])).trim().split('\n').filter(Boolean);
  for (const commit of commits) {
    budget.entry();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new WorkspacePatchError('PATCH_CORRUPT');
    const paths = changedHistoryPaths(await git(['diff-tree', '--root', '-m', '-r', '--no-commit-id', '--name-only', '-z', '--no-renames', commit]));
    for (const path of paths) { budget.entry(); budget.path(path, 'history'); }
    const foreign: string[] = [];
    for (const path of paths) {
      const left = stages.get(path); if (!left?.length) { foreign.push(path); continue; }
      const now = await entry(commit, path), at = left.findIndex((file, index) => index >= (arrived.get(path) ?? 0) && identify(file) === now);
      if (at < 0) throw new WorkspacePatchError('PATCH_BASE_ADVANCED');
      arrived.set(path, at);
    }
    assertDisjointHistory(foreign, patch.changes.map(change => change.path));
  }
  const changes = patch.changes.map(change => { const at = arrived.get(change.path); return at === undefined ? change : { ...change, before: stages.get(change.path)![at]! }; });
  for (const change of changes) {
    budget.entry(); budget.path(change.path);
    const parts = change.path.split('/');
    const paths = parts.map((_, index) => parts.slice(0, index + 1).join('/'));
    // One exact path per query: combining a directory and its descendant makes ls-tree expand that directory.
    const entries = new Map<string, string>();
    for (const path of paths) {
      const row = await entry(head, path); if (row !== undefined) entries.set(path, row);
    }
    if (entries.get(change.path) !== identify(change.before) || paths.slice(0, -1).some(path => entries.has(path) && !entries.get(path)!.startsWith('040000 tree ')))
      throw new WorkspacePatchError('PATCH_BASE_ADVANCED');
  }
  return arrived.size ? { ...patch, changes: changes.filter(change => identify(change.before) !== identify(change.after)) } : patch;
}
