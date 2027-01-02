import { loadComposedConfig } from '#composition/core/root/index.js';
import { access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { isCodedError, ErrorRegistry, setupInitStep, CONFIG_ENVIRONMENT_KEYS, serviceEnvironment, getConfigKnownSecrets, prepareProductDirectory, prepareProductFile, prepareProductCompanionPath, productResourcePath, detectServiceManager, serviceManagerRestartCommand, SERVICE_MANAGER_QUERY_BOUNDS, type ServiceManagerUnit, type ConfigLoadOptions } from '#platform/index.js';
import { checkWorkTargetPath, launchDetachedRuntimeService, acquireLedgerLock, DOCKER_CLIENT_ENV_NAMES, mcpEnvironmentNames, nativeHomeOverrideNames, readTerminalShellConfig, querySystemdMainPid, openTerminalHistoryFile, openTerminalSessionStore, readTerminalConfig, readLocalOsIdentity, runtimeSocketHealable } from '#adapters/index.js';
import { randomUUID } from 'node:crypto';
import { createConfiguredRuntimeClient } from '#composition/core/runtime-service/index.js';
import { grantedMainSecretNames } from '#composition/core/secrets/index.js';
import { RUNTIME_SERVICE_AUTOSTART_ENV, awaitRuntimeServiceStart, awaitRuntimeServiceRestart, describeRuntimeServiceWithin, runtimeServiceReadiness as readiness, runtimeMonotonicDeadline as monotonicDeadline, runtimeDeadlineSignal as within,
  type RuntimeTurnWait, type RuntimeServiceReadiness, type LifecycleDeadline, type RuntimeStartable } from '#engine/index.js';
export type { RuntimeServiceReadiness } from '#engine/index.js';
const POLL_MS = 150;
const ENTRY = fileURLToPath(new URL('./entry.js', import.meta.url));
async function lifecycleDeadline(projectRoot: string, options: ConfigLoadOptions) {
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false });
  return monotonicDeadline(readTerminalConfig(config as Record<string, unknown>).serviceStartTimeoutMs);
}
const describeWithin = (client: ReturnType<typeof createConfiguredRuntimeClient>, deadline: LifecycleDeadline, startable?: RuntimeStartable,
  versions: 'window' | 'current' | 'named' = 'window') => describeRuntimeServiceWithin(signal => client.describeService(signal, versions), deadline, startable);
/** RESTART-HUNT (LAW-AUDIT-2): a describe's `parent-mode` refusal is a state the service start heals only when the read-only adapter predicate agrees. */ const startableFor = (projectRoot: string, options: ConfigLoadOptions): RuntimeStartable => async error => isCodedError(error, 'LOCAL_RUNTIME_ENDPOINT_UNSAFE') && (error as { params?: Record<string, unknown> }).params?.['reason'] === 'parent-mode' && await runtimeSocketHealable((await loadComposedConfig(projectRoot, { ...options, heal: false })).productLayout);
/**
 * A6-3 (owner 2026-11-08, alpha.63.2): the service starts with an explicit environment, never the terminal's whole one: the service base, the
 * configured agent markers (a service started from an agent keeps that floor), the Docker client and native CLI home names, the names config fields
 * read, the agent shell's configured `terminal.shell.environment` names, the names the person granted this project's main vault, the `${VAR}` names
 * the person's own MCP servers read, and every secret name the global configuration references (the environment secret store reads them; a reference added later needs a restart). A failing
 * second load keeps only the base and markers: the service then reports the unresolved reference itself.
 */
async function runtimeServiceEnvironment(projectRoot: string, options: ConfigLoadOptions, config: unknown) {
  const names = new Set<string>([...((config as { cli?: { agentEnvironment?: readonly string[] } }).cli?.agentEnvironment ?? []), ...DOCKER_CLIENT_ENV_NAMES,
    ...nativeHomeOverrideNames(), ...CONFIG_ENVIRONMENT_KEYS, ...readTerminalShellConfig(config as Record<string, unknown>).environment, ...await grantedMainSecretNames(projectRoot, options),
    ...await mcpEnvironmentNames(projectRoot, options.env ?? process.env)]);
  await loadComposedConfig(projectRoot, { ...options, force: true, heal: false, onWarning: () => {}, secretResolver: async name => { names.add(name); return undefined; } }).catch(() => undefined);
  return serviceEnvironment(options.env ?? process.env, names);
}
/**
 * Owner 2026-09-23: the interactive terminal starts the local runtime service when none is running, as a detached
 * `runtime serve` of the same executable that keeps running after the terminal exits. An existing service is reused.
 * Readiness is proven only by a successful describe on the configured endpoint; one monotonic budget
 * (`terminal.serviceStartTimeoutMs`, or the caller's remaining one) covers the first describe, the launch and readiness.
 * The launch is reported as ours only when the answering service's process is the one launched.
 */
export async function ensureConfiguredRuntimeService(projectRoot: string, options: ConfigLoadOptions = {},
  launch = launchDetachedRuntimeService, entry = ENTRY, budget?: LifecycleDeadline, autoStarted = true, versions: 'window' | 'current' | 'named' = 'window'): Promise<RuntimeServiceReadiness> {
  const client = createConfiguredRuntimeClient(projectRoot, options);
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false });
  const deadline = budget ?? monotonicDeadline(readTerminalConfig(config as Record<string, unknown>).serviceStartTimeoutMs);
  const startable = startableFor(projectRoot, options), describe = () => describeWithin(client, deadline, startable, versions), first = await describe();
  if (first.descriptor) return readiness('connected', first.descriptor, null, null);
  await checkWorkTargetPath(projectRoot, config.execution);
  const logPath = await prepareProductFile(config.productLayout, 'runtimeLog');
  try { await access(entry); } catch { throw ErrorRegistry.createError('RUNTIME_AUTOSTART_FAILED', { params: { log: logPath } }); }
  const env = await runtimeServiceEnvironment(projectRoot, options, config);
  delete env[RUNTIME_SERVICE_AUTOSTART_ENV];
  if (autoStarted) env[RUNTIME_SERVICE_AUTOSTART_ENV] = '1';
  const { pid } = await launch({ executable: process.execPath, entry, cwd: projectRoot, logPath, env })
    .catch(async () => { await describe(); throw ErrorRegistry.createError('RUNTIME_AUTOSTART_FAILED', { params: { log: logPath } }); });
  return awaitRuntimeServiceStart(deadline, pid, logPath, { describe, wait: delay, pollMs: POLL_MS });
}
/** A CLI call that needs the service (run create): before it is sent, the service is made sure of as the terminal does at open
 * (`terminal.autostartService`: a describe, and a start as auto-started with the same idle stop only when none answers). The call is sent
 * once; any refusal it gets, LOCAL_RUNTIME_UNAVAILABLE included, is its own and is never sent again. A start that fails while the
 * cancellation settings the service refuses without are missing names the setup step for the call's scope (acceptance walk A3). */
export async function withConfiguredRuntimeService<T>(projectRoot: string, options: ConfigLoadOptions, call: () => Promise<T>,
  start: () => Promise<unknown> = () => ensureConfiguredRuntimeService(projectRoot, options), scopeId?: string): Promise<T> {
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false });
  if ((config as { terminal?: { autostartService?: unknown } }).terminal?.autostartService !== false) await start().catch(async (error: unknown) => {
    if (!isCodedError(error, 'RUNTIME_AUTOSTART_FAILED') || (config.cancellation && config.cancellationRuntime)) throw error;
    throw ErrorRegistry.createError('RUNTIME_AUTOSTART_FAILED', { params: { ...(error as { params?: Record<string, unknown> }).params,
      init: await setupInitStep(config.productLayout, scopeId ?? (config as { terminal?: { scopeId?: string } }).terminal?.scopeId) } });
  });
  return await call();
}
/** Governed stop of this project's service without hand-written command fields: the durable command is built from the
 * live descriptor with a fresh command id. Without an identity it cannot be stopped this way. Describe and shutdown share one monotonic budget; running out is an unknown outcome (the command may still be admitted),
 * never proof of stop and never permission to replace the service (Astra 2054 R2). `inspected`: the instance the caller checked (its manager, its running
 * work); when another one answers now, nothing is stopped. */
export async function stopConfiguredRuntimeService(projectRoot: string, options: ConfigLoadOptions = {}, reason = 'operator stop',
  budget?: LifecycleDeadline, inspected?: string) {
  const deadline = budget ?? await lifecycleDeadline(projectRoot, options);
  const client = createConfiguredRuntimeClient(projectRoot, options);
  const descriptor = await client.describeService(within(deadline));
  if (inspected !== undefined && descriptor.instanceId !== inspected) throw ErrorRegistry.createError('SERVICE_SHUTDOWN_INSTANCE');
  if (!descriptor.shutdownAvailable) throw ErrorRegistry.createError('RUNTIME_SHUTDOWN_UNAVAILABLE');
  const command = { schemaVersion: 1 as const, commandId: randomUUID(), serviceId: descriptor.identity.serviceId,
    instanceId: descriptor.instanceId, reason };
  return { command, autoStarted: descriptor.autoStarted === true, result: await client.shutdownService(command, within(deadline)) };
}
/** CI-108: manager-run means the service process IS its unit's main process, as systemd reports it (bounded); its control group alone only names a candidate. */
export const managerRunning = (pid: number | undefined) => detectServiceManager(pid, unit => querySystemdMainPid(unit, SERVICE_MANAGER_QUERY_BOUNDS));
async function ledgerReleased(config: Awaited<ReturnType<typeof loadComposedConfig>>) {
  const path = await prepareProductCompanionPath(config.productLayout, 'ledger', '-lock');
  try { acquireLedgerLock(path).release(); return true; } catch (error) { if (isCodedError(error, 'LOCAL_RUNTIME_ALREADY_RUNNING')) return false; throw error; }
}
/** Watch for the replacement without restarting a deliberately stopped service. Only the person's continue key can allow autostart. */
export async function reconnectConfiguredChat(projectRoot: string, options: ConfigLoadOptions, signal: AbortSignal, requested: () => boolean, entry = ENTRY) {
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false });
  const deadline = await lifecycleDeadline(projectRoot, options), client = createConfiguredRuntimeClient(projectRoot, options);
  const auto = readTerminalConfig(config as Record<string, unknown>).autostartService;
  let connected: Awaited<ReturnType<typeof client.describeService>> | undefined;
  return awaitRuntimeServiceRestart(deadline, null, {
    describe: async () => {
      signal.throwIfAborted();
      return connected = await client.describeService(AbortSignal.any([signal, within(deadline)]), 'named');
    },
    released: () => auto && requested() ? ledgerReleased(config) : Promise.resolve(false),
    start: async () => {
      signal.throwIfAborted();
      return connected ? readiness('connected', connected, null, null)
        : ensureConfiguredRuntimeService(projectRoot, options, undefined, entry, deadline, true, 'named');
    },
    wait: ms => delay(ms, undefined, { signal }), pollMs: POLL_MS,
    pending: () => ErrorRegistry.createError('LOCAL_RUNTIME_UNAVAILABLE'),
  });
}
/** Stop the running service through governed shutdown, wait until it has ended, then start the current build. Three monotonic budgets: the stop and
 * the start each have the lifecycle one, the wait between them the service's own shutdown grace on top of it (work it still runs is awaited, never
 * killed). A new service is launched only once the old one's ledger custody is free: it is tried and let go, never taken from a holder. A service of an older protocol that another terminal
 * started meanwhile is refused by its version (`named`), never reported as this restart. */
export async function restartConfiguredRuntimeService(projectRoot: string, options: ConfigLoadOptions = {},
  launch = launchDetachedRuntimeService, entry = ENTRY, managerOf: (pid: number | undefined) => Promise<ServiceManagerUnit | null> = managerRunning, inspected?: string | null, onTurnWait?: (event: RuntimeTurnWait) => void): Promise<RuntimeServiceReadiness> {
  const deadline = await lifecycleDeadline(projectRoot, options), client = createConfiguredRuntimeClient(projectRoot, options), startable = startableFor(projectRoot, options), first = await describeWithin(client, deadline, startable);
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false }), startMs = readTerminalConfig(config as Record<string, unknown>).serviceStartTimeoutMs, waitMs = (graceMs: number) => 2 * graceMs + startMs;
  const start = (autoStarted: boolean) => ensureConfiguredRuntimeService(projectRoot, options, launch, entry, undefined, autoStarted, 'named');
  const released = () => ledgerReleased(config);
  const startOnceEnded = (stopped: string | null, autoStarted: boolean, graceMs = config.service.shutdownGraceMs, budget = monotonicDeadline(waitMs(graceMs))) => awaitRuntimeServiceRestart(budget, stopped, {
    // Each question gets the time left, at most one lifecycle budget (a long grace would exceed a timer's range).
    describe: () => client.describeService(AbortSignal.timeout(Math.max(1, Math.ceil(Math.min(startMs, budget.remaining()))))), released, start: () => start(autoStarted), startable, wait: delay, pollMs: POLL_MS,
    pending: () => ErrorRegistry.createError('RUNTIME_RESTART_STILL_STOPPING', { params: { log: productResourcePath(config.productLayout, 'runtimeLog') } }) });
  if (!first.descriptor) return await released() ? start(true) : startOnceEnded(null, true); // BeUser M-09: absent (positive evidence) → started like the autostart, no origin to carry on; one that is still stopping is waited for
  if (inspected !== undefined && inspected !== first.descriptor.instanceId) throw ErrorRegistry.createError('SERVICE_SHUTDOWN_INSTANCE');
  const managed = await managerOf(first.descriptor.processId); // a service its manager runs is restarted by that manager (stopping it here would race a second launch)
  if (managed) throw ErrorRegistry.createError('RUNTIME_SERVICE_EXTERNALLY_MANAGED', { params: { command: serviceManagerRestartCommand(managed) } });
  await checkWorkTargetPath(projectRoot, config.execution);
  const stopped = await stopConfiguredRuntimeService(projectRoot, options, 'managed restart onto the current build and configuration', deadline, first.descriptor.instanceId);
  if (stopped.result.waiting) onTurnWait?.(stopped.result.waiting);
  // The old service keeps the grace it started with: a shorter one configured since then must not end the wait for it.
  return startOnceEnded(first.descriptor.instanceId, stopped.autoStarted, Math.max(config.service.shutdownGraceMs, stopped.result.graceMs ?? 0));
}
/** The interactive terminal's composer history for this project, or null when disabled in `terminal.persistHistory`.
 * Entries that carried pasted content are not stored (only the visible line would survive, as a chip label). */
export async function openConfiguredTerminalHistory(projectRoot: string, options: ConfigLoadOptions = {}) {
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false });
  if (!readTerminalConfig(config as Record<string, unknown>).persistHistory) return null;
  const file = openTerminalHistoryFile(await prepareProductFile(config.productLayout, 'terminalHistory'));
  return Object.freeze({
    load: () => file.load(),
    append: async (entry: { readonly text: string; readonly pastes: readonly unknown[] }) => { if (entry.pastes.length === 0) await file.append(entry); },
  });
}
/** Conversation snapshots for `/resume` (T-L5c): the same owner switch as the composer history; null when it is off. */
export async function openConfiguredTerminalSessions(projectRoot: string, options: ConfigLoadOptions = {}, folder = '') {
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false });
  if (!readTerminalConfig(config as Record<string, unknown>).persistHistory) return null;
  const store = openTerminalSessionStore(await prepareProductDirectory(config.productLayout, 'terminalSessions'), undefined, getConfigKnownSecrets(config));
  const { issuer, subject } = readLocalOsIdentity(), origin = { schemaVersion: 1 as const, principal: { issuer, subject }, folder };
  return Object.freeze({
    save: (snapshot: Parameters<typeof store.save>[0]) => store.save(snapshot, origin),
    list: (scopeId: string, filter?: { readonly allFolders?: boolean }) => store.list(scopeId, { principal: origin.principal, folder, allFolders: filter?.allFolders === true }),
    load: store.load, rename: store.rename,
  });
}
