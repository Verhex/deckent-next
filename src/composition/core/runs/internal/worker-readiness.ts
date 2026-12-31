import { isDeepStrictEqual } from 'node:util';
import { executionRegistrySchema } from '#domain/index.js';
import { nativeWorkerEvidenceKey, NativeWorkerVerificationError, readNativeWorkerEvidence } from '#capabilities/index.js';
import { inspectWorkerReadiness, configuredInvocationProfiles, modelInvocationProfileDigest, composeModelRolePolicy, connectedModelProfile, nativeWorkerModels } from '#engine/index.js';
import { workerCliVersion, withWorkerCliVersion, nativeCliAgent, PROVIDER_CONNECT_KINDS, nativeWorkerEvidenceFile, readWorkerExecutionForDisplay, compileNativeCodingWorkInput, isNativeCodingTemplate, nativeCodingTemplateWorker, nativeCliWorkerBindingSchema, openSqliteModelCatalogReader } from '#adapters/index.js';
import { flagWords, inspectNativeStateCustody, type ConfigLoadOptions } from '#platform/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { nativeCliUpdateCommand, isToolchainRefreshInProgress } from '#composition/core/toolchains/index.js';

/** Observation only: no model activation, worker, reservation or provider call. */
export async function inspectConfiguredWorkerReadiness(root: string, scopeId: string, options: ConfigLoadOptions, targetKind: string) {
  const context = await loadConfiguredScopeContext(root, scopeId, { ...options, heal: false }, 'read'), { config } = context;
  const registry = executionRegistrySchema.safeParse(config.admission?.registry);
  if (!registry.success) return { ready: false, code: 'RUN_ADMISSION_NOT_CONFIGURED', cli: ['deckent', 'setup'] };
  const reader = await openSqliteModelCatalogReader(await context.path(), { busyTimeoutMs: config.storage.sqlite.busyTimeoutMs });
  try {
    const target = registry.data.kinds.find(row => row.kind === targetKind)?.profile;
    const templates = await Promise.all(registry.data.profiles.filter(profile => isNativeCodingTemplate(profile) && profile.id === target?.id && profile.version === target.version).map(async profile => {
      const { provider } = nativeCodingTemplateWorker(profile);
      const connection = PROVIDER_CONNECT_KINDS.find(kind => kind.available && kind.connect?.pull === 'available' && kind.connect.protocolFamily
        && nativeCliAgent(kind.connect.protocolFamily)?.id === provider);
      const binding = nativeCliWorkerBindingSchema.safeParse(profile.parameters['worker']).data;
      const version = binding && configuredInvocationProfiles(config).some(row => row.scopeId === scopeId && modelInvocationProfileDigest(row) === binding.profileDigest && isDeepStrictEqual(row.adapter.definition, binding.definition))
        ? await workerCliVersion(binding).catch(() => null) : null;
      const update = binding && nativeCliUpdateCommand(provider);
      return { profile: version ? withWorkerCliVersion(profile, version) : profile, provider, connectionId: connection?.id, update, ...(update && !version ? { versionCheck: `${update[0]} --version` } : {}) };
    }));
    const assignment = { scopeId, nowMs: Date.now(), imageRefreshInProgress: await isToolchainRefreshInProgress(root, options), roles: composeModelRolePolicy(config['model_roles']) };
    return await inspectWorkerReadiness(registry.data, templates, reader, assignment,
      (template, input, evidence) => compileNativeCodingWorkInput(template, input, undefined, evidence), async (template, model) => {
        const binding = nativeCliWorkerBindingSchema.safeParse(template.parameters['worker']);
        if (!binding.success) return true;
        const connection = await connectedModelProfile(config, scopeId, binding.data, model);
        if (!connection) return false;
        // #192 gap 2: a worker spends the login as the person's AI actor, so a consent without `ai` would refuse the Run (HEADLESS_DELEGATION_REFUSED).
        // F4: every model the kind may run needs it (the bound model first), and the repair names that model; another model's consent is never rewritten by it.
        const models = await nativeWorkerModels(config, assignment, binding.data, registry.data, model.channelId, reader, nativeCodingTemplateWorker(template));
        for (const examined of models.some(row => row.modelId === model.modelId) ? models : [...models, model]) {
          const found = examined.modelId === model.modelId ? connection : await connectedModelProfile(config, scopeId, binding.data, examined);
          const classes: readonly string[] = (found?.definition.delegatedUse as { classes?: readonly string[] } | null)?.classes ?? [];
          if (found && !classes.includes('ai')) return { ready: false, code: 'HEADLESS_DELEGATION_REFUSED',
            cli: ['deckent', 'models', 'connect', ...flagWords('--scope', scopeId), '--connection', examined.channelId, '--model', examined.modelId, '--executable', found.definition.executable,
              '--config-dir', found.definition.configDir, '--delegate', ['ai', 'system'].filter(value => value === 'ai' || classes.includes(value)).join(',')] };
        }
        const custody = await inspectNativeStateCustody(connection.definition, options.env);
        if (custody === 'outside-installation')
          return { ready: false, code: 'HEADLESS_STATE_OUTSIDE_INSTALLATION', cli: ['deckent', 'models', 'login', '--connection', model.channelId] };
        if (custody !== 'inside-installation') return true;
        // Display may read an aged observation of the same executable. Admission still requires fresh preflight.
        const profile = configuredInvocationProfiles(config).find(row => row.scopeId === scopeId && modelInvocationProfileDigest(row) === connection.profileDigest);
        const entry = nativeCliAgent(binding.data.protocolFamily);
        if (!profile || !entry) return false;
        const execution = await readWorkerExecutionForDisplay(profile);
        if (!execution) return true;
        const target = { scopeId, reference: profile.reference, connectionId: binding.data.connectionId, execution };
        const file = nativeWorkerEvidenceFile(connection.definition.stateDir, connection.definition.ownerUid, entry.headless.limits.preflightOutputBytes, nativeWorkerEvidenceKey(target));
        try { await readNativeWorkerEvidence(file, target); }
        catch (error) {
          if (!(error instanceof NativeWorkerVerificationError) || error.code === 'NATIVE_WORKER_F08_INVALID') throw error;
          const cli = nativeCliUpdateCommand(entry.id);
          if (!cli) throw error;
          return { ready: false, code: error.code, cli };
        }
        return true;
      }, targetKind);
  } finally { reader.close(); }
}
