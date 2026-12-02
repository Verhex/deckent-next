import { isDeepStrictEqual } from 'node:util';
import { inspectConfiguredModelUse } from '#composition/core/model-use/index.js';
import { readHeadlessGovernedUse } from '#composition/core/model-invocation/index.js';
import { modelActivationQuerySchema, type ModelActivationQuery, type ModelConnectResult, type ModelReference } from '#domain/index.js';
import { configuredInvocationProfiles, verifiedPrincipal, ModelActivationInspectionApplication, ModelActivationPolicyAuthorization } from '#engine/index.js';
import { openSqliteModelActivationReader } from '#adapters/index.js';
import type { ConfigLoadOptions } from '#platform/index.js';
import { openModelInspection, type ModelInspectionSnapshot } from '#composition/core/model-inspection/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { inspectModelBinding } from '#composition/core/provider-catalog/index.js';

/** No catalog prerequisite or writable connection: observation cannot create or migrate activation state.
 * `modelUse: false` (connect, KG6 F7): the authorized activation fact before a legacy profile is repaired, never its invocation check. */
export async function inspectConfiguredModelActivation(projectRoot: string, input: ModelActivationQuery, options: ConfigLoadOptions = {}, use: Readonly<{ modelUse?: false }> = {}, snapshot?: ModelInspectionSnapshot) {
  try {
    const query = modelActivationQuerySchema.parse(input);
    const { config, document, principal, path } = await (snapshot?.context() ?? loadConfiguredScopeContext(projectRoot, query.scopeId, options, 'read'));
    const profile = configuredInvocationProfiles(config).find(item => item.scopeId === query.scopeId && isDeepStrictEqual(item.reference, query.reference));
    if (profile && use.modelUse !== false) await inspectConfiguredModelUse(projectRoot, profile, principal, options, snapshot);
    const app = new ModelActivationInspectionApplication(verifiedPrincipal(principal),
      new ModelActivationPolicyAuthorization({ async load() { return document; } }),
      async () => openSqliteModelActivationReader(await path(), { busyTimeoutMs: config.storage.sqlite.busyTimeoutMs }));
    const result = await app.inspect(query);
    const governedUse = use.modelUse !== false && profile ? await readHeadlessGovernedUse(profile, options) : null;
    return governedUse ? { ...result, governedUse } : result;
  } catch (error) { throw queryFailure(error); }
}
/** K4: the given channels' models still active in this scope at an older catalog revision (the `/model` stale-activation rule). One inspection snapshot
 * only FINDS candidates; each row is re-read with the caller's own permission just before it is added to the result (no common instant across rows): it
 * is kept only if the direct inspect read (model use included) still shows it active at the same revision and the current binding still has the printed
 * catalog revision and digest; any refusal, error or difference drops it. */
export async function inspectConfiguredStaleActivations(projectRoot: string, scopeId: string, channels: ReadonlySet<string>, skip: (reference: ModelReference) => boolean,
  options: ConfigLoadOptions = {}): Promise<NonNullable<ModelConnectResult['staleActivations']>[number][]> {
  const snapshot = await openModelInspection(projectRoot, scopeId, options), found: NonNullable<ModelConnectResult['staleActivations']>[number][] = [];
  try {
    for (const provider of snapshot.declared.status === 'declared' ? snapshot.declared.catalog.providers : []) for (const model of channels.has(provider.id) ? provider.models : []) {
      const reference = { providerId: provider.id, providerVersion: provider.version, modelId: model.id, modelVersion: model.version };
      if (skip(reference)) continue;
      const binding = await snapshot.bindings.inspect(reference), activation = await inspectConfiguredModelActivation(projectRoot, { schemaVersion: 1, scopeId, reference }, options, {}, snapshot)
        .then(row => row.activation, () => null);
      if (binding.status === 'declared' && activation?.state === 'active' && activation.catalogRevision !== binding.catalogRevision)
        found.push({ reference, activationRevision: activation.revision, bindingDigest: binding.binding.digest, catalogRevision: binding.catalogRevision });
    }
  } finally { snapshot.dispose(); }
  const fresh = { ...options, force: true, heal: false }, kept: typeof found = [];
  for (const row of found) {
    const [binding, activation] = await Promise.all([inspectModelBinding(projectRoot, row.reference, fresh),
      inspectConfiguredModelActivation(projectRoot, { schemaVersion: 1, scopeId, reference: row.reference }, fresh).then(read => read.activation)]).catch(() => [null, null] as const);
    if (binding?.status === 'declared' && binding.catalogRevision === row.catalogRevision && binding.binding.digest === row.bindingDigest && activation?.state === 'active'
      && activation.revision === row.activationRevision && activation.catalogRevision !== row.catalogRevision) kept.push(row);
  }
  return kept;
}
