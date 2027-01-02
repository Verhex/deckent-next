import { isDeepStrictEqual } from 'node:util';
import { projectJsonStrings, redactWorkText, combineKnownSecrets, EMPTY_KNOWN_SECRETS, DeckentError, headlessDiagnosticIdentifier, processExists, processGroupGone, processStartedAtMs, type KnownSecretSnapshot, type JsonRecordFile } from '#platform/index.js';
import { CODEX_TOOL_ITEM_RESERVATION, nativeWorkerGuardRefusal, prepareWorkerTools, type ToolSessionPort } from '#capabilities/index.js';
import { executionProfileDefinitionSchema, type ExecutionProfileDefinition, type WorkerEvent } from '#domain/index.js';
import { createAttemptMeasurement, sameSandboxRequest, sandboxRequestSchema, sandboxResultSchema, workerIncarnationSchema, supervisorProfileSchema, sandboxInterruptCause, SupervisorError, protectedWorkerObservation,
  type ExecutionSupervisor, type SupervisorLaunchHooks, type SandboxRequest, type SandboxResult, type SupervisorProfile, type SupervisorProfileSource } from '#engine/index.js';
import { createNativeToolBridge } from '#adapters/core/native-tool-bridge/index.js';
import { workerLogin } from '#adapters/core/native-cli-registry/index.js';
import { nativeAgentCorrelationKind } from '#adapters/core/native-cli-headless/index.js';
import { finalReportTextInstruction, readFinalReportText } from '#adapters/core/native-connection/index.js';
import { collectDockerOutputFiles } from '#adapters/core/docker-supervisor/index.js';
import { sweepProcessCgroups, createProcessMeasurement, type ProcessMeasurementOptions } from '#adapters/core/process-runner/index.js';
import { NATIVE_CLI_WORKER_ADAPTER, resolveNativeCliWorkerProfile } from './profile.js';
import { inspectNativeCliWorker } from './readiness.js';
import type { NativeCliWorkerPorts, NativeCliWorkerDriver, NativeCliWorkerToolContext } from './ports.js';
import { nativeCliWorkerHandle, retainActiveNativeWorker, retainNativeWorkerResult } from './recorded.js';

export async function prepareNativeWorkerObservation(service: { scope: string; unit: string } | null, maxBytes: number) {
  if (service?.scope !== 'user') return {};
  await sweepProcessCgroups(service.unit, maxBytes).catch(() => undefined);
  return { nativeResourceServiceUnit: service.unit };
}
export function isNativeCliWorkerSupervisorProfile(input: SupervisorProfile): boolean {
  try { validateNativeCliWorkerSupervisorProfile(input); return true; }
  catch { return false; }
}
export function validateNativeCliWorkerSupervisorProfile(input: unknown): undefined {
  const profile = supervisorProfileSchema.parse(input);
  const task = executionProfileDefinitionSchema.parse(profile.parameters['task']);
  if (profile.adapterId !== NATIVE_CLI_WORKER_ADAPTER.id || profile.adapterVersion !== task.adapter.version) throw new SupervisorError('SUPERVISOR_PROFILE_INVALID');
  resolveNativeCliWorkerProfile(task);
  return undefined;
}
export async function prepareNativeCliWorker(input: Readonly<{ profile: ExecutionProfileDefinition; request: SandboxRequest; ports: NativeCliWorkerPorts;
  fence(): Promise<boolean>; cancelRequested?(): Promise<boolean>; reviewing?: boolean; dependencyContext?: string; /** D4: the person's report language (ISO 639-1). */ language?: string; knownSecrets?: KnownSecretSnapshot; toolContext?: NativeCliWorkerToolContext;
  stallRecovery?: boolean; custody?: JsonRecordFile; onEvents?: (events: readonly WorkerEvent[]) => void; resourceObservation?: ProcessMeasurementOptions }>, signal: AbortSignal = new AbortController().signal) {
  const frozen = Object.freeze({ ...input, request: sandboxRequestSchema.parse(input.request), profile: executionProfileDefinitionSchema.parse(input.profile) });
  const resolved = resolveNativeCliWorkerProfile(frozen.profile), ready = await inspectNativeCliWorker(resolved.binding, frozen.ports);
  if (frozen.request.argv.length !== resolved.argv.length || frozen.request.argv.some((arg, index) => arg !== resolved.argv[index])) throw new SupervisorError('SUPERVISOR_IDENTITY_CONFLICT');
  if (ready.state !== 'ready') return ready;
  // Owner 2026-11-05: the worker follows the connection's current sealed CLI version (recorded with the Attempt's execution), not the template's.
  if ((resolved.readOnlyMounts?.length ?? 0) !== (input.toolContext?.readOnlyMounts?.length ?? 0)) return { state: 'waiting' as const, reason: 'NATIVE_AGENT_ENVIRONMENT_REFUSED' as const };
  if (resolved.dependencies?.state === 'declared' || resolved.dependencies?.listDigest !== input.toolContext?.sealedNodeModules?.digest) throw new SupervisorError('SUPERVISOR_IDENTITY_CONFLICT');
  if (signal.aborted) throw new SupervisorError('SUPERVISOR_CANCELLED');
  await frozen.ports.recheck(frozen.request, resolved.binding, signal);
  if (!await frozen.fence()) return { state: 'waiting' as const, reason: 'NATIVE_AGENT_ENVIRONMENT_REFUSED' as const };
  const { definition, protocolFamily, resourceKey } = resolved.binding;
  const login = () => workerLogin({ ...definition, family: protocolFamily, resourceKey, ledger: '' });
  const slot = await frozen.ports.capacity.acquire(frozen.request, resolved.binding, signal);
  if (slot.state !== 'acquired') return { state: 'waiting' as const, reason: login()?.state === 'stopped' ? 'NATIVE_AGENT_LOGIN_REQUIRED' as const : 'NATIVE_WORKER_CAPACITY_WAIT' as const };
  if (signal.aborted) { await slot.release(); throw new SupervisorError('SUPERVISOR_CANCELLED'); }
  if (frozen.ports.verification && !input.custody) { await slot.release(); return { state: 'waiting' as const, reason: 'NATIVE_WORKER_F08_REQUIRED' as const }; }
  const verification = frozen.ports.verification ? await frozen.ports.verification!.acquire(frozen.request, resolved.binding, ready.execution).catch(async (error: unknown) => { await slot.release(); throw error; }) : undefined;
  if (verification === null) { await slot.release(); return { state: 'waiting' as const, reason: 'NATIVE_WORKER_VERIFICATION_WAIT' as const }; }
  const supervisor = new NativeCliWorkerSupervisor(frozen, resolved, slot.release.bind(slot), login, verification, slot.releaseLogin);
  if (slot.releaseLogin && login()) {
    try { await supervisor.prepareLaunch(signal, ready.execution); }
    catch (error) {
      await supervisor.close();
      if (error instanceof DeckentError && error.code === 'HEADLESS_LOGIN_REQUIRED')
        return { state: 'waiting' as const, reason: 'NATIVE_AGENT_LOGIN_REQUIRED' as const };
      throw error;
    }
  }
  return Object.freeze({ state: 'ready' as const, supervisor });
}

type ProcessIncarnation = Extract<NonNullable<SandboxResult['worker']>, { kind: 'process' }>;
/**
 * 246a (decision 238): the machine proof that a native worker's realm has ended. The recorded pid is the realm's launcher (bubblewrap with its own PID
 * namespace and --die-with-parent, spawned as its own process group): when it is gone the whole tree is gone. Any process holding that pid, the
 * worker or a reused pid with another start time, is no proof (the slot stays held); a surviving member of its process group is an extra stop.
 */
export function nativeWorkerTermination(worker: unknown): Promise<import('#engine/index.js').SupervisorTermination | null> {
  const parsed = workerIncarnationSchema.safeParse(worker);
  if (!parsed.success || parsed.data.kind !== 'process' || processExists(parsed.data.pid) || !processGroupGone(parsed.data.pid)) return Promise.resolve(null);
  return Promise.resolve({ kind: 'worker-absent' as const, worker: parsed.data });
}

class NativeCliWorkerSupervisor implements ExecutionSupervisor, SupervisorProfileSource {
  private readonly lifetime = new AbortController();
  private readonly handle;
  private readonly measurement;
  private started = false;
  private cancelled = false;
  private released = false;
  /** N0: events are taken only while the CLI runs (spawn to the top of `finally`); `offered` once the driver produced its one observation. */
  private acceptingEvents = false; private offered = false;
  /** N0 R2: one in-flight release; a concurrent custody sweep or patch preparation joins it, a rejection lets the next call retry as before. */
  private releasing: Promise<'absent'> | undefined;
  offeredObservation(): boolean { return this.offered; }
  private result: SandboxResult | undefined;
  private running: Promise<SandboxResult> | undefined;
  private driver: NativeCliWorkerDriver | undefined;
  private bridge: Awaited<ReturnType<typeof createNativeToolBridge>> | undefined;
  private verdict: import('#capabilities/index.js').NativeWorkerEvidenceVerdict | undefined;
  private forget: (() => void) | undefined;
  /** 246a: the realm launcher's incarnation (recorded at spawn) and its durable retention through the dispatch hook. */
  private hooks: SupervisorLaunchHooks | undefined; private worker: ProcessIncarnation | undefined; private spawnRetained: Promise<void> | undefined;
  constructor(private readonly input: Parameters<typeof prepareNativeCliWorker>[0], private readonly resolved: ReturnType<typeof resolveNativeCliWorkerProfile>,
    private readonly releaseCapacity: () => Promise<void>, private readonly login: () => ReturnType<typeof workerLogin>, private readonly verification?: Awaited<ReturnType<NonNullable<NativeCliWorkerPorts['verification']>['acquire']>>, private readonly releaseLogin?: Extract<Awaited<ReturnType<NativeCliWorkerPorts['capacity']['acquire']>>, { state: 'acquired' }>['releaseLogin']) {
    this.handle = nativeCliWorkerHandle(input.request.identity);
    this.measurement = input.resourceObservation ? createAttemptMeasurement(() => createProcessMeasurement(input.resourceObservation!), () => performance.now()) : null;
  }
  async captureProfile() { return supervisorProfileSchema.parse({ schemaVersion: 1, adapterId: NATIVE_CLI_WORKER_ADAPTER.id, adapterVersion: this.input.profile.adapter.version, parameters: { task: this.input.profile } }); }
  private check(request: SandboxRequest) { if (!sameSandboxRequest(request, this.input.request)) throw new SupervisorError('SUPERVISOR_IDENTITY_CONFLICT'); }
  async readResources(request: SandboxRequest, expected: NonNullable<SandboxResult['worker']> | null, _settings: unknown, signal: AbortSignal) {
    this.check(request); signal.throwIfAborted();
    const sample = this.measurement?.sample(), worker = this.worker ?? null;
    const match = !expected || worker && expected.kind === 'process' && worker.pid === expected.pid && worker.startedAt === expected.startedAt;
    const available = match && worker && sample?.source && sample.observedAtMs !== null;
    const cpuUsec = sample?.userCpuUsec != null && sample.systemCpuUsec != null ? sample.userCpuUsec + sample.systemCpuUsec : null;
    return { schemaVersion: 1 as const, identity: request.identity, worker: available ? worker : expected,
      observedAtMs: available ? sample.observedAtMs : Date.now(), source: available ? sample.source : 'unknown',
      cpuSeconds: available && cpuUsec !== null && Number.isSafeInteger(cpuUsec) ? cpuUsec / 1e6 : null, cpuCores: null,
      memoryBytes: available ? sample?.currentMemoryBytes ?? null : null, memoryLimitBytes: null,
      kernelPeakBytes: available && sample?.peakKind === 'kernel' ? sample.peakMemoryBytes : null,
      gap: available ? null : !match ? 'identity' : !this.measurement ? 'disabled' : this.result ? 'unsupported' : 'starting' };
  }
  async readResourceReceipt(request: SandboxRequest) {
    this.check(request);
    return this.worker && this.result?.result.kind === 'exited' && this.measurement
      ? { worker: this.worker, receipt: this.measurement.result() } : null;
  }
  private unknown(reasonCode: string): SandboxResult { return { handle: this.handle, result: { kind: 'unknown', reasonCode }, stdout: '', stderr: '', outputCompleteness: 'unavailable', interrupted: this.lifetime.signal.aborted }; }
  async execute(request: SandboxRequest, signal?: AbortSignal, hooks?: SupervisorLaunchHooks): Promise<SandboxResult> {
    this.check(request);
    if (this.released) throw new SupervisorError('SUPERVISOR_NOT_TERMINAL');
    if (!this.running) {
      this.hooks = hooks;
      if (this.input.custody) this.forget = retainActiveNativeWorker(request, this);
      this.running = this.run(signal).then(async result => {
        await this.spawnRetained;
        const parsed = sandboxResultSchema.parse(this.worker ? { ...result, worker: this.worker } : result);
        if (this.input.custody) {
          try { await retainNativeWorkerResult(this.input.custody, request, await this.captureProfile(), parsed); }
          catch { return this.result = this.unknown('NATIVE_WORKER_CUSTODY_UNKNOWN'); }
        }
        return this.result = parsed;
      });
    }
    return this.running;
  }
  private tools: ToolSessionPort | undefined;
  private seal: Parameters<NativeCliWorkerPorts['driver']>[0]['execution'] | undefined;
  private guard: (() => Promise<void>) | undefined;
  /** A shared worker can lose its login while opening tools. No tool calls or model launch before the dispatch grant. */
  async prepareLaunch(signal: AbortSignal, execution: Parameters<NativeCliWorkerPorts['driver']>[0]['execution']) {
    const combined = AbortSignal.any([signal, this.lifetime.signal, AbortSignal.timeout(this.resolved.options.deadlineMs)]);
    this.guard = await this.setup(combined, execution);
    this.seal = execution;
    await this.guard();
    await this.driver!.preflight?.(combined);
    await this.guard();
  }
  private async setup(combined: AbortSignal, execution: Parameters<NativeCliWorkerPorts['driver']>[0]['execution']) {
    const { request, ports, toolContext } = this.input, { binding: worker } = this.resolved;
    const { tools, guarded, guard, session } = await prepareWorkerTools(combined, {
      fence: () => this.input.fence(), recheck: () => ports.recheck(request, worker, combined),
      started: () => this.started, stopped: () => this.login()?.state === 'stopped',
      abort: () => this.lifetime.abort(), cancelled: () => new SupervisorError('SUPERVISOR_CANCELLED'),
      open: () => ports.openTools(request, worker, combined, { ...toolContext,
        ...(this.measurement ? { observe: this.measurement.observe } : {}) })
    });
    this.tools = tools;
    const binding = this.resolved.nativeSubscription!, delivery = binding.promptDelivery!;
    this.driver = await this.input.ports.driver({ onInactivity: () => { if (this.input.stallRecovery) this.lifetime.abort('inactivity'); }, binding: this.resolved.binding, tools: guarded, model: binding.model!.modelId,
      system: delivery.core, user: delivery.task + (this.input.dependencyContext ? `\n\n${this.input.dependencyContext}` : '') + (binding.finalReport ? `\n\n${finalReportTextInstruction(this.input.language, this.input.reviewing)}` : ''),
      deadlineMs: this.resolved.options.deadlineMs, outputBytes: this.resolved.options.outputBytes, execution,
      ...(binding.reasoningEffort ? { effort: binding.reasoningEffort } : {}),
      ...(this.input.onEvents ? { onEvents: batch => {
        if (!this.acceptingEvents) return;
        if (!this.bridge) throw new SupervisorError('SUPERVISOR_IDENTITY_CONFLICT');
        // KG8 P13: the bridge's one projection (configured secrets and the turn token), keys included.
        const project = this.bridge.project, redact = (value: unknown): unknown => typeof value === 'string' ? project(value) : Array.isArray(value) ? value.map(redact)
          : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, child]) => [project(key), redact(child)])) : value;
        const ordinary = batch.filter(event => event.kind !== 'cli.observation');
        if (ordinary.length === batch.length) { this.input.onEvents!(redact(batch) as readonly WorkerEvent[]); return; }
        if (ordinary.length) this.input.onEvents!(redact(ordinary) as readonly WorkerEvent[]);
        // N0: the first observation travels alone, projected by the host; a refused handover is reported by the close owner, never rethrown here.
        const row = protectedWorkerObservation(batch.find(event => event.kind === 'cli.observation'), project); this.offered = true;
        try { if (row) this.input.onEvents!([row]); } catch { /* unconfirmed handover: WORKER_EVENTS_SEAL_FAILED at close */ }
      } } : {}),
      ...(this.resolved.maxTurns === undefined ? {} : { maxTurns: this.resolved.maxTurns }),
      ...(this.measurement ? { measurement: this.measurement.model } : {}), beforeSpawn: async () => {
        // At this barrier the driver proves no child exists. A refusal must release the unused login.
        this.started = false;
        await guard();
        if (!await this.input.fence()) throw new SupervisorError('SUPERVISOR_CANCELLED');
        this.started = true;
      }, onSpawn: pid => this.spawned(pid) }, combined);
    if (!isDeepStrictEqual(this.driver.tools.session, session)) throw new SupervisorError('SUPERVISOR_IDENTITY_CONFLICT');
    this.bridge = await createNativeToolBridge({ port: this.driver.tools, bridge: this.resolved.entry.bridge, limits: this.input.ports.bridgeLimits,
      correlationKind: nativeAgentCorrelationKind(this.resolved.entry), signal: combined,
      ...(this.input.knownSecrets ? { knownSecrets: this.input.knownSecrets } : {}) });
    return guard;
  }
  private async run(signal?: AbortSignal): Promise<SandboxResult> {
    const deadline = AbortSignal.timeout(this.resolved.options.deadlineMs), combined = AbortSignal.any([this.lifetime.signal, deadline, ...(signal ? [signal] : [])]);
    let interruptCause: SandboxResult['interruptCause'];
    const stop = () => { interruptCause ??= sandboxInterruptCause(deadline.aborted ? 'deadline' : 'signal', combined.reason); };
    combined.addEventListener('abort', stop, { once: true }); if (combined.aborted) stop();
    let confirmed = false, outcome: SandboxResult, diagnostic: typeof CODEX_TOOL_ITEM_RESERVATION | undefined, settledFailure: string | undefined, primaryFailure: string | undefined;
    try { work: {
      const ready = await inspectNativeCliWorker(this.resolved.binding, this.input.ports);
      if (ready.state !== 'ready') { outcome = this.unknown(ready.reason); break work; }
      if (this.seal && !isDeepStrictEqual(this.seal, ready.execution)) throw new SupervisorError('SUPERVISOR_IDENTITY_CONFLICT');
      const guard = this.guard ?? await this.setup(combined, ready.execution);
      const binding = this.resolved.nativeSubscription!;
      // The driver checks again after asynchronous realm setup, immediately before spawn.
      await guard();
      if (combined.aborted) throw new SupervisorError('SUPERVISOR_CANCELLED');
      this.started = true; this.acceptingEvents = true;
      const result = await this.driver!.run(this.bridge!, combined);
      confirmed = result.termination === 'confirmed';
      primaryFailure = result.refusal ?? result.failureCode;
      if (result.cleanupError) {
        settledFailure = primaryFailure
          ?? headlessDiagnosticIdentifier(result.cleanupError.code, result.cleanupError.params ?? {}) ?? 'NATIVE_WORKER_STOP_UNCONFIRMED';
        outcome = this.unknown(settledFailure); break work;
      }
      if (result.termination !== 'confirmed') { outcome = this.unknown('NATIVE_WORKER_TERMINATION_UNKNOWN'); break work; }
      if (result.stopped && !this.verification) { outcome = this.unknown(primaryFailure ?? 'NATIVE_WORKER_TERMINATION_UNKNOWN'); break work; }
      if (result.refusal) {
        const turnOnly = result.refusal === 'NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED' && result.text === CODEX_TOOL_ITEM_RESERVATION;
        const reason = turnOnly ? CODEX_TOOL_ITEM_RESERVATION : nativeWorkerGuardRefusal(result.refusal);
        if (reason && !this.verification && !turnOnly) { outcome = this.unknown(result.refusal); break work; }
        // A turn-only failure abandons the verification claim when the Attempt releases.
        if (reason === CODEX_TOOL_ITEM_RESERVATION) diagnostic = reason;
        else if (reason) this.verdict = { state: 'refused', reason };
        outcome = { handle: this.handle, result: { kind: 'exited', exitCode: 1 }, stdout: '', stderr: reason ?? result.refusal, outputCompleteness: 'complete', interrupted: false }; break work;
      }
      if (primaryFailure === 'NATIVE_WORKER_READ_CALL_UNANSWERED') {
        if (!this.input.stallRecovery) {
          outcome = { handle: this.handle, result: { kind: 'exited', exitCode: 1 }, stdout: '', stderr: primaryFailure, failureCode: primaryFailure,
            outputCompleteness: 'partial', interrupted: combined.aborted }; break work;
        }
        interruptCause ??= 'inactivity';
        outcome = { handle: this.handle, result: { kind: 'exited', exitCode: 1 }, stdout: '', stderr: primaryFailure, failureCode: primaryFailure,
          outputCompleteness: 'partial', interrupted: true, interruptCause }; break work;
      }
      if (result.status === 'completed' && !combined.aborted) this.verdict = { state: 'verified' };
      const bridge = this.bridge!;
      let text = bridge.project(result.text);
      if (binding.finalReport) {
        const known = combineKnownSecrets(bridge.known, this.input.knownSecrets ?? EMPTY_KNOWN_SECRETS);
        try {
          JSON.parse(result.text);
          text = projectJsonStrings(result.text, (value, field, parent) =>
            field === 'summary' && parent === 'handoff' || ['question', 'reason', 'openQuestions', 'sharedNotes'].includes(field)
            ? redactWorkText(value, known) : bridge.project(value));
        } catch { /* An invalid report keeps the original record projection. */ }
      }
      if (Buffer.byteLength(text) > this.resolved.options.outputBytes) { outcome = this.unknown('NATIVE_WORKER_OUTPUT_LIMIT'); break work; }
      const report = binding.finalReport ? readFinalReportText(text, []) : null;
      const stdout = report ? `${JSON.stringify({ schemaVersion: 1, kind: 'native-worker-report', ...report })}\n` : text;
      if (Buffer.byteLength(stdout) > this.resolved.options.outputBytes) { outcome = this.unknown('NATIVE_WORKER_OUTPUT_LIMIT'); break work; }
      outcome = { handle: this.handle, result: { kind: 'exited', exitCode: result.status === 'completed' && !combined.aborted ? 0 : 1 },
        stdout, ...(primaryFailure === 'NATIVE_WORKER_ITEM_ERROR' ? { stderr: primaryFailure, failureCode: primaryFailure } : { stderr: '' }), outputCompleteness: 'complete', interrupted: combined.aborted, ...(interruptCause ? { interruptCause } : {}) };
    } } catch (error) {
      settledFailure = error instanceof DeckentError ? headlessDiagnosticIdentifier(error.code, error.params ?? {}) : undefined;
      // A grant can precede cancellation while the last guard still prevents the sole driver call. A lost fence alone proves no cancellation.
      const guarded = (error instanceof SupervisorError && error.code === 'SUPERVISOR_CANCELLED')
        || (error instanceof DeckentError && error.code === 'DISPATCH_FENCED');
      outcome = !this.started && !this.worker && guarded && (this.cancelled || await this.input.cancelRequested?.().catch(() => false))
        ? { handle: this.handle, result: { kind: 'exited', exitCode: 1 }, stdout: '', stderr: '', outputCompleteness: 'complete', interrupted: true, interruptCause: interruptCause ?? 'cancel' }
        : this.unknown(settledFailure ?? (combined.aborted ? 'NATIVE_WORKER_STOP_UNCONFIRMED' : 'NATIVE_CLI_WORKER_UNAVAILABLE'));
    }
    finally {
      this.acceptingEvents = false;
      combined.removeEventListener('abort', stop);
      // Failed/unverified tool settlement cannot become a successful process result.
      const [closed, cancelled, disposed] = await Promise.allSettled([this.bridge?.close(), this.tools?.cancel(), this.driver?.close()]);
      if (!settledFailure && [closed, cancelled, disposed].some(result => result.status === 'rejected'))
        outcome = this.unknown(primaryFailure ?? 'NATIVE_WORKER_STOP_UNCONFIRMED');
      else if (!settledFailure && cancelled.status === 'fulfilled') {
        const closure = cancelled.value;
        const tools = this.tools;
        if (tools && (!closure || closure.turnId !== tools.session.turnId || closure.generation !== tools.session.generation
          || closure.effects !== 'settled' || closure.pendingCallIds.length)) outcome = this.unknown(primaryFailure ?? 'NATIVE_WORKER_EFFECTS_UNKNOWN');
      }
    }
    // An unconfirmed launcher can still be using the sign-in. Keep its kernel slot until host exit.
    if (this.started && confirmed) await this.releaseLogin?.();
    if (this.started && !confirmed) await this.releaseLogin?.markTerminationUnconfirmed?.().catch(() => { /* Keep custody and report the original failure. */ });
    const expiry = this.tools?.workerApprovalExpiry?.();
    if (expiry && !diagnostic && primaryFailure === 'APPROVAL_EXPIRED' && outcome.result.kind === 'exited'
      && outcome.result.exitCode === 1 && !outcome.interrupted && !combined.aborted) return { ...outcome, workerApprovalExpiry: expiry };
    if (!diagnostic) return outcome;
    // The first call can settle its approval after the stream refuses the second request.
    return { ...outcome, stderr: diagnostic, stdout: this.tools?.terminalFailure?.() === 'approval-expired' ? 'APPROVAL_EXPIRED' : outcome.stdout };
  }
  /** 246a: the launcher's start-time identity at spawn; without it there is no incarnation and so no later proof (the slot stays held). */
  private spawned(pid: number) {
    const startedAtMs = processStartedAtMs(pid);
    if (startedAtMs === null || this.worker) return;
    this.worker = Object.freeze({ kind: 'process' as const, pid, startedAt: new Date(startedAtMs).toISOString() });
    this.spawnRetained = this.hooks?.spawned?.(this.worker).catch(() => undefined);
  }
  /** 246a: only after this execution settled; a running worker is never proven gone. */
  async observeTermination(request: SandboxRequest, worker: Parameters<NonNullable<ExecutionSupervisor['observeTermination']>>[1]) {
    this.check(request); return this.result ? nativeWorkerTermination(worker) : null;
  }
  async cancel(request: SandboxRequest) {
    this.check(request); this.cancelled = true; this.lifetime.abort();
    const result = this.running ? await this.running : this.unknown('NATIVE_WORKER_NOT_STARTED');
    return { handle: result.handle, result: result.result };
  }
  async observe(request: SandboxRequest) {
    this.check(request); const result = this.result ?? this.unknown('NATIVE_WORKER_CUSTODY_UNKNOWN');
    return { handle: result.handle, result: result.result };
  }
  async recoverOutput(request: SandboxRequest) { this.check(request); return { stdout: this.result?.stdout ?? '', stderr: this.result?.stderr === CODEX_TOOL_ITEM_RESERVATION ? CODEX_TOOL_ITEM_RESERVATION : '', completeness: 'partial' as const }; }
  async collectOutputFiles(request: SandboxRequest) {
    this.check(request); if (this.result?.result.kind !== 'exited') throw new SupervisorError('SUPERVISOR_NOT_TERMINAL');
    return this.resolved.options.outputFiles ? collectDockerOutputFiles(request.workspace, this.resolved.options.outputFiles) : [];
  }
  async inspectActivity(request: SandboxRequest) {
    this.check(request);
    if (this.result?.result.kind === 'exited') return { handle: this.handle, state: 'exited' as const };
    return this.driver?.inspectActivity ? this.driver.inspectActivity() : { handle: null, state: 'unknown' as const };
  }
  /** Called only after DispatchApplication has retained output and terminal evidence. Unknown CLI/effects keep capacity for reconciliation. */
  async release(request: SandboxRequest): Promise<'absent'> {
    this.check(request); if (this.released) return 'absent';
    return this.releasing ??= this.settleRelease().finally(() => { this.releasing = undefined; });
  }
  private async settleRelease(): Promise<'absent'> {
    if (this.started && this.result?.result.kind !== 'exited') throw new SupervisorError('SUPERVISOR_NOT_TERMINAL');
    if (this.verification) {
      if (this.result?.result.kind === 'exited' && this.verdict) await this.verification.finish(this.verdict);
      else if (!this.started || this.result?.result.kind === 'exited') await this.verification.abandon();
    }
    await this.releaseCapacity(); this.released = true; this.forget?.(); return 'absent';
  }
  async close(): Promise<void> {
    if (this.started || this.released) return;
    try {
      if (!this.running) await Promise.all([this.bridge?.close(), this.tools?.cancel(), this.driver?.close()]);
    } finally { await this.release(this.input.request); }
  }
}
