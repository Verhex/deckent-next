import { inspectProductDirectory, type ConfigLoadOptions } from '#platform/index.js';
import { FileArtifactStore, workerLoginWaits } from '#adapters/index.js';
import { attemptIdentitySchema, type AttemptIdentity } from '#domain/index.js';
import { WorkerTranscriptApplication } from '#engine/index.js';
import { openConfiguredLedger, loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { contextDispatchAuthorization } from '#composition/core/policy/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';

/** Local SDK/CLI producer for the sealed worker transcript of one attempt. */
export async function inspectConfiguredWorkerTranscript(root: string, input: AttemptIdentity, options: ConfigLoadOptions = {}) {
  try {
    const identity = attemptIdentitySchema.parse(input);
    const c = await loadConfiguredScopeContext(root, identity.scopeId, options, 'read');
    const store = await openConfiguredLedger(c, { migration: 'forbid' });
    try {
      const artifacts = new FileArtifactStore({ root: await inspectProductDirectory(c.layout, 'artifacts'), maxBytes: c.config.artifacts.maxBytes });
      return await new WorkerTranscriptApplication(store, artifacts,
        contextDispatchAuthorization(c), workerLoginWaits).inspect(identity, c.principal);
    } finally { store.close(); }
  } catch (error) { throw queryFailure(error); }
}
