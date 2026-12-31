import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { readLocalOsIdentity, classifyDockerTaskEffects, openSqliteInventoryReader, localPrincipalChannel, readTerminalConfig, LocalRuntimeSocketError, prepareRuntimeSocket, querySystemdMainPid, requestLocalRuntime, streamLocalRuntime, turnLocalRuntime } from '#adapters/index.js';
import { prepareProductDirectory, readPrivateFile, writePinnedFile, ErrorRegistry, isCodedError, ManagedFileError, matchRuntimeBuild, readRunningBuild, type RuntimeBuildMatch, globalConfigOptions, readGlobalFolder, assertRuntimeServiceStoppable, detectServiceManager, SERVICE_MANAGER_QUERY_BOUNDS, type ConfigLoadOptions, type ServiceManagerUnit } from '#platform/index.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { waitingMax, workRunsAgain, sensitiveDeliveryClient, runtimeTargetQueueTerminal, busyRetrying, deliveryAskClient, permitDeliveryClient, waitingDeliveriesClient, createRuntimeQueueSubmission, createRuntimeRequestTransport, createRuntimeServiceClient,
  type AuthorityWitness, type RuntimeServiceDelivery, type EffectOutcome, type RuntimeOperationQuery, type ShutdownCommand } from '#engine/index.js';
import type { EffectCommand, EffectRecord } from '#domain/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { configuredDeliveryCarries, configuredRunCarriesPermit, recordDirectDeliveryAsked } from '#composition/core/workspace-patch/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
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
/** A caller's signal or the lifecycle budget: a peer that accepts and stays silent holds no one. */
const lifecycleBound = async (projectRoot: string, options: ConfigLoadOptions, signal?: AbortSignal) =>
  signal ?? AbortSignal.timeout(readTerminalConfig(await loadComposedConfig(projectRoot, { ...options, heal: false }) as Record<string, unknown>).serviceStartTimeoutMs);
const transportPorts = (projectRoot: string, options: ConfigLoadOptions) => ({ attempt: configuredRuntimeTransport(projectRoot, options), mapFailure: queryFailure,
  readPolicy: async () => (await loadComposedConfig(projectRoot, { ...options, heal: false })).service, wait: (ms: number, signal?: AbortSignal) => sleep(ms, undefined, signal ? { signal } : {}) });
/** Refuses unless the service that answers now runs this program's own build. */
export async function assertRuntimeServiceBuild(projectRoot: string, options: ConfigLoadOptions = {}, signal?: AbortSignal): Promise<void> {
  const { build } = await createRuntimeServiceClient(transportPorts(projectRoot, options)).describeService(await lifecycleBound(projectRoot, options, signal), 'named');
  if (matchRuntimeBuild(readRunningBuild(), build) !== 'same') throw ErrorRegistry.createError('RUNTIME_SERVICE_BUILD_MISMATCH');
}
/** What the service may carry out with no person asked: a delivery under a permit and a job inside a start limit. It decides that by its own build's rules, which may
 * still honour a limit this build has ended, so another build is not given the request. A person's exact answer, reads, cancellation and the stop always go through. */
const unasked = (operation: string, input: unknown) => operation === 'proposeRun' || operation === 'executeTargetQueue' && (input as { permit?: unknown } | null)?.permit === true;
/** The one way to the service for the terminal, CLI, SDK and MCP. The build is asked right before each send, a BUSY retry included; it is never remembered. */
const clientPorts = (projectRoot: string, options: ConfigLoadOptions) => {
  const ports = transportPorts(projectRoot, options);
  const attempt: typeof ports.attempt = async (operation, input, delivery, signal, ...rest) => {
    if (unasked(operation, input)) await assertRuntimeServiceBuild(projectRoot, options, signal);
    return ports.attempt(operation, input, delivery, signal, ...rest);
  };
  return { ...ports, attempt };
};
/** For `permit status`: whose rules the running service follows. Read-only; it never starts a service and never fails the status. */
export async function inspectRuntimeServiceBuild(projectRoot: string, options: ConfigLoadOptions = {}): Promise<RuntimeBuildMatch | 'stopped'> {
  try { return matchRuntimeBuild(readRunningBuild(), (await createConfiguredRuntimeClient(projectRoot, options).describeService()).build); }
  catch (error) { return isCodedError(error, 'LOCAL_RUNTIME_UNAVAILABLE') ? 'stopped' : 'unknown'; }
}
export function createConfiguredRuntimeClient(projectRoot: string, options: ConfigLoadOptions = {}): ConfiguredRuntimeClient {
  const client = createRuntimeServiceClient<ConfiguredRuntimeOperations>(clientPorts(projectRoot, options));
  // The questions a surface asks before a card, and the stop, always end.
  const bound = (signal?: AbortSignal) => lifecycleBound(projectRoot, options, signal);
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
/** Whether the service may run this part's work again by itself after a conflict: the same reading of the sealed Run as its re-attempt; nothing is written. */
export async function configuredWorkRunsAgain(root: string, part: Readonly<{ scopeId: string; runId: string; taskId: string }>, options: ConfigLoadOptions): Promise<boolean> {
  try {
    const c = await loadConfiguredScopeContext(root, part.scopeId, options, 'read'), store = await openSqliteInventoryReader(await c.path(), { busyTimeoutMs: c.config.storage.sqlite.busyTimeoutMs });
    try { const run = await store.loadRun(part.scopeId, part.runId); if (!run) throw ErrorRegistry.createError('RUN_STORE_CONFLICT'); return workRunsAgain(run, part.taskId, classifyDockerTaskEffects); } finally { store.close(); }
  } catch (error) { throw queryFailure(error); }
}
export function configuredTargetQueueTerminal(projectRoot: string, options: ConfigLoadOptions = {}, person: AuthorityWitness = { attest: async () => false }) {
  const ports = clientPorts(projectRoot, options), interactive = async () => { if (localPrincipalChannel() === 'mcp' || !await person.attest()) throw ErrorRegistry.createError('DELIVERY_INTERACTIVE_REQUIRED'); };
  // A person waits for these answers, so a full service is asked again like every other request of theirs; the two watches below repeat by themselves.
  const patient = busyRetrying(ports.readPolicy, ports.wait, ports.attempt), confirm = runtimeTargetQueueTerminal(patient, interactive);
  return { sensitiveDelivery: sensitiveDeliveryClient(patient, interactive), workRunsAgain: configuredWorkRunsAgain, deliveryQueue: createRuntimeQueueSubmission(ports), permitDeliveryQueue: permitDeliveryClient(ports.attempt, interactive), waitingDeliveries: waitingDeliveriesClient(ports.attempt, interactive),
    // Presentation only. Keep a bounded window of opaque notice keys beside this person's saved terminal sessions.
    async unseenOrders(scopeId: string, keys: readonly string[]) {
      const config = await loadComposedConfig(projectRoot, { ...options, heal: false });
      if (!readTerminalConfig(config as Record<string, unknown>).persistHistory) return keys;
      const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
      const { issuer, subject } = readLocalOsIdentity(), owner = sha256(JSON.stringify([issuer, subject, scopeId]));
      const path = join(await prepareProductDirectory(config.productLayout, 'terminalSessions'), 'orders-v1-' + owner);
      const limit = waitingMax * Buffer.byteLength(owner + '\n'), before = await readPrivateFile(path, limit, { mode: 'exact0600' });
      const known = (before?.toString() ?? '').split('\n').filter(value => /^[a-f0-9]{64}$/u.test(value));
      const fresh = keys.filter(key => !known.includes(sha256(key)));
      if (fresh.length) {
        const bytes = Buffer.from([...fresh.map(sha256), ...known].slice(0, waitingMax).join('\n'));
        await writePinnedFile(path, bytes, undefined, current => !!before && current.equals(before), undefined, limit);
      }
      return fresh;
    },
    askDelivery: deliveryAskClient({ carriesPermit: part => configuredRunCarriesPermit(projectRoot, part, options), carries: part => configuredDeliveryCarries(projectRoot, part, options), queued: async () => Boolean((await loadComposedConfig(projectRoot, { ...options, heal: false })).execution?.workTargets?.targets[0]), interactive, direct: (part, ask) => recordDirectDeliveryAsked(projectRoot, part, options, ask), call: patient }),
    confirmDeliveryQueue: (query: Parameters<typeof confirm>[0], ask: Parameters<typeof confirm>[1]) => confirm(query, async view => {
      await interactive(); const said = await ask(view); if (said === 'yes' || said === 'no') await interactive(); return said;
    }) };
}
