import { createNativeCodingTemplate, detectCodingFacts, detectNativeCliVersion, nativeCliAgent, openSqliteInventoryReader, headlessCapacityBinding, readHeadlessSealedVersion, nativeDockerCredential } from '#adapters/index.js';
import { configureNativeTemplate, initializeNativeRegistry, addNativeProfile, resolveNativeTemplateConnection, type NativeTemplatePorts } from '#engine/index.js';
import { isCodedError, ErrorRegistry, type ConfigLoadOptions } from '#platform/index.js';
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
export function configureNativeCodingTemplate(root: string, input: unknown, options: ConfigLoadOptions = {}, dependencies: Omit<Dependencies, 'detect'> = {}) {
  return configureNativeTemplate(input, ports(root, options, dependencies)).catch((error: unknown) => {
    throw isCodedError(error, 'CODING_TEMPLATE_TOOLCHAIN_REQUIRED') && prohibited(input) ? ErrorRegistry.createError('NATIVE_DOCKER_SUBSCRIPTION_UNAVAILABLE') : error; });
}
export function initializeNativeCodingRegistry(root: string, input: unknown, options: ConfigLoadOptions = {}, dependencies: Dependencies = {}) {
  return initializeNativeRegistry(input, ports(root, options, dependencies));
}
export function addNativeCodingProfile(root: string, input: unknown, options: ConfigLoadOptions = {}, dependencies: Dependencies = {}) {
  return addNativeProfile(input, ports(root, options, dependencies));
}
export type { /** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ CodingTemplateRequest, CodingTemplateResult } from '#engine/index.js';
