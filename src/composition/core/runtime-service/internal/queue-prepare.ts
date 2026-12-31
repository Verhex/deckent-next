import { verifiedPrincipal, WorkspacePatchApplication, WorkspaceIntegrationInspection, createWorkspaceQueueEffects, targetQueueKey, type TargetBatch, createWorkspaceQueuePreparation, stepWorkspaceQueueReattempt, stepWorkspaceRunDelivery, workspaceQueueShadow } from '#engine/index.js';
import { GitIntegrationTarget, GitIntegrationDelivery, GitIntegrationAdoption, LocalOsSessionAuthority, type LocalPeerIdentity, GitRunWorkspaceProvider, GitWorkspaceBroker, gitQueueCandidateSource, openSqliteInventoryReader, classifyDockerTaskEffects } from '#adapters/index.js';
import { TargetQueueError, type TargetQueueRecord } from '#domain/index.js';
import { withConfiguredRunAdmission } from '#composition/core/runs/index.js';
import { prepareConfiguredWorkspacePatch } from '#composition/core/workspace-patch/index.js';
import { SystemTrustedClock, getConfigKnownSecrets, type ConfigLoadOptions } from '#platform/index.js';
import { queueCandidateTarget, type QueueContext } from './queue-context.js';
import { activeWorkPermit, permitCoversReattempt, queueWorkPermit } from './queue-permit.js';
import { autonomyShadowWriter } from './autonomy-shadow.js';
async function queueWorkspace(c: QueueContext) {
  const store = await c.openAttempts(), verifier = verifiedPrincipal(c.principal);
  const patches = new WorkspacePatchApplication(store, c.artifacts, verifier, c.authorization, c.config.artifacts.maxBytes, c.scopeMode);
  const context = { ...c, registry: c.config.admission?.registry ?? null, bar: c.config.execution!.adoption.verification, maxBytes: c.config.artifacts.maxBytes };
  return { store, verifier, patches, context };
}
export async function queuePreparation(root: string, c: QueueContext, options: ConfigLoadOptions) {
  const { store, patches, context } = await queueWorkspace(c), advised = queueCandidateTarget({ ...c, readStart: 'service' }, store); // the shadow advises as the service, from its own records
  const preparation = createWorkspaceQueuePreparation(context, store, patches, {
    delivery: new GitIntegrationDelivery(c.git), withAdmission: (verificationFor, work) => withConfiguredRunAdmission(root, c, options, work, undefined, [], verificationFor),
    shadow: workspaceQueueShadow(store, { shadow: autonomyShadowWriter(c.layout), artifacts: c.artifacts, maxBytes: c.config.artifacts.maxBytes, scopeMode: c.scopeMode, effective: advised.effective.bind(advised),
      known: getConfigKnownSecrets(c.config), now: Date.now }),
    async target(previous) {
      const source = previous ? await gitQueueCandidateSource(previous, store, c.artifacts, c.git, c.limits) : undefined;
      return queueCandidateTarget(c, store, source ? { commit: source.baseCommit, repository: source.repositoryRoot } : undefined);
    },
    async provider(record) {
      const source = await gitQueueCandidateSource(record, store, c.artifacts, c.git, c.limits), provider = new GitRunWorkspaceProvider(new GitWorkspaceBroker(c.git, source));
      return { capture: () => provider.captureSource(record.candidate!.candidateVersion) };
    },
  });
  return { ...preparation, async canProbe(record: TargetQueueRecord) {
    const { identity } = record.request, run = await store.loadRun(identity.scopeId, identity.runId);
    if (!run || typeof await queueWorkPermit(root, c, options).covers(run, identity.taskId, c.principal) === 'string') return false;
    const { patch } = await patches.preview(identity, undefined, true);
    return (await queueCandidateTarget(c, store).effective(null, patch))?.startsProven === true;
  } };
}
export async function queueEffects(c: QueueContext, peer: LocalPeerIdentity | undefined, consent: (operation: TargetBatch['operation'], last?: true) => Promise<void>, order?: () => Promise<void>) {
  const { store, patches, verifier, context } = await queueWorkspace(c), clock = new SystemTrustedClock();
  return createWorkspaceQueueEffects({ ...context, allowedTargets: c.config.execution!.adoption.targets }, {
    patches, store, clock, consent, assertAdoptionTarget: c.assertAdoptionTarget, known: getConfigKnownSecrets(c.config), source: new GitRunWorkspaceProvider(new GitWorkspaceBroker(c.git)),
    inspection: new WorkspaceIntegrationInspection(store, c.artifacts, verifier, c.authorization, c.config.artifacts.maxBytes), candidate: queueCandidateTarget(c, store),
    delivery: fence => new GitIntegrationDelivery(c.git, fence), adoption: fence => new GitIntegrationAdoption(c.git, fence),
    fence: async (target, owner, epoch) => JSON.stringify(await c.target.fence(targetQueueKey(target), owner, epoch, peer || order ? 'execute' : 'recover')),
    evidence: async record => (await queuePreparation(c.config.projectRoot, c, { heal: false })).evidence(record),
    async sessions() {
      if (order) {
        await order();
        return LocalOsSessionAuthority.create(c.principal.scopeIds, c.config.approvals.sessionTtlMs, clock);
      }
      if (!peer) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
      const authority = await LocalOsSessionAuthority.create(c.principal.scopeIds, c.config.approvals.sessionTtlMs, clock, peer); authority.requireInteractiveTerminal(); return authority; },
  });
}
/** D1a/D2b: one re-attempt step as the delegating human. Only the installed Docker profile (`--network none`) is workspace-only; others never re-run. */
export async function queueReattempt(root: string, c: QueueContext, options: ConfigLoadOptions, record: TargetQueueRecord, act: boolean) {
  const reader = await openSqliteInventoryReader(await c.path(), { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
  try { return await stepWorkspaceQueueReattempt(c, reader, { target: new GitIntegrationTarget(c.git, c.limits), async admit(command) { await withConfiguredRunAdmission(root, c, options, app => app.create(command)); },
    effects: classifyDockerTaskEffects, permitted: value => permitCoversReattempt(root, c, options, value),
    async preparePatch(identity) { await prepareConfiguredWorkspacePatch(root, identity, options, c.firstUse); } }, record, act); } finally { reader.close(); }
}
/** D2b: one pass over a Run under delivery intent as its granting human; the accepted output is retained first, like the re-attempt. */
export async function queueRunDelivery(root: string, c: QueueContext, options: ConfigLoadOptions, ref: Readonly<{ scopeId: string; runId: string }>) {
  const reader = await openSqliteInventoryReader(await c.path(), { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
  try { return await stepWorkspaceRunDelivery(c, reader, identity => prepareConfiguredWorkspacePatch(root, identity, options, c.firstUse).then(() => undefined), ref,
    async run => run.proposal?.permit ? activeWorkPermit(queueWorkPermit(root, c, options), run, c.principal) : null); } finally { reader.close(); }
}
