import { changedHistoryPaths, assertDisjointHistory } from './path-history.js';
import { WorkspacePatchError, patchPathSchema, type EffectivePatch, type PatchFile, type PatchStarts, type WorkspacePatch } from '#engine/core/workspace-patch-contract/index.js';
import { gitBlobOid, hashAlgorithmOf, type SnapshotBudget } from './snapshot.js';
type Change = WorkspacePatch['changes'][number];
type Merge = (change: Change, current: string, versions: ReadonlySet<string>) => Promise<Change>;
type Git = (args: string[]) => Promise<string>;
const advanced = () => new WorkspacePatchError('PATCH_BASE_ADVANCED');
// Once an exact overlap is known, an unavailable merge leaves the original conflict in force.
function mergeFailure(error: unknown): never {
  if (error instanceof WorkspacePatchError && !['PATCH_UNAVAILABLE', 'PATCH_LIMIT', 'PATCH_UNSUPPORTED'].includes(error.code)) throw error;
  throw advanced();
}
async function assertPlainAttributes(git: Git, commit: string, path: string) {
  const fields = (await git(['check-attr', '--source=' + commit, '-z', '--all', '--', path])).split('\0');
  if (fields.pop() !== '' || fields.length % 3) throw advanced();
  for (let i = 0; i < fields.length; i += 3) {
    if (fields[i] !== path || ['binary', 'merge', 'filter', 'diff', 'working-tree-encoding', 'ident', 'eol', 'crlf'].includes(fields[i + 1]!)
      || fields[i + 1] === 'text' && fields[i + 2] !== 'set') throw advanced();
  }
}
// Both targets prove which starts arrived before using this projection. A missing row in the cumulative patch can be a reversal.
export function changesOnStarts(patch: WorkspacePatch, arrived: ReadonlyMap<string, PatchFile | null>, reversals: ReadonlyMap<string, PatchFile | null>) {
  const changes = patch.changes.map(change => arrived.has(change.path) ? { ...change, before: arrived.get(change.path)! } : change);
  for (const [path, after] of reversals) if (arrived.has(path)) changes.push({ path, before: arrived.get(path)!, after });
  if (changes.length > patch.changes.length) changes.sort((a, b) => a.path < b.path ? -1 : 1);
  return changes;
}
export function remainingChanges(patch: WorkspacePatch, changes: readonly Change[], startsProven: boolean, reversals: ReadonlyMap<string, PatchFile | null>, merged = false): EffectivePatch {
  const alreadyPresent = new Map<string, PatchFile | null>();
  const remaining = changes.filter(({ path, before, after }) => {
    if (before?.mode !== after?.mode || before?.digest !== after?.digest || before?.text !== after?.text) return true;
    alreadyPresent.set(path, before);
    return false;
  });
  return { patch: { ...patch, changes: remaining }, startsProven, ...(merged && { merged: true }),
    ...(alreadyPresent.size && { alreadyPresent }), ...(reversals.size && { reversals }) };
}

/** Only queue observations may defer an exact overlap until authorized preparation. No such exception for an accepted start.
 * With `starts` a commit on the way may also write a path of this patch, but only with exactly the content one of them left there and never back to an
 * earlier one's: anything else, a rollback or a foreign change, is still an advanced base. Returns the patch as it applies on `head`: what the branch
 * already has of its starts is its `before`, a change that is there already is dropped, and a start's change this part undid is taken back. The one answer for the delivery, the cards and the permit. */
export async function assertIntegrationBase(git: Git, patch: WorkspacePatch, head: string, budget: SnapshotBudget, starts: PatchStarts | null = null, merge?: 'preflight' | Merge): Promise<EffectivePatch> {
  // The patch's own write rule comes first: a path it may never write (e.g. `.deckent/`) is PATCH_UNSAFE, whatever history touched.
  if (patch.changes.some(change => !patchPathSchema.safeParse(change.path).success)) throw new WorkspacePatchError('PATCH_UNSAFE');
  if (head === patch.baseCommit) return { patch, startsProven: !starts };
  // The caller disables replacement objects and grafts: ancestry must come from the actual immutable commits.
  await git(['merge-base', '--is-ancestor', patch.baseCommit, head]);
  // Compare every intervening commit, including merge parents: a changed-then-restored path is still stale input.
  const identify = (file: PatchFile | null) => file ? `${file.mode} blob ${gitBlobOid(Buffer.from(file.text), hashAlgorithmOf(head))}` : undefined;
  const entry = async (commit: string, path: string) => { const row = await git(['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', commit, '--', path]); return row ? row.slice(0, row.indexOf('\t')) : undefined; };
  const undone = starts?.undone ?? new Map() as NonNullable<PatchStarts['undone']>, came = new Set<string>(), next = new Map<string, number>();
  const own = new Set(patch.changes.map(change => change.path)), arrived = new Map<string, number>();
  const overlaps = new Map<string, Set<string>>(), attributeChanges = new Set<string>();
  const commits = (await git(['rev-list', ...(starts ? ['--reverse', '--topo-order'] : []), `${patch.baseCommit}..${head}`])).trim().split('\n').filter(Boolean);
  for (const commit of commits) {
    budget.entry();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new WorkspacePatchError('PATCH_CORRUPT');
    const paths = changedHistoryPaths(await git(['diff-tree', '--root', '-m', '-r', '--no-commit-id', '--name-only', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', commit]));
    for (const path of paths) { budget.entry(); budget.path(path, 'history'); }
    const foreign: string[] = [];
    for (const path of paths) {
      if (merge && (path === '.gitattributes' || path.endsWith('/.gitattributes'))) attributeChanges.add(commit);
      const written = own.has(path) ? starts?.written.get(path) : undefined;
      if (merge && !written && own.has(path)) {
        const change = patch.changes.find(row => row.path === path)!;
        const now = await entry(commit, path).catch(mergeFailure), versions = overlaps.get(path) ?? new Set<string>();
        if (!change.before || change.before.mode !== change.after?.mode || !now?.startsWith(change.before.mode + ' blob ')
          || now === identify(change.before)) throw advanced();
        versions.add(now.split(' ')[2]!);
        overlaps.set(path, versions);
        continue;
      }
      if (!written) {
        foreign.push(path);
        const step = undone.get(path); if (!step) continue;
        // In the starts' own order: anything else after one arrived is somebody's change; anything else before that means no start arrived here.
        const now = await entry(commit, path), from = next.get(path) ?? 0, at = step.written.findIndex((file, index) => index >= from && identify(file) === now);
        if (at >= 0) { came.add(path); next.set(path, at); }
        else if (now === identify(step.first)) next.set(path, came.has(path) ? from + 1 : from);
        else if (came.has(path)) throw advanced();
        else next.set(path, step.written.length);
        continue;
      }
      const now = await entry(commit, path), at = written.findIndex((file, index) => index >= (arrived.get(path) ?? 0) && identify(file) === now);
      if (at < 0) throw new WorkspacePatchError('PATCH_BASE_ADVANCED');
      arrived.set(path, at);
    }
    assertDisjointHistory(foreign, [...own]);
  }
  const preimages = new Map<string, PatchFile | null>();
  for (const [path, at] of arrived) preimages.set(path, starts!.written.get(path)![at]!);
  // Still as a start left it: undone here. A start that never arrived left nothing.
  const reversals = new Map<string, PatchFile | null>();
  for (const [path, { first, written }] of undone) {
    budget.entry(); budget.path(path);
    if (!next.has(path)) continue;
    const now = await entry(head, path); if (now === identify(first)) continue;
    // Foreign content stays untouched. A reviewed delivery must still account for the missing reversal.
    reversals.set(path, first);
    if (!came.has(path)) continue;
    const before = written.find(file => identify(file) === now); if (before === undefined) throw advanced();
    preimages.set(path, before);
  }
  const changes = changesOnStarts(patch, preimages, reversals);
  for (const [index, change] of changes.entries()) {
    budget.entry(); budget.path(change.path);
    const parts = change.path.split('/');
    const paths = parts.map((_, index) => parts.slice(0, index + 1).join('/'));
    // One exact path per query: combining a directory and its descendant makes ls-tree expand that directory.
    const entries = new Map<string, string>();
    for (const path of paths) {
      const row = await entry(head, path); if (row !== undefined) entries.set(path, row);
    }
    if (paths.slice(0, -1).some(path => entries.has(path) && !entries.get(path)!.startsWith('040000 tree '))) throw advanced();
    const current = entries.get(change.path);
    const versions = overlaps.get(change.path);
    if (merge && versions) {
      if (!current?.startsWith(change.before!.mode + ' blob ') || current === identify(change.before)
        || await entry(patch.baseCommit, change.path).catch(mergeFailure) !== identify(change.before)) throw advanced();
      const attributes = paths.map(path => path.slice(0, path.lastIndexOf('/') + 1) + '.gitattributes');
      if (attributes.some(path => changes.some(row => row.path === path))) throw advanced();
      for (const commit of new Set([patch.baseCommit, ...attributeChanges, head])) await assertPlainAttributes(git, commit, change.path).catch(mergeFailure);
      if (merge !== 'preflight') changes[index] = await merge(change, current.split(' ')[2]!, versions).catch(mergeFailure);
    } else if (current !== identify(change.before)) throw advanced();
  }

  // The starts are there when every path they touched stands on `head` exactly as this part's worker got it; their delivery records alone prove nothing.
  let startsProven = starts?.left !== null;
  for (const [path, file] of starts?.left ?? []) { budget.entry(); budget.path(path, 'history'); if (startsProven) startsProven = await entry(head, path) === identify(file); }
  const merged = overlaps.size > 0 && typeof merge === 'function';
  if (!arrived.size && !reversals.size && !merged) return { patch, startsProven };
  return remainingChanges(patch, changes, startsProven, reversals, merged);
}
