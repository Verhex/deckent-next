import { resolve } from 'node:path';
import { ErrorRegistry, prepareProductDirectory, inspectProductDirectory, type ConfigLoadOptions } from '#platform/index.js';
import { TargetQueueError } from '#domain/index.js';
import { AuditApplication, type PatchStartAccess, permitPatchStarts, createWorkspaceQueueAdmission, loadStartPermit, verifyWorkPermitGrant, describeWorkspaceQueueCandidate, DispatchPolicyAuthorization, workTargetAttemptAuthorization } from '#engine/index.js';
import { GitIntegrationTarget, SqliteApprovalStore, SqliteAuditStore, FileArtifactStore, GitQueueTarget, openLocalIntegrityAuthority, resolveGitWorkTarget, selectWorkTarget, SqliteTargetQueue, openSqliteLedger, openSqliteLedgerReadOnly, type LocalPeerIdentity, type WorkTargetDeclaration, type ResolvedGitWorkTarget } from '#adapters/index.js';
import { openConfiguredLedger, loadConfiguredScopeContext, loadConfiguredPeerScopeContext, type FirstUse } from '#composition/core/scoped-request/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { assertConfiguredAdoptionTarget } from '#composition/core/workspace-patch/index.js';
import { inspectExitReconciliation } from '#composition/core/query-errors/index.js';
/** Pure prerequisite shared with decisions that must precede a card and cannot open the queue. */
export function assertQueueWorkTarget(selected: WorkTargetDeclaration | null, resolved: Pick<ResolvedGitWorkTarget, 'id'>): asserts selected is WorkTargetDeclaration {
  if (!selected || resolved.id !== selected.id) throw selected ? new TargetQueueError('QUEUE_AUTHORITY_REQUIRED') : ErrorRegistry.createError('QUEUE_WORK_TARGET_REQUIRED');
}
/** The one Git target of a queue's candidates: the same accepted starts for their preparation, their cards, the permit and the delivery. */
export function queueCandidateTarget(c: Readonly<{ git: ConstructorParameters<typeof GitIntegrationTarget>[0]; limits: ConstructorParameters<typeof GitIntegrationTarget>[1]; artifacts: FileArtifactStore; readStart: PatchStartAccess }>, store: Parameters<typeof permitPatchStarts>[0],
  prospective?: ConstructorParameters<typeof GitIntegrationTarget>[2]) {
  return new GitIntegrationTarget(c.git, c.limits, prospective, permitPatchStarts(store, c.artifacts, c.limits.maxBytes, c.readStart), 'queue');
}
async function openQueueContext(root: string, scopeId: string, options: ConfigLoadOptions, peer: LocalPeerIdentity | undefined, readOnly: boolean | 'inspect', firstUse: FirstUse) {
  const context = await (peer ? loadConfiguredPeerScopeContext(root, scopeId, { ...options, force: true }, peer, readOnly ? 'read' : 'write')
    : loadConfiguredScopeContext(root, scopeId, { ...options, force: true }, readOnly ? 'read' : 'write', undefined, undefined, firstUse));
  const { config, layout, principal, document, installationId } = context;
  if (!config.execution || !installationId) throw ErrorRegistry.createError('EXECUTION_NOT_CONFIGURED');
  const selected = selectWorkTarget(config.execution);
  const resolved = await resolveGitWorkTarget(resolve(root), config.execution, layout);
  assertQueueWorkTarget(selected, resolved);
  // The service owns the execution plane's private directories (as run create and task execution do): a fresh installation that has not run a task yet still lists its queue and runs the intent pass. F6: `inspect` (a decision before a card) creates nothing.
  const directory = readOnly === 'inspect' ? inspectProductDirectory : prepareProductDirectory, git = { ...config.execution.git, ...resolved.git, workspaceRoot: await directory(layout, 'workspaces') };
  const limits = { ...config.artifacts.patchPreview, maxBytes: config.artifacts.maxBytes };
  const target = new GitQueueTarget(git, installationId, selected.id, config.execution.adoption.targets, config.execution.adoption.protectedTargets);
  const artifacts = new FileArtifactStore({ root: await directory(layout, 'artifacts'), maxBytes: config.artifacts.maxBytes });
  const policy = contextPolicySource({ layout, config });
  const authorization = workTargetAttemptAuthorization(new DispatchPolicyAuthorization(policy), policy, selected.id);
  const starts = workTargetAttemptAuthorization(new DispatchPolicyAuthorization(policy), policy, selected.id, true), readStart: PatchStartAccess = identity => starts.authorizeIdentity('read-output', identity, principal);
  // F6: SQLite readOnly may create/write WAL sidecars. No write-free live snapshot port exists here: refuse before opening it.
  if (readOnly === 'inspect') throw ErrorRegistry.createError('UNINSTALL_UNSUPPORTED');
  const path = await context.path(), db = readOnly ? openSqliteLedgerReadOnly(path, config.storage.sqlite) : openSqliteLedger(path, config.storage.sqlite, 'forbid');
  const queue = new SqliteTargetQueue(db), bounds = { ...config.targetQueue, batchSize: Math.min(config.targetQueue.batchSize, config.targetQueue.chainSize) };
  try {
  const integrity = readOnly ? null : await openLocalIntegrityAuthority(layout, config.approvals.keyFile, true);
  const writers: Awaited<ReturnType<typeof openConfiguredLedger>>[] = [];
  const openAttempts = async () => {
    if (readOnly) throw new TargetQueueError('QUEUE_AUTHORITY_REQUIRED');
    const store = await openConfiguredLedger({ config, path: async () => path }, { migration: 'forbid' });
    writers.push(store); return store;
  };
  const { app, validate, accepted } = createWorkspaceQueueAdmission(queue, authorization, principal, document.revision, bounds, integrity, { binding: ref => target.binding(ref), now: Date.now,
    permit: run => { const reference = run.authority?.approval, grant = integrity && reference && verifyWorkPermitGrant(run, new SqliteApprovalStore(db).load(run.identity.scopeId, reference.approvalId), integrity, (scopeId, permitId) => loadStartPermit(new AuditApplication(new SqliteAuditStore(db), integrity), scopeId, permitId));
      return grant ? { target: grant.permit.target, grantedBy: grant.grantedBy } : null; },
    async read(identity) {
      const store = await openAttempts(), run = await store.loadRun(identity.scopeId, identity.runId);
      return { run, verification: !!(run?.execution.verificationFor || queue.verificationFor(identity.scopeId, identity.runId)),
        outputDigest: (await store.loadBoundDispatch(identity))?.patch?.digest ?? null };
    } });
  return { ...context, firstUse, scopeMode: selected.scope?.mode ?? 'warn', git, limits, readStart, target: { binding: target.resolveTarget.bind(target), describe: target.describe.bind(target), current: () => target.resolveTarget({ kind: 'git-ref', id: selected.baseRef }), fence: target.fence.bind(target),
    /** The branch tip `resolveGitWorkTarget` read for this context; another branch was not read. */ version: (ref: { readonly kind: string; readonly id: string }) => ref.kind === 'git-ref' && ref.id === selected.baseRef ? resolved.baseCommit : null,
    moved: async () => (await resolveGitWorkTarget(resolve(root), config.execution, layout)).baseCommit !== resolved.baseCommit }, artifacts, authorization, queue, bounds, app, validate, accepted, openAttempts, db, integrity, describeCandidate: async (record: Parameters<typeof describeWorkspaceQueueCandidate>[0]) => { const store = await openAttempts(), candidates = queueCandidateTarget({ git, limits, artifacts, readStart }, store); return describeWorkspaceQueueCandidate(record, queue, store, artifacts, config.artifacts.maxBytes, (manifest, patch) => candidates.effective(manifest, patch, Date.now())); },
    assertAdoptionTarget: (ref: string) => assertConfiguredAdoptionTarget(root, options, ref),
    /** K09 R9: a ticket's Run exit-evidence state under this caller's Run inspect authority (a refused read is 'unknown'). */
    async exitReconciliation(identity: { readonly scopeId: string; readonly runId: string }) {
      const pending = await inspectExitReconciliation({ schemaVersion: 1, scopeId: identity.scopeId, runId: identity.runId }, context).catch(() => undefined);
      return pending === false ? undefined : pending ? 'pending' as const : 'unknown' as const;
    },
    close() { for (const writer of writers) writer.close(); db.close(); } };
  } catch (error) { db.close(); throw error; }
}
export type QueueContext = Awaited<ReturnType<typeof openQueueContext>>;
export async function withQueueContext<T>(root: string, scopeId: string, options: ConfigLoadOptions, peer: LocalPeerIdentity | undefined,
  readOnly: boolean | 'inspect', work: (context: QueueContext) => Promise<T>, firstUse: FirstUse = 'create'): Promise<T> {
  const context = await openQueueContext(root, scopeId, options, peer, readOnly, firstUse);
  try { return await work(context); } finally { context.close(); }
}
