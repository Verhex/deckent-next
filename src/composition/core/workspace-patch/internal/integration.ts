import { openConfiguredLedger } from '#composition/core/scoped-request/index.js';
import { resolve } from 'node:path';
import { ArtifactError } from '#capabilities/index.js';
import { ErrorRegistry, inspectProductDirectory, type ConfigLoadOptions } from '#platform/index.js';
import type { AttemptIdentity } from '#domain/index.js';
import { GitIntegrationTarget, openSqliteInventoryReader, resolveGitWorkTarget, validateExecutionSupervisorProfile } from '#adapters/index.js';
import { permitPatchStarts, WorkspaceIntegrationInspection, integrationQuerySchema, type IntegrationQuery, WorkspacePatchApplication, WorkspaceIntegrationApplication, integrationCommandSchema, type IntegrationCommand, type RunBoundDispatchStore, type RunBoundTaskStore } from '#engine/index.js';
import { runBoundPatchFailure, workspacePatchContext } from './configured.js';
type Direct = NonNullable<ConstructorParameters<typeof GitIntegrationTarget>[5]>;
async function application(root: string, c: Awaited<ReturnType<typeof workspacePatchContext>>, store: RunBoundDispatchStore & RunBoundTaskStore & Parameters<typeof permitPatchStarts>[0] & Direct['store'] & Parameters<typeof c.sameWorkSource>[0]) {
  if (!c.config.execution) throw ErrorRegistry.createError('EXECUTION_NOT_CONFIGURED'); await c.sameWorkSource(store);
  const target = new GitIntegrationTarget({ ...c.config.execution.git, ...(await resolveGitWorkTarget(resolve(root), c.config.execution, c.layout)).git, workspaceRoot: await inspectProductDirectory(c.layout, 'workspaces') },
    { ...c.config.artifacts.patchPreview, maxBytes: c.config.artifacts.maxBytes }, undefined, permitPatchStarts(store, c.artifacts, c.config.artifacts.maxBytes, identity => c.authorization.authorizeIdentity('read-output', identity, c.principal)), undefined, { targets: c.config.execution.adoption.targets, store });
  const patches = new WorkspacePatchApplication(store, c.artifacts, c.verifier, c.authorization, c.config.artifacts.maxBytes, c.scopeMode);
  return new WorkspaceIntegrationApplication(patches, target, c.verifier, c.authorization, c.artifacts, c.config.artifacts.maxBytes);
}
export async function checkConfiguredWorkspaceIntegration(root: string, identity: AttemptIdentity, options: ConfigLoadOptions = {}) {
  try {
    const c = await workspacePatchContext(root, identity, options, false, 'read');
    const store = await openSqliteInventoryReader(await c.path(), { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
    try { return await (await application(root, c, store)).check(identity); } finally { store.close(); }
  } catch (error) { throw error instanceof ArtifactError ? ErrorRegistry.createError('PATCH_CORRUPT') : await runBoundPatchFailure(error, root, identity, options); }
}
export async function prepareConfiguredWorkspaceIntegration(root: string, input: IntegrationCommand, options: ConfigLoadOptions = {}) {
  try {
    const command = integrationCommandSchema.parse(input);
    const c = await workspacePatchContext(root, command.identity, options, false, 'write');
    await c.authorization.authorizeIdentity('prepare-integration', command.identity, c.principal);
    const store = await openConfiguredLedger(c, { migration: 'forbid', validate: validateExecutionSupervisorProfile });
    try { return await (await application(root, c, store)).prepare(command, store); } finally { store.close(); }
  } catch (error) { throw error instanceof ArtifactError ? ErrorRegistry.createError('PATCH_CORRUPT') : await runBoundPatchFailure(error, root, input, options); }
}

export async function inspectConfiguredWorkspaceIntegration(root: string, input: IntegrationQuery, options: ConfigLoadOptions = {}) {
  try {
    const query = integrationQuerySchema.parse(input);
    const c = await workspacePatchContext(root, query.identity, options, false, 'read', false);
    const store = await openSqliteInventoryReader(await c.path(), { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
    try { return await new WorkspaceIntegrationInspection(store, c.artifacts, c.verifier, c.authorization, c.config.artifacts.maxBytes).inspect(query); }
    finally { store.close(); }
  } catch (error) { throw error instanceof ArtifactError ? ErrorRegistry.createError('PATCH_CORRUPT') : await runBoundPatchFailure(error, root, input, options); }
}
