import { gitBlobOid, hashAlgorithmOf, patchFile, WorkspacePatchError, type WorkspacePatch, type SnapshotBudget } from '#engine/index.js';
import type { GitCommand } from './git-command.js';

/** Only preparation writes objects, and only inside the private candidate. Replays and cards check the same blobs read-only. */
export function privateTextMerge(git: GitCommand, budget: SnapshotBudget, prepare: boolean) {
  return async (change: WorkspacePatch['changes'][number], current: string, versions: ReadonlySet<string>) => {
    const refuse = () => new WorkspacePatchError('PATCH_BASE_ADVANCED');
    const oid = (text: string) => gitBlobOid(Buffer.from(text), hashAlgorithmOf(current));
    const raw = (args: string[]) => git.raw(args, budget.deadline);
    const retain = async (text: string) => {
      const id = oid(text);
      if (prepare && await git.run(['hash-object', '-w', '--no-filters', '--stdin'], text, undefined, budget.deadline) !== id) throw refuse();
      return id;
    };
    // Keep signs, order, duplicates, trailing whitespace and Git's missing-final-LF marker. Ignore only headers and hunk coordinates.
    const edits = async (from: string, to: string) => {
      const diff = await raw(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--text', '--unified=0', from, to, '--']);
      const start = diff.indexOf('\n@@ ');
      if (start < 0) throw refuse();
      return diff.slice(start + 1).split('\n').filter(line => !line.startsWith('@@ ')).join('\n');
    };
    try {
      const original = change.before!, accepted = change.after!;
      const read = async (id: string) => {
        budget.size(Number(await raw(['cat-file', '-s', id])));
        const text = await raw(['cat-file', 'blob', id]);
        if (oid(text) !== id) throw refuse(); // Invalid UTF-8 cannot round-trip through the process decoder.
        return patchFile(Buffer.from(text), original.mode);
      };
      for (const id of versions) if (id !== current) await read(id);
      const before = await read(current);
      const base = oid(original.text), other = await retain(accepted.text);
      const result = await raw(['merge-file', '--object-id', '-p', current, base, other]);
      budget.size(Buffer.byteLength(result));
      const after = patchFile(Buffer.from(result), original.mode);
      if (await edits(base, other) !== await edits(current, await retain(result))) throw refuse();
      return { path: change.path, before, after };
    } catch (error) {
      if (error instanceof WorkspacePatchError && error.code === 'PATCH_LIMIT') throw error;
      throw refuse();
    }
  };
}
