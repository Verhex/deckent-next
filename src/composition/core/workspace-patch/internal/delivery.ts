import { resolve } from 'node:path';
import { SystemTrustedClock, ErrorRegistry, getConfigKnownSecrets, inspectProductDirectory, loadConfig, isCodedError, type ConfigLoadOptions } from '#platform/index.js';
import { reversedDeliveries, FileArtifactStore, GitIntegrationTarget, GitIntegrationDelivery, GitWorkingTreeDelivery, removeRunBase, GitQueueTarget, GitWorkspaceBroker, LocalOsSessionAuthority, openSqliteInventoryReader, resolveGitWorkTarget, validateExecutionSupervisorProfile, attestLocalInteractiveTerminal, localPrincipalChannel } from '#adapters/index.js';
import { assertAuthorityWitness, permitPatchStarts, workingTreeDeliveryAuthorization, workingTreeSource, deliveryDismissalEvent, refuseWorkPermitPart, declineWorkPermitPart, carriedParts, undoneByDelivered, type CarriedRefusals, workingTreeRollbackCommandSchema, WorkingTreeRollbackApplication, WorkspacePatchError, type WorkingTreeRollbackCommand, dismissedDeliveries, WorkspacePatchApplication, WorkspaceIntegrationInspection, WorkspaceDeliveryApplication, integrationDeliveryCommandSchema, type IntegrationDeliveryCommand, type EffectConfirmation } from '#engine/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { openConfiguredLedger, loadConfiguredScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';
import type { AttemptIdentity } from '#domain/index.js';
import { contextDispatchAuthorization } from '#composition/core/policy/index.js';
import { runBoundPatchFailure, workspacePatchContext } from './configured.js';
/**
 * BeUser D-03: a candidate `execution.workTargets` gets the work path's own typed refusal before `/config` writes it.
 * BeUser DR2-05/06 (warnings, never blocks): a move of the work source counts the `open` results (newest, owing delivery or adoption) made
 * from the current source (their custody), and the chosen branch is judged by the delivery queue's own branch rules.
 */
export async function checkConfiguredWorkTarget(root: string, workTargets: unknown, options: ConfigLoadOptions, open: readonly Readonly<{ scopeId: string; runId: string }>[] = []) {
  const config = await loadConfig(root, { ...options, heal: false }), execution = config.execution;
  if (!execution) throw ErrorRegistry.createError('WORK_TARGET_EXECUTION_MISSING');
  const next = await resolveGitWorkTarget(resolve(root), { ...execution, workTargets } as never, config.productLayout).catch(error => { throw queryFailure(error); });
  const workspaceRoot = await inspectProductDirectory(config.productLayout, 'workspaces').catch(() => null); // none yet: no warnings
  const queueRefusal = (error: { code?: unknown; params?: Readonly<Record<string, string>> } | null) => error?.code === 'QUEUE_AUTHORITY_REQUIRED' ? error.params : undefined;
  const branch = workspaceRoot && next.id && next.git.baseRef
    ? await new GitQueueTarget({ ...execution.git, ...next.git, workspaceRoot }, next.id, next.id, [next.git.baseRef], execution.adoption.protectedTargets)
      .binding(next.git.baseRef).then(() => undefined, queueRefusal)
    : undefined;
  const now = await resolveGitWorkTarget(resolve(root), execution, config.productLayout).then(value => value.git.sourceRoot, () => null);
  let count = 0;
  if (workspaceRoot && now && next.git.sourceRoot !== now && open.length) {
    const source = (await new GitWorkspaceBroker({ ...execution.git, sourceRoot: now, workspaceRoot }).captureSourceBase()).sourceFingerprint;
    for (const scopeId of new Set(open.map(run => run.scopeId))) {
      const c = await loadConfiguredScopeContext(root, scopeId, options, 'read');
      const store = await openSqliteInventoryReader(await c.path(), { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
      try {
        for (const run of open) if (run.scopeId === scopeId && (await store.loadRunWorkspaceCustody(scopeId, run.runId))?.source.sourceFingerprint === source) count++;
      } finally { store.close(); }
    }
  }
  return count || branch ? Object.freeze({ ...(count && now ? { open: count, now } : {}), ...(branch ? { branch } : {}) }) : null;
}
async function carriesWorkPermit(c: Awaited<ReturnType<typeof loadConfiguredScopeContext>>, run: Readonly<{ scopeId: string; runId: string }>): Promise<boolean> {
  const store = await openSqliteInventoryReader(await c.path(), { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
  try { return !!(await store.loadRun(run.scopeId, run.runId))?.proposal?.permit; } finally { store.close(); }
}
type AskedPart = Readonly<{ scopeId: string; runId: string; taskId: string }>;
/** Owner 373: whether a delivery card of this part needs the service's record first (`deliveryAskClient`); read from the sealed Run, nothing is written. */
export async function configuredRunCarriesPermit(root: string, run: AskedPart, options: ConfigLoadOptions): Promise<boolean> {
  try { return await carriesWorkPermit(await loadConfiguredScopeContext(root, run.scopeId, options, 'read'), run); } catch (error) { throw queryFailure(error); }
}
type Undone = Awaited<ReturnType<typeof undoneByDelivered>>;
async function undoneParts(c: Awaited<ReturnType<typeof loadConfiguredScopeContext>>, store: Parameters<typeof undoneByDelivered>[0], part: AskedPart): Promise<Undone> {
  const { maxBytes } = c.config.artifacts; return undoneByDelivered(store, new FileArtifactStore({ root: await inspectProductDirectory(c.layout, 'artifacts'), maxBytes }), maxBytes, part,
    identity => contextDispatchAuthorization(c).authorizeIdentity('read-output', identity, c.principal));
}
/** Owner 387: what the card of a part of a job without a permit says; read-only, with no record. */
export async function configuredDeliveryCarries(root: string, part: AskedPart, options: ConfigLoadOptions): Promise<CarriedRefusals | null> {
  const c = await loadConfiguredScopeContext(root, part.scopeId, options, 'read'), store = await openSqliteInventoryReader(await c.path(), { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
  try { const found = await undoneParts(c, store, part); return found.length ? found : null; } finally { store.close(); }
}
/** The same record where no queue exists (an installation without a work target): no permit can deliver there, so nothing races it. Returns what the part's card must say it carries. */
export async function recordDirectDeliveryAsked(root: string, part: AskedPart, options: ConfigLoadOptions, ask: 'person' | 'no' = 'person'): Promise<CarriedRefusals | null> {
  try {
    const c = await loadConfiguredScopeContext(root, part.scopeId, options, 'write');
    const store = await openSqliteInventoryReader(await c.path(), { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
    const read = async () => ({ run: await store.loadRun(part.scopeId, part.runId), undone: ask === 'no' ? [] : await undoneParts(c, store, part).catch(() => null) });
    const { run, undone } = await read().finally(() => store.close());
    return await withScopeAudit(c, async audit => {
      const by = { ...part, principal: c.principal, policyRevision: c.document.revision, atMs: Date.now() };
      if (ask === 'no') { declineWorkPermitPart(audit, by); return null; }
      refuseWorkPermitPart(audit, { ...by, cause: 'asked' }); return run ? await carriedParts(() => audit, run, part.taskId, () => [], async () => { if (!undone) throw new WorkspacePatchError('PATCH_CORRUPT'); return undone; }) : 'unknown';
    });
  } catch (cause) { throw ErrorRegistry.createError('QUEUE_ASK_NOT_RECORDED', { cause }); }
}
/** BeUser M-33 (owner 2026-10-28): a person sets a task's undelivered result aside or brings it back (terminal witness, sealed audit; patch and custody untouched). */
export async function changeConfiguredDeliveryDismissal(root: string, input: { readonly scopeId: string; readonly runId: string; readonly taskId: string; readonly attemptId: string; readonly action: 'dismiss' | 'restore' },
  options: ConfigLoadOptions) { try { await assertAuthorityWitness(`delivery-${input.action}`, localPrincipalChannel(), { attest: () => attestLocalInteractiveTerminal() });
  const c = await loadConfiguredScopeContext(root, input.scopeId, options, 'write');
  const by = { ...input, principal: c.principal, policyRevision: c.document.revision, atMs: Date.now() }, permit = input.action === 'dismiss' && await carriesWorkPermit(c, input);
  // Owner 373 (SEC-002): in a job with a work permit this is also a lasting no to delivering the part under it; kept first, so a set-aside part is never without it.
  await withScopeAudit(c, audit => { if (permit) refuseWorkPermitPart(audit, { ...by, cause: 'set-aside' }); audit.record(deliveryDismissalEvent(by)); }); } catch (error) { throw queryFailure(error); } }
/** L1c: a finished working-tree Run's private base goes right after a delivery when nothing else of it can still be delivered: every other accepted task with
 * work input has no retained patch (conservative: a set-aside one keeps it for its M-33 return window, an earlier delivered one until the start sweep). Best effort. */
async function releaseSettledRunBase(root: string, run: Readonly<{ scopeId: string; runId: string }>, options: ConfigLoadOptions, delivered: string) {
  try {
    const c = await loadConfiguredScopeContext(root, run.scopeId, options, 'read'), store = await openSqliteInventoryReader(await c.path(), { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
    try {
      const snapshot = await store.loadRun(run.scopeId, run.runId);
      if (snapshot?.state.kind !== 'terminal' || !workingTreeSource((await store.loadRunWorkspaceCustody(run.scopeId, run.runId))?.source)) return;
      for (const task of snapshot.graph.tasks) {
        const binding = snapshot.bindings.find(row => row.identity.taskId === task.id);
        if (task.workInput && task.id !== delivered && snapshot.progress.find(row => row.taskId === task.id)?.phase === 'accepted' && (!binding || (await store.loadBoundDispatch(binding.identity))?.patch)) return;
      }
      await removeRunBase(await inspectProductDirectory(c.layout, 'workspaces'), run);
    } finally { store.close(); }
  } catch { /* kept: the start sweep tries again */ }
}
/** The scope's dismissed tasks (none without an integrity key yet: recording one creates it); any other failure is the caller's to show. `limit` bounds the records read. */
export const inspectConfiguredDismissedDeliveries = (root: string, scopeId: string, limit: number, options: ConfigLoadOptions) => loadConfiguredScopeContext(root, scopeId, options, 'read')
  .then(c => withScopeAudit(c, audit => dismissedDeliveries(audit, scopeId, limit), false, 'read')).catch((error: unknown) => { if (isCodedError(error, 'INTEGRITY_KEY_UNAVAILABLE')) return [] as ReturnType<typeof dismissedDeliveries>; throw queryFailure(error); });
/** Local SDK/CLI producer; paths, principal, session and Git options never come from the wire. */
export type ReferenceTarget = Readonly<{ repo: string; target: Pick<GitIntegrationDelivery, 'publicationAbsent'> }>;
type DeliveryApplications = Readonly<{ reversed: () => Promise<ReadonlySet<string>>; reference: ReferenceTarget | GitWorkingTreeDelivery | undefined; deliver: () => WorkspaceDeliveryApplication; rollback: (command: WorkingTreeRollbackCommand) => ReturnType<WorkingTreeRollbackApplication['rollback']> }>;
async function withDelivery<T>(root: string, identity: AttemptIdentity, options: ConfigLoadOptions, confirmation: EffectConfirmation | undefined, use: (applications: DeliveryApplications) => Promise<T>, binding?: string) {
  const c = await workspacePatchContext(root, identity, options, false, 'write', true, 'create', binding);
  await c.authorization.authorizeIdentity('deliver-integration', identity, c.principal);
  if (!c.config.execution) throw ErrorRegistry.createError('EXECUTION_NOT_CONFIGURED');
  const git = { ...c.config.execution.git, ...(await resolveGitWorkTarget(resolve(root), c.config.execution, c.layout)).git, workspaceRoot: await inspectProductDirectory(c.layout, 'workspaces') };
  const limits = { ...c.config.artifacts.patchPreview, maxBytes: c.config.artifacts.maxBytes }, targets = c.config.execution.adoption.targets;
  const clock = new SystemTrustedClock();
  const sessions = await LocalOsSessionAuthority.create(c.principal.scopeIds, c.config.approvals.sessionTtlMs, clock);
  const store = await openConfiguredLedger(c, { migration: 'forbid', validate: validateExecutionSupervisorProfile });
  try { await c.sameWorkSource(store);
    const patches = new WorkspacePatchApplication(store, c.artifacts, c.verifier, c.authorization, c.config.artifacts.maxBytes, c.scopeMode);
    const inspection = new WorkspaceIntegrationInspection(store, c.artifacts, c.verifier, c.authorization, c.config.artifacts.maxBytes);
    // Mode pinning (R9n): the Run's custody, not today's config, decides whether the yes writes the files (a company deny closes that path).
    const source = (await store.loadRunWorkspaceCustody(identity.scopeId, identity.runId))?.source;
    const starts = permitPatchStarts(store, c.artifacts, limits.maxBytes, start => c.authorization.authorizeIdentity('read-output', start, c.principal));
    const candidate = new GitIntegrationTarget(git, limits, undefined, starts, undefined, { targets, store });
    const files = workingTreeSource(source), reference = new GitIntegrationDelivery(git);
    const authorization = files ? workingTreeDeliveryAuthorization(c.authorization, c.policy) : c.authorization, known = getConfigKnownSecrets(c.config), writer = new GitWorkingTreeDelivery(git, limits, starts);
    return await use({ reversed: async () => reversedDeliveries(await c.path(), c.config, identity), reference: files ? writer : source?.adapter.id === 'git' && source.adapter.version === 1 ? { repo: git.sourceRoot, target: reference } : undefined, deliver: () => new WorkspaceDeliveryApplication(patches, inspection, candidate, files ? writer : reference, store, sessions, authorization, clock, confirmation, known),
      rollback: command => {
        if (!files) throw new WorkspacePatchError('PATCH_WORKING_TREE_NOT_WRITTEN');
        return withScopeAudit(c, audit => new WorkingTreeRollbackApplication(patches, writer, store, sessions, authorization, clock, confirmation,
          { audit, policyRevision: c.document.revision }, known).rollback(command));
      } });
  } finally { store.close(); }
}
export async function deliverWorkspaceIntegrationWithConfirmation(root: string, input: IntegrationDeliveryCommand, options: ConfigLoadOptions, confirmation?: EffectConfirmation, binding?: string, onReference?: (reference: ReferenceTarget | GitWorkingTreeDelivery) => void) {
  try { const command = integrationDeliveryCommandSchema.parse(input), result = await withDelivery(root, command.identity, options, confirmation, async applications => {
      if (applications.reference) onReference?.(applications.reference);
      return applications.deliver().deliver(command, undefined, binding === undefined ? false : await applications.reversed());
    }, binding);
    if (result.status === 'working-tree-delivered') await releaseSettledRunBase(root, command.identity, options, command.identity.taskId);
    return result; }
  catch (error) { throw await runBoundPatchFailure(error, root, input, options); }
}
/** L1c: put back the files a working-tree delivery wrote (same authority and card as that delivery); the result is sealed in the scope's audit. */
export async function rollbackWorkingTreeDeliveryWithConfirmation(root: string, input: WorkingTreeRollbackCommand, options: ConfigLoadOptions, confirmation?: EffectConfirmation) {
  try {
    const command = workingTreeRollbackCommandSchema.parse(input);
    return await withDelivery(root, command.identity, options, confirmation, applications => applications.rollback(command));
  } catch (error) { throw await runBoundPatchFailure(error, root, input, options); }
}
export const deliverConfiguredWorkspaceIntegration = (root: string, input: IntegrationDeliveryCommand, options: ConfigLoadOptions = {}) => deliverWorkspaceIntegrationWithConfirmation(root, input, options);
