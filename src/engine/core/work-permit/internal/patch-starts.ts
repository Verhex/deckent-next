import type { ArtifactStore } from '#capabilities/index.js';
import { sameAttemptIdentity } from '#domain/index.js';
import type { AttemptIdentity, TaskGraph } from '#domain/index.js';
import type { RunBoundDispatchStore } from '#engine/core/dispatch/index.js';
import { readAttemptHandoffEvents } from '#engine/core/handoff-observation/index.js';
import type { RunStore } from '#engine/core/runs/index.js';
import { classifyPatchScope, patchDigest, WorkspacePatchError, workspacePatchSchema, type PatchFile, type PatchStarts, type WorkspacePatch } from '#engine/core/workspace-patch-contract/index.js';
import { directPatchPredecessors, patchPredecessors } from './permit.js';

/** What the accepted patches a part was built on leave on a branch, from their own patches (each counts from the Run's first base, so it repeats the ones
 * before it). A part's worker starts from the patches of the parts named directly above it, and those never share a path. */
export function patchStartsOf(graph: Pick<TaskGraph, 'tasks'>, taskId: string, patches: ReadonlyMap<string, Pick<WorkspacePatch, 'changes'>>): PatchStarts | null {
  const depth = (id: string) => patchPredecessors(graph, id).length, above = [...patchPredecessors(graph, taskId)].sort((a, b) => depth(a) - depth(b));
  if (!above.length) return null;
  const startOf = (id: string) => new Map(directPatchPredecessors(graph, id).flatMap(start => (patches.get(start)?.changes ?? []).map(row => [row.path, row.after] as const)));
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b), written = new Map<string, (PatchFile | null)[]>(), left = startOf(taskId), first = new Map<string, PatchFile | null>();
  for (const id of above) {
    const start = startOf(id);
    // A path this part put back to the Run's first content: its delivery writes that content too.
    if (patches.has(id)) for (const path of start.keys()) if (!patches.get(id)!.changes.some(row => row.path === path)) written.set(path, [...written.get(path) ?? [], first.get(path) ?? null]);
    for (const { path, before, after } of patches.get(id)?.changes ?? []) {
      if (!first.has(path)) first.set(path, before);
      if (!start.has(path) || !same(start.get(path), after)) written.set(path, [...written.get(path) ?? [], after]);
      if (!left.has(path)) left.set(path, before); // a part in between put it back as it was at the Run's first base
    }
  }
  return { written, left: above.every(id => patches.has(id)) ? left : null };
}

async function readPatch(artifacts: ArtifactStore, identity: AttemptIdentity, receipt: Parameters<ArtifactStore['read']>[1]): Promise<WorkspacePatch> {
  const bytes = await artifacts.read(identity.scopeId, receipt);
  if (receipt.scopeId !== identity.scopeId || bytes.byteLength !== receipt.byteLength || patchDigest(bytes) !== receipt.digest) throw new WorkspacePatchError('PATCH_CORRUPT');
  const patch = workspacePatchSchema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  if (!patch.success || !sameAttemptIdentity(patch.data.identity, identity)) throw new WorkspacePatchError('PATCH_CORRUPT');
  return patch.data;
}

/** Who reads the starts: a person's operation, or the service's own check of a sealed candidate (nothing is shown or decided from it). A person needs the right to read
 * the part itself and every part it was built on, the same as when its worker got them, and to use the target the read then observes. */
export type PatchStartAccess = 'service' | ((identity: AttemptIdentity) => Promise<void>);
/** Personal delivery uses only starts proven by the handoff. The permit also accounts for every required predecessor. */
export function permitPatchStarts(store: Pick<RunStore, 'loadRun'> & Parameters<typeof readAttemptHandoffEvents>[0] & RunBoundDispatchStore, artifacts: ArtifactStore, maxBytes: number, access: PatchStartAccess) {
  return async (patch: WorkspacePatch): Promise<PatchStarts | null> => {
    const { scopeId, runId, taskId } = patch.identity, run = await store.loadRun(scopeId, runId);
    if (!run?.bindings.some(row => sameAttemptIdentity(row.identity, patch.identity))) return null;
    const above = patchPredecessors(run.graph, taskId); if (!above.length) return null;
    const allowed = async (identity: AttemptIdentity) => { if (access !== 'service') await access(identity); }; await allowed(patch.identity);
    // The recorded starts, not the graph, say which patches this worker's copy held: a part accepted only later was never in it.
    const started = new Map<string, { source: AttemptIdentity; digest: string }>(), permit = !!run.proposal?.permit;
    const visit = async (identity: AttemptIdentity) => { for (const { kind, source, digest } of (await readAttemptHandoffEvents(store, identity))?.events ?? [])
      if (kind === 'workspace-started-from-patch' && !started.has(source.attemptId)) { started.set(source.attemptId, { source, digest }); await allowed(source); await visit(source); } };
    await visit(patch.identity);
    const found = new Map<string, WorkspacePatch>(), held = new Map<string, WorkspacePatch>(); let left = maxBytes;
    for (const id of above) {
      const identity = run.bindings.filter(row => row.identity.taskId === id && row.observedKind === 'exited').at(-1)?.identity;
      if (!identity || run.progress.find(row => row.taskId === id)?.phase !== 'accepted' || !permit && !started.has(identity.attemptId)) continue;
      await allowed(identity);
      const receipt = (await store.loadBoundDispatch(identity))?.patch; if (!receipt) continue;
      if ((left -= receipt.byteLength) < 0) throw new WorkspacePatchError('PATCH_LIMIT', 'bytes');
      const start = await readPatch(artifacts, identity, receipt);
      if (start.baseCommit !== patch.baseCommit) throw new WorkspacePatchError('PATCH_CORRUPT');
      found.set(id, start);
      const event = started.get(identity.attemptId);
      if (event) {
        if (!sameAttemptIdentity(event.source, identity) || event.digest !== receipt.digest || patch.source.sourceFingerprint !== start.source.sourceFingerprint)
          throw new WorkspacePatchError('PATCH_CORRUPT');
        held.set(id, start);
      }
    }
    const own = new Map(patch.changes.map(row => [row.path, row.after])), written = patchStartsOf(run.graph, taskId, held)!.written;
    const undone = new Map([...held.values()].flatMap(start => start.changes.filter(({ path }) => !own.has(path)).map(({ path, before }) => [path, { first: before, written: written.get(path)! }] as const)));
    if (!permit && !held.size) return null;
    const inherited = access === 'service' ? [] : directPatchPredecessors(run.graph, taskId).flatMap(task => {
      const start = held.get(task), declared = run.graph.tasks.find(row => row.id === task)?.workInput?.scope.paths;
      if (!start || !declared) return [];
      const scope = classifyPatchScope(start, declared, 'warn', []);
      if (scope.status === 'unscoped') return [];
      const outside = new Set(scope.outOfScope);
      return start.changes.flatMap(({ path, after }) => !outside.has(path) && JSON.stringify(own.get(path)) === JSON.stringify(after) ? [{ task, path }] : []);
    });
    return { ...patchStartsOf(run.graph, taskId, found)!, held: [...held.values()], undone, ...(inherited.length && { inherited }) };
  };
}

/** The patch as it applies once every start of it is delivered, which an order and a permit both wait for: what `assertIntegrationBase` then finds on the branch, told before. */
export function patchAfterStarts(patch: WorkspacePatch, starts: PatchStarts | null): WorkspacePatch {
  if (!starts) return patch;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const changes = patch.changes.map(change => { const written = starts.written.get(change.path); return written?.length ? { ...change, before: written.at(-1)! } : change; });
  for (const [path, { first, written }] of starts.undone ?? []) changes.push({ path, before: written.at(-1)!, after: first });
  return { ...patch, changes: changes.filter(change => !same(change.before, change.after)).sort((a, b) => a.path < b.path ? -1 : 1) };
}

type StartStore = Parameters<typeof permitPatchStarts>[0];
/** Owner 387: the parts built on this one that put a change of it back and were delivered before it: delivering it now brings that change back. Only their names leave here,
 * and only to who may read those parts (`access`): a refused read throws, and the card then says that it is not known. */
export async function undoneByDelivered(store: StartStore & { deliveredAttempts(scopeId: string, runId: string): readonly AttemptIdentity[] }, artifacts: ArtifactStore, maxBytes: number,
  { scopeId, runId, taskId }: Pick<AttemptIdentity, 'scopeId' | 'runId' | 'taskId'>, access: PatchStartAccess): Promise<readonly Readonly<{ taskId: string; how: 'undone' }>[]> {
  const run = await store.loadRun(scopeId, runId), delivered = run ? store.deliveredAttempts(scopeId, runId) : [], own = delivered.findIndex(row => row.taskId === taskId);
  const later = delivered.slice(0, own < 0 ? undefined : own).filter(row => patchPredecessors(run!.graph, row.taskId).includes(taskId));
  if (!later.length) return [];
  const read = async (identity: AttemptIdentity | undefined) => { const receipt = identity && (await store.loadBoundDispatch(identity))?.patch; if (!receipt) throw new WorkspacePatchError('PATCH_CORRUPT'); if (access !== 'service') await access(identity); return readPatch(artifacts, identity, receipt); };
  const patch = await read(run!.bindings.filter(row => row.identity.taskId === taskId && row.observedKind === 'exited').at(-1)?.identity), found = new Set<string>();
  for (const identity of later) {
    const undone = (await permitPatchStarts(store, artifacts, maxBytes, access)(await read(identity)))?.undone;
    if (patch.changes.some(({ path, after }) => undone?.get(path)?.written.some(file => JSON.stringify(file) === JSON.stringify(after)))) found.add(identity.taskId);
  }
  return [...found].map(id => ({ taskId: id, how: 'undone' }));
}
