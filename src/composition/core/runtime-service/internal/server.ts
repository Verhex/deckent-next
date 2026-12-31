import { createTargetQueueHost } from './queue-host.js';
import { pacedServiceWaits } from './paced-waits.js';
import { checkpointConfiguredAudit, signRefusalTarget } from '#composition/core/audit/index.js';
import { withRunProgressionObservation, withRunProgressionSession, AuditCheckpointMonitor, requireAuthorityWitness, type AuditServiceStatus, isRuntimeServiceQueueOperation, RUNTIME_SERVICE_SCHEMA_VERSION, expireOrphanedToolCallApprovals, isRuntimeServiceScratchOperation, isRuntimeServiceSecretOperation, runtimeServiceErrorParams, ModelInvocationControllers, runtimeServiceModelOwnerId, RuntimeServiceLifecycle, classifyRuntimeServiceOperation, isRuntimeServiceEffectOperation, isRuntimeServicePermissionModeOperation, runtimeServiceDescriptorSchema, runtimeServiceDescriptionInputSchema, serviceInstanceSchema, ServiceShutdownError, RuntimeServiceIdlePolicy, type RuntimeServiceIdleOptions, RUNTIME_SERVICE_AUTOSTART_ENV, restartConfigDigest, isRuntimeServiceDesktopOperation, type RuntimeTurnWait, type ShutdownAdmission, type RuntimeServiceDrainResult } from '#engine/index.js';
import { withLocalPrincipalChannel, acquireLocalRuntimeSocketGuard, openServiceLedgerAnchor, LocalRuntimeSocketError, prepareRuntimeSocket, upgradeExistingProductLedger, validateExecutionSupervisorProfile, type LedgerUpgrade, type LocalRuntimeSocketGuard, openSqliteAgentTurnStore, openSqliteApprovalStore, openLocalIntegrityAuthority, createScratchActivity, readTerminalScratchConfig, resolveGitWorkTarget, startScratchSweeper, sweepScratch, createRuntimeWorkspaceFileHost, sweepFullPreviews, type HttpFetchTransport, type ScratchSweepResult, type ShellSandboxFactory } from '#adapters/index.js';
import { prepareScheduledBackup, startBackupSchedule, type BackupScheduleObserver } from '#composition/core/backup/index.js';
import { loadComposedConfig, settleStoreAudits } from '#composition/core/root/index.js';
import { executeRuntimeApproval } from './approvals.js';
import { prepareConfiguredRunRuntime, createConfiguredRunSession, type RunProgressionObserver } from '#composition/core/run-progression/index.js';
import { socketOptions } from './socket-options.js';
import { configuredServiceShutdown } from './shutdown.js';
import { randomUUID } from 'node:crypto';
import { queryDelegatedUserServiceMainPid, prepareNativeWorkerObservation } from '#adapters/index.js';
import { detectServiceManager, SERVICE_MANAGER_QUERY_BOUNDS } from '#platform/index.js';
import { setTimeout as wait } from 'node:timers/promises';
import { PACKAGE_VERSION, turnWaitText, ErrorRegistry, setupInitStep, reportQueryError, getConfigKnownSecrets, resolveLocale, type DeckentError, inspectProductFile, ManagedFileError, readRunningBuild, productResourcePath, prepareProductCompanionPath, prepareProductDirectory, type ConfigLoadOptions, type TrustedClock, assertNoUninstallHold, assertNotRetired } from '#platform/index.js';
import { prepareConfiguredCancellationRuntime, prepareConfiguredReconciliationRuntime, prepareConfiguredModelCancellationRuntime, type ConfiguredReconciliationRuntimeObserver, type ConfiguredCancellationRuntimeObserver, type ConfiguredModelCancellationRuntimeObserver } from '#composition/core/runtime/index.js';
import { errorCauseCodes, queryFailure } from '#composition/core/query-errors/index.js';
import { releaseSettledModelSlots } from '#composition/core/model-invocation/index.js';
import { loadConfiguredInstallationIdentity, loadConfiguredProjectIdentity, personWitness, registerConfiguredScopesAtStart, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { startApprovedRunProposal, sweepConfiguredAttemptCustody, sweepConfiguredRunBases } from '#composition/core/runs/index.js';
import { releaseConfiguredPreflightProbes } from '#composition/core/execution/index.js';
import { startFamilyFollow } from '#composition/core/model-activation/index.js';
import { startToolchainRefresh, type ToolchainRefreshDependencies, type ToolchainRefreshObserver } from '#composition/core/toolchains/index.js';
import { executeConfiguredRuntimeOperation } from './operations.js';
import { executeConfiguredRuntimeModelOperation } from './model-invocation.js';
import { executeConfiguredRuntimeProviderSpendOperation } from './provider-spend.js';
import { executeConfiguredRuntimeChatTurnOperation, openTurnCard, type ActiveTurns } from './chat-turn.js';
import { createConfiguredNativeChatRuntime, createRuntimeChatTurnHost, scratchResource, type AgentProposalViews, type CreateChatOperations, type CreateServiceSameTurnPlanning, type PlanServiceRun } from '#composition/core/agent-turn/index.js';
import { executeConfiguredRuntimeWorkspaceFileOperation } from './workspace-files.js';
import { executeConfiguredRuntimeEffectOperation } from './effect-operations.js';
import { executeConfiguredRuntimePermissionModeOperation } from './permission-mode.js';
import { executeConfiguredRuntimeSecretOperation } from './secret.js';
import { admitGlobalFolder } from './global-folder.js';
import { upgradeProposalPolicyAtStart } from './proposal-policy.js';
import { createSurfaceSubscriptions, inspectConfiguredPeerWorkers, listPeerRuns, listConfiguredProjects } from './desktop.js';
export interface ConfiguredRuntimeServiceObserver extends ConfiguredCancellationRuntimeObserver, ToolchainRefreshObserver, BackupScheduleObserver {
  onFamilyFollow?(event: { scopeId: string; channelId: string; modelId: string; previous: string }): void | Promise<void>;

  onAuditIntegrity?(status: AuditServiceStatus): void | Promise<void>;
  onQueryFailure?(event: { readonly code: string; readonly diagnosticId: string; readonly detail: string }): void | Promise<void>;
  onRunProgression?: RunProgressionObserver['onRun'];
  onRunProgressionError?: RunProgressionObserver['onError'];
  onReconciliationPage?: ConfiguredReconciliationRuntimeObserver['onPage'];
  onReconciliationError?: ConfiguredReconciliationRuntimeObserver['onError'];
  onModelCancellationPage?: ConfiguredModelCancellationRuntimeObserver['onPage'];
  onModelCancellationError?: ConfiguredModelCancellationRuntimeObserver['onError'];
  onLedgerUpgraded?(upgrade: LedgerUpgrade): void | Promise<void>; /** RESTART-HUNT: the start re-created its own empty runtime-socket directory 0700. */ onRuntimeSocketHealed?(event: { readonly reason: 'parent-mode' }): void | Promise<void>;
  /** B6: a same-turn plan ended unsettled: turn and invocation ids and the recorded refusal reason, never model content. */
  onSameTurnRefused?(event: Readonly<{ turnId: string; invocationId: string | null; reason: string | null }>): void | Promise<void>;
  onTurnWait?(event: RuntimeTurnWait): void | Promise<void>;
  /** K6 = A: an automatically started service found itself idle for `afterMs` and begins its governed stop. */ onIdleShutdown?(event: { readonly afterMs: number }): void | Promise<void>;
  /** Close turns left by a stopped service as interrupted; report damaged rows without closing them. */ onAgentTurnsInterrupted?(result: { readonly interrupted: number; readonly corrupt: readonly { readonly scopeId: string; readonly turnId: string }[] }): void | Promise<void>;
  /** Pending tool-call approvals of turns no longer running, closed as expired at this start; `failed` counts records not verified or not closed; `keyUnavailable`: the integrity key could not be opened, so nothing was closed. */ onToolCallApprovalsExpired?(result: { readonly expired: number; readonly failed: number; readonly keyUnavailable: boolean }): void | Promise<void>;
  /** INFLIGHT-FIX/FIX-2143-SLOTS: settle ended-instance calls unknown and release settled slots; unverifiable records stay untouched. */ onModelAllocationSlotsReleased?(result: Awaited<ReturnType<typeof releaseSettledModelSlots>>): void | Promise<void>;
  /** Scratch areas unused past retention removed at start and by the running service's periodic sweep (SCR-A S4). */ onScratchSwept?(result: ScratchSweepResult): void | Promise<void>;
  /** REVISE 2691: labelled environment-probe containers of this installation removed at start (or not provable). */ onPreflightProbesSwept?(result: Readonly<{ removed: number; unsettled: readonly string[]; unlisted?: true; released?: number; held?: readonly string[]; settlementFailed?: readonly Readonly<{ probes: readonly string[]; code?: string }>[] }>): void | Promise<void>;
  /** EXEC-RELEASE: attempts with a verified retained patch, released or held (typed) under the same custody at start. */ onAttemptCustodySwept?(result: Awaited<ReturnType<typeof sweepConfiguredAttemptCustody>>): void | Promise<void>;
}
/** LEDGER-SINGLETON (Astra 2054 R1): backup/upgrade under ledger and endpoint custody before accepting connections. */ async function upgradeLedgerAtStart(config: Awaited<ReturnType<typeof loadComposedConfig>>, observer: ConfiguredRuntimeServiceObserver, options: ConfigLoadOptions) {
  let path: string;
  try { path = await inspectProductFile(config.productLayout, 'ledger', ['-wal', '-shm', '-journal']); }
  catch (error) { if (error instanceof ManagedFileError && error.code === 'MANAGED_FILE_MISSING') return undefined; throw error; }
  const upgrade = await upgradeExistingProductLedger(path, config.storage.sqlite, await prepareProductDirectory(config.productLayout, 'ledgerBackups'),
    new Date(), { validate: validateExecutionSupervisorProfile }, config.company.id, await loadConfiguredInstallationIdentity(config.projectRoot, options).then(identity => identity.status === 'available' ? identity.value : undefined));
  if (upgrade) await observer.onLedgerUpgraded?.(upgrade);
  return path;
}
/** R6: the service's lifetime ledger connection (adapter `openServiceLedgerAnchor`), opened after the start-time upgrade or when a writer first makes the ledger available; closed with the service's work, or when the start fails. */ type LedgerAnchor = { db?: ReturnType<typeof openServiceLedgerAnchor> };
const closeAnchor = (anchor: LedgerAnchor) => { const db = anchor.db; delete anchor.db; db?.close(); };
/** Interrupt abandoned turns only under ledger custody; a second start cannot close a live service's turns. */ async function interruptAgentTurnsAtStart(config: Awaited<ReturnType<typeof loadComposedConfig>>, observer: ConfiguredRuntimeServiceObserver, custodyId: string, options: ConfigLoadOptions) {
  let path: string;
  try { path = await inspectProductFile(config.productLayout, 'ledger', ['-wal', '-shm', '-journal']); }
  catch (error) { if (error instanceof ManagedFileError && error.code === 'MANAGED_FILE_MISSING') return; throw error; }
  const store = await openSqliteAgentTurnStore(path, config.storage.sqlite, 'forbid');
  try {
    const result = await store.interruptRunning(Date.now(), resolveLocale(undefined, options.env ?? process.env, config.language));
    if (result.interrupted || result.corrupt.length) await observer.onAgentTurnsInterrupted?.(result);
  } finally { store.close(); }
  /* FIX-2143-SLOTS/INFLIGHT-FIX (Astra 2145 R1): settle this custody's abandoned calls and release settled slots; leave other open calls intact. */ const slots = await releaseSettledModelSlots(path, config.storage.sqlite, custodyId);
  if (slots.released || slots.settled || slots.inconsistent.length || slots.spend.released || slots.spend.inconsistent.length) await observer.onModelAllocationSlotsReleased?.(slots);
  /* Previews kept for approvals that were pending when the service stopped (none survives a restart). */ await sweepFullPreviews(config.productLayout);
  /* Their tool-call approvals can no longer permit anything: still-pending ones (a crash, or a close that failed) are closed now. */ const approvals = openSqliteApprovalStore(path, config.storage.sqlite);
  try {
    if (!approvals.store.pendingToolCalls(null, config.approvals.pageSize).length) return;
    /* The key already exists when such a request exists; a missing key is reported, never created here. */ const integrity = await openLocalIntegrityAuthority(config.productLayout, config.approvals.keyFile).catch(() => null);
    /* The sweep runs whether or not anyone observes it (Astra 2096 R1); the observer only reports its result. */ const result = integrity ? { ...expireOrphanedToolCallApprovals(approvals.store, integrity, config.approvals.pageSize), keyUnavailable: false }
      : { expired: 0, failed: 0, keyUnavailable: true };
    await observer.onToolCallApprovalsExpired?.(result);
  } finally { approvals.close(); }
}
/** Explicit local host. Only durable authorized shutdown intent may turn client completion into host shutdown. */ async function startService(projectRoot: string, observer: ConfiguredRuntimeServiceObserver,
  options: ConfigLoadOptions = {}, ports: RuntimeServicePorts = {}) {
  await loadConfiguredInstallationIdentity(projectRoot, options);
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false });
  /* Name every missing section: an absent config.json lacks both, and the catalog text interpolates `{missing}`. */ const missingCancellation = [...(config.cancellation ? [] : ['cancellation']), ...(config.cancellationRuntime ? [] : ['cancellationRuntime'])];
  if (missingCancellation.length) throw ErrorRegistry.createError('CANCELLATION_NOT_CONFIGURED', { params: { missing: missingCancellation.join(', '),
    init: await setupInitStep(config.productLayout, (config.terminal as { scopeId?: string } | undefined)?.scopeId) } });
  await resolveGitWorkTarget(projectRoot, config.execution, config.productLayout); // WORK-TARGETS: typed refusal before any custody or write
  const endpoint = await prepareRuntimeSocket(config.productLayout, true, reason => { void Promise.resolve(observer.onRuntimeSocketHealed?.({ reason })).catch(() => undefined); });
  /* LEDGER-SINGLETON (Astra 2054 R1): acquire ledger then endpoint custody before upgrade; hold through listener start. */ const guard = await acquireLocalRuntimeSocketGuard(socketOptions(config.service, endpoint), await prepareProductCompanionPath(config.productLayout, 'ledger', '-lock'), config.admission?.graph);
  const anchor: LedgerAnchor = {};
  try {
    await assertNoUninstallHold(config.productLayout.root); await assertNotRetired(config.productLayout.root);
    const service = config.resourceObservation.enabled && process.platform === 'linux'
      ? await detectServiceManager(process.pid, unit => queryDelegatedUserServiceMainPid(unit, SERVICE_MANAGER_QUERY_BOUNDS, options.env)) : null;
    const serviceOptions: ConfigLoadOptions & { readonly nativeResourceServiceUnit?: string } = {
      ...options, ...await prepareNativeWorkerObservation(service, config.resourceObservation.maxReadBytes),
    };
    return await startUnderCustody(projectRoot, observer, serviceOptions, config, guard, ports, anchor);
  }
  catch (error) { closeAnchor(anchor); await guard.release(); throw error; }
}
async function startUnderCustody(projectRoot: string, observer: ConfiguredRuntimeServiceObserver, options: ConfigLoadOptions,
  config: Awaited<ReturnType<typeof loadComposedConfig>>, guard: LocalRuntimeSocketGuard, ports: RuntimeServicePorts, anchor: LedgerAnchor) {
  await prepareScheduledBackup(projectRoot, options, observer);
  const ledger = await upgradeLedgerAtStart(config, observer, options);
  anchor.db = openServiceLedgerAnchor(ledger ?? productResourcePath(config.productLayout, 'ledger'), config.storage.sqlite, ledger ? 'now' : 'lazy');
  /* Owner S6: the v20 proposal rules on an installed first-run policy (once, audited); a failure is reported and never blocks the start. */ await upgradeProposalPolicyAtStart(config).catch(error => reportQueryError(queryFailure(error), async () => getConfigKnownSecrets(config), observer.onQueryFailure));
  /* H34 S1: the configured company and the installation's own scopes are registered under the same custody (first start). KAPANIS-KIMLIK-YARISI: the project identity's first publication is awaited here, before the listener: from a background page an incomplete stop's exit could cut it off. */ const scopes = await registerConfiguredScopesAtStart(config);
  /* A store decision taken while the older ledger waited for this upgrade: its record moves into the ledger once; until it does, the signed machine record keeps it. */ if (ledger) await settleStoreAudits(config, options, events => withScopeAudit({ config, layout: config.productLayout, path: () => inspectProductFile(config.productLayout, 'ledger', ['-wal', '-shm', '-journal']) },
    audit => { for (const event of events) audit.record(event); })).catch(error => reportQueryError(queryFailure(error), async () => getConfigKnownSecrets(config), observer.onQueryFailure));
  await loadConfiguredProjectIdentity(projectRoot, options, 'write');
  const installation = await loadConfiguredInstallationIdentity(projectRoot, options);
  const auditMonitor = new AuditCheckpointMonitor(() => checkpointConfiguredAudit(projectRoot, installation.status === 'available' ? installation.value.installationId : null, options),
    status => observer.onAuditIntegrity?.(status)); await auditMonitor.check();
  await interruptAgentTurnsAtStart(config, observer, guard.custodyId, options);
  const custody = await sweepConfiguredAttemptCustody(projectRoot, [...scopes?.pins.keys() ?? []], options); if (custody.length) await observer.onAttemptCustodySwept?.(custody); /* L1c: settled working-tree Run bases */ await sweepConfiguredRunBases(projectRoot, [...scopes?.pins.keys() ?? []], options).catch(() => null); /* REVISE 2691: no probe is live at a start; this installation's leftover probe containers are removed (proven) or reported. */ const probes = await releaseConfiguredPreflightProbes(projectRoot, options).catch(() => ({ removed: 0, unsettled: [], unlisted: true as const })); if (probes && (probes.removed || probes.unsettled.length || 'unlisted' in probes || ('released' in probes && (probes.released || probes.held.length)))) await observer.onPreflightProbesSwept?.(probes);
  /* SCR-A S4: under the same custody, scratch areas unused past retention (a restart leaves no turn running, so none is held). The one scratch custody of this service: start sweep, periodic sweep and turns claim and hold areas through it (Astra 2149). */ const scratchRoot = await scratchResource(config.productLayout), scratchLimits = readTerminalScratchConfig(config as unknown as Record<string, unknown>);
  const scratchActivity = createScratchActivity();
  const swept = scratchRoot ? await sweepScratch(scratchRoot, scratchLimits, Date.now(), scratchActivity) : null;
  if (swept && (swept.removedSessions || swept.unreadable)) await observer.onScratchSwept?.(swept);
  const runSession = createConfiguredRunSession(projectRoot, options);
  const paced = pacedServiceWaits(config, anchor);
  const preparedRecovery = await prepareConfiguredCancellationRuntime(projectRoot, observer, options, paced());
  const preparedReconciliation = await prepareConfiguredReconciliationRuntime(projectRoot, { onPage: (command, result) => observer.onReconciliationPage?.(command, result), onError: (command, error) => observer.onReconciliationError?.(command, error), }, options, scopes?.policyScopeIds ?? [], paced());
  const instanceId = randomUUID();
  const targetQueue = await createTargetQueueHost(projectRoot, instanceId, options, ports.deliveryRunIds); for (const error of await targetQueue.recover()) await reportQueryError(queryFailure(error), async () => getConfigKnownSecrets(config), observer.onQueryFailure);
  /* The send owner names this instance and the custody it holds: only a later start holding that custody proves its open calls ended. */ const modelHost = { ownerId: runtimeServiceModelOwnerId(guard.custodyId, instanceId), controllers: new ModelInvocationControllers(config.service.maxConcurrentExecutions),
    ...(ports.modelInvocationClock ? { clock: ports.modelInvocationClock } : {}) };
  const turns: ActiveTurns = new Map();
  const turnWait = (): RuntimeTurnWait => ({ count: turns.size, graceMs: config.service.shutdownGraceMs });
  const turnStop = new AbortController();
  const chatTurnHost = createRuntimeChatTurnHost(modelHost, turnStop.signal, scratchActivity, ports.fetchTransport, ports.shellSandboxes, config.mcp.maxServers,
    createConfiguredNativeChatRuntime(projectRoot, options),
    ports.planWork ? (...args) => withRunProgressionSession(runSession, () => ports.planWork!(...args)) : undefined,
    ports.proposalViews, ports.planSameTurn, signRefusalTarget, event => { void Promise.resolve(observer.onSameTurnRefused?.(event)).catch(() => undefined); }, ports.chatOperations, targetQueue.deliverySentence);
  const workspaceFiles = createRuntimeWorkspaceFileHost();
  const preparedModelCancellation = await prepareConfiguredModelCancellationRuntime(projectRoot, modelHost.controllers, { onPage: (command, result) => observer.onModelCancellationPage?.(command, result), onError: (command, error) => observer.onModelCancellationError?.(command, error), }, options, paced());
  const build = readRunningBuild();
  /* K6 = A: only a service the terminal started itself (launch marker) ever stops by idleness; a hand- or config-started one never does. */ const autoStarted = options.env?.[RUNTIME_SERVICE_AUTOSTART_ENV] === '1';
  const idle = new RuntimeServiceIdlePolicy({ autoStarted, afterMs: config.service.idleShutdown.afterMs, now: ports.idleClock?.now ?? (() => performance.now()),
    wait: ports.idleClock?.wait ?? (async (milliseconds, signal) => { try { await wait(milliseconds, undefined, { signal }); } catch (error) { if (!signal.aborted) throw error; } }) });
  const descriptor = runtimeServiceDescriptorSchema.parse({ schemaVersion: 1, instanceId, startedAt: Date.now(), release: PACKAGE_VERSION, limits: { responseMaxBytes: config.service.responseMaxBytes, headerTimeoutMs: config.service.headerTimeoutMs, responseTimeoutMs: config.service.responseTimeoutMs }, configDigest: restartConfigDigest(config as unknown as Record<string, unknown>),
    autoStarted, idleStopMs: idle.enabled ? config.service.idleShutdown.afterMs : null,
    shutdownAvailable: config.service.identity !== null, identity: config.service.identity, processId: process.pid,
    ...(build ? { build: { sourceTreeSha256: build.sourceTreeSha256, sourceCommit: build.sourceCommit } } : {}) });
  const shutdown = config.service.identity ? configuredServiceShutdown(config,
    serviceInstanceSchema.parse({ ...config.service.identity, instanceId })) : null;
  const remoteShutdowns = new Map<string, Promise<void>>(), reports = new Set<Promise<void>>();
  const controller = new AbortController();
  let recovery: Promise<void> = Promise.resolve();
  /* WORKER-AUTO-REFRESH: the background refresh started below; a stop waits for it (its build is ended by the controller's signal) so no refresh write lands after this service released its custody. */ let toolchainRefresh: Promise<void> = Promise.resolve();
  let backupSchedule: Promise<void> = Promise.resolve(), auditSchedule: Promise<void> = Promise.resolve(), queueSchedule: Promise<void> = Promise.resolve();
  const lifecycle = new RuntimeServiceLifecycle({ maxConcurrentRequests: config.service.maxConcurrentRequests, maxConcurrentExecutions: config.service.maxConcurrentExecutions, admissionWaitMs: config.service.admissionWaitMs }, () => {
    /* A scratch removal in flight, every MCP server the turns started (stdin closed, then SIGTERM/SIGKILL) and a toolchain refresh in flight end before the endpoint and ledger custody are released (finalize runs after this settles). */ turnStop.abort();
    return Promise.allSettled([recovery, scratchActivity.close(), chatTurnHost.mcp.close(), toolchainRefresh, backupSchedule, auditSchedule, queueSchedule]).then(([settled]) => { closeAnchor(anchor); if (settled.status === 'rejected') throw settled.reason; });
  }, {
    async wait(milliseconds, signal) { try { await wait(milliseconds, undefined, { signal }); } catch (error) { if (!signal.aborted) throw error; } },
  });
  const subscriptions = createSurfaceSubscriptions(projectRoot, config, options, controller.signal);
  const reportFailure = (failure: DeckentError) => reportQueryError(failure, async () => getConfigKnownSecrets(await loadComposedConfig(projectRoot, { ...options, heal: false })), observer.onQueryFailure);
  /* A person's delivery card that did not open says only that its question was not recorded; the log names why, in codes. Left out: the terminals' own
   * repeated look (`waiting`), and a missing work target, which is an answer: the client then records the question itself. */
  const reportLostAsk = async ({ operation, input }: Readonly<{ operation: string; input?: unknown }>, error: unknown, failure: DeckentError) => {
    if (operation !== 'challengeTargetQueue' || (input as { ask?: unknown } | null)?.ask === 'waiting' || ['QUERY_UNEXPECTED_FAILURE', 'QUEUE_WORK_TARGET_REQUIRED'].includes(failure.code)) return;
    await observer.onQueryFailure?.({ code: failure.code, diagnosticId: randomUUID(), detail: errorCauseCodes(error) });
  };
  /* A refused start after a person's yes is a job that did not move on: the same log line as any other, with its reason. */
  const reportStart = async (request: Parameters<typeof startApprovedRunProposal>[1]['request'], failure: DeckentError) => {
    await reportFailure(failure);
    await observer.onRunProgressionError?.('subject' in request && request.subject.kind === 'run-create' ? { scopeId: request.scopeId, runId: request.subject.runId } : null, failure);
  };
  const preparedRunRuntime = await prepareConfiguredRunRuntime(projectRoot, {
    ...(observer.onRunProgression ? { onRun: observer.onRunProgression } : {}),
    onError: async (query, failure, reconcile) => { await reportFailure(failure); await observer.onRunProgressionError?.(query, failure, reconcile); },
    onScopeSkipped: (note: DeckentError) => observer.onRunProgressionError?.(null, note),
  }, (work, onSlotWait) => lifecycle.admitExecution(() => idle.track(work), onSlotWait), options, runSession, descriptor.startedAt, paced());
  /* v33: `desktop` is a label on the host actor (never the MCP actor, never a person witness); its closed allow list is checked before anything else. */
  const server = await guard.start((request, peer, stream, turn, surface) => withLocalPrincipalChannel(request.channel === 'mcp' ? 'mcp' : undefined, () => withRunProgressionSession(runSession, () => withRunProgressionObservation(preparedRunRuntime, () => idle.track(async () => {
    try {
      if (request.channel === 'desktop' && !isRuntimeServiceDesktopOperation(request.operation)) throw ErrorRegistry.createError('RUNTIME_SERVICE_CHANNEL_REFUSED', { params: { operation: request.operation, channel: 'desktop' } });
      if (request.operation === 'describeService') {
        const result = await lifecycle.admitBounded(() => { runtimeServiceDescriptionInputSchema.parse(request.input); return descriptor; });
        return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result };
      }
      if (request.operation === 'shutdownService') {
        if (!shutdown) throw new ServiceShutdownError('SERVICE_SHUTDOWN_INVALID');
        const result = await lifecycle.admitBounded(() => shutdown.admit(request.input, peer));
        return { response: { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: turns.size ? { ...result, waiting: turnWait() } : result },
          afterResponseOrDisconnect: () => finishRemoteShutdown(result.admission) };
      }
      /* SEC-1 (A48-D5): an authority write needs the service-held witness of the peer process (its terminal and an unmarked launch environment under the fresh K3 floor), and the MCP actor never grants authority; refused before any store, audit record or secret is touched. */ const person = personWitness(projectRoot, options, peer);
      // A marked terminal (agent or CI launch marker at a real terminal) may only make its own mode stricter: one classification, the application judges the direction.
      const grade = request.operation === 'setPermissionMode' && request.channel !== 'mcp' ? await person.grade() : null;
      await requireAuthorityWitness(request.operation, request.channel === 'mcp' ? 'mcp' : undefined, grade === null ? person : { attest: async () => grade !== 'none' });
      if (controller.signal.aborted && request.operation === 'followSurfaceEvents') throw ErrorRegistry.createError('RUNTIME_SERVICE_STOPPING');
      /* A subscription holds no request slot for its lifetime (its own configured share) and ends at the stop signal, never awaited by the stop. */ if (request.operation === 'followSurfaceEvents') return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: await subscriptions.follow(request, surface) };
      const { request: admitted, options: selected } = await admitGlobalFolder(request, options, person);
      if (request.operation === 'checkGlobalFolder') return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: await lifecycle.admitBounded(() => runtimeServiceDescriptionInputSchema.parse(admitted.input)) };
      const approval = () => executeRuntimeApproval(projectRoot, admitted, peer, config.service.responseMaxBytes, selected, chatTurnHost.decisions, chatTurnHost.answers,
          record => startApprovedRunProposal(projectRoot, record, { ...options, signal: controller.signal }).catch(error => reportStart(record.request, queryFailure(error))).catch(() => undefined));
      if (controller.signal.aborted && openTurnCard(turns, admitted)) {
        const result = await lifecycle.admit(approval, 'turn-control');
        return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result };
      }
      const result = await lifecycle.admitBounded(() => request.operation === 'listProjects' ? listConfiguredProjects(projectRoot, admitted, config.service.responseMaxBytes, selected)
        : request.operation === 'listRuns' ? listPeerRuns(projectRoot, admitted, config.service.responseMaxBytes, selected, peer, () => lifecycle.hasConcurrentRequests)
        : request.operation === 'inspectWorkers' ? inspectConfiguredPeerWorkers(projectRoot, admitted, config.service.responseMaxBytes, selected)
        : request.operation === 'renewApproval' || request.operation === 'listApprovals' || request.operation === 'inspectApproval' || request.operation === 'decideApproval' || request.operation === 'clearSessionStanding'
        ? approval()
        : request.operation === 'inspectProviderSpendAccount' || request.operation === 'auditProviderSpendAccount' || request.operation === 'manageProviderSpend'
        ? executeConfiguredRuntimeProviderSpendOperation(projectRoot, admitted, peer, config.service.responseMaxBytes, selected)
        : request.operation === 'invokeModel' || request.operation === 'invokeModelStream' || request.operation === 'inspectModelInvocation' || request.operation === 'purgeModelInvocationContent' || request.operation === 'cancelModelInvocation'
          ? executeConfiguredRuntimeModelOperation(projectRoot, admitted, peer, config.service.responseMaxBytes, selected, modelHost, stream)
          : request.operation === 'chatTurn' || request.operation === 'cancelChatTurn' || request.operation === 'steerChatTurn'
          ? executeConfiguredRuntimeChatTurnOperation(projectRoot, admitted, peer, config.service.responseMaxBytes, selected, chatTurnHost, turn, turns)
          : request.operation === 'findWorkspaceFiles' || request.operation === 'attachWorkspaceFile' || isRuntimeServiceScratchOperation(request.operation)
          ? executeConfiguredRuntimeWorkspaceFileOperation(projectRoot, admitted, peer, config.service.responseMaxBytes, selected, workspaceFiles, turnStop.signal)
          : isRuntimeServiceEffectOperation(request.operation)
          ? executeConfiguredRuntimeEffectOperation(projectRoot, admitted, peer, config.service.responseMaxBytes, selected)
          : isRuntimeServicePermissionModeOperation(request.operation)
          ? executeConfiguredRuntimePermissionModeOperation(projectRoot, admitted, peer, config.service.responseMaxBytes, selected, grade === 'marked-terminal')
          : isRuntimeServiceSecretOperation(request.operation)
          ? executeConfiguredRuntimeSecretOperation(projectRoot, admitted, peer, config.service.responseMaxBytes, selected)
          : isRuntimeServiceQueueOperation(request.operation) ? targetQueue.execute(admitted, peer, config.service.responseMaxBytes)
          : executeConfiguredRuntimeOperation(projectRoot, admitted, selected, controller.signal), classifyRuntimeServiceOperation(request.operation));
      return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result };
    } catch (error) {
      const failure = queryFailure(error), report = Promise.all([reportFailure(failure), reportLostAsk(request, error, failure)]).then(() => undefined, () => undefined); reports.add(report); void report.then(() => reports.delete(report));
      const params = runtimeServiceErrorParams(failure.params);
      return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: false,
        error: { code: failure.code, category: failure.category, ...(params ? { params } : {}) } };
    }
  }))), peer, request.channel === 'desktop' ? 'desktop' : undefined));
  /* Started once the listener is up: a start that fails before leaves no sweep running after its custody is released. */ startScratchSweeper({ root: () => scratchResource(config.productLayout), limits: scratchLimits, active: scratchActivity, signal: turnStop.signal,
    onSweep: result => { void observer.onScratchSwept?.(result); } });
  /* WORKER-AUTO-REFRESH: never awaited by readiness; the controller's signal ends its interval timer and a running build when the service stops, and the stop waits for what is left (above). */ auditSchedule = auditMonitor.run(config.audit.checkpointIntervalMs, controller.signal,
    async (ms, signal) => { try { await wait(ms, undefined, { signal }); } catch (error) { if (!signal.aborted) throw error; } });
  queueSchedule = targetQueue.run(controller.signal, paced(), async error => { await reportFailure(queryFailure(error)); });
  backupSchedule = startBackupSchedule(projectRoot, options, controller.signal, observer);
  toolchainRefresh = Promise.allSettled([
    startToolchainRefresh(projectRoot, options, observer, controller.signal, ports.toolchainRefresh).done,
    startFamilyFollow(projectRoot, [...scopes?.pins.keys() ?? []], options, config.toolchains.update.intervalMs, controller.signal,
      event => observer.onFamilyFollow?.(event), event => observer.onQueryFailure?.({ ...event, code: ErrorRegistry.has(event.code) ? event.code : 'QUERY_UNEXPECTED_FAILURE' })),
  ]).then(() => undefined);
  let resolveDone!: () => void; let rejectDone!: (error: unknown) => void; let resolveSettled!: () => void; const settled = new Promise<void>(resolve => { resolveSettled = resolve; });
  const done = new Promise<void>((resolve, reject) => { resolveDone = resolve; rejectDone = reject; });
  void done.catch(() => undefined);
  let stopping: Promise<RuntimeServiceDrainResult> | null = null;
  let transportFailure: ReturnType<typeof queryFailure> | null = null;
  const drain = async () => {
    // Keep the turn socket and its tools alive. Other callers still get the typed STOPPING refusal.
    if (turns.size && !transportFailure) {
      const timer = new AbortController(), waiting = turnWait();
      void Promise.resolve().then(() => observer.onTurnWait?.(waiting)).catch(() => undefined);
      for (const { channel, language } of turns.values()) {
        const text = '\n' + turnWaitText(waiting, resolveLocale(language, options.env ?? process.env, config.language)) + '\n';
        if (channel.room() >= Buffer.byteLength(JSON.stringify({ kind: 'text', text }))) channel.emit({ kind: 'text', text });
      }
      try { await Promise.race([Promise.allSettled(turns.keys()), wait(config.service.shutdownGraceMs, undefined, { signal: timer.signal })]); }
      finally { timer.abort(); }
    }
    server.stopAccepting();
    const outcome = lifecycle.stop(config.service.shutdownGraceMs, () => server.dispose()).then(result => {
      /* Drop transport clients at the same deadline without aborting their admitted worker operations. */ if (result.state === 'incomplete') {
        server.disconnectClients();
        /* Fatal transport has no signal caller to observe stop()'s deadline result. Release the foreground host with an honest incomplete outcome, not an unbounded done wait. */ if (transportFailure) rejectDone(queryFailure(ErrorRegistry.createError('RUNTIME_SERVICE_SHUTDOWN_INCOMPLETE')));
      }
      return result;
    });
    /* Finalization shares the grace deadline. The guard remains until admitted work and recovery settle; `settled` reports that end on every outcome. */ const finished = lifecycle.whenSettled(); void finished.catch(() => undefined).then(() => Promise.allSettled([...remoteShutdowns.values(), ...reports])).then(() => resolveSettled());
    void finished.then(async () => { await Promise.all([...remoteShutdowns.values(), ...reports]); if (transportFailure) throw transportFailure; resolveDone(); })
      .catch(error => rejectDone(queryFailure(error)));
    return outcome;
  };
  const stop = () => {
    lifecycle.stopAdmission();
    controller.abort();
    // A request may already own its slot with its start microtask still pending.
    return stopping ??= Promise.resolve().then(drain);
  };
  const finishRemoteShutdown = (admission: ShutdownAdmission) => {
    if (!shutdown || remoteShutdowns.has(admission.command.commandId)) return;
    /* Register completion before stop starts. Host done must not outrun durable outcome publication. */ const completion = Promise.resolve().then(async () => {
      const result = await stop();
      await shutdown.recordOutcome(admission, result);
      if (result.state === 'incomplete') throw ErrorRegistry.createError('RUNTIME_SERVICE_SHUTDOWN_INCOMPLETE');
    });
    remoteShutdowns.set(admission.command.commandId, completion);
    void completion.catch(error => rejectDone(queryFailure(error)));
  };
  void server.termination.then(event => {
    if (event.reason !== 'requested') {
      transportFailure = queryFailure(new LocalRuntimeSocketError('LOCAL_RUNTIME_TRANSPORT'));
      void stop().catch(error => rejectDone(queryFailure(error)));
    }
  });
  const hostedRecovery = [
    preparedRunRuntime.run(controller.signal),
    preparedRecovery.run(controller.signal),
    preparedModelCancellation.run(controller.signal),
    preparedReconciliation.run(controller.signal),
  ];
  recovery = Promise.allSettled(hostedRecovery.map(work => work.catch(error => {
    controller.abort(); void stop().catch(() => undefined); throw error;
  }))).then(results => {
    const failed = results.find(result => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
  });
  void recovery.catch(() => { void stop().catch(() => undefined); });
  /* The idle stop is the ordinary governed stop (it waits recovery, the toolchain refresh and the scratch work); it records no shutdown admission. */ if (idle.enabled) void idle.run(controller.signal).then(async outcome => {
    if (outcome !== 'idle') return;
    await observer.onIdleShutdown?.({ afterMs: config.service.idleShutdown.afterMs! });
    await stop();
  }).catch(error => rejectDone(queryFailure(error)));
  /* `done` is the host outcome (rejects at the grace deadline); `settled` never rejects: after a stop, all service work and custody release ended. */ return Object.freeze({ endpoint: server.endpoint, layout: config.productLayout, done, settled, stop, get auditIntegrity() { return auditMonitor.status; } });
}
/** Code-only ports of an in-process service (never configuration or environment): `fetchTransport` defaults to the system transport, `shellSandboxes` to the shipped sandbox providers (S9 bubblewrap). */ interface RuntimeServicePorts { readonly fetchTransport?: HttpFetchTransport; readonly shellSandboxes?: ShellSandboxFactory; readonly toolchainRefresh?: ToolchainRefreshDependencies;
  /** One trusted clock for model tariff freshness, quote/send validation and durable invocation times (default: SystemTrustedClock). */ readonly modelInvocationClock?: TrustedClock;
  /** Clock and wait of the idle stop (default: monotonic clock and timer). */ readonly idleClock?: Pick<RuntimeServiceIdleOptions, 'now' | 'wait'>; /** alpha.64 B: the plan a chat turn's `propose_work` runs (absent: not offered). */ readonly planWork?: PlanServiceRun; readonly planSameTurn?: CreateServiceSameTurnPlanning;
  /** alpha.64 B/C: the proposal card and choice views (the CLI host lends them; composition never imports surfaces). */ readonly proposalViews?: () => Promise<AgentProposalViews>;
  /** Owner 379: the operations of the chat's `deckent` tool (absent: not offered). */ readonly chatOperations?: CreateChatOperations;
  readonly deliveryRunIds?: (scopeId: string, prefix: string | null) => Promise<readonly string[]> }
export async function startConfiguredRuntimeService(projectRoot: string, observer: ConfiguredRuntimeServiceObserver,
  options: ConfigLoadOptions = {}, ports: RuntimeServicePorts = {}) {
  try { return await startService(projectRoot, observer, options, ports); }
  catch (error) { throw queryFailure(error); }
}
