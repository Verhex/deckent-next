import { ErrorRegistry, type CoreConfig } from '#platform/index.js';
import { RECOVERY_POLICY_SEED, executionRegistrySchema, freezeRecoveryPolicy, loadRecoveryPolicy, lowRiskTaskIds, type TaskAgentSelection, type TaskGraph } from '#domain/index.js';
import { admitWorkerModels, composeModelRolePolicy, type ModelCatalogReader, type WorkerAdmissionWarning } from '#engine/core/model-activation/index.js';
import { resolveWorkerEffortExecution, type WorkerEffortCompiler } from './worker-effort.js';
import type { ExecutionRegistryValidation } from './registry.js';
import { assertTaskGraphLimits } from '#engine/core/run-limits/index.js';
import type { RunAdmissionApplication, RunAdmissionContext } from './admission.js';
type Store = ConstructorParameters<typeof RunAdmissionApplication>[0];
/** Per-call store lifetimes keep native connections in their adapters and avoid holding a writer across admission preparation. */
export function runAdmissionStorePerCall(ports: { reader(): Promise<Pick<Store, 'loadRunReceipt'> & { close(): void }>;
  writer(): Promise<Pick<Store, 'createRun' | 'loadRunWorkspaceCustody'> & { close(): void }> }): Store {
  return { async loadRunReceipt(scopeId, commandId) { const store = await ports.reader(); try { return await store.loadRunReceipt(scopeId, commandId); } finally { store.close(); } },
    async loadRunWorkspaceCustody(scopeId, runId) { const store = await ports.writer(); try { return await store.loadRunWorkspaceCustody(scopeId, runId); } finally { store.close(); } },
    async createRun(request, workspace, authority, resources, committed) { const store = await ports.writer(); try { return await store.createRun(request, workspace, authority, resources, committed); } finally { store.close(); } },
  };
}
/** The same application-owned admission preparation is used for public Runs and private-candidate verification Runs. `model_roles`: the installation's tier/role overlays (absent = the Core seed); system worker assignment reads the composed registry (M3). */
export function createRunAdmissionContext(config: Pick<CoreConfig, 'admission' | 'max_workers'> & { runRuntime?: Partial<Pick<CoreConfig['runRuntime'], 'stallRecovery' | 'recovery'>>; readonly model_roles?: unknown }, layoutRevision: string, ports: {
  catalog(): Promise<ModelCatalogReader & { close(): void }>; validation: ExecutionRegistryValidation; verificationFor?: string; explicitAgent?: boolean; compiler: WorkerEffortCompiler; /** S8-1b: the system agent selection (absent: none). */ agents?(graph: TaskGraph, registry: unknown, scopeId: string): Promise<ReadonlyMap<string, TaskAgentSelection>>;
  versions?(graph: TaskGraph, registry: unknown, scopeId: string): Promise<{ registry: unknown; measured: ReadonlySet<string> }>;
  refreshing(): Promise<boolean>; warnings(value: readonly WorkerAdmissionWarning[]): void; now(): number;
  /** R3: the deadline a watchable profile's silence policy must stop before; absent or null freezes no policy. */
  silenceDeadline?(profile: Parameters<ExecutionRegistryValidation['profile']>[0]): number | null;
}): RunAdmissionContext {
  return { async resolve(admitted) {
    const profile = config.admission;
    if (!profile) throw ErrorRegistry.createError('RUN_ADMISSION_NOT_CONFIGURED');
    assertTaskGraphLimits(admitted.graph, profile.graph);
    const versions = await ports.versions?.(admitted.graph, profile.registry, admitted.scopeId), measured = versions?.measured;
    const catalog = await ports.catalog(); let execution, registeredProfile: Awaited<ReturnType<RunAdmissionContext['resolve']>>['registeredProfile'];
    try {
      const stall = config.runRuntime?.stallRecovery, deadline = ports.silenceDeadline;
      const validation = stall && deadline ? { ...ports.validation, silence: { policy: { warnAfterMs: stall.warnAfterMs, stopAfterMs: stall.stopAfterMs, maxRetries: stall.maxRetries }, deadline } } : ports.validation;
      const imageRefreshInProgress = await ports.refreshing(), nowMs = ports.now(), agents = ports.verificationFor && !admitted.graph.tasks.some(task => task.workInput) ? undefined : await ports.agents?.(admitted.graph, profile.registry, admitted.scopeId); // re-derived at every admission (N29)
      execution = await resolveWorkerEffortExecution(admitted.graph, versions?.registry ?? profile.registry, catalog, {
        ...validation, measured, selectedProfile(selected, verificationInput) {
          if (admitted.graph.tasks.length !== 1 || ports.explicitAgent) return;
          // Adoption compares with the configured profile, so the seal must not carry the CLI version measured for this Run.
          const configured = executionRegistrySchema.parse(profile.registry).profiles.find(row => row.id === selected.id && row.version === selected.version)!;
          registeredProfile = { profile: configured, verificationInput };
        },
      }, ports.compiler,
        { measured, scopeId: admitted.scopeId, nowMs, imageRefreshInProgress, roles: composeModelRolePolicy(config.model_roles), ...(agents ? { agents } : {}) });
      if (ports.verificationFor) execution = { ...execution, verificationFor: ports.verificationFor };
      ports.warnings(await admitWorkerModels(execution.tasks, admitted.scopeId, catalog, nowMs, admitted.graph.tasks, { imageRefreshInProgress, ...(measured && { measured }) }));
      const recovery = config.runRuntime?.recovery?.mode ?? 'off'; if (recovery !== 'off') execution = { ...execution, recovery: freezeRecoveryPolicy(loadRecoveryPolicy(RECOVERY_POLICY_SEED), recovery, lowRiskTaskIds(admitted.graph.tasks, executionRegistrySchema.safeParse(profile.registry).data?.workClasses)) }; // S6R-5 + alpha.56 G6: registry bounds, protected mode, low-risk tasks; off freezes none
    } finally { catalog.close(); }
    return { execution, ...(registeredProfile ? { registeredProfile } : {}), layoutRevision, now: ports.now(), policy: { schemaVersion: 2, poolId: profile.poolId,
      capacity: { executionSlots: Math.min(profile.executionSlots, typeof config.max_workers === 'number' ? config.max_workers : Infinity),
        inFlightSlots: Math.min(profile.inFlightSlots, typeof config.max_workers === 'number' ? config.max_workers : Infinity) }, ordering: admitted.graph.tasks.map(task => task.id) } };
  } };
}
