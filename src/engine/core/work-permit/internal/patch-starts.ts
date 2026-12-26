import type { ArtifactStore } from '#capabilities/index.js';
import { sameAttemptIdentity } from '#domain/index.js';
import type { AttemptIdentity, TaskGraph } from '#domain/index.js';
import type { RunBoundDispatchStore } from '#engine/core/dispatch/index.js';
import type { RunStore } from '#engine/core/runs/index.js';
import { patchDigest, WorkspacePatchError, workspacePatchSchema, type PatchFile, type PatchStarts, type WorkspacePatch } from '#engine/core/workspace-patch-contract/index.js';
import { directPatchPredecessors, patchPredecessors } from './permit.js';

/** What the accepted patches a part was built on leave on a branch, from their own patches (each counts from the Run's first base, so it repeats the ones
 * before it). A part's worker starts from the patches of the parts named directly above it, and those never share a path. */
export function patchStartsOf(graph: Pick<TaskGraph, 'tasks'>, taskId: string, patches: ReadonlyMap<string, Pick<WorkspacePatch, 'changes'>>): PatchStarts | null {
  const depth = (id: string) => patchPredecessors(graph, id).length, above = [...patchPredecessors(graph, taskId)].sort((a, b) => depth(a) - depth(b));
  if (!above.length) return null;
  const startOf = (id: string) => new Map(directPatchPredecessors(graph, id).flatMap(start => (patches.get(start)?.changes ?? []).map(row => [row.path, row.after] as const)));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b), written = new Map<string, (PatchFile | null)[]>(), left = startOf(taskId);
  for (const id of above) {
    const start = startOf(id);
    for (const { path, before, after } of patches.get(id)?.changes ?? []) {
      if (!start.has(path) || !same(start.get(path), after)) written.set(path, [...written.get(path) ?? [], after]);
      if (!left.has(path)) left.set(path, before); // a part in between put it back as it was at the Run's first base
    }
  }
  return { written, left: above.every(id => patches.has(id)) ? left : null };
}

/** Who reads the starts: a person's operation, or the service's own check of a sealed candidate (nothing is shown or decided from it). A person needs the right to read
 * the part itself and every part it was built on, the same as when its worker got them, and to use the target the read then observes. */
export type PatchStartAccess = 'service' | ((identity: AttemptIdentity) => Promise<void>);
/** The starts of a part of a job with a permit; null = none (also every job without a permit). A start whose patch was not kept proves nothing; one that does not match its receipt is an error. */
export function permitPatchStarts(store: Pick<RunStore, 'loadRun'> & RunBoundDispatchStore, artifacts: ArtifactStore, maxBytes: number, access: PatchStartAccess) {
  return async (patch: WorkspacePatch): Promise<PatchStarts | null> => {
    const { scopeId, runId, taskId } = patch.identity, run = await store.loadRun(scopeId, runId);
    if (!run?.proposal?.permit || !run.bindings.some(row => sameAttemptIdentity(row.identity, patch.identity))) return null;
    const above = patchPredecessors(run.graph, taskId); if (!above.length) return null;
    const allowed = async (identity: AttemptIdentity) => { if (access !== 'service') await access(identity); }; await allowed(patch.identity);
    const found = new Map<string, WorkspacePatch>(); let left = maxBytes;
    for (const id of above) {
      const identity = run.bindings.filter(row => row.identity.taskId === id && row.observedKind === 'exited').at(-1)?.identity;
      if (!identity || run.progress.find(row => row.taskId === id)?.phase !== 'accepted') continue;
      await allowed(identity);
      const receipt = (await store.loadBoundDispatch(identity))?.patch; if (!receipt) continue;
      if ((left -= receipt.byteLength) < 0) throw new WorkspacePatchError('PATCH_LIMIT', 'bytes');
      const bytes = await artifacts.read(scopeId, receipt);
      if (receipt.scopeId !== scopeId || bytes.byteLength !== receipt.byteLength || patchDigest(bytes) !== receipt.digest) throw new WorkspacePatchError('PATCH_CORRUPT');
      const start = workspacePatchSchema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
      if (!start.success || !sameAttemptIdentity(start.data.identity, identity) || start.data.baseCommit !== patch.baseCommit) throw new WorkspacePatchError('PATCH_CORRUPT');
      found.set(id, start.data);
    }
    return patchStartsOf(run.graph, taskId, found);
  };
}
