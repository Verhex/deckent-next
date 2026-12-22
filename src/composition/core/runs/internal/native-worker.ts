import { isDeepStrictEqual } from 'node:util';
import { executionRegistrySchema, type RunProposal, immutableJsonObjectSchema, type RunExecutionSnapshot, type VerifiedPrincipal } from '#domain/index.js';
import { modelInvocationProfileDigest, configuredInvocationProfiles, pinCurrentModelUse, sameModelUseOwner, connectedModelProfile, ModelBindingApplication, RunStoreError, RunReservationApplication } from '#engine/index.js';
import { configuredBubblewrap } from '#composition/core/model-invocation/index.js';
import { nativeCliAgent, isNativeCodingTemplate, nativeCliWorkerBindingSchema, workerCliVersion, withWorkerCliVersion, isNativeCliWorkerProfile, resolveNativeCliWorkerProfile, createNativeCliWorkerProfile, withMcpPrincipal, withLocalPrincipalChannel,
  auditLogin, workerLogin, headlessCapacityBinding, openSqliteInventoryReader, type SqliteAttemptStore, type NativeCliWorkerBinding } from '#adapters/index.js';
import { headlessDiagnostic, ErrorRegistry, type ConfigLoadOptions } from '#platform/index.js';
import { modelUseReadPorts } from '#composition/core/model-use/index.js';
import { withScopeAudit, loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';

/** Workload identity is resolved by the existing AI channel, never promoted from the Run creator or a persona. */
export async function resolveNativeWorkerUse(root: string, scopeId: string, binding: NativeCliWorkerBinding, options: ConfigLoadOptions) {
  return withMcpPrincipal(async () => {
    const ports = modelUseReadPorts(options), context = await ports.context(root, scopeId);
    const profile = configuredInvocationProfiles(context.config).find(value => value.scopeId === scopeId && value.protocol.family === binding.protocolFamily
      && modelInvocationProfileDigest(value) === binding.profileDigest);
    if (!profile || !isDeepStrictEqual(profile.adapter.definition, binding.definition)) throw ErrorRegistry.createError('PROJECT_ATTACHMENT_CHANGED');
    const pin = await pinCurrentModelUse(ports, root, profile, context.principal, context);
    if (!pin) throw ErrorRegistry.createError('PROJECT_ATTACHMENT_DENIED');
    const catalog = await new ModelBindingApplication({ read: async () => context.config.provider_catalog }).inspect(profile.reference);
    if (catalog.status !== 'declared' || catalog.binding.digest !== profile.bindingDigest) throw ErrorRegistry.createError('PROJECT_ATTACHMENT_CHANGED');
    return { context, profile, pin, nativeId: catalog.definition.model.nativeId };
  });
}
export type NativeWorkerUse = Awaited<ReturnType<typeof resolveNativeWorkerUse>>;
/** `use`: this check point's own fresh resolution of the same binding; the point then reads one snapshot. */
async function nativeWorkerResource(root: string, scopeId: string, binding: NativeCliWorkerBinding, options: ConfigLoadOptions, use?: NativeWorkerUse) {
  const current = use ?? await resolveNativeWorkerUse(root, scopeId, binding, options);
  const reader = await openSqliteInventoryReader(await current.context.path(), { busyTimeoutMs: current.context.config.storage.sqlite.busyTimeoutMs });
  try {
    const resource = await reader.findCapacityResource(headlessCapacityBinding(current.profile.adapter.definition));
    if (!resource || resource.resourceKey !== binding.resourceKey) throw ErrorRegistry.createError('MODEL_INVOCATION_CAPACITY_EXHAUSTED');
    return { ...current, resource };
  } finally { reader.close(); }
}
/** Admission and each spawn/tool compare the frozen K5 pin with a fresh, authorized snapshot. */
export async function recheckNativeWorkerUse(root: string, scopeId: string, binding: NativeCliWorkerBinding, options: ConfigLoadOptions, use?: NativeWorkerUse) {
  const current = await nativeWorkerResource(root, scopeId, binding, options, use);
  if (!binding.modelUsePin || !isDeepStrictEqual(current.pin, binding.modelUsePin)) throw ErrorRegistry.createError('PROJECT_ATTACHMENT_CHANGED');
  return current;
}
// One authorized check per connection and one shared preflight time budget per new admission.
export function workerVersions(root: string, options: ConfigLoadOptions & { signal?: AbortSignal }) {
  const seen = new Map<string, string | null>(); let deadline: AbortSignal | undefined;
  return async (graph: Pick<RunProposal['graph'], 'tasks'>, raw: unknown, scopeId: string) => {
    const registry = executionRegistrySchema.parse(raw), profiles = [...registry.profiles], measured = new Set<string>();
    for (const task of graph.tasks) {
      const ref = registry.kinds.find(row => row.kind === task.kind)?.profile;
      const index = registry.profiles.findIndex(row => row.id === ref?.id && row.version === ref.version), profile = registry.profiles[index];
      if (!profile) continue;
      const binding = isNativeCodingTemplate(profile) ? nativeCliWorkerBindingSchema.safeParse(profile.parameters['worker']).data
        : isNativeCliWorkerProfile(profile) ? resolveNativeCliWorkerProfile(profile).binding : undefined;
      const entry = binding && nativeCliAgent(binding.protocolFamily);
      if (!binding || !entry) continue;
      const key = JSON.stringify([scopeId, binding.resourceKey, binding.protocolFamily, binding.profileDigest]);
      if (!seen.has(key)) {
        options.signal?.throwIfAborted();
        deadline ??= AbortSignal.timeout(entry.headless.limits.preflightTimeoutMs);
        const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
        await nativeWorkerResource(root, scopeId, binding, options);
        const version = signal.aborted ? null : await workerCliVersion(binding, { isolation: configuredBubblewrap(options), signal }).catch(() => null);
        options.signal?.throwIfAborted();
        seen.set(key, version);
      }
      const version = seen.get(key);
      if (version) { profiles[index] = withWorkerCliVersion(profile, version); measured.add(task.id); }
    }
    return { registry: { ...registry, profiles }, measured };
  };
}
export function nativeWorkerAdmission(root: string, scopeId: string, options: ConfigLoadOptions) {
  const owner = async (principal: VerifiedPrincipal) => {
    const context = await loadConfiguredScopeContext(root, scopeId, { ...options, force: true }, 'read');
    if (!sameModelUseOwner(principal, context.principal)) throw ErrorRegistry.createError('PROJECT_ATTACHMENT_CHANGED');
  };
  return {
    modelUse: {
      async person() {
        return (await withLocalPrincipalChannel(undefined, () => loadConfiguredScopeContext(root, scopeId, options, 'read'))).principal;
      },
      async pin(execution: RunExecutionSnapshot, principal: VerifiedPrincipal, workerMode?: RunExecutionSnapshot['workerMode']): Promise<RunExecutionSnapshot> {
        if (!execution.tasks.some(row => isNativeCliWorkerProfile(row.profile))) return execution;
        await owner(principal);
        const tasks = [];
        for (const task of execution.tasks) {
          if (!isNativeCliWorkerProfile(task.profile)) { tasks.push(task); continue; }
          const resolved = resolveNativeCliWorkerProfile(task.profile), model = resolved.nativeSubscription!.model!; // R9: the same login's profile for the assigned model
          const sibling = await connectedModelProfile((await loadConfiguredScopeContext(root, scopeId, options, 'read')).config, scopeId, resolved.binding, model);
          const binding = sibling ? { ...resolved.binding, ...sibling } : resolved.binding, current = await nativeWorkerResource(root, scopeId, binding, options);
          if (current.profile.reference.providerId !== model.channelId || current.nativeId !== model.modelId) throw ErrorRegistry.createError('WORKER_MODEL_BINDING_MISMATCH');
          const profile = createNativeCliWorkerProfile(resolved.base, { ...binding, modelUsePin: immutableJsonObjectSchema.parse(current.pin) }, resolved.dependencies);
          tasks.push({ ...task, profile: { ...profile, id: task.profile.id, version: task.profile.version } });
        }
        return { ...execution, tasks, ...(workerMode ? { workerMode } : {}) };
      },
      async recheck(execution: RunExecutionSnapshot, principal: VerifiedPrincipal) {
        if (!execution.tasks.some(row => isNativeCliWorkerProfile(row.profile))) return;
        await owner(principal);
        for (const task of execution.tasks) if (isNativeCliWorkerProfile(task.profile)) await recheckNativeWorkerUse(root, scopeId, resolveNativeCliWorkerProfile(task.profile).binding, options);
      },
    },
    async resources(execution: RunExecutionSnapshot) {
      const result = [];
      for (const task of execution.tasks) if (isNativeCliWorkerProfile(task.profile)) {
        const { binding } = resolveNativeCliWorkerProfile(task.profile);
        const { context } = await recheckNativeWorkerUse(root, scopeId, binding, options);
        const { configDir, stateDir } = binding.definition;
        const policy = workerLogin({ configDir, stateDir, family: binding.protocolFamily, resourceKey: binding.resourceKey, ledger: await context.path() }, true);
        if (policy?.state === 'conflict') throw headlessDiagnostic('HEADLESS_LOGIN_BUSY', { holder: 'ledger-conflict' });
        if (policy) await auditLogin(policy.path, binding.resourceKey, scopeId, context, work => withScopeAudit(context, work));
        if (policy?.state === 'stopped') throw headlessDiagnostic('HEADLESS_LOGIN_REQUIRED', { reason: 'worker-stopped' });
        result.push({ taskId: task.taskId, resourceKey: binding.resourceKey });
      }
      return result;
    },
  };
}

/** A reserved Run already owns this process's slot. This check never opens a ModelInvocation or a second counter. */
export function assertNativeWorkerReservation(run: import('#domain/index.js').RunSnapshot | null, request: import('#engine/index.js').SandboxRequest,
  binding: NativeCliWorkerBinding, resources: Awaited<ReturnType<SqliteAttemptStore['loadRunResourceCapacity']>>) {
  if (!run) throw new RunStoreError('RUN_STORE_CONFLICT');
  const task = run.execution.tasks.find(row => row.taskId === request.identity.taskId);
  if (!task || !isNativeCliWorkerProfile(task.profile) || !isDeepStrictEqual(resolveNativeCliWorkerProfile(task.profile).binding, binding)) throw new RunStoreError('RUN_STORE_CONFLICT');
  return RunReservationApplication.ownsResourceReservation(run, request.identity, binding.resourceKey, resources);
}
