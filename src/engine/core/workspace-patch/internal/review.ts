import { reviewAllowsDelivery, reviewForAuthor, sameAttemptIdentity, type RunSnapshot } from '#domain/index.js';
import { ErrorRegistry } from '#platform/index.js';
import { WorkspacePatchError, type EffectivePatch, type PatchFile, type WorkspacePatch } from '#engine/core/workspace-patch-contract/index.js';

/** A delivered start can change the preimage. Only the exact reviewed postimages may be published. */
export function assertReviewedPatch(run: RunSnapshot, patch: WorkspacePatch, effective?: EffectivePatch | null) {
  const { identity, changes } = patch;
  if (!reviewAllowsDelivery(run, identity.taskId)) throw ErrorRegistry.createError('AGENT_REVIEW_PENDING');
  if (!reviewForAuthor(run.graph, identity.taskId)) return;
  if (!run.bindings.some(row => sameAttemptIdentity(row.identity, identity))) throw new WorkspacePatchError('PATCH_CONFLICT');
  if (!effective) return;
  const refuse = () => ErrorRegistry.createError('AGENT_REVIEW_REQUIRED');
  if (effective.merged) throw refuse();
  // A start this worker undid is absent from its base-relative patch. Its reviewed result is the original file.
  const expected = new Map(changes.map(({ path, after }) => [path, after] as const));
  for (const [path, original] of effective.reversals ?? []) {
    if (expected.has(path)) throw refuse();
    expected.set(path, original);
  }
  const check = (path: string, actual: PatchFile | null) => {
    const after = expected.get(path);
    if (after === undefined || after?.mode !== actual?.mode || after?.digest !== actual?.digest || after?.text !== actual?.text) throw refuse();
    expected.delete(path);
  };
  for (const [path, file] of effective.alreadyPresent ?? []) check(path, file);
  for (const { path, after } of effective.patch.changes) check(path, after);
  if (expected.size) throw refuse();
}
