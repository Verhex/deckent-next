import type { ArtifactStore } from '#capabilities/index.js';
import { instructionSurfacePaths, type AttemptIdentity, type RunSnapshot, type TargetQueueRecord } from '#domain/index.js';
import type { KnownSecretSnapshot } from '#platform/index.js';
import { autonomyShadowRecord, readSystemDeliverySummary, type AutonomyShadowStore, type DeliverySummaryPorts } from '#engine/core/delivery-summary/index.js';
import type { IntegrationReader } from './inspection.js';
import { readQueueCandidateEffect, type QueueCandidateEffect } from './queue-custody.js';
import { queueCommandIds } from './queue-git.js';
import { classifyPatchScope, type PatchScopeMode, type WorkspacePatch, workspacePatchChangeFacts, patchChangedBytes } from '#engine/core/workspace-patch-contract/index.js';

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface WorkspaceQueueShadowPorts {
  readonly shadow: AutonomyShadowStore; readonly artifacts: ArtifactStore; readonly maxBytes: number; readonly scopeMode: PatchScopeMode; readonly effective: QueueCandidateEffect;
  readonly known?: KnownSecretSnapshot; now(): number;
}
/** What a patch, as it applies on its branch, changes against its Run's declared scope: the one reading for the permit, the shadow and an order. */
export function runPatchChange(run: RunSnapshot | null, identity: AttemptIdentity, patch: Pick<WorkspacePatch, 'changes'>, scopeMode: PatchScopeMode, merged?: true) {
  const declared = run?.graph.tasks.find(task => task.id === identity.taskId)?.workInput?.scope.paths ?? null;
  const surface = instructionSurfacePaths(run?.execution.tasks.find(task => task.taskId === identity.taskId)?.profile.parameters);
  return workspacePatchChangeFacts(patch, classifyPatchScope(patch, declared, scopeMode, surface), 'forward', merged);
}
/** What one ticket would deliver, for its summary: the candidate's change on its own base against the Run's declared scope. One definition for the shadow's advice
 * and the job permit's decision; each reads the rest of the summary under its own authority. */
export async function workspaceQueueChange(record: TargetQueueRecord, store: IntegrationReader & DeliverySummaryPorts['store'], ports: Pick<WorkspaceQueueShadowPorts, 'artifacts' | 'maxBytes' | 'scopeMode' | 'effective'>) {
  const identity = record.request.identity, run = await store.loadRun(identity.scopeId, identity.runId);
  const { patch, startsProven, merged } = await readQueueCandidateEffect(record, store, ports.artifacts, ports.maxBytes, ports.effective);
  return { startsProven, merged, changedBytes: patchChangedBytes(patch), verificationRunId: queueCommandIds(record).verificationRun, change: runPatchChange(run, identity, patch, ports.scopeMode, merged) };
}
/**
 * The workspace target's fill of the OTONOM-TESLIM shadow (alpha.53 B1): actor `system`, reads only the service's own stores (the ticket's
 * retained candidate patch, its Run, verification Run, worker report and model evidence), never a principal grant, then records the
 * `autonomy@1` advice once per ticket revision. The driver calls it right after `evidence()` re-validated the ticket's target binding, which
 * refuses every protected target (QUEUE_AUTHORITY_REQUIRED); the target is therefore recorded as not protected. Rollbacks are never evaluated.
 */
export function workspaceQueueShadow(store: IntegrationReader & DeliverySummaryPorts['store'], ports: WorkspaceQueueShadowPorts) {
  return async (record: TargetQueueRecord): Promise<void> => {
    if (record.request.operation === 'rollback' || record.state !== 'awaiting-confirmation') return;
    const identity = record.request.identity, { verificationRunId, change } = await workspaceQueueChange(record, store, ports);
    const summary = await readSystemDeliverySummary({ identity, operation: 'deliver', target: { id: record.request.target.target.id, protected: false },
      verificationRunId, change },
    { store, artifacts: ports.artifacts, ...(ports.known ? { known: ports.known } : {}) });
    if (!summary) throw new Error('AUTONOMY_SHADOW_RUN_MISSING'); // re-validated in this turn; a vanished Run is diagnosed, never a silent gap
    await ports.shadow.append(autonomyShadowRecord({ scopeId: identity.scopeId, commandId: record.request.commandId, revision: record.revision }, summary, ports.now()));
  };
}
