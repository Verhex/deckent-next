import { workSecretContext } from '#composition/core/secrets/index.js';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path'; import { constants } from 'node:fs'; import { open } from 'node:fs/promises';
import { prepareProductDirectory, productResourcePath, ErrorRegistry, headlessDiagnosticIdentifier, getConfigKnownSecrets, jsonRecordDirectory, pathsShareTree, relativeInside, resolveLocale, t, type ConfigLoadOptions, type ProductLayout, type ProductResource } from '#platform/index.js';
import { RunError, attemptIdentitySchema, environmentRequirementsSchema, type AttemptIdentity, type RunSnapshot } from '#domain/index.js';
import { openSqliteAgentCatalogStore, DockerSupervisor, GitWorkspaceBroker, GitRunWorkspaceProvider, FileArtifactStore, HubArtifactCache, openSqliteHubClientStore, openSqliteAttemptStore, resolveGitWorkTarget,
  resolveDockerTaskProfile, resolveDockerReadOnlyMounts, readLocalNativeCredential, openNativeConnection, openSealedNativeInput, scanWorkerTree, workerTreeViews, openSqliteAuditStore, openLocalIntegrityAuthority,
  gitQueueCandidateSource, captureWorkingTreeBase, workerTreeDenied, applyAcceptedPredecessorPatches, assertSiwcWorkerLaunchable, SiwcWorkerSupervisor, siwcWorkerTurn, openWorkerEventSink, selectWorkTarget, closeAndSealAttemptWorkerEvents, recordUnreachedWorkerEventSeal, nativeCodingEnvironmentProbes, nativeProjectionDispatch, nativeDockerSubscriptionRefusal, type WorkerEventSealing } from '#adapters/index.js';
import { handoffAgent, pinnedTaskAgent, assertAttemptPackageInput, reopenAttemptPackage, scanPackageSecrets, type PackageSecretSnapshot, verifiedPrincipal, authenticate, skillFilesRefusal, selectedHubSkillFiles, AuditApplication, workerTreeRefusalEvent, enforceAdmittedWorkerTreeGate, DispatchApplication, DispatchPolicyAuthorization, RunWorkspaceAcquisitionApplication, TaskStartApplication,
  RunStoreError, DispatchError, DispatchPreparationGuard, HandoffError, recordHandoffRefusal, recordAttemptClosure, classifyLaunchRefusal, prepareOpenedTaskStart as prepareTaskStart, withheldBaseStart, withheldBaseEvent, workingTreeSource, WORKER_TREE_SHOWN_PATHS, recordAttemptHandoffStart, workTargetAttemptAuthorization, assertTaskEnvironment, environmentProbeRegistry } from '#engine/index.js';
import { contextPolicySource, withLayoutPolicyWriteLock } from '#composition/core/policy/index.js';
import { bindWorkerRestart, parkConfiguredRunProgression } from '#composition/core/runs/index.js';
import { configuredWorkerPackagePorts } from '#composition/core/workspace-patch/index.js';
import { loadConfiguredScopeContext, type FirstUse } from '#composition/core/scoped-request/index.js';
import { queryFailure, runBoundFailure } from '#composition/core/query-errors/index.js';
import { configuredResourceCollector } from '#composition/core/resource-observation/index.js';
import { openConfiguredSiwcWorker } from '#composition/core/siwc/index.js';
import { NATIVE_CLI_WORKER_ADAPTER, isNativeCliWorkerProfile, resolveNativeCliWorkerProfile, inspectNativeCliWorker, prepareNativeCliWorker, validateExecutionSupervisorProfile, nativeCliWorkerFence,
  createNativeWorkerEvents, nativeWorkerCustodyFile, readRecordedNativeWorkerResult, executionTaskHiddenPaths, type NativeCliWorkerPorts, type SqliteAttemptStore } from '#adapters/index.js';
import { createConfiguredNativeCliWorkerPorts, type NativeCliWorkerRuntime } from './native-runtime.js';
import { startConfiguredWorkerObservation } from './observation.js';
/** Lead fan-in supplies trusted transport/capacity/lease owners and enables retirement at the alpha.63 switch. Never task-authored flags. */
type NativeCliWorkerOptions = ConfigLoadOptions & { nativeCliWorker?: Readonly<{ ports?: NativeCliWorkerPorts; runtime?: NativeCliWorkerRuntime; projectionRetired: boolean }>;
  readonly nativeResourceServiceUnit?: string; readonly serviceStartedAt?: number | undefined };
/** E1: park refusals meaning another transition already holds, ended or changed the Run (the timed-out refusal then stays the error). */
const HELD_PARK_SUPERSEDED: ReadonlySet<string> = new Set(['RUN_PARKED', 'RUN_TERMINAL', 'RUN_STORE_CONFLICT']);
function parkWorkerWait(root: string, run: RunSnapshot, failureCode: string, options: NativeCliWorkerOptions) {
  return parkConfiguredRunProgression(root, { schemaVersion: 1, scopeId: run.identity.scopeId, runId: run.identity.runId,
    commandId: randomUUID(), expectedRevision: run.revision, failureCode }, options)
    .catch((failure: unknown) => { if (!HELD_PARK_SUPERSEDED.has(queryFailure(failure).code)) throw failure; });
}
function nativeWorkerWaitExpired(since: number | null, serviceStartedAt: number | undefined, waitMs: number) {
  const age = since === null ? -1 : Date.now() - Math.max(since, serviceStartedAt ?? since);
  return age < 0 || age >= waitMs;
}
/** Maintenance only checks undispatched reservations. It cannot prepare, claim a verification lock or launch a worker. */
export async function maintainNativeWorkerReservations(projectRoot: string, query: Pick<AttemptIdentity, 'scopeId' | 'runId'>,
  store: Pick<SqliteAttemptStore, 'expiredReservationRun'>, options: NativeCliWorkerOptions, signal: AbortSignal) {
  const run = store.expiredReservationRun(query.scopeId, query.runId, Date.now(), (snapshot, identity, since) => {
    const profile = snapshot.execution.tasks.find(row => row.taskId === identity.taskId)?.profile;
    return !!profile && isNativeCliWorkerProfile(profile) && nativeWorkerWaitExpired(since(), options.serviceStartedAt, resolveNativeCliWorkerProfile(profile).options.deadlineMs);
  });
  if (run && !signal.aborted) await parkWorkerWait(projectRoot, run, 'NATIVE_WORKER_RESERVATION_EXPIRED', options);
}
async function nativeWorkerWaiting(projectRoot: string, identity: AttemptIdentity, layout: ProductLayout, store: Pick<SqliteAttemptStore, 'loadRun' | 'reservationTime'>,
  options: NativeCliWorkerOptions, reason: string, legacy: boolean, waitMs?: number) {
  // Only a pre-dispatch lock wait may defer to the next service turn. Missing or future evidence never extends the window.
  const current = waitMs === undefined || nativeWorkerWaitExpired(store.reservationTime(identity), options.serviceStartedAt, waitMs)
    ? await store.loadRun(identity.scopeId, identity.runId) : null;
  if (current?.state.kind === 'running' && !current.cancelRequested) await parkWorkerWait(projectRoot, current, reason, options);
  return Object.freeze({ schemaVersion: 1 as const, layout, execution: Object.freeze({ identity,
    status: 'unresolved' as const, terminal: null, outputRecorded: false, waiting: Object.freeze({ reason, legacy }) }) });
}
/** Execute a reserved identity using its pinned task template. The trusted project root is the Git source; the command cannot supply argv,
 * image, workspace, base commit or host paths. */
export async function executeConfiguredTask(projectRoot: string, input: AttemptIdentity, options: NativeCliWorkerOptions = {}, signal: AbortSignal = new AbortController().signal,
  firstUse: FirstUse = 'create') {
  try {
    const identity = attemptIdentitySchema.parse(input);
    const scope = await loadConfiguredScopeContext(projectRoot, identity.scopeId, options, 'write', undefined, undefined, firstUse);
    const { config, layout, installationLayout, ownerUid, principal, path, document } = scope;
    const language = resolveLocale(undefined, options.env ?? process.env, config.language); // D4: the person's report language for every worker path
    const os = userInfo(); const verifier = verifiedPrincipal(principal);
    const policy = contextPolicySource({ layout, config, ownerUid }), authorization = workTargetAttemptAuthorization(new DispatchPolicyAuthorization(policy), policy, selectWorkTarget(config.execution)?.id ?? null);
    await authorization.authorizeIdentity('execute', identity, await authenticate(verifier, undefined, identity.scopeId));
    const audit = async (event: unknown) => { const ledger = await openSqliteAuditStore(await path(), config.storage.sqlite); try { new AuditApplication(ledger, await openLocalIntegrityAuthority(layout, config.approvals.keyFile, true)).record(event); } finally { ledger.close(); } };
    const crashes = await prepareProductDirectory(layout, 'crashes'), preparation = new DispatchPreparationGuard(jsonRecordDirectory(join(crashes, 'dispatch-preparation')), { identity, principal, policyRevision: document.revision, bound: config.runRuntime.maxPreparationAborts,
      launchers: jsonRecordDirectory(join(crashes, 'dispatch-launcher')),
      now: Date.now, record: audit, parked: async commandId => !!await store.loadRunReceipt(identity.scopeId, commandId), loadRun: () => store.loadRun(identity.scopeId, identity.runId), park: command => parkConfiguredRunProgression(projectRoot, command, options) });
    const store = await openSqliteAttemptStore(await path(), config.storage.sqlite, { now: Date.now, timeoutMs: config.runRuntime.parking.timeoutMs, exitEvidenceTimeoutMs: config.runRuntime.exitEvidenceTimeoutMs }, 'forbid', {
      validate: validateExecutionSupervisorProfile });
    // Set immediately before the dispatch application may claim; only the restart check inside claim can still prove a pre-launch refusal.
    let dispatching = false, kept = false;
    // REVISE 2695: set while the ledger holds this attempt's probe custody that no closure below may transition (only its proven end releases it).
    let custody = false;
    try {
      const existing = await store.loadBoundDispatch(identity);
      if (existing) {
        await preparation.settle(true);
        const status = existing.launch === 'prevented-before-launch' ? 'prevented' : existing.terminal ? 'terminal' : 'unresolved';
        const saved = status === 'unresolved' && existing.profile.adapterId === NATIVE_CLI_WORKER_ADAPTER.id
          ? await readRecordedNativeWorkerResult(existing.profile, existing.request).catch(() => null) : null;
        return Object.freeze({ schemaVersion: 1 as const, layout, execution: Object.freeze({ identity, status,
          terminal: existing.terminal, outputRecorded: !!existing.output,
          ...(saved?.result.kind === 'unknown' && { waiting: Object.freeze({ reason: saved.result.reasonCode, legacy: false }) }) }) });
      }
      if (identity.layoutRevision !== layout.revision) throw new RunStoreError('RUN_STORE_CONFLICT');
      const startContext = await new TaskStartApplication(store, verifier, authorization).open(identity);
      const { run, profile: selected } = startContext;
      const native = isNativeCliWorkerProfile(selected) ? resolveNativeCliWorkerProfile(selected) : null;
      const dependencies = native?.dependencies;
      if (dependencies) await assertAttemptPackageInput(dependencies, run, identity, (scopeId, commandId) => store.loadRunReceipt(scopeId, commandId));
      const packagePorts = configuredWorkerPackagePorts(projectRoot, options, firstUse);
      const consumed = run.bindings.find(b => b.identity.attemptId === identity.attemptId)?.restartReceipt;
      if (consumed) store.setRestartLaunchLock(work => withLayoutPolicyWriteLock(layout, async () => {
        const fresh = await loadConfiguredScopeContext(projectRoot, identity.scopeId, { ...options, force: true }, 'read');
        bindWorkerRestart(store, fresh, await openLocalIntegrityAuthority(fresh.layout, fresh.config.approvals.keyFile));
        return work();
      }));
      const configuredPorts = options.nativeCliWorker?.ports ?? (options.nativeCliWorker?.runtime
        ? createConfiguredNativeCliWorkerPorts(projectRoot, identity.scopeId, store, options, options.nativeCliWorker.runtime) : undefined);
      let scannedPackages: PackageSecretSnapshot | undefined;
      const nativePorts = dependencies?.state === 'sealed' && configuredPorts ? {
        ...configuredPorts,
        openTools: (...args: Parameters<NativeCliWorkerPorts['openTools']>) =>
          reopenAttemptPackage(packagePorts, scope, identity, dependencies, selected, scannedPackages, 'tools', args[3].sealedNodeModules?.validate, () => configuredPorts.openTools(...args)),
        ...(configuredPorts.checkEnvironment ? { checkEnvironment: (...args: Parameters<NonNullable<NativeCliWorkerPorts['checkEnvironment']>>) =>
          reopenAttemptPackage(packagePorts, scope, identity, dependencies, selected, scannedPackages, 'environment', args[3].sealedNodeModules?.validate, () => configuredPorts.checkEnvironment!(...args)) } : {}),
      } : configuredPorts;
      const docker = native ? null : resolveDockerTaskProfile(selected), profile = native ?? docker!, relayed = profile.siwcWorker && profile.nativeSubscription;
      const waiting = (reason: string, waitMs?: number) => nativeWorkerWaiting(projectRoot, identity, layout, store, options, reason, !native, waitMs);
      // Existing dispatch replay above is deliberately outside the new-dispatch retirement/readiness gates.
      if (!native && !relayed && nativeProjectionDispatch(profile.nativeSubscription, options.nativeCliWorker?.projectionRetired === true) === 'retired') return await waiting('NATIVE_PROJECTION_RETIRED');
      // Owner 2026-11-08: an admitted Docker subscription profile parks typed before any login read, workspace or container when its CLI has no
      // Docker path, or (lead) when its relayed login does not serve the Run's owner or the owner's delegated classes.
      const runPrincipal = await store.loadRunEvaluationPrincipal(identity);
      const dockerRefusal = !native && !relayed && profile.nativeSubscription ? nativeDockerSubscriptionRefusal(profile.nativeSubscription.provider, runPrincipal) : null;
      if (dockerRefusal) return await waiting(dockerRefusal);
      const backend = native ? prepareNativeWorkerBackend() : prepareDockerWorkerBackend();
      // Configured preparation waits in the claim itself. A port returning busy earlier still has a bounded deferral.
      let backendRefusal = await backend.prepare();
      // Retry only publication or the first readiness read. A later stale read in open() parks without reopening resources.
      if (native && nativePorts?.prepare && !signal.aborted && backendRefusal &&
        backendRefusal === headlessDiagnosticIdentifier('HEADLESS_PREFLIGHT_FAILED', { check: 'agent-observation-identity-unverified' })) {
        backendRefusal = await backend.prepare();
      }
      if (backendRefusal) return await waiting(backendRefusal,
        backendRefusal === 'NATIVE_WORKER_PREPARATION_BUSY' ? native?.entry.headless.limits.preflightTimeoutMs
          : backendRefusal === 'NATIVE_WORKER_VERIFICATION_WAIT' ? native?.options.deadlineMs : undefined);
      // U9-7: a relay worker passes the launch gate before any workspace, probe, connection or container; held/unprovable is a typed refusal, never another route.
      if (profile.siwcWorker) assertSiwcWorkerLaunchable({ platform: process.platform, imageCodexVersion: relayed ? relayed.preflight?.cliVersion ?? null : null });
      if (profile.options.outputFiles && profile.options.outputFiles.maxBytes > config.artifacts.maxBytes) throw new DispatchError('DISPATCH_ARTIFACT_REQUIRED');
      // A connected worker without `execution` (its Git setting) parks the Run with that code and resumes once it is written; it never fails the task.
      if (native && !config.execution) return await waiting('EXECUTION_NOT_CONFIGURED');
      /* R8b: Docker and relay workers need the Docker settings; a connected CLI worker runs in the host sandbox. */ const executable = config.execution?.docker?.executable; if (!config.execution || !native && !executable) throw ErrorRegistry.createError('EXECUTION_NOT_CONFIGURED'); if (os.uid <= 0 || os.gid < 0) throw ErrorRegistry.createError('EXECUTION_HOST_UNSUPPORTED');
      await preparation.begin(run!); const workspaceRoot = await prepareProductDirectory(layout, 'workspaces');
      const sharedPackagesRoot = dependencies?.state === 'sealed' && installationLayout.root !== layout.root ? [installationLayout.root] : [];
      const readOnlyMounts = profile.readOnlyMounts?.length ? await resolveDockerReadOnlyMounts(projectRoot, profile.readOnlyMounts, [layout.root, ...sharedPackagesRoot,
        ...(Object.keys(layout.resources) as ProductResource[]).map(resource => productResourcePath(layout, resource))]).catch(() => { throw ErrorRegistry.createError('EXECUTION_PROFILE_INVALID'); }) : undefined;
      const artifacts = new FileArtifactStore({ root: await prepareProductDirectory(layout, 'artifacts'), maxBytes: config.artifacts.maxBytes });
      const agent = handoffAgent(run, identity.taskId);
      let agentData: Uint8Array | undefined;
      if (agent) {
        const catalog = await openSqliteAgentCatalogStore(await path(), config.storage.sqlite, await openLocalIntegrityAuthority(layout, config.approvals.keyFile, false), 'read');
        try { agentData = Buffer.from(JSON.stringify(await pinnedTaskAgent(catalog, identity.scopeId, agent))); }
        finally { catalog.close(); }
      }
      const guarded = await workSecretContext(scope, options);
      let start = await prepareTaskStart(startContext, store, artifacts, authorization, config, agentData, {
        known: getConfigKnownSecrets(guarded.config),
        refuse: finding => {
          const findings = [finding];
          return audit(workerTreeRefusalEvent({ identity, principal, policyRevision: document.revision, now: Date.now },
            { status: 'refused', count: findings.length, findings }).event);
        },
      });
      const reviewing = !!start.reviewing;
      if (agent?.skills.length) {
        const catalog = openSqliteHubClientStore(await path(), config.storage.sqlite, await openLocalIntegrityAuthority(layout, config.approvals.keyFile, false), 'read');
        try {
          const root = await prepareProductDirectory(layout, 'artifacts');
          const files = await selectedHubSkillFiles(catalog, new HubArtifactCache(HubArtifactCache.path(root), config.artifacts.maxBytes), identity.scopeId, agent);
          // H6 HOLD: Docker's readonly bind remount may clear source noexec. Do not silently omit supporting files or launch with a weaker floor.
          if (files.some(file => !file.entry)) throw ErrorRegistry.createError('HUB_SKILL_FILES_UNAVAILABLE');
        } catch (cause) { throw ErrorRegistry.createError(skillFilesRefusal(cause), { cause }); } finally { catalog.close(); }
      }
      const configured = { ...config.execution.git, ...(await resolveGitWorkTarget(resolve(projectRoot), config.execution, layout)).git, workspaceRoot };
      const queue = await store.loadTargetQueueVerification(identity.scopeId, identity.runId), recorded = await store.loadRunWorkspaceCustody(identity.scopeId, identity.runId);
      // R9n: a working-tree Run starts from the person's current files, committed in its own private base repository; the Run keeps the mode it began with.
      const product = [layout.root, dirname(layout.bootstrapConfigPath), ...sharedPackagesRoot].flatMap(root => relativeInside(configured.sourceRoot, root) || []);
      const base = !queue && (recorded ? workingTreeSource(recorded.source) : configured.workingTree) ? await captureWorkingTreeBase(configured, identity, { ...config.artifacts.patchPreview, maxBytes: config.artifacts.maxBytes },
        path => workerTreeDenied(path) ?? (product.some(root => path === root || path.startsWith(root + '/')) ? 'product-state' : null)) : undefined, git = base?.options ?? configured;
      if (base?.count) { await audit(withheldBaseEvent({ identity, principal, policyRevision: document.revision, now: Date.now }, base.count, base.excluded)); start = withheldBaseStart(start, base.count, base.excluded, WORKER_TREE_SHOWN_PATHS); }
      if (queue) await authorization.authorizeIdentity('read-output', queue.request.identity, principal);
      const privateSource = queue ? await gitQueueCandidateSource(queue, store, artifacts, git, { ...config.artifacts.patchPreview, maxBytes: config.artifacts.maxBytes }) : undefined;
      const broker = new GitWorkspaceBroker(git, privateSource); await preparation.enter('workspace');
      // C2: the pinned checkout shaping hides the instruction surface from a worker's clone; a queue verification Run keeps the full tree.
      const hidden = queue ? undefined : executionTaskHiddenPaths(selected) ?? undefined;
      const lease = await new RunWorkspaceAcquisitionApplication(store, new GitRunWorkspaceProvider(broker, hidden)).acquire(identity);
      const applied = await applyAcceptedPredecessorPatches(lease, git, { ...config.artifacts.patchPreview, maxBytes: config.artifacts.maxBytes }, start.patches, hidden); await preparation.enter('secret-gate');
      const release = () => broker.release({ schemaVersion: 1, identity, baseCommit: lease.baseCommit });
      const sealedNodeModules = dependencies?.state === 'sealed' ? await openSealedNativeInput(dependencies, { root: projectRoot, workTarget: git.sourceRoot,
        checkout: lease.workspace, scopeId: identity.scopeId, config, layout: installationLayout })
        .catch(async (error: unknown) => { await release().catch(() => undefined); throw error; }) : undefined;
      const packageContext = sealedNodeModules ? t('coding.dependencies.worker', { mount: sealedNodeModules.target, digest: sealedNodeModules.digest }, language) : undefined;
      // S6: everything the worker receives (checkout, binds, inputs, prompt context) is scanned before any container, connection or claim, in an admitted slot (R2: identical dependency binds share the scan in flight); a refusal is audited (paths, rules) and its checkout released.
      const gate = config.execution.secretGate, lockfile = (path: string) => open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).then(async file => { try { const info = await file.stat(); return info.isFile() && info.size <= gate.maxFileBytes ? await file.readFile() : null; } finally { await file.close(); } });
      const sealedViews = sealedNodeModules && packageContext ? [sealedNodeModules.scanView, { text: packageContext, label: 'prompt:sealed-dependencies' }] : [];
      if (sealedNodeModules) scannedPackages = await scanPackageSecrets(packagePorts.secrets, guarded.config)
        .catch(async (error: unknown) => { await release().catch(() => undefined); throw error; });
      const known = scannedPackages?.known ?? getConfigKnownSecrets(guarded.config);
      await enforceAdmittedWorkerTreeGate({ views: workerTreeViews(lease.workspace, readOnlyMounts, start, profile.argv, profile.nativeSubscription?.promptDelivery).concat(sealedViews), settings: gate,
        // A scan for a different grant set must never stand in for this one. Keep values and their digests out of cache keys.
        fingerprint: [config, git.sourceRoot, scannedPackages?.registered, guarded.config === config ? null : randomUUID()], lockfile, sharesTree: pathsShareTree,
        refusals: jsonRecordDirectory(join(await prepareProductDirectory(layout, 'crashes'), 'secret-gate-time')), scan: async views => scanWorkerTree(views, { ...gate, cacheDirectory: await prepareProductDirectory(layout, 'treeScanCache'), checkoutRoot: git.sourceRoot, gitExecutable: git.gitExecutable }, known) }, { identity, principal, policyRevision: document.revision, now: Date.now, journal: store }, audit, release);
      // PRE-7: Deckent's own preflight of the declared environment on the worker's floor, without its connection (no credential, no model); an unmet
      // requirement refuses the launch typed below (the Run parks naming it) and releases the checkout, as the secret gate does.
      const request = { protocolVersion: 1 as const, identity, workspace: lease.workspace, argv: profile.argv };
      const environment = await backend.checkEnvironment();
      if (environment === 'prevented') return Object.freeze({ schemaVersion: 1 as const, layout, execution: Object.freeze({ identity, status: 'prevented' as const, terminal: null, outputRecorded: false }) });
      if (environment) return await waiting(environment);
      await preparation.enter('handoff'); await recordAttemptHandoffStart(store, identity, [...start.events, ...start.patches.map(patch => ({ kind: 'workspace-started-from-patch' as const, source: patch.source, digest: patch.receipt.digest }))], applied);
      let sealing: WorkerEventSealing = Object.freeze({ status: 'nothing-to-seal' }), outcome, events: Awaited<ReturnType<typeof openWorkerEventSink>> | null | undefined, connection: Awaited<ReturnType<typeof openNativeConnection>> | undefined;
      let relay: Awaited<ReturnType<typeof openConfiguredSiwcWorker>> | undefined;
      let worker: Extract<Awaited<ReturnType<typeof prepareNativeCliWorker>>, { state: 'ready' }> | undefined;
      let nativeEvents: ReturnType<typeof createNativeWorkerEvents> | undefined, app: DispatchApplication | undefined;
      const cancelRequested = async () => !!(await store.loadBoundDispatch(identity))?.cancellation;
      function prepareNativeWorkerBackend() {
        function watchFence() {
          const stop = new AbortController(), probeSignal = AbortSignal.any([signal, stop.signal]);
          const watched = (async () => {
            try {
              while (!probeSignal.aborted) {
                if (!await nativeCliWorkerFence(store, identity, consumed)) { stop.abort(); return; }
                await wait(config.runRuntime.pollIntervalMs, undefined, { signal: probeSignal });
              }
            } catch (error) { if (!probeSignal.aborted) stop.abort(error); }
          })();
          return { stop, probeSignal, watched };
        }
        return {
          async prepare() {
            if (!nativePorts) return 'NATIVE_AGENT_BRIDGE_UNAVAILABLE';
            if (nativePorts.prepare) {
              const { stop, probeSignal, watched } = watchFence();
              try {
                const refusal = await nativePorts.prepare(native!.binding, probeSignal);
                if (probeSignal.aborted) throw ErrorRegistry.createError('DISPATCH_FENCED');
                if (refusal) return refusal;
              } finally { stop.abort(); await watched; }
            }
            const ready = await inspectNativeCliWorker(native!.binding, nativePorts);
            if (ready.state === 'waiting') return ready.reason;
            // A sealed parallel worker needs no exclusive claim. The supervisor still arbitrates every actual launch.
            if (ready.verification && await nativePorts.verification?.busy?.(identity.scopeId, native!.binding, ready.execution)) return 'NATIVE_WORKER_VERIFICATION_WAIT';
            return null;
          },
          async checkEnvironment() {
            if (profile.environment?.requirements.length) {
              if (!nativePorts?.checkEnvironment) { await release(); return 'NATIVE_AGENT_ENVIRONMENT_REFUSED' as const; }
              const { stop, probeSignal, watched } = watchFence();
              try {
                await nativePorts.checkEnvironment(request, native!.binding, profile.environment,
                  { ...(readOnlyMounts ? { readOnlyMounts } : {}), ...(sealedNodeModules ? { sealedNodeModules } : {}), inputs: start.inputs, handoffInputs: start.handoffInputs }, probeSignal);
                if (probeSignal.aborted) throw ErrorRegistry.createError('DISPATCH_FENCED');
              } catch (error) {
                if (!probeSignal.aborted || queryFailure(error).code === 'NATIVE_WORKER_CUSTODY_UNKNOWN') throw error;
                await release(); await preparation.settle(); throw ErrorRegistry.createError('DISPATCH_FENCED');
              } finally { stop.abort(); await watched; }
            }
            return null;
          },
          async open() {
            nativeEvents = createNativeWorkerEvents(native!.nativeSubscription!, batch => events?.accept(batch));
            await preparation.enter('dispatch');
            const dependencyContext = [start.dependencyContext?.text, packageContext].filter(value => value !== undefined).join('\n\n');
            const prepared = await prepareNativeCliWorker({
              profile: selected, request, reviewing, ports: nativePorts!, stallRecovery: !!run!.execution.tasks.find(row => row.taskId === identity.taskId)?.stall, custody: nativeWorkerCustodyFile(request),
              onEvents: batch => nativeEvents!.accept(batch),
              ...(config.resourceObservation.enabled ? { resourceObservation: { intervalMs: config.resourceObservation.attemptSampleIntervalMs, timeoutMs: config.resourceObservation.timeoutMs,
                toolFirstSampleMs: config.resourceObservation.toolFirstSampleMs, maxReadBytes: config.resourceObservation.maxReadBytes, maxConcurrentReads: config.resourceObservation.maxConcurrentReads,
                maxProcesses: native!.entry.headless.isolation.limits.processes,
                ...(options.nativeResourceServiceUnit ? { userServiceUnit: options.nativeResourceServiceUnit } : {}) } } : {}),
              ...(dependencyContext ? { dependencyContext } : {}), language, knownSecrets: known,
              toolContext: { ...(readOnlyMounts ? { readOnlyMounts } : {}), ...(sealedNodeModules ? { sealedNodeModules } : {}), ...(start.inputs.length ? { inputs: start.inputs } : {}), ...(start.handoffInputs.length ? { handoffInputs: start.handoffInputs } : {}) },
              fence: () => nativeCliWorkerFence(store, identity, consumed),
              cancelRequested
            }, signal);
            if (prepared.state !== 'ready') { await release(); return { reason: prepared.reason }; }
            worker = prepared;
            return { supervisor: worker!.supervisor };
          },
        };
      }
      function prepareDockerWorkerBackend() {
        return {
          async prepare() { return null; },
          async checkEnvironment() {
            const probeOptions = { ...docker!.options, executable: executable!, workspaceRoot, uid: os.uid, gid: os.gid, ...(readOnlyMounts ? { readOnlyMounts } : {}) }, probe = new DockerSupervisor(probeOptions);
            // REVISE 2695: durable custody before the first probe container can start, naming every probe this attempt can start (deterministic names).
            if (profile.environment !== undefined) {
              const names: string[] = [], collect = nativeCodingEnvironmentProbes(async argv => { names.push(probe.probeIdentity(request, argv).name); return 'met' as const; });
              for (const requirement of environmentRequirementsSchema.parse(profile.environment).requirements) await collect.get(requirement.kind)?.(requirement);
              await store.holdEnvironmentProbes(identity, names); custody = true;
            }
            // A probe failure that is not an answer is gone only once its container is proven removed; otherwise it is uncertain (held), never gone.
            const ended = await assertTaskEnvironment(profile.environment, environmentProbeRegistry.with(nativeCodingEnvironmentProbes((argv, timeoutMs) => probe.probe(request, argv, timeoutMs)
              .catch(async (error: unknown) => { const { name } = probe.probeIdentity(request, argv); if (await DockerSupervisor.removePreflightProbe(probeOptions, name)) throw error; return { uncertain: name }; }))))
              .then(() => null, (error: unknown) => ({ error })), refusal = ended && classifyLaunchRefusal(ended.error), answered = refusal?.disposition === 'permanent' && refusal.requirement !== undefined;
            if (refusal?.disposition === 'permanent') await release();
            // An environment answer is projected from the custody by its closure (below); any other end of the probe path releases it here, once.
            if (custody && !answered && await store.releaseEnvironmentProbes(identity) === 'cancelled') {
              if (refusal?.disposition !== 'permanent') await release();
              return 'prevented' as const;
            }
            custody = false; if (ended) throw ended.error;
            return null;
          },
          async open() {
            // Connection follows the same authorized, pinned attempt; credential bytes never enter its receipt. A relay worker never reads a native credential.
            connection = profile.nativeSubscription && !relayed ? await openNativeConnection({
              binding: profile.nativeSubscription, reviewing,
              directory: workspaceRoot, credential: await readLocalNativeCredential(profile.nativeSubscription.provider, options.env),
              deadlineMs: profile.options.deadlineMs, principal: runPrincipal, ...(profile.nativeSubscription.promptDelivery && start.dependencyContext ? { dependencyContext: start.dependencyContext } : {}), ...(events ? { onEvents: batch => events?.accept(batch) } : {}), language
            }) : undefined; await preparation.enter('dispatch');
            relay = relayed && docker ? await openConfiguredSiwcWorker(projectRoot, options, {
              identity, principal, connection: profile.siwcWorker!, model: relayed.model!.modelId, imageId: docker.options.imageId,
              codexVersion: relayed.preflight!.cliVersion, turn: { ...siwcWorkerTurn(profile.argv, relayed.promptDelivery!, start.dependencyContext, relayed.finalReport ? language : undefined), finalReport: !!relayed.finalReport, reviewing },
              deadlineMs: profile.options.deadlineMs, directory: workspaceRoot, policyRevision: document.revision, audit,
              fence: () => nativeCliWorkerFence(store, identity, consumed)
            }) : undefined;
            const dockerOptions = docker && {
              ...docker.options, executable: executable!, workspaceRoot, uid: os.uid, gid: os.gid,
              ...(start.inputs.length ? { inputs: start.inputs } : {}), ...(start.handoffInputs.length ? { handoffInputs: start.handoffInputs } : {}), ...(readOnlyMounts ? { readOnlyMounts } : {}), ...(connection ? { connection: connection.descriptor } : {})
            };
            return { supervisor: relay ? new SiwcWorkerSupervisor(dockerOptions!, relay, cancelRequested) : new DockerSupervisor(dockerOptions!, undefined, { cancelRequested }) };
          },
        };
      }
      try { // D-05: the sink's file handle and the connection open inside the try whose finally closes both (Node 26 ends the service for a collected unclosed FileHandle).
      // Worker-reported events (redacted in the container, validated by the gateway) project live next to the other sidecars.
      events = profile.nativeSubscription && !relayed ? await openWorkerEventSink(dirname(lease.workspace)).catch(() => null) : undefined;
      const preparedBackend = await backend.open();
      if ('reason' in preparedBackend) return await waiting(preparedBackend.reason,
        preparedBackend.reason === 'NATIVE_WORKER_VERIFICATION_WAIT' ? native?.options.deadlineMs : undefined);
      const { supervisor } = preparedBackend;
      app = new DispatchApplication(store, supervisor, verifier, authorization, principal.id, artifacts, Date.now, configuredResourceCollector(config, layout), known);
      for (const { source } of start.declarations) await authorization.authorizeIdentity('read-output', source, principal);
      const observation = await startConfiguredWorkerObservation({ store, app, supervisor, request, backend: native ? NATIVE_CLI_WORKER_ADAPTER.id : 'docker',
        provider: profile.nativeSubscription?.provider ?? 'docker', heartbeatMs: config.inspection.workers.heartbeatMs, maxFileBytes: config.inspection.workers.maxFileBytes,
        stall: run!.execution.tasks.find(row => row.taskId === identity.taskId)?.stall, gateway: connection ?? relay ?? nativeEvents });
      let result; dispatching = true;
      try { result = await app.execute(request, undefined, observation.signal); } finally { await observation.close(); }
      outcome = { status: result.kind, terminal: result.record.terminal, outputRecorded: !!result.record.output };
      if (result.kind === 'unresolved' && worker) {
        const observed = await worker.supervisor.observe(request);
        if (observed.result.kind === 'unknown') {
          const held = await waiting(observed.result.reasonCode);
          outcome = { ...outcome, waiting: held.execution.waiting };
        }
      }
      if (result.kind === 'terminal' && worker && !worker.supervisor.offeredObservation()) await worker.supervisor.release(request);
      } finally {
        // An opened sink is closed even when an earlier clean-up rejects; that rejection stays the caller's error (the drain's own is dropped).
        let sinkReached = false;
        try {
          await connection?.close(); await relay?.close();
          // N0: an offered observation is sealed before its worker is released or closed (ruling 3650 (c)); otherwise HEAD's order, timing and rejections stay; with one, the seal never throws.
          const offered = worker?.supervisor.offeredObservation(); if (!offered) await worker?.supervisor.close();
          // Only the invocation that acquired the durable claim (an in-call fact) seals the Attempt log: from then on the identity
          // never runs again. Any other end (a wait or refusal before the claim, the loser of a claim race) can be followed by the real run: drain only.
          sinkReached = true;
          if (!app?.acquiredClaim()) await events?.close();
          else sealing = await closeAndSealAttemptWorkerEvents(identity, artifacts, store, events, { source: connection ?? nativeEvents, held: nativeEvents?.protectedObservation,
            offered, maxBytes: config.artifacts.maxBytes, deadlineMs: profile.options.controlTimeoutMs, terminal: outcome?.status === 'terminal' });
          if (offered) try { if (outcome?.status === 'terminal') await worker!.supervisor.release(request); } finally { await worker!.supervisor.close(); }
        } finally {
          // A claim owner's terminal end whose clean-up failed before the seal still records that its log could not be verified (best effort).
          if (!sinkReached) { await events?.close().catch(() => undefined); if (events !== undefined && app?.acquiredClaim() && outcome?.status === 'terminal') await recordUnreachedWorkerEventSeal(identity, store); }
        }
      }
      // Only a sealing failure is reported: the replay of a settled execution (above) keeps the same shape as a successful first call.
      return Object.freeze({ schemaVersion: 1 as const, layout, execution: Object.freeze({ identity, ...outcome, ...(sealing.status === 'failed' ? { eventLog: sealing } : {}) }) });
    } catch (error) {
      const actor = { id: principal.id, issuer: principal.issuer, subject: principal.subject };
      if (error instanceof HandoffError) await recordHandoffRefusal(store, identity, error, actor);
      else if ((!dispatching || error instanceof RunError && error.code === 'RUN_RESTART_NOT_LAUNCHED') && !custody) {
        // A permanent refusal before any dispatch claim closes the attempt once (no launch, no effect); transient ones keep the turn's backoff and (D-05) the
        // breaker record, so a process that dies after the refusal is counted at the next start in another instance (a same-instance retry counts nothing).
        const refusal = classifyLaunchRefusal(error); kept = refusal.disposition === 'transient';
        if (refusal.disposition === 'permanent' && !await store.loadBoundDispatch(identity)) await recordAttemptClosure(store, identity, { kind: 'launch-refused', code: refusal.code, ...(refusal.requirement ? { requirement: refusal.requirement } : {}), ...(refusal.probe ? { probe: refusal.probe } : {}) }, actor);
        // E1: a held refusal (no answer) holds a running Run through the existing progression park. Only a Run another transition already
        // parked, ended or changed keeps the typed refusal (the runtime's bounded failure path then parks it with the same code); any other
        // park failure (denied, store) replaces it, so no surface claims a hold that was not written.
        const run = refusal.disposition === 'held' ? await store.loadRun(identity.scopeId, identity.runId) : null;
        if (refusal.disposition === 'held' && run?.state.kind === 'running' && !run.cancelRequested) await parkWorkerWait(projectRoot, run, refusal.code, options);
      }
      throw error;
    } finally { if (!kept) await preparation.settle(); store.close(); }
  } catch (error) {
    // K09 R8: a refusal whose next step repeats the work reads the Run's exit evidence first (CLI, MCP and the service journal see the same).
    const run = attemptIdentitySchema.safeParse(input);
    throw await runBoundFailure(error, run.success ? run.data : undefined, scopeId => loadConfiguredScopeContext(projectRoot, scopeId, options, 'read'));
  }
}
