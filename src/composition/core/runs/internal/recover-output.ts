import { workSecretContext } from '#composition/core/secrets/index.js';
import { recordedExecutionSupervisor } from '#composition/core/supervisors/index.js';
import { getConfigKnownSecrets, inspectProductDirectory, type ConfigLoadOptions } from '#platform/index.js';
import { attemptIdentitySchema, type AttemptIdentity } from '#domain/index.js';
import { FileArtifactStore } from '#adapters/index.js';
import { verifiedPrincipal, authenticate, DispatchApplication, DispatchPolicyAuthorization, DispatchError, parseRetainedOutputEnvelope,
  type DispatchAuthorization, type DispatchIdentityAuthorization, type DispatchStore, type RunBoundDispatchStore } from '#engine/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { openConfiguredLedger, loadConfiguredScopeContext, type FirstUse } from '#composition/core/scoped-request/index.js';

/** Recover bounded retained logs under recorded execution custody. Recovered evidence stays partial;
 * this operation neither relaunches a worker nor evaluates or accepts the Task.
 */
export async function recoverConfiguredAttemptOutput(projectRoot: string, input: AttemptIdentity,
  options: ConfigLoadOptions = {}, firstUse: FirstUse = 'create') {
  try {
    const identity = attemptIdentitySchema.parse(input);
    const context = await loadConfiguredScopeContext(projectRoot, identity.scopeId, options, 'write', undefined, undefined, firstUse);
    const { config, layout, principal, path } = context;
    const verifier = verifiedPrincipal(principal);
    const authorization: DispatchAuthorization & DispatchIdentityAuthorization = new DispatchPolicyAuthorization(
      contextPolicySource({ layout, config }));
    const actor = await authenticate(verifier, undefined, identity.scopeId);
    await authorization.authorizeIdentity('recover-output', identity, actor);
    const store = await openConfiguredLedger({ config, path: () => path() }, { migration: 'forbid' });
    try {
      const dispatchStore: DispatchStore & RunBoundDispatchStore = store;
      const recorded = await dispatchStore.loadBoundDispatch(identity);
      if (!recorded) throw new DispatchError('DISPATCH_NOT_ADMITTED');
      const artifactRoot = await inspectProductDirectory(layout, 'artifacts');
      const artifacts = new FileArtifactStore({ root: artifactRoot, maxBytes: config.artifacts.maxBytes });
      const application = new DispatchApplication(dispatchStore, recordedExecutionSupervisor(recorded, { config, layout, store, artifacts }), verifier,
        authorization, principal.id, artifacts, Date.now, undefined, getConfigKnownSecrets((await workSecretContext(context, options)).config));
      const recovered = await application.recoverOutput(recorded.request);
      if (!recovered.output) throw new DispatchError('DISPATCH_ARTIFACT_REQUIRED');
      const envelope = parseRetainedOutputEnvelope(await artifacts.read(identity.scopeId, recovered.output), identity);
      return Object.freeze({ schemaVersion: 1 as const, layout, recovery: Object.freeze({
        identity, outputRecorded: true as const, completeness: envelope.completeness,
      }) });
    } finally { store.close(); }
  } catch (error) { throw queryFailure(error); }
}
