import type { ArtifactStore } from '#capabilities/index.js';
import { sameAttemptIdentity } from '#domain/index.js';
import type { RunBoundDispatchStore } from '#engine/core/dispatch/index.js';
import type { RunStore } from '#engine/core/runs/index.js';
import { patchDigest, WorkspacePatchError, workspacePatchSchema, type WorkspacePatch } from '#engine/core/workspace-patch-contract/index.js';
import { patchPredecessors } from './permit.js';

/** The accepted patches a part of a job with a permit was built on, each after the ones it was built on itself. Its own patch counts from the Run's first
 * base and so repeats their changes: on a branch where they already arrived, those exact contents are its start and not somebody else's change. A job
 * without a permit has none, and a part whose patch was not kept allows nothing; one that does not match its receipt is an error. */
export function permitPatchStarts(store: Pick<RunStore, 'loadRun'> & RunBoundDispatchStore, artifacts: ArtifactStore, maxBytes: number) {
  return async (patch: WorkspacePatch): Promise<readonly WorkspacePatch[]> => {
    const { scopeId, runId, taskId } = patch.identity, run = await store.loadRun(scopeId, runId);
    if (!run?.proposal?.permit || !run.bindings.some(row => sameAttemptIdentity(row.identity, patch.identity))) return [];
    const depth = (id: string) => patchPredecessors(run.graph, id).length, found: WorkspacePatch[] = []; let left = maxBytes;
    for (const id of [...patchPredecessors(run.graph, taskId)].sort((a, b) => depth(a) - depth(b))) {
      const identity = run.bindings.filter(row => row.identity.taskId === id && row.observedKind === 'exited').at(-1)?.identity;
      if (!identity || run.progress.find(row => row.taskId === id)?.phase !== 'accepted') continue;
      const receipt = (await store.loadBoundDispatch(identity))?.patch; if (!receipt) continue;
      if (receipt.scopeId !== scopeId || (left -= receipt.byteLength) < 0) throw new WorkspacePatchError(left < 0 ? 'PATCH_LIMIT' : 'PATCH_CORRUPT', left < 0 ? 'bytes' : undefined);
      const bytes = await artifacts.read(scopeId, receipt);
      if (bytes.byteLength !== receipt.byteLength || patchDigest(bytes) !== receipt.digest) throw new WorkspacePatchError('PATCH_CORRUPT');
      const start = workspacePatchSchema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
      if (!start.success || !sameAttemptIdentity(start.data.identity, identity)) throw new WorkspacePatchError('PATCH_CORRUPT');
      found.push(start.data);
    }
    return found;
  };
}

/** What a part itself changes, once every part it was built on is on the branch: a content one of those left as it is now is theirs, delivered under its own answer. */
export function ownPatchChanges(patch: WorkspacePatch, starts: readonly WorkspacePatch[]): Pick<WorkspacePatch, 'changes'> {
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b), left = new Map(starts.flatMap(start => start.changes.map(row => [row.path, row.after] as const)));
  return { changes: patch.changes.flatMap(change => { const before = left.get(change.path); return before === undefined ? [change] : same(before, change.after) ? [] : [{ ...change, before }]; }) };
}
