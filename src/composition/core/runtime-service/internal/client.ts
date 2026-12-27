import { localPrincipalChannel, readTerminalConfig, LocalRuntimeSocketError, prepareRuntimeSocket, querySystemdMainPid, requestLocalRuntime, streamLocalRuntime, turnLocalRuntime } from '#adapters/index.js';
import { ErrorRegistry, ManagedFileError, globalConfigOptions, readGlobalFolder, assertRuntimeServiceStoppable, detectServiceManager, SERVICE_MANAGER_QUERY_BOUNDS, type ConfigLoadOptions, type ServiceManagerUnit } from '#platform/index.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { runtimeTargetQueueTerminal, deliveryAskClient, permitDeliveryClient, waitingDeliveriesClient, createRuntimeQueueSubmission, createRuntimeRequestTransport, createRuntimeServiceClient,
  type AuthorityWitness, type RuntimeServiceDelivery, type EffectOutcome, type RuntimeOperationQuery, type ShutdownCommand } from '#engine/index.js';
import type { EffectCommand, EffectRecord } from '#domain/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { configuredRunCarriesPermit, recordDirectDeliveryAsked } from '#composition/core/workspace-patch/index.js';
import { socketOptions } from './socket-options.js';
import type { ConfiguredRuntimeOperations } from './operations.js';
export type ConfiguredRuntimeClient = ReturnType<typeof createRuntimeServiceClient<ConfiguredRuntimeOperations>> & Readonly<{
  executeOperation(command: EffectCommand, delivery?: RuntimeServiceDelivery): Promise<EffectOutcome>;
  inspectOperation(query: RuntimeOperationQuery, delivery?: RuntimeServiceDelivery): Promise<Readonly<{ schemaVersion: 1; record: EffectRecord | null }>>;
}>;
function configuredRuntimeTransport(projectRoot: string, options: ConfigLoadOptions) {
  return createRuntimeRequestTransport({ channel: localPrincipalChannel, failure: queryFailure,
    // A surface that showed the person a target passes the environment it selected then; a folder that moved since is refused here, before sending.
    async globalFolder() { const { env, platform } = await globalConfigOptions(options); return readGlobalFolder(env, platform); },
    async prepare() {
      const config = await loadComposedConfig(projectRoot, { ...options, heal: false });
      const endpoint = await prepareRuntimeSocket(config.productLayout, false).catch(error => {
        if (error instanceof ManagedFileError && error.code === 'MANAGED_FILE_MISSING') throw new LocalRuntimeSocketError('LOCAL_RUNTIME_UNAVAILABLE', { cause: error }); throw error;
      });
      return { ...config, endpoint };
    },
    request: (config, request, signal) => requestLocalRuntime(socketOptions(config.service, config.endpoint), request, signal),
    stream: (config, request, sink, signal) => streamLocalRuntime(socketOptions(config.service, config.endpoint), request, sink, signal),
    turn: (config, request, sink, signal) => turnLocalRuntime(socketOptions(config.service, config.endpoint), request, sink, signal),
  });
}
const clientPorts = (projectRoot: string, options: ConfigLoadOptions) => ({ attempt: configuredRuntimeTransport(projectRoot, options), mapFailure: queryFailure,
  readPolicy: async () => (await loadComposedConfig(projectRoot, { ...options, heal: false })).service, wait: (ms: number, signal?: AbortSignal) => sleep(ms, undefined, signal ? { signal } : {}) });
export function createConfiguredRuntimeClient(projectRoot: string, options: ConfigLoadOptions = {}): ConfiguredRuntimeClient {
  const client = createRuntimeServiceClient<ConfiguredRuntimeOperations>(clientPorts(projectRoot, options));
  // The questions a surface asks before a card, and the stop, always end: a caller's signal or the lifecycle budget. A peer that accepts and stays silent holds no one.
  const bound = async (signal?: AbortSignal) => signal ?? AbortSignal.timeout(readTerminalConfig(await loadComposedConfig(projectRoot, { ...options, heal: false }) as Record<string, unknown>).serviceStartTimeoutMs);
  return Object.freeze({ ...client, describeService: async (signal?: AbortSignal, versions?: 'window' | 'current' | 'named') => client.describeService(await bound(signal), versions),
    checkGlobalFolder: async (signal?: AbortSignal) => client.checkGlobalFolder(await bound(signal)),
    shutdownService: async (command: ShutdownCommand, signal?: AbortSignal) => client.shutdownService(command, await bound(signal)) });
}
/** F3: a shutdown of a service its manager runs is refused before any request is sent (`assertRuntimeServiceStoppable`); an unreadable descriptor
 * is that read's own typed refusal, so nothing is sent either. */
export const guardRuntimeServiceStop = (client: ConfiguredRuntimeClient, managerOf: (pid: number | undefined) => Promise<ServiceManagerUnit | null>): ConfiguredRuntimeClient =>
  Object.freeze({ ...client, async shutdownService(command: ShutdownCommand, signal?: AbortSignal) {
    await assertRuntimeServiceStoppable((await client.describeService(signal)).processId, managerOf); return client.shutdownService(command, signal); } });
/** The SDK's and MCP's client, with this host's manager lookup and no override. Uninstall's governed stop (K4 custody) and the CLI host, whose
 * surface decides the person's `--force`, use the plain client above. */
export const createGuardedRuntimeClient = (projectRoot: string, options: ConfigLoadOptions = {}): ConfiguredRuntimeClient => guardRuntimeServiceStop(
  createConfiguredRuntimeClient(projectRoot, options), pid => detectServiceManager(pid, unit => querySystemdMainPid(unit, SERVICE_MANAGER_QUERY_BOUNDS, options.env ?? process.env)));
/** CLI/Terminal only (DESIGN §6): submission and the TTY-bound confirmation. The SDK client above stays inspect/list; the service refuses MCP submission.
 * `person` (M1, owner 618/691): the CLI host's witness, checked before the first challenge and around each answer; unbound, confirmation is refused.
 * The service verifies the connecting process's terminal and challenge on its own; it cannot see this client's marker (declared limit). */
export function configuredTargetQueueTerminal(projectRoot: string, options: ConfigLoadOptions = {}, person: AuthorityWitness = { attest: async () => false }) {
  const ports = clientPorts(projectRoot, options), interactive = async () => { if (localPrincipalChannel() === 'mcp' || !await person.attest()) throw ErrorRegistry.createError('DELIVERY_INTERACTIVE_REQUIRED'); };
  const confirm = runtimeTargetQueueTerminal(ports.attempt, interactive);
  return { deliveryQueue: createRuntimeQueueSubmission(ports), permitDeliveryQueue: permitDeliveryClient(ports.attempt, interactive), waitingDeliveries: waitingDeliveriesClient(ports.attempt, interactive),
    askDelivery: deliveryAskClient({ carriesPermit: part => configuredRunCarriesPermit(projectRoot, part, options), queued: async () => Boolean((await loadComposedConfig(projectRoot, { ...options, heal: false })).execution?.workTargets?.targets[0]), interactive, direct: (part, ask) => recordDirectDeliveryAsked(projectRoot, part, options, ask), call: ports.attempt }),
    confirmDeliveryQueue: (query: Parameters<typeof confirm>[0], ask: Parameters<typeof confirm>[1]) => confirm(query, async view => {
      await interactive(); const said = await ask(view); if (said === 'yes' || said === 'no') await interactive(); return said;
    }) };
}
