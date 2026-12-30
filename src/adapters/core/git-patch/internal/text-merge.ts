import { gitBlobOid, hashAlgorithmOf, patchFile, WorkspacePatchError, type WorkspacePatch, type SnapshotBudget } from '#engine/index.js';
import type { GitCommand } from './git-command.js';

/** Preparation writes only private objects. Replays and cards check the same blobs read-only. */
export function privateTextMerge(git: GitCommand, budget: SnapshotBudget, prepare: boolean | 'probe') {
  return async (change: WorkspacePatch['changes'][number], current: string, versions: ReadonlySet<string>) => {
    const refuse = () => new WorkspacePatchError('PATCH_BASE_ADVANCED');
    const oid = (text: string) => gitBlobOid(Buffer.from(text), hashAlgorithmOf(current));
    const read = async (id: string) => {
      budget.size(Number(await git.raw(['cat-file', '-s', id], budget.deadline)));
      const text = await git.raw(['cat-file', 'blob', id], budget.deadline);
      if (oid(text) !== id) throw refuse(); // Invalid UTF-8 cannot round-trip through the process decoder.
      return patchFile(Buffer.from(text), change.before!.mode);
    };
    for (const id of versions) if (id !== current) await read(id);
    const before = await read(current);
    const combine = async (objects: GitCommand, record?: (id: string) => void) => {
      const original = change.before!, accepted = change.after!;
      const raw = (args: string[]) => objects.raw(args, budget.deadline);
      const retain = async (text: string) => {
        const id = oid(text); record?.(id);
        if (prepare && await objects.run(['hash-object', '-w', '--no-filters', '--stdin'], text, undefined, budget.deadline) !== id) throw refuse();
        return id;
      };
      // Keep signs, order, duplicates, trailing whitespace and Git's missing-final-LF marker. Ignore only headers and hunk coordinates.
      const edits = async (from: string, to: string) => {
        const diff = await raw(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--text', '--unified=0', from, to, '--']);
        const start = diff.indexOf('\n@@ ');
        if (start < 0) throw refuse();
        return diff.slice(start + 1).split('\n').filter(line => !line.startsWith('@@ ')).join('\n');
      };
      if (record) { await retain(original.text); await retain(before.text); }
      const base = oid(original.text), other = await retain(accepted.text);
      const result = await raw(['merge-file', '--object-id', '-p', current, base, other]);
      budget.size(Buffer.byteLength(result));
      const after = patchFile(Buffer.from(result), original.mode);
      if (await edits(base, other) !== await edits(current, await retain(result))) throw refuse();
      return { path: change.path, before, after };
    };
    return prepare === 'probe' ? git.probe(combine) : combine(git);
  };
}
