import { createNativeCodingTemplate, detectCodingFacts, detectNativeCliVersion, nativeCliAgent, openSqliteInventoryReader, headlessCapacityBinding, readHeadlessSealedVersion, nativeDockerCredential } from '#adapters/index.js';
import { configureNativeTemplate, initializeNativeRegistry, addNativeProfile, resolveNativeTemplateConnection, configuredInvocationProfiles, modelInvocationProfileDigest, type NativeTemplatePorts, type CodingTemplateResult } from '#engine/index.js';
import { nativeCliHeadlessDefinitionSchema, nativeCliWorkerBindingSchema } from '#capabilities/index.js';
import { NATIVE_CLI_HEADLESS_ADAPTER_ID } from '#domain/index.js';
import { createHash } from 'node:crypto';
import { connectConfiguredModel } from '#composition/core/model-connect/index.js';
import { isCodedError, ErrorRegistry, loadConfig, type ConfigLoadOptions } from '#platform/index.js';
import { configPersonWitness, createConfiguredConfigApplication, resolveConfiguredConfigPrincipal, snapshotConfiguredConfig } from '#composition/core/config/index.js';
import { modelUseReadPorts } from '#composition/core/model-use/index.js';
type Dependencies = { readonly beforeWrite?: () => void | Promise<void>; readonly detect?: NativeTemplatePorts['detect']; readonly witness?: { attest(): Promise<boolean> };
  readonly git?: NativeTemplatePorts['git'] };
function ports(root: string, options: ConfigLoadOptions, dependencies: Dependencies): NativeTemplatePorts {
  return { snapshot: () => snapshotConfiguredConfig(root, { ...options, heal: false }),
    principal: scope => resolveConfiguredConfigPrincipal(root, scope, options),
    writer: guard => createConfiguredConfigApplication(root, options, guard), template: createNativeCodingTemplate,
    connection: (snapshot, id, provider) => resolveNativeTemplateConnection(root, snapshot.effective, id, provider, modelUseReadPorts(options), nativeCliAgent, async (context, definition) => {
      const reader = await openSqliteInventoryReader(await context.path(), { busyTimeoutMs: context.config.storage.sqlite.busyTimeoutMs });
      try { return await reader.findCapacityResource(headlessCapacityBinding(definition)); } finally { reader.close(); }
    }), observed: worker => readHeadlessSealedVersion(worker.definition, worker.protocolFamily), git: dependencies.git ?? (async () => (await detectCodingFacts({ root, env: options.env ?? process.env })).gitPath), detect: dependencies.detect ?? detectNativeCliVersion, witness: configPersonWitness(dependencies.witness),
    ...(dependencies.beforeWrite ? { beforeWrite: dependencies.beforeWrite } : {}) };
}
/** Owner 2026-11-08: a Docker request for a CLI without a Docker subscription path names that reason, not a missing toolchain pin. */
const prohibited = (input: unknown) => { const request = input as { provider?: unknown; connection?: unknown } | null;
  try { return typeof request?.provider === 'string' && request.connection === undefined && nativeDockerCredential(request.provider as Parameters<typeof nativeDockerCredential>[0]) === 'prohibited'; } catch { return false; } };
/** `written`/`present`: every target is on for workers. Otherwise the first real blocker: `approval-pending` (its id), `blocked` (the connect's worker
 * state, e.g. image-required) or `failed` (a typed code); `written` counts targets this apply turned on, `targets` all it examined. */
type WorkerActivation = Readonly<{ status: 'written' | 'present' | 'approval-pending' | 'blocked' | 'failed'; code?: string; approvalId?: string; written: number; targets: number;
  /** A waiting target (`provider@v/model@v`) and the exact connect that continues it: the same request and command id, so the same approval applies. */
  reference?: string; continuation?: readonly string[] }>;
const loginOf = (value: unknown) => { const parsed = nativeCliHeadlessDefinitionSchema.safeParse(value);
  return parsed.success ? JSON.stringify([parsed.data.ownerUid, parsed.data.configDir, parsed.data.executable]) : null; };
/**
 * Owner 2026-12-06 (activation): a work kind bound to a connection also turns that login's connected models on for workers, in the same
 * person-witnessed apply. The existing governed connect does it (worker image/pin gate, `workerNeeded`, `applyWorker`), once per model connected on
 * the same login in the bound connection's own scope only (the scope the card verified: native adapter, protocol and login as the worker binding), with
 * no `delegate` (consent unchanged). The registry write stands whatever happens here: the result names the real outcome and readiness the repair.
 */
async function activateBoundWorker<T extends CodingTemplateResult>(root: string, result: T, options: ConfigLoadOptions): Promise<T & Readonly<{ workerActivation?: WorkerActivation }>> {
  const binding = result.status === 'applied' ? nativeCliWorkerBindingSchema.safeParse(result.profile.parameters['worker']).data : undefined;
  if (!binding) return result;
  let written = 0, targets = 0;
  try {
    const config = await loadConfig(root, { ...options, force: true } as ConfigLoadOptions), profiles = configuredInvocationProfiles(config);
    const bound = profiles.find(profile => modelInvocationProfileDigest(profile) === binding.profileDigest), login = loginOf(binding.definition);
    if (!bound || !login) return { ...result, workerActivation: { status: 'failed', code: 'NATIVE_AGENT_RECONNECT_REQUIRED', written, targets } };
    const same = profiles.filter(profile => profile.scopeId === bound.scopeId && profile.adapter.id === NATIVE_CLI_HEADLESS_ADAPTER_ID
      && profile.protocol.family === binding.protocolFamily && loginOf(profile.adapter.definition) === login);
    for (const profile of same) {
      targets++;
      // A stable id per scope, login connection and model: repeating this apply, or the continuation below, replays the same governed connect.
      const commandId = `bind-worker-${createHash('sha256').update(JSON.stringify([bound.scopeId, binding.connectionId, profile.reference])).digest('hex')}`;
      const { providerId, providerVersion, modelId, modelVersion } = profile.reference, reference = `${providerId}@${providerVersion}/${modelId}@${modelVersion}`;
      const connected = await connectConfiguredModel(root, { schemaVersion: 1, commandId, scopeId: bound.scopeId, connection: providerId,
        endpoint: null, model: { reference: profile.reference }, cli: { executable: binding.definition.executable, configDir: binding.definition.configDir } }, options);
      if (connected.status === 'approval-pending') return { ...result, workerActivation: { status: 'approval-pending', ...(connected.approval ? { approvalId: connected.approval.approvalId } : {}),
        reference, continuation: ['deckent', 'models', 'connect', '--scope', bound.scopeId, '--connection', providerId, '--reference', reference,
          '--executable', binding.definition.executable, '--config-dir', binding.definition.configDir, '--command-id', commandId], written, targets } };
      if (connected.worker === 'image-required') return { ...result, workerActivation: { status: 'blocked', code: 'image-required', written, targets } };
      if (connected.worker === 'written') written++;
    }
    return { ...result, workerActivation: { status: written ? 'written' : 'present', written, targets } };
  } catch (error) {
    return { ...result, workerActivation: { status: 'failed', code: String((error as { code?: unknown } | null)?.code ?? 'MODEL_ACTIVATION_FAILED'), written, targets } };
  }
}
export async function configureNativeCodingTemplate(root: string, input: unknown, options: ConfigLoadOptions = {}, dependencies: Omit<Dependencies, 'detect'> = {}) {
  const result = await configureNativeTemplate(input, ports(root, options, dependencies)).catch((error: unknown) => {
    throw isCodedError(error, 'CODING_TEMPLATE_TOOLCHAIN_REQUIRED') && prohibited(input) ? ErrorRegistry.createError('NATIVE_DOCKER_SUBSCRIPTION_UNAVAILABLE') : error; });
  return activateBoundWorker(root, result, options);
}
export async function initializeNativeCodingRegistry(root: string, input: unknown, options: ConfigLoadOptions = {}, dependencies: Dependencies = {}) {
  return activateBoundWorker(root, await initializeNativeRegistry(input, ports(root, options, dependencies)), options);
}
export function addNativeCodingProfile(root: string, input: unknown, options: ConfigLoadOptions = {}, dependencies: Dependencies = {}) {
  return addNativeProfile(input, ports(root, options, dependencies));
}
export type { /** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ CodingTemplateRequest, CodingTemplateResult } from '#engine/index.js';
