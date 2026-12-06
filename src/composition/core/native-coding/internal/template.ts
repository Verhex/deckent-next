import { createNativeCodingTemplate, detectCodingFacts, detectNativeCliVersion, nativeCliAgent, openSqliteInventoryReader, headlessCapacityBinding, readHeadlessSealedVersion, nativeDockerCredential } from '#adapters/index.js';
import { configureNativeTemplate, initializeNativeRegistry, addNativeProfile, resolveNativeTemplateConnection, configuredInvocationProfiles, type NativeTemplatePorts, type CodingTemplateResult } from '#engine/index.js';
import { randomUUID } from 'node:crypto';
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
type WorkerActivation = Readonly<{ status: 'written' | 'present' | 'failed'; code?: string }>;
/**
 * Owner 2026-12-06 (activation): a work kind bound to a connection also turns that login's connected models on for workers, in the same
 * person-witnessed apply. The existing governed connect does it (worker image/pin gate, `workerNeeded`, `applyWorker`), once per model this scope
 * already connected on the same login, with no `delegate` (consent unchanged). The registry write stands if this fails: the result says so and
 * readiness names the repair (/provider → Connect the existing sign-in).
 */
async function activateBoundWorker<T extends CodingTemplateResult>(root: string, result: T, options: ConfigLoadOptions): Promise<T & Readonly<{ workerActivation?: WorkerActivation }>> {
  const binding = result.status === 'applied' ? result.profile.parameters['worker'] as { definition?: { executable?: string; configDir?: string; ownerUid?: number } } | undefined : undefined;
  const login = binding?.definition;
  if (!login?.executable || !login.configDir) return result;
  try {
    const config = await loadConfig(root, { ...options, force: true } as ConfigLoadOptions);
    const profiles = configuredInvocationProfiles(config).filter(profile => {
      const definition = profile.adapter.definition as { executable?: string; configDir?: string; ownerUid?: number } | null;
      return !!definition && definition.executable === login.executable && definition.configDir === login.configDir && definition.ownerUid === login.ownerUid;
    });
    let written = false;
    for (const profile of profiles) {
      const connected = await connectConfiguredModel(root, { schemaVersion: 1, commandId: `bind-worker-${randomUUID()}`, scopeId: profile.scopeId, connection: profile.reference.providerId,
        endpoint: null, model: { reference: profile.reference }, cli: { executable: login.executable, configDir: login.configDir } }, options);
      written ||= 'worker' in connected && connected.worker === 'written';
    }
    return { ...result, workerActivation: { status: written ? 'written' : 'present' } };
  } catch (error) {
    return { ...result, workerActivation: { status: 'failed', code: String((error as { code?: unknown } | null)?.code ?? 'MODEL_ACTIVATION_FAILED') } };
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
