import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { WORKER_END_SCHEMA_VERSION, nativeCallObservationSchema, type WorkerEvent, type HeadlessEgress, type RateLimitFact } from '#domain/index.js';
import { modelInvocationProfileDigest } from '#engine/index.js';
import { redactJsonFields, workerEndCode, type DeckentError } from '#platform/index.js';
import { loginGuardPath, stopLogin, nativeCliAgent, nativeEffortArgs } from '#adapters/core/native-cli-registry/index.js';
import { codexAgentTurn, nativeAgentLaunch } from '#adapters/core/native-cli-headless/index.js';
import { createNativeLineObserver, createNormalizerState, createCodexState, flushUnmapped, nativeQuotaPolicy } from '#adapters/core/native-connection/index.js';
import type { ProcessCommand, ProcessEvidence, ProcessLineConsumer, ProcessMeasurement } from '#adapters/core/process-runner/index.js';
import { CODEX_TOOL_ITEM_RESERVATION, nativeWorkerPreflight, nativeWorkerToolGate, nativeWorkerProcessResult, type ToolSessionPort, type NativeAgentExecution, type ClaudeAgentResult } from '#capabilities/index.js';
import type { NativeCliWorkerPorts, NativeCliWorkerDriver } from './ports.js';
import { codexModelReader } from './codex-model.js';
import { watchCodexReads } from './read-watch.js';
import { NativeCliWorkerError } from './profile.js';

type Prepared = Parameters<typeof codexAgentTurn>[0];
type Preflight = Parameters<typeof codexAgentTurn>[1];
type Entry = NonNullable<ReturnType<typeof nativeCliAgent>>;
type Bounds = Omit<Extract<ProcessCommand, { schemaVersion: 2 }>, 'requestId' | 'executable' | 'args' | 'cwd' | 'env' | 'schemaVersion'>;
type Bridge = Parameters<NativeCliWorkerDriver['run']>[0];
type ClaudeDriver = ToolSessionPort & { readonly signal: AbortSignal; line: ProcessLineConsumer;
  finish(evidence: ProcessEvidence): ClaudeAgentResult | { kind: 'completed'; text: string };
  observedFacts?(): Readonly<{ builtinPluginCount: number; paidExtraUsage: RateLimitFact | null; terminal: boolean }> };
/** K16 binds its public preflight/realm and K2 exports here. No adapter-internal import or host-spawn alternative. */
export interface NativeCliWorkerTransport {
  readonly profile: Prepared['profile'];
  preflight(signal: AbortSignal): Promise<{ execution: NativeAgentExecution; preflight: Preflight }>;
  claudeDriver(input: { entry: Entry; port: ToolSessionPort; model: string; cliVersion: string; runDir: string; outputMaxBytes: number;
    quotaPolicy: ReturnType<typeof nativeQuotaPolicy> }): ClaudeDriver;
  runIsolated(entry: Entry, spawn: { executable: string; program: Preflight['program']; args: readonly string[]; env: Readonly<Record<string, string>>; stateDir: string; runDir: string; configDir: string;
    promptFile: string; mcpConfigFile?: string; mcp: Bridge; now: () => number; measurement?: ProcessMeasurement }, bounds: Bounds, signal: AbortSignal,
    line: ProcessLineConsumer): Promise<ProcessEvidence & { egress: HeadlessEgress; limit: string | null; cleanupError?: DeckentError }>;
}

/** F2-7: the worker-event class of each bridged Deckent tool (its own spec's class), so a read, edit or command reads as one and an edited path counts as changed. */
const WORKER_CLASS: Readonly<Record<ToolSessionPort['session']['tools'][number]['toolClass'], string>> = { read: 'read', edit: 'edit', shell: 'shell', deckent: 'other', mcp: 'network' };
const bridgeToolClasses = (prefix: string, tools: ToolSessionPort['session']['tools']) => new Map(tools.map(tool => [prefix + tool.name, WORKER_CLASS[tool.toolClass]]));
/** Pure factory. The sole model spawn is run(), using K16's existing isolated runner and login lock. */
export function createNativeCliWorkerDriver(input: Parameters<NativeCliWorkerPorts['driver']>[0], transport: NativeCliWorkerTransport,
  signal: AbortSignal): NativeCliWorkerDriver {
  const entry = nativeCliAgent(input.binding.protocolFamily);
  if (!entry || modelInvocationProfileDigest(transport.profile) !== input.binding.profileDigest
    || !isDeepStrictEqual(transport.profile.adapter.definition, input.binding.definition)
    || input.maxTurns !== undefined && !entry.command.capabilities.maxTurns
    || Buffer.byteLength(input.user) > entry.headless.limits.stdinMaxBytes || Buffer.byteLength(input.system) > entry.headless.limits.stdinMaxBytes)
    throw new NativeCliWorkerError('NATIVE_CLI_WORKER_UNAVAILABLE');
  const gate = nativeWorkerToolGate(input.tools, signal);
  let reads: ReturnType<typeof watchCodexReads> | undefined;
  const observe = gate.tools.observeReadDecision;
  const tools: ToolSessionPort = { ...gate.tools, ...(observe ? {
    observeReadDecision: (id, notify) => observe(id, decision => { notify(decision); reads?.decided(id, decision); }),
  } : {}) };
  let claude: ClaudeDriver | undefined, runDir: string | undefined, dispose: (() => Promise<void>) | undefined, used = false, ended = false;
  let probe: ReturnType<NativeCliWorkerTransport['preflight']> | undefined;
  const check = (current: AbortSignal) => probe ??= transport.preflight(current);
  return { tools,
    async preflight(current) { await check(current); },
    async run(bridge, runSignal) {
      if (used) throw new NativeCliWorkerError('NATIVE_CLI_WORKER_UNAVAILABLE'); used = true;
      const combined = AbortSignal.any([signal, runSignal]), checked = await nativeWorkerPreflight(() => check(combined), combined);
      if (!checked) { ended = true; gate.stop(); return { termination: 'confirmed', status: 'cancelled', text: '' }; }
      if (!isDeepStrictEqual(checked.execution, input.execution)) throw new NativeCliWorkerError('NATIVE_CLI_WORKER_UNAVAILABLE');
      runDir = await realpath(await mkdtemp(join(input.binding.definition.stateDir, 'worker-run-')));
      const effortArgs = input.effort ? nativeEffortArgs(entry.command.capabilities.reasoningEffort, input.effort) : [];
      const prepared: Prepared = { profile: transport.profile, definition: input.binding.definition, entry, model: input.model,
        system: input.system, user: input.user, effortArgs };
      claude = entry.agent.transport.kind === 'claude-mcp' ? transport.claudeDriver({ entry, port: input.tools, model: input.model,
        cliVersion: checked.preflight.version, runDir, outputMaxBytes: input.outputBytes, quotaPolicy: nativeQuotaPolicy() }) : undefined;
      let unanswered = false;
      reads = watchCodexReads(tools, input.deadlineMs, (id, received) => {
        if (combined.aborted || gate.signal.aborted || lineStopped) return;
        unanswered = true;
        input.onInactivity?.(); gate.stop();
        try { input.onEvents?.([{ schemaVersion: 1, kind: 'cli.error', sequence: ++sequence, atMs: Math.max(0, Date.now() - state.startMs),
          reason: `NATIVE_WORKER_READ_CALL_UNANSWERED received=${received} ${(bridge.project?.(id) ?? id).slice(0, 96)}` }]); } catch { /* Diagnostics cannot veto a stop. */ }
      });
      const source = 'workerModel' in entry.agent.transport ? entry.agent.transport.workerModel : undefined;
      const reader = source?.reader === 'responses-websocket-v1'
        ? codexModelReader(input.model, entry.headless.limits.maxLineBytes, source.maxBytes, bridge.turnToken, bridge.project) : undefined;
      const turn = claude ? undefined : codexAgentTurn(prepared, checked.preflight, tools.session, id => {
        const host = gate.lookup(id);
        if (!host || host.result.outcome.status === 'ok') return host;
        return { ...host, result: redactJsonFields(host.result, bridge.project) as typeof host.result };
      }, undefined, undefined, AbortSignal.any([combined, gate.signal]), undefined, 'worker', reads, reader?.notice);
      gate.bind(claude ?? { async propose(call, correlation, callSignal) {
        if (!turn?.accepts(call)) throw new NativeCliWorkerError('NATIVE_CLI_WORKER_UNAVAILABLE');
        return input.tools.propose(call, correlation, callSignal);
      } });
      const launch = await nativeAgentLaunch(entry, { session: tools.session, runDir, configDir: input.binding.definition.configDir, model: input.model, system: input.system,
        user: input.user, effortArgs, ...(input.maxTurns === undefined ? {} : { maxTurns: input.maxTurns }), turnToken: bridge.turnToken, bridgeUrl: bridge.url,
        timeoutMs: input.deadlineMs, outputMaxBytes: input.outputBytes }); dispose = launch.dispose;
      let end: Extract<WorkerEvent, { kind: 'session.ended' }> | undefined;
      const state = createNormalizerState([bridge.turnToken], Date.now(), undefined, bridgeToolClasses(entry.bridge.toolPrefix, tools.session.tools)), codex = createCodexState(),
        observer = createNativeLineObserver(entry.command.capabilities.eventStream, state, codex,
        events => {
          for (const event of events) {
            if (event.kind === 'session.ended') {
              gateway();
              if (reader) { end = event as typeof end; continue; }
            }
            input.onEvents?.([{ ...event, sequence: ++sequence } as WorkerEvent]);
          }
        });
      if (bridge.project) state.projectError = bridge.project;
      let sequence = 0, sampled = false;
      const gateway = () => {
        const counts = !sampled && bridge.mcpStatistics?.();
        if (counts) input.onEvents?.([{ schemaVersion: 1, kind: 'bridge.gateway', sequence: ++sequence, atMs: Math.max(0, Date.now() - state.startMs), ...counts }]);
        sampled = true;
      };
      bridge.observeCalls?.(event => {
        if (event.phase === 'received') reads?.received(event.callId);
        if (event.phase === 'settled') reads?.settled(event.callId);
        input.onEvents?.([{ ...event, schemaVersion: 1, kind: 'bridge.call', sequence: ++sequence, atMs: Math.max(0, event.atMs - state.startMs) }]);
      });
      let lineStopped = false, observed = false, reconnecting = false;
      // N0: at most one count-only observation from host-known values: before session.ended on an accepted result line, otherwise once the runner settles.
      const observe = () => {
        const facts = claude?.observedFacts?.(); if (observed || !facts || !input.onEvents) return; observed = true;
        const observation = nativeCallObservationSchema.safeParse({ schemaVersion: 1, cliVersion: checked.preflight.version,
          builtinPlugins: facts.builtinPluginCount ? { names: [], omitted: facts.builtinPluginCount } : null, paidExtraUsage: facts.paidExtraUsage });
        if (observation.success) input.onEvents([{ schemaVersion: 1, kind: 'cli.observation', sequence: ++sequence, atMs: Math.max(0, Date.now() - state.startMs), observation: observation.data }]);
      };
      const evidence = await transport.runIsolated(entry, { ...launch.spawn,
        ...(reader && source ? { env: { ...launch.spawn.env, RUST_LOG: source.filter } } : {}), executable: checked.preflight.executable, program: checked.preflight.program, stateDir: input.binding.definition.stateDir,
        mcp: bridge, now: Date.now, ...(input.measurement ? { measurement: input.measurement } : {}) },
      launch.bounds, AbortSignal.any([combined, gate.signal, ...(claude ? [claude.signal] : [])]), Object.assign((raw: string) => {
        const refusal = turn?.line(raw);
        if (refusal?.body.refusal === 'login-required') stopLogin(loginGuardPath(input.binding.definition.configDir, input.binding.definition.stateDir));
        const stop = claude ? claude.line(raw) === 'stop' : !!refusal;
        reconnecting = !!refusal && 'subtype' in refusal.body && refusal.body.subtype === 'reconnect-limit';
        // The CLI's own error is the reason the turn ended: record it. A guard's refusal of a tool item or one more reconnect notice is not.
        if (refusal && (refusal.body.refusal === 'guard' ? refusal.body.field === 'NATIVE_WORKER_ITEM_ERROR' : !reconnecting)) { codex.refused = true; observer.observe(Buffer.from(raw + '\n')); }
        if (stop) { lineStopped = true; return 'stop' as const; }
        if (claude?.observedFacts?.().terminal) observe();
        observer.observe(Buffer.from(raw + '\n'));
      }, reader ? { filterStderr: reader.filterStderr } : {}, input.onSpawn ? { spawned: input.onSpawn } : {}, input.beforeSpawn ? { beforeSpawn: input.beforeSpawn } : {})).catch((error: unknown) => {
        if (end) input.onEvents?.([{ ...end, sequence: ++sequence }]);
        throw error;
      }).finally(() => { reads?.close(); observe(); });
      ended = true; gate.stop(); observer.flush(); gateway(); input.onEvents?.(flushUnmapped(state).map(event => ({ ...event, sequence: ++sequence })) as WorkerEvent[]);
      // stdout may close before the last model report on stderr. Seal the pair only after both pipes drain.
      if (end && reader) {
        const { startedModel, usedModels } = reader.finish(end);
        if (startedModel) input.onEvents?.([{ schemaVersion: 1, kind: 'session.started', sequence: ++sequence, atMs: end.atMs,
          provider: entry.id, model: startedModel, cliVersion: checked.preflight.version }]);
        input.onEvents?.([{ ...end, sequence: ++sequence, ...(usedModels.length ? { models: usedModels } : {}) }]);
      }
      const finished = claude?.finish(evidence), result = turn?.end({ exited: evidence.reason === 'exit', exitCode: evidence.exitCode }, evidence.egress);
      if (unanswered && !gate.refused() && !lineStopped) return { termination: evidence.cleanupError ? 'unverified' : 'confirmed', status: 'cancelled', text: '',
        failureCode: 'NATIVE_WORKER_READ_CALL_UNANSWERED', ...(evidence.cleanupError ? { cleanupError: evidence.cleanupError } : {}) };
      // A clean-up failure keeps the established classification below; the turn-only refusal applies to a settled run.
      if (!evidence.cleanupError && result && 'refusal' in result && 'field' in result.refusal.body && result.refusal.body.field === CODEX_TOOL_ITEM_RESERVATION)
        return { termination: 'confirmed', status: 'failed', text: CODEX_TOOL_ITEM_RESERVATION, refusal: 'NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED' };
      const settled: Awaited<ReturnType<NativeCliWorkerDriver['run']>> = nativeWorkerProcessResult(evidence, combined.aborted, gate.refused(), finished,
        result ? { ...result, lineStopped } : undefined, gate.terminalFailure());
      // The one place every worker ending passes: the sealed log keeps the host's cause, which the ledger's closed failure list does not name.
      const timedOut = !lineStopped && (evidence.reason === 'timeout' || combined.aborted && (combined.reason as Error | undefined)?.name === 'TimeoutError');
      const code = settled.status === 'completed' ? undefined : settled.failureCode ?? settled.refusal, unnamed = !code || code === 'NATIVE_WORKER_STOP_UNCONFIRMED';
      const cause = timedOut && (unnamed || code === 'NATIVE_WORKER_DEADLINE_REACHED') ? { code: 'NATIVE_WORKER_DEADLINE_REACHED', limitMs: input.deadlineMs }
        : unnamed && combined.aborted || reconnecting || !code || code === 'APPROVAL_EXPIRED' ? undefined : { code: workerEndCode(code, settled.check) };
      if (cause) input.onEvents?.([{ schemaVersion: WORKER_END_SCHEMA_VERSION, kind: 'worker.end', sequence: ++sequence, atMs: Math.max(0, Date.now() - state.startMs), ...cause, termination: settled.termination }]);
      return settled;
    },
    async close() {
      // A thrown runner has no process-end proof; retain private files for reconciliation rather than remove a live CLI's files.
      if (used && !ended) return;
      try { await dispose?.(); } finally { if (runDir) await rm(runDir, { recursive: true, force: true }); gate.clear(); }
    },
  };
}
