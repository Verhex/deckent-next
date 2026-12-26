import { ArtifactError } from '#capabilities/index.js';
import { resolve } from 'node:path';
import { ErrorRegistry, inspectProductDirectory, type ConfigLoadOptions } from '#platform/index.js';
import { attemptIdentitySchema, type AttemptIdentity } from '#domain/index.js';
import { executionTaskHiddenPaths, FileArtifactStore, GitWorkspaceBroker, GitWorkspacePatchSource, gitQueueCandidateSource, openSqliteInventoryReader, resolveGitWorkTarget, selectWorkTarget, validateExecutionSupervisorProfile, recordedTaskSupervisor, taskProfileObservesWorker, gitDockerAttemptCustody } from '#adapters/index.js';
import { verifiedPrincipal, AttemptCustodyReleaseApplication, assertSameWorkSource, DispatchPolicyAuthorization, WorkspacePatchApplication, workTargetAttemptAuthorization, type ScopeAccess } from '#engine/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { openConfiguredLedger, loadConfiguredScopeContext, type FirstUse } from '#composition/core/scoped-request/index.js';
import { runBoundFailure } from '#composition/core/query-errors/index.js';
export async function workspacePatchContext(root: string, input: unknown, options: ConfigLoadOptions, preparing: boolean, access: ScopeAccess, readsTarget = true, firstUse: FirstUse = 'create', binding?: string) {
  const identity = attemptIdentitySchema.parse(input), context = await loadConfiguredScopeContext(root, identity.scopeId, options, access, undefined, undefined, firstUse);
  // A caller's bound context (the person accept of an unconfirmed check): the patch is read only where that context's ledger and authority are.
  if (binding !== undefined && context.runControlBinding() !== binding) throw ErrorRegistry.createError('RUN_CONTROL_BINDING_CHANGED');
  const { config, layout, principal } = context, policy = contextPolicySource({ layout, config }), authorization = workTargetAttemptAuthorization(new DispatchPolicyAuthorization(policy), policy, selectWorkTarget(config.execution)?.id ?? null, readsTarget);
  await authorization.authorizeIdentity('read-output', identity, principal);
  if (preparing) await authorization.authorizeIdentity('recover-output', identity, principal);
  const artifacts = new FileArtifactStore({ root: await inspectProductDirectory(layout, 'artifacts'), maxBytes: config.artifacts.maxBytes });
  // BeUser DR2-05: integration, delivery and adoption act where this Run's work was made; another current work source is WORK_TARGET_CHANGED naming both.
  const sameWorkSource = async (store: { loadRunWorkspaceCustody(scopeId: string, runId: string): Promise<{ readonly source: { readonly sourceFingerprint: string } } | null> }) => {
    const execution = config.execution;
    if (!execution) return;
    const workspaceRoot = await inspectProductDirectory(layout, 'workspaces');
    const recorded = (await store.loadRunWorkspaceCustody(identity.scopeId, identity.runId))?.source.sourceFingerprint;
    const now = (await resolveGitWorkTarget(resolve(root), execution, layout)).git.sourceRoot;
    const fingerprint = (sourceRoot: string) => new GitWorkspaceBroker({ ...execution.git, sourceRoot, workspaceRoot }).captureSourceBase().then(base => base.sourceFingerprint);
    await assertSameWorkSource(recorded, { now, project: resolve(root) }, fingerprint);
  };
  return { ...context, identity, artifacts, authorization, policy, sameWorkSource, verifier: verifiedPrincipal(principal), scopeMode: selectWorkTarget(config.execution)?.scope?.mode ?? 'warn' };
}
/** K09 R8: the one failure mapping of every Run-bound patch, integration, delivery and adoption operation (`input`: its identity or command):
 * a next step that repeats the work first reads the Run's exit evidence (`runBoundFailure`). */
export function runBoundPatchFailure(error: unknown, root: string, input: unknown, options: ConfigLoadOptions) {
  const identity = attemptIdentitySchema.safeParse((input as { readonly identity?: unknown } | null)?.identity ?? input);
  return runBoundFailure(error, identity.success ? identity.data : undefined, scopeId => loadConfiguredScopeContext(root, scopeId, options, 'read'));
}
async function preparePatch(root: string, input: AttemptIdentity, options: ConfigLoadOptions, release: boolean, firstUse: FirstUse) {
  try {
    const c = await workspacePatchContext(root, input, options, true, 'write', true, firstUse), execution = c.config.execution;
    if (!execution) throw ErrorRegistry.createError('EXECUTION_NOT_CONFIGURED');
    const store = await openConfiguredLedger(c, { migration: 'forbid', validate: validateExecutionSupervisorProfile });
    try {
      const git = { ...execution.git, ...(await resolveGitWorkTarget(resolve(root), execution, c.layout)).git, workspaceRoot: await inspectProductDirectory(c.layout, 'workspaces') };
      // C2: the attempt's pinned checkout shaping comes from the Run's frozen task profile, never from a file beside the checkout.
      const limits = { ...c.config.artifacts.patchPreview, maxBytes: c.config.artifacts.maxBytes };
      // A queue verification Attempt was cloned from its ticket's sealed candidate, whole (execution/task.ts); every other Attempt from the work source.
      const ticket = await store.loadTargetQueueVerification(c.identity.scopeId, c.identity.runId);
      const hidden = async (attempt: AttemptIdentity) => { if (ticket) return null; const task = (await store.loadRun(attempt.scopeId, attempt.runId))?.execution.tasks.find(row => row.taskId === attempt.taskId); return task ? executionTaskHiddenPaths(task.profile) : null; };
      const source = new GitWorkspacePatchSource(git, limits, store, hidden, async () => ticket ? gitQueueCandidateSource(ticket, store, c.artifacts, git, limits) : undefined);
      const custody = new AttemptCustodyReleaseApplication({ store, artifacts: c.artifacts, verifier: c.verifier, authorization: c.authorization, owner: c.principal.id, retention: execution.retention, ...gitDockerAttemptCustody(git), supervisor: recordedTaskSupervisor, observed: taskProfileObservesWorker });
      const app = new WorkspacePatchApplication(store, c.artifacts, c.verifier, c.authorization, c.config.artifacts.maxBytes, c.scopeMode, release ? custody : undefined);
      return await app.prepare(c.identity, source, store);
    } finally { store.close(); }
  } catch (error) { throw error instanceof ArtifactError ? ErrorRegistry.createError('PATCH_CORRUPT') : await runBoundPatchFailure(error, root, input, options); }
}
export async function previewConfiguredWorkspacePatch(root: string, input: AttemptIdentity, options: ConfigLoadOptions = {}, binding?: string) {
  try {
    const c = await workspacePatchContext(root, input, options, false, 'read', false, 'create', binding);
    const store = await openSqliteInventoryReader(await c.path(), { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
    // `binding`: the target this patch was read in, which a person's accept of what was shown carries back (owner 266).
    try { return Object.freeze({ ...await new WorkspacePatchApplication(store, c.artifacts, c.verifier, c.authorization, c.config.artifacts.maxBytes, c.scopeMode).preview(c.identity), binding: c.runControlBinding() }); }
    finally { store.close(); }
  } catch (error) { throw error instanceof ArtifactError ? ErrorRegistry.createError('PATCH_CORRUPT') : await runBoundPatchFailure(error, root, input, options); }
}
export const prepareConfiguredWorkspacePatch = (root: string, input: AttemptIdentity, options: ConfigLoadOptions = {}, firstUse: FirstUse = 'create') => preparePatch(root, input, options, true, firstUse);
/** Evaluation prepares the delivery patch without releasing execution custody. */
export const prepareConfiguredEvaluationPatch = (root: string, input: AttemptIdentity, options: ConfigLoadOptions = {}, firstUse: FirstUse = 'create') => preparePatch(root, input, options, false, firstUse);
