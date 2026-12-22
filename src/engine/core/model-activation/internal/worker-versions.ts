import { executionRegistrySchema, type ExecutionProfileDefinition, type RunProposal } from '#domain/index.js';
import { ErrorRegistry, headlessDiagnostic, headlessDiagnosticIdentifier } from '#platform/index.js';
import { compareToolchainVersions } from '#engine/core/toolchain-currency/index.js';
import type { ModelCatalogReader } from './catalog.js';
import type { workerCliFact } from './worker-admission.js';

type Profile = ExecutionProfileDefinition;
export function observeWorkerVersions(probe: (profile: Profile, scopeId: string) => Promise<string | null>,
  apply: (profile: Profile, version: string) => Profile) {
  return async (graph: Pick<RunProposal['graph'], 'tasks'>, raw: unknown, scopeId: string,
    pending?: readonly NonNullable<ReturnType<typeof workerCliFact>>[]) => {
    const registry = executionRegistrySchema.parse(raw), profiles = [...registry.profiles], measured = new Set<string>();
    const saved = pending && new Map(pending.map(row => [row.taskId, row]));
    for (const task of graph.tasks) {
      const ref = registry.kinds.find(row => row.kind === task.kind)?.profile;
      const index = registry.profiles.findIndex(row => row.id === ref?.id && row.version === ref.version), profile = registry.profiles[index];
      if (!profile) continue;
      const prior = saved?.get(task.id);
      // Recorded values already live in the registry. A change to that profile must still invalidate the spending digest.
      const version = saved ? (prior?.source === 'measured' ? prior.cliVersion : null) : await probe(profile, scopeId);
      if (version) {
        profiles[index] = apply(profile, version);
        measured.add(task.id);
      }
    }
    return { registry: { ...registry, profiles }, measured };
  };
}

/** The connection's own minimum can be lower than that of the exact model the Run pinned. */
export async function workerLaunchDiagnostic(reader: ModelCatalogReader, channelId: string, modelId: string, version: string) {
  try {
    const selected = (await reader.models(channelId)).find(row => row.modelId === modelId);
    if (!selected) throw ErrorRegistry.createError('MODEL_CATALOG_UNAVAILABLE');
    const minimum = selected.model.minCliVersion;
    if (!minimum || compareToolchainVersions(version, minimum) >= 0) return;
    const params = { check: 'version', reason: 'too-old', version, minimum } as const;
    return headlessDiagnostic('HEADLESS_PREFLIGHT_FAILED', headlessDiagnosticIdentifier('HEADLESS_PREFLIGHT_FAILED', params)
      ? params : { check: 'version', reason: 'too-old-unrenderable' });
  } finally { reader.close(); }
}
