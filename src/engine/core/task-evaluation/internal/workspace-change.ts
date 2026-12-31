import { sameAttemptIdentity, TaskEvaluationError, type AttemptIdentity, type WorkInput } from '#domain/index.js';
import type { ArtifactStore } from '#capabilities/index.js';
import type { AttemptStore } from '#engine/core/attempts/index.js';
import type { DispatchRecord, RunBoundDispatchStore } from '#engine/core/dispatch/index.js';
import { readAttemptHandoffEvents } from '#engine/core/handoff-observation/index.js';
import { workspacePatchSchema } from '#engine/core/workspace-patch-contract/index.js';
import { TaskEvidenceError } from './evidence.js';
/** Coding acceptance consumes the same immutable patch used for delivery. Missing/unreadable evidence is never an empty patch. A patch counts from the Run's first
 * base, so an empty one still changed every path its recorded starts had changed: the worker put those back. */
export async function readWorkspaceChange(input: WorkInput | undefined, identity: AttemptIdentity, dispatch: DispatchRecord,
  store: Pick<RunBoundDispatchStore, 'loadBoundDispatch'> & Pick<AttemptStore, 'receipt'>, artifacts: Pick<ArtifactStore, 'read'>, maxBytes: number) {
  if (!input) return undefined;
  const receipt = dispatch.patch;
  if (!receipt) throw new TaskEvaluationError('TASK_EVALUATION_NOT_READY');
  const changesOf = async (owner: AttemptIdentity, kept: DispatchRecord['patch'], digest = kept?.digest) => {
    if (!kept || kept.digest !== digest || kept.scopeId !== owner.scopeId || kept.byteLength > maxBytes) throw new TaskEvidenceError('TASK_EVIDENCE_INVALID');
    try {
      const patch = workspacePatchSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await artifacts.read(owner.scopeId, kept))));
      if (!sameAttemptIdentity(patch.identity, owner)) throw new Error();
      return patch.changes;
    } catch { throw new TaskEvidenceError('TASK_EVIDENCE_INVALID'); }
  };
  let changedFiles = (await changesOf(identity, receipt)).length;
  if (!changedFiles) {
    const putBack = new Set<string>();
    for (const { kind, source, digest } of (await readAttemptHandoffEvents(store, identity))?.events ?? []) if (kind === 'workspace-started-from-patch')
      for (const { path } of await changesOf(source, (await store.loadBoundDispatch(source))?.patch, digest)) putBack.add(path);
    changedFiles = putBack.size;
  }
  return { schemaVersion: 1 as const, patchDigest: receipt.digest, changedFiles };
}
