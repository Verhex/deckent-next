import { createNativeCliWorkerDriver, createClaudeAgentDriver, preflightNativeAgent, runHeadlessIsolated,
  reserveWorkerLogin, auditLogin, workerLogin, nativeBridgeLimits, nativeWorkerPolicy, nativeCliAgent, nativeAgentFlagSetDigest, nativeWorkerEvidenceFile, readNativeAgentObservation } from '#adapters/index.js';
import { nativeCliHeadlessDefinitionSchema, prepareNativeWorkerObservation, nativeWorkerVerificationPorts, nativeWorkerEvidenceKey, nativeWorkerEvidenceTargetSchema } from '#capabilities/index.js';
import { modelInvocationProfileDigest } from '#engine/index.js';
import { ErrorRegistry, type ConfigLoadOptions } from '#platform/index.js';
import { withScopeAudit } from '#composition/core/scoped-request/index.js';
import { configuredBubblewrap } from '#composition/core/model-invocation/index.js';
import { configuredNativeChatReadiness } from '#composition/core/subscription-readiness/index.js';
import { recheckNativeWorkerUse, type NativeWorkerUse } from '#composition/core/runs/index.js';
import type { NativeCliWorkerRuntime } from './native-runtime.js';
import { nativeWorkerEnvironment } from './worker-floor.js';
import { openConfiguredNativeWorkerTools } from './worker-tools.js';
/** Trusted composition dependencies, never command/task input. Missing F08 remains unknown. */
export function createConfiguredNativeCliWorkerRuntime(root: string, options: ConfigLoadOptions = {}): NativeCliWorkerRuntime | undefined {
  const bridgeLimits = nativeBridgeLimits(), isolation = configuredBubblewrap(options);
  if (!bridgeLimits) return undefined;
  const readiness = configuredNativeChatReadiness(root, options), evidence = (use?: NativeWorkerUse) => nativeWorkerVerificationPorts(async (scopeId, binding, execution) => {
    const { profile } = await recheckNativeWorkerUse(root, scopeId, binding, options, use), entry = nativeCliAgent(binding.protocolFamily);
    if (!entry) throw ErrorRegistry.createError('NATIVE_WORKER_F08_INVALID');
    const value = nativeWorkerEvidenceTargetSchema.parse({ scopeId, reference: profile.reference, connectionId: binding.connectionId, execution });
    const parallel = (nativeWorkerPolicy.limits[entry.id] ?? 0) > entry.headless.connect.maxInFlight;
    return { value, pollMs: nativeWorkerPolicy.pollMs, shared: parallel ? entry.headless.isolation.refreshLock : undefined, file: nativeWorkerEvidenceFile(binding.definition.stateDir, binding.definition.ownerUid, entry.headless.limits.preflightOutputBytes, nativeWorkerEvidenceKey(value)) };
  });
  const reserved = new WeakMap<Parameters<NativeCliWorkerRuntime['driver']>[0]['binding'], Parameters<typeof reserveWorkerLogin>[1]>();
  return Object.freeze({ readiness,
    async reserveLogin(binding, signal) {
      const entry = nativeCliAgent(binding.protocolFamily);
      if (!entry) return null;
      const { configDir, stateDir } = binding.definition;
      const worker = { configDir, stateDir, resourceKey: binding.resourceKey, family: binding.protocolFamily, ledger: '' };
      const release = await reserveWorkerLogin(entry, worker, signal);
      if (!release) return null;
      reserved.set(binding, worker);
      const releaseBinding = async () => { reserved.delete(binding); await release(); };
      return release.markTerminationUnconfirmed
        ? Object.assign(releaseBinding, { markTerminationUnconfirmed: release.markTerminationUnconfirmed })
        : releaseBinding;
    }, verification: evidence().verification,
    async f08(query) {
      const entry = nativeCliAgent(query.binding.protocolFamily); if (!entry) return null;
      const execution = query.execution ?? (await readiness.read({ surface: 'worker', scopeId: query.scopeId, reference: query.reference,
        profileDigest: query.binding.profileDigest, flagSetDigest: nativeAgentFlagSetDigest(entry) }))?.execution;
      return execution ? evidence(query.use).read(query.scopeId, query.binding, execution) : null;
    },
    async prepare(profile, signal, resourceKey) {
      const entry = nativeCliAgent(profile.protocol.family); if (!entry) return 'NATIVE_AGENT_CAPABILITY_UNSEALED';
      const definition = nativeCliHeadlessDefinitionSchema.parse(profile.adapter.definition);
      const digest = modelInvocationProfileDigest(profile), { configDir, stateDir } = definition;
      // A standalone check has no ledger reservation. Count its slot separately from any reserved work.
      const worker = { configDir, stateDir, family: profile.protocol.family, resourceKey: resourceKey ?? digest, ledger: '' };
      const result = await prepareNativeWorkerObservation({ read: diagnose => readNativeAgentObservation(profile, Date.now, false, diagnose),
        claim: () => nativeWorkerEvidenceFile(definition.stateDir, definition.ownerUid, entry.headless.limits.preflightOutputBytes,
          digest, 'worker-preflight').claim({ waitMs: entry.headless.limits.preflightTimeoutMs, pollMs: nativeWorkerPolicy.pollMs, signal }),
        preflight: () => preflightNativeAgent(profile, Date.now, isolation, signal, worker) });
      if (signal?.aborted) throw ErrorRegistry.createError('DISPATCH_FENCED');
      return result;
    },
    checkEnvironment: nativeWorkerEnvironment(root, options),
    bridgeLimits,
    openTools: (request, binding, signal, context, plan, restarted, unattended) => openConfiguredNativeWorkerTools(root, request, binding, signal, context, options, plan, undefined, restarted, unattended),
    async driver(input, signal) {
      if (signal.aborted) throw ErrorRegistry.createError('DISPATCH_FENCED');
      const scopeId = input.binding.modelUsePin?.['scopeId'];
      if (typeof scopeId !== 'string' || !scopeId) throw ErrorRegistry.createError('DISPATCH_FENCED');
      const { profile, context } = await recheckNativeWorkerUse(root, scopeId, input.binding, options);
      const { configDir, stateDir } = input.binding.definition;
      const worker = reserved.get(input.binding) ?? { configDir, stateDir, resourceKey: input.binding.resourceKey, family: input.binding.protocolFamily, ledger: await context.path() };
      const flush = async () => {
        const policy = workerLogin(worker);
        if (policy && policy.state !== 'conflict') await auditLogin(policy.path, worker.resourceKey, scopeId, context, work => withScopeAudit(context, work)).catch(() => { /* Pending files survive for the next writer. */ });
      };
      return createNativeCliWorkerDriver(input, { profile, preflight: signal => preflightNativeAgent(profile, Date.now, isolation, signal, worker).finally(flush),
        claudeDriver: createClaudeAgentDriver,
        runIsolated: (entry, spawn, bounds, signal, line) => runHeadlessIsolated(entry, isolation, { ...spawn, worker }, bounds, signal, line).finally(flush) }, signal);
    },
  } satisfies NativeCliWorkerRuntime);
}
/** The execution options with the configured native worker runtime, when the agent bridge is usable. */
export function withNativeCliWorkerOptions(root: string, options: ConfigLoadOptions = {}) {
  const runtime = createConfiguredNativeCliWorkerRuntime(root, options);
  return { ...options, ...(runtime ? { nativeCliWorker: { runtime, projectionRetired: false } } : {}) };
}
