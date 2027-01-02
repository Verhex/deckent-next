import { withRecordedToolError, errorCallArgs } from '../../fixtures/native-headless/recorded-error.js';
import { expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, rmdir, writeFile, readdir, readFile, lstat, unlink } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createNativeToolBridge } from '#adapters/core/native-tool-bridge/index.js';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fixtureExecution } from '../support/execution-registry.js';
import { admitRunAttempts } from '../support/admission.js';
import { workerLoginWaits, FileArtifactStore, openSqliteAttemptStore, GitRunWorkspaceProvider, sealAttemptWorkerEvents, openWorkerEventSink, sealWorkerEventLog, WORKER_EVENT_SEAL_RESERVE_BYTES } from '#adapters/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { contextDispatchAuthorization } from '#composition/core/policy/index.js';
import { createNativeCodingTemplate, compileNativeCodingWorkInput, assertNativeWorkerBinding, bindNativeWorkerEffort } from '#adapters/core/native-coding/index.js';
import { ErrorRegistry, processStartedAtMs, snapshotKnownSecrets } from '#platform/index.js';
import { classifyDockerTaskEffects, validateDockerTaskProfile } from '#adapters/core/docker-supervisor/index.js';
import { nativeCliAgent, nativeWorkerPolicy, workerLogin, stopLogin, reopenLogin } from '#adapters/core/native-cli-registry/index.js';
import { nativeAgentFlagSetDigest } from '#adapters/core/native-cli-headless/index.js';
import { nativeWorkerEventRetentionBytes, openNativeEgressGateway, finalReportTextInstruction, nativeProjectionDispatch, reportLanguageInstruction } from '#adapters/core/native-connection/index.js';
import { createNativeCliWorkerProfile, resolveNativeCliWorkerProfile, inspectNativeCliWorker, prepareNativeCliWorker,
  validateNativeCliWorkerSupervisorProfile, nativeCliWorkerFence, recordedNativeCliWorkerSupervisor, nativeWorkerCustodyFile, createNativeWorkerEvents,
  createNativeCliWorkerDriver, executionTask, executionTaskSilenceDeadline, executionTaskHiddenPaths, type NativeCliWorkerTransport,
  type NativeCliWorkerFenceReader, type NativeCliWorkerBinding, type NativeCliWorkerPorts, type NativeCliWorkerDriver } from '#adapters/core/native-cli-worker/index.js';
import { createClaudeAgentDriver, nativeWorkerProcessResult, type NativeAgentExecution, type ToolSessionPort } from '#capabilities/index.js';
import { sandboxObservationSchema, type SandboxRequest } from '#engine/index.js';
import { runNodeProcess } from '#adapters/core/process-runner/index.js';
import { applyAttemptObservation, applyTaskEvaluation, createAttempt, createRun, observeRunAttempt, reserveRunTasks,
  readWorkerModelPin, summarizeWorkerEvents, workerEventSchema, type WorkerEvent, modelInvocationProfileSchema } from '#domain/index.js';
import { evaluateAutonomy, projectAttemptWorkerModels, describeRunWorkerModels, agentToolResult, RunApplication, RunCancellationCoordinator, DispatchApplication, modelInvocationProfileDigest, RunWorkspaceAcquisitionApplication, runAgentTurn, verifiedPrincipal, type AgentTurnPorts } from '#engine/index.js';
import { initLine, assistantLine, resultLine } from '../../fixtures/native-headless/stream.js';
import claudeCli from '../../fixtures/native-headless/claude-cli-2.1.355.json' with { type: 'json' };
import { workspacePatchFixture } from '../support/workspace-patch-fixture.js';

const entry = nativeCliAgent('claude-code-stream-json')!;
const binding: NativeCliWorkerBinding = { schemaVersion: 1, connectionId: 'aabbccdd-1234-4123-8123-123456789abc', protocolFamily: entry.headless.protocolFamily ?? entry.command.capabilities.eventStream,
  profileDigest: 'b'.repeat(64), resourceKey: 'opaque-subscription-fixture', definition: { schemaVersion: 1, executable: '/fixture/cli',
    configDir: '/fixture/global/headlessLogins/cli', stateDir: '/fixture/global/connections/cli', ownerUid: 1000, minCliVersion: '2.1.0', delegatedUse: null } };
const execution: NativeAgentExecution = { schemaVersion: 1, capability: 'NativeAgentExecution', executable: binding.definition.executable,
  cliVersion: '2.1.317', ownerUid: 1000, profileDigest: binding.profileDigest, flagSetDigest: nativeAgentFlagSetDigest(entry) };
const docker = { imageId: 'sha256:' + 'a'.repeat(64), memoryBytes: 268435456, pids: 64, cpus: 1, logMaxSizeKiB: 64, logMaxFiles: 2,
  tmpBytes: 16777216, deadlineMs: 20000, controlTimeoutMs: 10000, outputBytes: 65536 };
const invocation = { provider: entry.id, cliVersion: execution.cliVersion, discovery: { schemaVersion: 1, mode: 'disabled' }, permissionMode: 'unattended' };
const workInput = { schemaVersion: 1, task: 'Update the scoped note.', scope: { paths: ['note.txt'] }, acceptance: 'The note matches the requested text.',
  model: { channelId: 'fixture-channel', modelId: 'fixture-exact-model', auxiliaryModelIds: [] } };
const profile = () => compileNativeCodingWorkInput(createNativeCodingTemplate(docker, invocation, binding), workInput);
it('compiles a dependency declaration to a nonlaunchable native v2 profile until scoped input custody is supplied', async () => {
  const declaration = createNativeCodingTemplate(docker, invocation, binding, 'node-npm');
  const compiled = compileNativeCodingWorkInput(declaration, workInput), resolved = resolveNativeCliWorkerProfile(compiled);
  expect(declaration.parameters['dependencyLayout']).toBe('node-npm');
  expect(compiled.adapter).toEqual({ id: 'native-cli-worker', version: 2 });
  expect(resolved.dependencies).toEqual({ state: 'declared', layout: 'node-npm' });
  const f = fixture();
  await expect(prepareNativeCliWorker({ profile: compiled, request: { ...request, argv: resolved.argv }, ports: f.ports, fence: f.fence }))
    .rejects.toMatchObject({ code: 'SUPERVISOR_IDENTITY_CONFLICT' });
  expect(f.ports.capacity.acquire).not.toHaveBeenCalled();
  const sealed = createNativeCliWorkerProfile(resolved.base, resolved.binding, { state: 'sealed', layout: 'node-npm', platform: 'linux-x64', project: '/fixture/project',
    workTarget: '/fixture/project', listDigest: 'd'.repeat(64), lockfileDigest: 'e'.repeat(64), approval: { scopeId: 'scope', commandId: 'create' } });
  expect(resolveNativeCliWorkerProfile(JSON.parse(JSON.stringify(sealed))).dependencies).toEqual(sealed.parameters['dependencies']);
  expect(() => resolveNativeCliWorkerProfile({ ...sealed, adapter: { ...sealed.adapter, version: 1 } })).toThrow('NATIVE_CLI_WORKER_PROFILE_INVALID');
});
it('K27: native defaults use the enforcing native bound, preserve declarations and leave Docker defaults unchanged', () => {
  for (const family of ['claude-code-stream-json', 'codex-jsonl']) {
    const agent = nativeCliAgent(family)!;
    const native = { ...binding, protocolFamily: family }, call = { ...invocation, provider: agent.id };
    const template = createNativeCodingTemplate(docker, call, native), compiled = resolveNativeCliWorkerProfile(compileNativeCodingWorkInput(template, workInput));
    expect(compiled.environment).toEqual({ schemaVersion: 1, requirements: [{ id: 'node', kind: 'executable', target: 'node' },
      { id: 'node-heap', kind: 'node-heap', target: 'node', expect: '1610612736' }] });
    const declared = { schemaVersion: 1, requirements: [{ id: 'operator', kind: 'executable', target: 'operator-node' }] };
    expect(resolveNativeCliWorkerProfile(compileNativeCodingWorkInput(createNativeCodingTemplate({ ...docker, environment: declared }, call, native), workInput)).environment).toEqual(declared);
  }
  const template = createNativeCodingTemplate(docker, { ...invocation, provider: 'codex' });
  expect((template.parameters['docker'] as { environment: unknown }).environment).toEqual({ schemaVersion: 1,
    requirements: [{ id: 'node', kind: 'executable', target: 'node' }, { id: 'node-heap', kind: 'node-heap', target: 'node', expect: '201326592' }] });
});
const request: SandboxRequest = { protocolVersion: 1, identity: { scopeId: 'scope', runId: 'run', taskId: 'task', attemptId: 'attempt', generation: 1, layoutRevision: 'layout' },
  workspace: '/fixture/attempt/workspace', argv: resolveNativeCliWorkerProfile(profile()).argv };
const session = { schemaVersion: 1 as const, turnId: 'fixture-turn', generation: 1, approvalTtlMs: 5000,
  tools: [{ name: 'read_file', version: 1, toolClass: 'read' as const, description: 'Read the Attempt workspace', inputSchema: { type: 'object' as const, properties: {} } }] };
const closure = { turnId: session.turnId, generation: session.generation, pendingCallIds: [], termination: 'confirmed' as const, effects: 'settled' as const };
const report = { schemaVersion: 1, summary: 'scoped answer', changedFiles: [], checks: [], openIssues: [] };
const offered = (sequence: number, cliVersion: string, fact: string): Extract<WorkerEvent, { kind: 'cli.observation' }> => ({ schemaVersion: 1, sequence, atMs: 1, kind: 'cli.observation', observation: {
  schemaVersion: 1, cliVersion, builtinPlugins: { names: [fact], omitted: 1 }, paidExtraUsage: { kind: 'overage', status: fact, window: fact, resetsAtMs: null } } });
function fixture() {
  const release = vi.fn(async () => {}), run = vi.fn<NativeCliWorkerDriver['run']>(async () => ({ termination: 'confirmed', status: 'completed', text: JSON.stringify(report) }));
  const tools: ToolSessionPort = { session, propose: vi.fn(async call => ({ schemaVersion: 1, turnId: session.turnId, generation: session.generation,
    deckentCallId: call.id, outcome: { status: 'ok', text: 'workspace result' } })),
  cancel: vi.fn(async () => ({ kind: 'cancelled', ...closure })), revoke: vi.fn(async () => ({ kind: 'revoked', ...closure })) };
  const ports: NativeCliWorkerPorts = { readiness: vi.fn(async () => ({ state: 'ready', execution })), f08: vi.fn(async () => execution),
    recheck: vi.fn(async () => {}), capacity: { acquire: vi.fn(async () => ({ state: 'acquired', release })) }, openTools: vi.fn(async () => tools),
    driver: vi.fn(async input => ({ tools: input.tools, run, close: vi.fn(async () => {}) })),
    bridgeLimits: { idleMs: 300, maxConnections: 2, replayMaxEntries: 4, replayMaxBytes: entry.bridge.frameMaxBytes * 4 } };
  const fence = vi.fn(async () => true);
  return { ports, release, run, tools, fence };
}
async function prepared(f = fixture(), language?: string, extra: Partial<Parameters<typeof prepareNativeCliWorker>[0]> = {}) {
  const result = await prepareNativeCliWorker({ profile: profile(), request, ports: f.ports, fence: f.fence, ...(language ? { language } : {}), ...extra });
  expect(result.state).toBe('ready'); if (result.state !== 'ready') throw new Error('fixture-not-ready');
  return { ...f, supervisor: result.supervisor };
}

/** A v1 Claude Docker template as written before alpha.64 (owner 2026-11-08: creating one is refused now; Run admission refuses it). */
const legacyTemplate = () => { const codex = createNativeCodingTemplate(docker, { ...invocation, provider: 'codex' }), parameters = codex.parameters as { invocation: object };
  return { ...codex, parameters: { ...parameters, invocation: { ...parameters.invocation, provider: invocation.provider } } }; };
it('K12: v2 template freezes a separate tokenless backend; legacy v1 remains unchanged and no silent migration occurs', () => {
  const legacy = compileNativeCodingWorkInput(legacyTemplate(), workInput);
  expect(() => createNativeCodingTemplate(docker, invocation)).toThrow(expect.objectContaining({ code: 'NATIVE_DOCKER_SUBSCRIPTION_UNAVAILABLE' })); // no new v1 Claude template
  for (const locale of ['en', 'tr'] as const) expect(ErrorRegistry.createError('NATIVE_DOCKER_SUBSCRIPTION_UNAVAILABLE', { locale }).message).toContain('deckent coding template --connection');
  expect(legacy.adapter).toEqual({ id: 'docker', version: 2 });
  const template = createNativeCodingTemplate(docker, invocation, binding), worker = profile();
  expect(template.adapter).toEqual({ id: 'native-coding-template', version: 2 });
  expect(worker.adapter).toEqual({ id: 'native-cli-worker', version: 1 });
  expect(profile()).toEqual(worker); expect(resolveNativeCliWorkerProfile(worker).base.parameters).toEqual({ ...legacy.parameters,
    environment: { schemaVersion: 1, requirements: [{ id: 'node', kind: 'executable', target: 'node' }, { id: 'node-heap', kind: 'node-heap', target: 'node', expect: '1610612736' }] } });
  expect(resolveNativeCliWorkerProfile(worker).base.id).toBe(template.id);
  expect(worker.id).toBe(template.id); expect(worker.version).toBe(template.version);
  expect(() => compileNativeCodingWorkInput({ ...template, adapter: { ...template.adapter, version: 1 } }, workInput)).toThrow('NATIVE_CODING_TEMPLATE_INVALID');
  expect([createNativeCliWorkerProfile(legacy, binding), legacy].map(classifyDockerTaskEffects)).toEqual(['unknown', 'workspace-only']); // a worker on the person's own login is never run again by itself
  expect(() => createNativeCliWorkerProfile(legacy, { ...binding, protocolFamily: 'unavailable' })).toThrow('NATIVE_CLI_WORKER_PROFILE_INVALID');
  expect(() => createNativeCliWorkerProfile({ ...legacy, adapter: { ...legacy.adapter, version: 1 } }, binding)).toThrow();
  // R8b (owner D1b): without Docker settings the worker template has the default limits and no image; the compiled worker resolves for admission
  // and keeps its silence deadline, its base is stored without an image (KG7 F3: no placeholder), the Docker task validator still refuses that
  // base, and a plain Docker template without an image is refused.
  const imageless = compileNativeCodingWorkInput(createNativeCodingTemplate(undefined, invocation, binding), workInput), base = resolveNativeCliWorkerProfile(imageless).base;
  expect(base.parameters).not.toHaveProperty('imageId'); expect(executionTask(imageless).options).not.toHaveProperty('imageId'); expect(executionTaskSilenceDeadline(imageless)).toBe(1200000);
  expect(() => validateDockerTaskProfile(base)).toThrow('DOCKER_TASK_PROFILE_INVALID');
  expect(executionTaskHiddenPaths(imageless)).toEqual(executionTaskHiddenPaths(worker)); // C2: the same pinned checkout shaping as with an image
  expect(() => createNativeCodingTemplate(undefined, invocation)).toThrow();
});
it('K12: new backend refuses native discovery and unprovable helper models instead of dropping capabilities', () => {
  const repository = createNativeCodingTemplate(docker, { ...invocation, discovery: { schemaVersion: 1, mode: 'repository' } }, binding);
  expect(() => compileNativeCodingWorkInput(repository, workInput)).toThrow('NATIVE_CLI_WORKER_PROFILE_INVALID');
  expect(() => compileNativeCodingWorkInput(createNativeCodingTemplate(docker, invocation, binding), {
    ...workInput, model: { ...workInput.model, auxiliaryModelIds: ['helper-model'] } })).toThrow('NATIVE_CLI_WORKER_PROFILE_INVALID');
});
it('K12: unsealed, stale F08, mismatched executable and unavailable readiness never acquire capacity or construct a driver', async () => {
  const f = fixture();
  f.ports.f08 = async () => null;
  expect(await prepareNativeCliWorker({ profile: profile(), request, ports: f.ports, fence: f.fence })).toEqual({ state: 'waiting', reason: 'NATIVE_WORKER_F08_REQUIRED' });
  f.ports.f08 = async () => ({ ...execution, cliVersion: '2.1.316' });
  expect(await inspectNativeCliWorker(binding, f.ports)).toEqual({ state: 'waiting', reason: 'NATIVE_WORKER_F08_REQUIRED' });
  const directory = await mkdtemp(join(tmpdir(), 'deckent-worker-recheck-'));
  const executable = join(directory, 'program');
  const recorded = { ...binding, definition: { ...binding.definition, executable } };
  try {
    f.ports.readiness = async () => ({ state: 'ready', execution: { ...execution, executable: '/foreign/cli' } });
    expect(await inspectNativeCliWorker(recorded, f.ports)).toEqual({
      state: 'waiting', reason: 'HEADLESS_CLI_UNAVAILABLE__CHECK_RECORDED_PATH_MISSING',
    });
    await writeFile(executable, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    expect(await inspectNativeCliWorker(recorded, f.ports)).toEqual({ state: 'waiting', reason: 'NATIVE_AGENT_CAPABILITY_UNSEALED' });
  } finally {
    await rm(executable, { force: true });
    await rmdir(directory);
  }
  f.ports.readiness = async () => ({ state: 'unknown', reason: 'NATIVE_AGENT_LOGIN_REQUIRED' });
  expect(await inspectNativeCliWorker(binding, f.ports)).toEqual({ state: 'waiting', reason: 'NATIVE_AGENT_LOGIN_REQUIRED' });
  expect(f.ports.capacity.acquire).not.toHaveBeenCalled(); expect(f.ports.driver).not.toHaveBeenCalled();
});
it('K12: capacity is owned by the shared opaque resource; a busy login waits without starting tools or CLI', async () => {
  const f = fixture(); f.ports.capacity.acquire = vi.fn(async () => ({ state: 'waiting' }));
  expect(await prepareNativeCliWorker({ profile: profile(), request, ports: f.ports, fence: f.fence })).toEqual({ state: 'waiting', reason: 'NATIVE_WORKER_CAPACITY_WAIT' });
  expect(f.ports.capacity.acquire).toHaveBeenCalledWith(request, binding, expect.any(AbortSignal));
  expect(f.ports.openTools).not.toHaveBeenCalled(); expect(f.ports.driver).not.toHaveBeenCalled();
});
it('K12: output stays under DispatchApplication custody; transport receives no workspace or task argv and dispatch is once only', async () => {
  const f = await prepared(), result = await f.supervisor.execute(request);
  expect(result).toMatchObject({ result: { kind: 'exited', exitCode: 0 }, outputCompleteness: 'complete' });
  expect(JSON.parse(result.stdout)).toEqual({ schemaVersion: 1, kind: 'native-worker-report', status: 'reported', report });
  expect(await f.supervisor.execute(request)).toEqual(result); expect(f.run).toHaveBeenCalledTimes(1);
  expect(f.ports.openTools).toHaveBeenCalledWith(request, binding, expect.any(AbortSignal), {});
  const input = vi.mocked(f.ports.driver).mock.calls[0]![0];
  expect(input.model).toBe('fixture-exact-model'); expect(input.user).toContain(workInput.task);
  // R9k: a bridge worker has no CLI report flag, so the task itself asks for the report contract the host reads.
  expect(input.user.endsWith(`\n\n${finalReportTextInstruction()}`)).toBe(true);
  // D4: with the person's language the instruction ends with the language line (schema unchanged before it).
  const tr = await prepared(fixture(), 'tr'); await tr.supervisor.execute(request);
  const user = vi.mocked(tr.ports.driver).mock.calls[0]![0].user;
  expect(user.endsWith(`\n\n${finalReportTextInstruction()}\n\n${reportLanguageInstruction('tr')}`)).toBe(true); expect(user).toContain('ISO 639-1 code "tr"');
  expect(JSON.stringify(input)).not.toContain(request.workspace); expect(input).not.toHaveProperty('argv');
  expect(f.release).not.toHaveBeenCalled();
  await f.supervisor.release(request); await f.supervisor.release(request); expect(f.release).toHaveBeenCalledTimes(1);
  expect(() => validateNativeCliWorkerSupervisorProfile({})).toThrow();
  validateNativeCliWorkerSupervisorProfile(await f.supervisor.captureProfile());
  await expect(f.supervisor.observe({ ...request, workspace: '/other' })).rejects.toThrow('SUPERVISOR_IDENTITY_CONFLICT');
});
it('K12: an acquired slot is released without spawning when dispatch preparation ends before launch', async () => {
  const f = await prepared(); await f.supervisor.close();
  expect(f.release).toHaveBeenCalledTimes(1); expect(f.run).not.toHaveBeenCalled();
  await expect(f.supervisor.execute(request)).rejects.toThrow('SUPERVISOR_NOT_TERMINAL');
});
it('K12: declared files reuse the existing confined output collector after process and tools settle', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'native-worker-output-')), f = fixture();
  try {
    await writeFile(join(workspace, 'answer.txt'), 'declared-output');
    const outputFiles = { maxBytes: 128, maxFiles: 1, files: [{ name: 'answer', path: 'answer.txt', maxBytes: 128 }] };
    const outputProfile = compileNativeCodingWorkInput(createNativeCodingTemplate({ ...docker, outputFiles }, invocation, binding), workInput);
    const scoped = { ...request, workspace }, p = await prepareNativeCliWorker({ profile: outputProfile, request: scoped, ports: f.ports, fence: f.fence });
    expect(p.state).toBe('ready'); if (p.state !== 'ready') throw new Error('fixture-not-ready');
    await p.supervisor.execute(scoped); const files = await p.supervisor.collectOutputFiles(scoped);
    if (process.platform === 'linux') { expect(files[0]?.status).toBe('collected'); if (files[0]?.status === 'collected') expect(Buffer.from(files[0].bytes).toString()).toBe('declared-output'); }
    else expect(files[0]?.status).toBe('unavailable');
    await p.supervisor.release(scoped);
  } finally { await rm(workspace, { recursive: true, force: true }); }
});
it('K12: a lost fence or revoked lease between preparation and spawn never invokes the CLI', async () => {
  const reader: NativeCliWorkerFenceReader = { loadRun: async () => ({ state: { kind: 'running' }, cancelRequested: false }),
    load: async () => ({ identity: request.identity, cancelRequested: false }), loadBoundDispatch: async () => null, loadRunReceipt: async () => null };
  expect(await nativeCliWorkerFence(reader, request.identity)).toBe(true);
  reader.load = async () => ({ identity: { ...request.identity, generation: 2 }, cancelRequested: false });
  expect(await nativeCliWorkerFence(reader, request.identity)).toBe(false);
  const f = await prepared(); f.fence.mockResolvedValue(false);
  expect(await f.supervisor.execute(request)).toMatchObject({ result: { kind: 'unknown' } }); expect(f.run).not.toHaveBeenCalled();
  await f.supervisor.close(); expect(f.release).toHaveBeenCalledTimes(1);
  const revoked = await prepared(); revoked.ports.recheck = async () => { throw new Error('revoked'); };
  expect(await revoked.supervisor.execute(request)).toMatchObject({ result: { kind: 'unknown' } }); expect(revoked.run).not.toHaveBeenCalled(); await revoked.supervisor.close();
  const changed = await prepared(), newer = { ...execution, cliVersion: '2.1.318' };
  changed.ports.readiness = async () => ({ state: 'ready', execution: newer }); changed.ports.f08 = async () => newer;
  // Owner 2026-11-05: a CLI auto-update does not stall the worker; it runs on the connection's current sealed version.
  expect((await changed.supervisor.execute(request)).result).not.toMatchObject({ reasonCode: 'NATIVE_AGENT_CAPABILITY_UNSEALED' });
  expect(changed.run).toHaveBeenCalled(); await changed.supervisor.close();
});
it('a lost fence during realm preparation refuses the final spawn and gives back unused capacity', async () => {
  const f = fixture();
  f.ports.driver = async input => ({ tools: input.tools, close: async () => {}, async run(bridge, signal) {
    f.fence.mockResolvedValue(false);
    await input.beforeSpawn!();
    return f.run(bridge, signal);
  } });
  const { supervisor } = await prepared(f);
  await supervisor.execute(request);
  await supervisor.close();
  expect(f.run).not.toHaveBeenCalled();
  expect(f.release).toHaveBeenCalledOnce();
});
it('only the claimed, still-bound worker survives an operator hold and cancellation stops its next call', async () => {
  const f = fixture(), { identity } = request, now = Date.now();
  const held = { kind: 'parked' as const, reason: 'operator-hold' as const, since: now, deadline: now + 60000, note: 'wait' };
  const bindings = [{ identity, observedRevision: null, observedKind: null }];
  const dispatch = { launch: 'granted', grant: { generation: identity.generation }, owner: 'worker', request } as const;
  const reader: NativeCliWorkerFenceReader = { loadRun: async () => ({ state: { kind: 'running' }, bindings, cancelRequested: false }),
    load: async () => ({ identity, cancelRequested: false }), loadBoundDispatch: async () => dispatch as never, loadRunReceipt: async () => null };
  const fence = () => nativeCliWorkerFence(reader, identity);
  const hold = () => { reader.loadRun = async () => ({ state: held, bindings, cancelRequested: false }); };
  f.ports.driver = async input => ({ tools: input.tools, close: async () => {}, async run() {
    hold();
    const propose = (id: string) => input.tools.propose({ id, name: 'read_file', argumentsJson: '{}' },
      { kind: 'claude-tool-use', toolUseId: id, deckentCallId: id }, new AbortController().signal);
    await propose('continued');
    reader.load = async () => ({ identity, cancelRequested: true });
    await expect(propose('cancelled')).rejects.toThrow('SUPERVISOR_CANCELLED');
    return { termination: 'confirmed', status: 'completed', text: 'cancelled' };
  } });
  const active = await prepared(f, undefined, { fence });
  const late = await prepared(fixture(), undefined, { fence });
  expect(await active.supervisor.execute(request)).toMatchObject({ result: { kind: 'exited', exitCode: 1 }, interrupted: true });
  expect(f.tools.propose).toHaveBeenCalledOnce(); expect(f.tools.revoke).toHaveBeenCalledOnce();
  reader.load = async () => ({ identity, cancelRequested: false });
  reader.loadBoundDispatch = async () => null;
  await late.supervisor.execute(request); expect(late.run).not.toHaveBeenCalled();
  reader.loadBoundDispatch = async () => dispatch as never;
  await late.supervisor.close(); await active.supervisor.release(request);
  expect(await fence()).toBe(true);
  reader.loadRunReceipt = async () => ({ fenced: true }); expect(await fence()).toBe(false);
  reader.loadRunReceipt = async () => null;
  reader.loadRun = async () => ({ state: { ...held, holdSource: 'auditor' }, bindings, cancelRequested: false });
  expect(await fence()).toBe(false);
  reader.loadRun = async () => ({ state: { ...held, deadline: now }, bindings, cancelRequested: false });
  expect(await fence()).toBe(false);
  reader.loadRun = async () => ({ state: { ...held, reason: 'needs-input' }, bindings, cancelRequested: false });
  expect(await fence()).toBe(false);
  reader.loadRun = async () => ({ state: held, bindings: [], cancelRequested: false });
  expect(await fence()).toBe(false);
  hold();
  for (const change of [{ terminal: {} }, { cancellation: {} }, { grant: { generation: 2 } }, { request: { ...request, identity: { ...identity, generation: 2 } } }]) {
    reader.loadBoundDispatch = async () => ({ ...dispatch, ...change }) as never;
    expect(await fence()).toBe(false);
  }
  reader.loadBoundDispatch = async () => ({ ...dispatch, launch: 'pending', grant: undefined }) as never;
  expect(await fence()).toBe(true);
  reader.loadBoundDispatch = async () => null; expect(await fence()).toBe(false);
});

it('K12: each tool admission rechecks the fence and lease; a later denial is never converted to another command', async () => {
  const f = fixture(), call = { id: 'original-call', name: 'read_file', argumentsJson: '{"path":"note.txt"}' };
  f.ports.driver = vi.fn(async input => ({ tools: input.tools, close: async () => {}, async run() {
    await input.tools.propose(call, { kind: 'claude-tool-use', toolUseId: 'original-tool', deckentCallId: call.id }, new AbortController().signal);
    f.fence.mockResolvedValue(false);
    await expect(input.tools.propose({ ...call, id: 'second-call' }, { kind: 'claude-tool-use', toolUseId: 'second-tool', deckentCallId: 'second-call' }, new AbortController().signal))
      .rejects.toThrow('SUPERVISOR_CANCELLED');
    expect(f.tools.revoke).toHaveBeenCalledOnce();
    f.fence.mockResolvedValue(true);
    await expect(input.tools.propose({ ...call, id: 'after-revocation' }, { kind: 'claude-tool-use', toolUseId: 'late-tool', deckentCallId: 'after-revocation' }, new AbortController().signal))
      .rejects.toThrow('SUPERVISOR_CANCELLED');
    return { termination: 'confirmed', status: 'completed', text: 'one scoped call' };
  } }));
  const p = await prepared(f);
  expect(await p.supervisor.execute(request)).toMatchObject({ result: { kind: 'exited', exitCode: 1 }, interrupted: true });
  expect(f.tools.propose).toHaveBeenCalledTimes(1); expect(f.tools.propose).toHaveBeenCalledWith(call, expect.anything(), expect.any(AbortSignal));
  expect(f.ports.recheck).toHaveBeenCalledTimes(4); await p.supervisor.release(request);
  const restarted = fixture(), next = { ...request, identity: { ...request.identity, generation: 2, attemptId: 'replacement' } };
  const receipt = { renewal: { expiresAt: Date.now() - 1 } } as NonNullable<import('#domain/index.js').RunSnapshot['bindings'][number]['restartReceipt']>;
  const bindings = [{ identity: next.identity, observedRevision: null, observedKind: null, restartReceipt: receipt }];
  const reader: NativeCliWorkerFenceReader = {
    loadRun: async () => ({ state: { kind: 'running' }, bindings, cancelRequested: false }),
    load: async () => ({ identity: next.identity, cancelRequested: false }), loadRunReceipt: async () => null,
    loadBoundDispatch: async () => ({ launch: 'granted', grant: { generation: next.identity.generation }, owner: 'worker', request: next } as never),
  };
  const restartFence = () => nativeCliWorkerFence(reader, next.identity, receipt);
  restarted.ports.driver = async input => ({ tools: input.tools, close: async () => {}, async run() {
    const propose = (id: string) => input.tools.propose({ ...call, id }, { kind: 'claude-tool-use', toolUseId: id, deckentCallId: id }, new AbortController().signal);
    await propose('after-expiry');
    const held = { kind: 'parked' as const, reason: 'operator-hold' as const, note: 'hold', since: 20, deadline: Date.now() + 60000 };
    reader.loadRun = async () => ({ state: held, bindings, cancelRequested: false });
    expect(await restartFence()).toBe(true);
    reader.loadRun = async () => ({ state: held, bindings: [{ ...bindings[0]!, restartReceipt: undefined }], cancelRequested: false });
    expect(await restartFence()).toBe(false);
    reader.loadRun = async () => ({ state: { kind: 'parked', reason: 'operator-hold', note: 'hold', since: 20, deadline: 100 }, bindings, cancelRequested: false });
    await expect(propose('after-park')).rejects.toThrow('SUPERVISOR_CANCELLED');
    return { termination: 'confirmed', status: 'completed', text: JSON.stringify(report) };
  } });
  const live = await prepared(restarted, undefined, { request: next, fence: restartFence });
  expect(await live.supervisor.execute(next)).toMatchObject({ result: { kind: 'exited', exitCode: 1 }, interrupted: true });
  expect(restarted.tools.propose).toHaveBeenCalledOnce();
  expect(restarted.tools.revoke).toHaveBeenCalledOnce();
  await live.supervisor.release(next);
  const withdrawn = fixture();
  withdrawn.ports.driver = vi.fn(async input => ({ tools: input.tools, close: async () => {}, async run() {
    withdrawn.ports.recheck = async () => { throw new Error('lease-revoked'); };
    await expect(input.tools.propose(call, { kind: 'claude-tool-use', toolUseId: 'original-tool', deckentCallId: call.id }, new AbortController().signal))
      .rejects.toThrow('lease-revoked');
    expect(withdrawn.tools.revoke).toHaveBeenCalledOnce();
    return { termination: 'confirmed', status: 'completed', text: 'must not succeed after revocation' };
  } }));
  const denied = await prepared(withdrawn);
  expect(await denied.supervisor.execute(request)).toMatchObject({ result: { kind: 'exited', exitCode: 1 }, interrupted: true });
  expect(withdrawn.tools.propose).not.toHaveBeenCalled(); await denied.supervisor.release(request);
});
it('K12: cancellation aborts the same driver, closes the facade/session and keeps the first stop cause', async () => {
  const early = await prepared(), beforeSetup = early.supervisor.execute(request);
  expect(await early.supervisor.cancel(request)).toMatchObject({ result: { kind: 'exited', exitCode: 1 } });
  expect(await beforeSetup).toMatchObject({ interrupted: true, interruptCause: 'cancel' });
  expect(early.run).not.toHaveBeenCalled(); await early.supervisor.close();
  const f = fixture(); let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  f.run.mockImplementation(async (_bridge, signal) => { entered(); await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    return { termination: 'confirmed', status: 'completed', text: 'late answer' }; });
  const p = await prepared(f), running = p.supervisor.execute(request); await started;
  const observed = await p.supervisor.cancel(request), result = await running;
  expect(sandboxObservationSchema.parse(observed)).toEqual({ handle: result.handle, result: result.result });
  expect(result).toMatchObject({ result: { kind: 'exited', exitCode: 1 }, interrupted: true, interruptCause: 'cancel' });
  // N0 R2: a concurrent release (custody sweep, patch preparation) joins the one in flight; capacity and the claim settle once.
  expect(f.tools.cancel).toHaveBeenCalledOnce(); await Promise.all([p.supervisor.release(request), p.supervisor.release(request)]); expect(f.release).toHaveBeenCalledOnce();
  // N0: a cancel before any observation hands over nothing; a cancel after one keeps exactly that one row for the Attempt.
  expect(p.supervisor.offeredObservation()).toBe(false);
  const g = fixture(), rows: WorkerEvent[] = [], driver = g.ports.driver, begun = Promise.withResolvers<void>(); let offer!: (events: readonly WorkerEvent[]) => void;
  g.ports.driver = async (input, signal) => { offer = input.onEvents!; return driver(input, signal); };
  g.run.mockImplementation(async (_bridge, signal) => { offer([offered(1, 'cli-1', 'five_hour')]); begun.resolve(); await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    return { termination: 'confirmed', status: 'completed', text: 'late answer' }; });
  const q = await prepared(g, undefined, { onEvents: batch => rows.push(...batch) }), cancelled = q.supervisor.execute(request); await begun.promise; await q.supervisor.cancel(request); await cancelled;
  expect(rows).toEqual([{ ...offered(1, 'cli-1', 'five_hour'), observation: { ...offered(1, 'cli-1', 'five_hour').observation, builtinPlugins: { names: [], omitted: 2 } } }]);
  expect(q.supervisor.offeredObservation()).toBe(true); await q.supervisor.release(request);
});
it('K12: uncertain process or effects cannot produce terminal success or release capacity', async () => {
  const f = fixture(); f.tools.cancel = async () => ({ ...closure, kind: 'cancelled', effects: 'unknown' });
  const p = await prepared(f); expect(await p.supervisor.execute(request)).toMatchObject({ result: { kind: 'unknown', reasonCode: 'NATIVE_WORKER_EFFECTS_UNKNOWN' } });
  await expect(p.supervisor.release(request)).rejects.toThrow('SUPERVISOR_NOT_TERMINAL'); expect(f.release).not.toHaveBeenCalled();
  const fresh = await prepared(); expect(await fresh.supervisor.observe(request)).toMatchObject({ result: { kind: 'unknown', reasonCode: 'NATIVE_WORKER_CUSTODY_UNKNOWN' } }); await fresh.supervisor.close();
});
it('preserves ordinary work and masks the configured value in a native worker question', async () => {
  const f = fixture(), secret = 'configured-question-value', sample = 'When token === null compare ';
  f.ports.driver = async input => ({ tools: input.tools, close: async () => {}, async run() {
    return { termination: 'confirmed', status: 'completed', text: JSON.stringify({ ...report,
      exit: { schemaVersion: 1, kind: 'needs-input', question: sample + secret + ' and ' + secret.replace('question', 'ques\ntion') + ', password=' + 'hunter2xyz' } }) };
  } });
  const p = await prepared(f, undefined, { knownSecrets: snapshotKnownSecrets([{ name: 'CONFIG', value: secret }]) });
  const output = await p.supervisor.execute(request);
  expect(output.stdout.includes(secret)).toBe(false);
  expect(JSON.parse(output.stdout).report.exit.question).toBe(sample + '[REDACTED] and [REDACTED], password=[REDACTED]');
  await p.supervisor.release(request);
});
it('K12: echoed bridge authority is redacted from retained output and a changed request cannot acquire capacity', async () => {
  const f = fixture(); let token = '';
  f.ports.driver = async input => ({ tools: input.tools, close: async () => {}, async run(bridge) {
    token = bridge.turnToken; return { termination: 'confirmed', status: 'completed', text: JSON.stringify({ ...report, summary: `echo ${token}` }) };
  } });
  const p = await prepared(f), output = await p.supervisor.execute(request);
  expect(output.stdout).not.toContain(token); expect(output.stdout).toContain(`‹secret:${entry.bridge.tokenEnvName}›`); await p.supervisor.release(request);
  // N0: the supervisor projects the observation itself (turn token, configured secret; names never travel), only while the CLI runs; a throwing
  // handover is not rethrown and stays offered without a held row (the close owner reports it).
  const secret = 'fx-secret-9876', rows: WorkerEvent[] = [], seen = fixture(); let late!: () => void;
  seen.ports.driver = async input => ({ tools: input.tools, close: async () => {}, async run(bridge) {
    input.onEvents!([offered(1, bridge.turnToken, secret)]); late = () => input.onEvents!([offered(2, 'cli-2', 'five_hour')]);
    return { termination: 'confirmed', status: 'completed', text: JSON.stringify(report) };
  } });
  const s = await prepared(seen, undefined, { knownSecrets: snapshotKnownSecrets([{ name: null, value: secret }]), onEvents: batch => rows.push(...batch) });
  expect(await s.supervisor.execute(request)).toMatchObject({ result: { kind: 'exited', exitCode: 0 } }); late();
  expect(rows).toEqual([{ ...offered(1, `‹secret:${entry.bridge.tokenEnvName}›`, secret), observation: { schemaVersion: 1, cliVersion: `‹secret:${entry.bridge.tokenEnvName}›`,
    builtinPlugins: { names: [], omitted: 2 }, paidExtraUsage: { kind: 'overage', status: '?', window: '?', resetsAtMs: null } } }]);
  expect(JSON.stringify(rows)).not.toContain(secret); await s.supervisor.release(request);
  const thrown = await prepared(seen, undefined, { onEvents: () => { throw new Error('handover refused'); } });
  expect(await thrown.supervisor.execute(request)).toMatchObject({ result: { kind: 'exited', exitCode: 0 } });
  expect(thrown.supervisor.offeredObservation()).toBe(true); await thrown.supervisor.release(request);
  const changed = fixture();
  await expect(prepareNativeCliWorker({ profile: profile(), request: { ...request, argv: ['other'] }, ports: changed.ports, fence: changed.fence })).rejects.toThrow('SUPERVISOR_IDENTITY_CONFLICT');
  expect(changed.ports.capacity.acquire).not.toHaveBeenCalled();
});
it('K12: projection retirement is explicit and registry scoped; Cursor and non-subscription dispatch are preserved', () => {
  const native = resolveNativeCliWorkerProfile(profile()).nativeSubscription!;
  expect(nativeProjectionDispatch(native, false)).toBe('legacy'); expect(nativeProjectionDispatch(native, true)).toBe('retired');
  expect(nativeProjectionDispatch({ schemaVersion: 1, provider: 'cursor' }, true)).toBe('legacy');
  expect(nativeProjectionDispatch(undefined, true)).toBe('legacy');
});
it('K17: binding and effort read base while preserving the wrapper; a mismatched base model is refused', () => {
  const original = profile(); assertNativeWorkerBinding(original);
  const bound = bindNativeWorkerEffort(original, { schemaVersion: 1, level: 'high', source: 'explicit', status: 'selected' });
  expect(bound.adapter).toEqual(original.adapter); expect(bound.id).toBe(original.id);
  expect(resolveNativeCliWorkerProfile(bound).nativeSubscription?.reasoningEffort?.level).toBe('high');
  expect(resolveNativeCliWorkerProfile(bound).binding).toEqual(binding);
  assertNativeWorkerBinding(bound);
  const base = resolveNativeCliWorkerProfile(original).base;
  const changed = { ...base, parameters: { ...base.parameters, argv: [...resolveNativeCliWorkerProfile(original).argv.slice(0, -3), 'wrong-model', '--', 'prompt'] } };
  expect(() => assertNativeWorkerBinding({ ...original, parameters: { ...original.parameters, base: changed } })).toThrow();
});
it('K17: K1 effects-settled closure and separate confirmed CLI termination can finish; a driver guard refusal cannot', async () => {
  const f = fixture(); f.tools.cancel = async () => ({ ...closure, kind: 'cancelled', termination: 'unverified' });
  const p = await prepared(f); expect(await p.supervisor.execute(request)).toMatchObject({ result: { kind: 'exited', exitCode: 0 } });
  expect(sandboxObservationSchema.parse(await p.supervisor.observe(request)).result.kind).toBe('exited'); await p.supervisor.release(request);
  for (const effects of ['settled', 'unknown'] as const) {
    const runtime = fixture();
    runtime.run.mockResolvedValue({ termination: 'confirmed', status: 'failed', text: '', refusal: 'NATIVE_AGENT_LOGIN_REQUIRED' });
    runtime.tools.cancel = async () => ({ ...closure, kind: 'cancelled', effects });
    const owner = await prepared(runtime);
    expect((await owner.supervisor.execute(request)).result.kind).toBe(effects === 'settled' ? 'exited' : 'unknown');
    if (effects === 'settled') { await owner.supervisor.release(request); expect(runtime.release).toHaveBeenCalledOnce(); }
    else await expect(owner.supervisor.release(request)).rejects.toThrow('SUPERVISOR_NOT_TERMINAL');
  }
  const refused = fixture(); refused.run.mockResolvedValue({ termination: 'confirmed', status: 'failed', text: '', refusal: 'NATIVE_AGENT_PLUGIN_UNEXPECTED' });
  const q = await prepared(refused);
  expect(await q.supervisor.execute(request)).toMatchObject({ result: { kind: 'unknown', reasonCode: 'NATIVE_AGENT_PLUGIN_UNEXPECTED' } });
  await expect(q.supervisor.release(request)).rejects.toThrow('SUPERVISOR_NOT_TERMINAL'); expect(refused.release).not.toHaveBeenCalled();
  const cleanup = fixture(), releaseLogin = Object.assign(vi.fn(async () => {}), { markTerminationUnconfirmed: vi.fn(async () => {}) });
  cleanup.ports.capacity.acquire = async () => ({ state: 'acquired', release: cleanup.release, releaseLogin });
  cleanup.run.mockResolvedValue({ termination: 'unverified', status: 'failed', text: '',
    refusal: 'NATIVE_AGENT_PLUGIN_UNEXPECTED',
    cleanupError: ErrorRegistry.createError('HEADLESS_PREFLIGHT_FAILED', { params: { check: 'lock-marker-remove' } }) });
  const unresolved = await prepared(cleanup);
  expect(await unresolved.supervisor.execute(request)).toMatchObject({ result: { kind: 'unknown', reasonCode: 'NATIVE_AGENT_PLUGIN_UNEXPECTED' },
    stdout: '', stderr: '', outputCompleteness: 'unavailable' });
  expect(releaseLogin).not.toHaveBeenCalled();
  expect(releaseLogin.markTerminationUnconfirmed).toHaveBeenCalledOnce();
  await expect(unresolved.supervisor.release(request)).rejects.toThrow('SUPERVISOR_NOT_TERMINAL');
  const lateCleanup = fixture();
  lateCleanup.run.mockResolvedValue({ termination: 'confirmed', status: 'failed', text: '', refusal: 'NATIVE_AGENT_PLUGIN_UNEXPECTED' });
  lateCleanup.ports.driver = async input => ({ tools: input.tools, run: lateCleanup.run,
    async close() { throw new Error('fixture driver disposal failure'); } });
  const late = await prepared(lateCleanup);
  expect(await late.supervisor.execute(request)).toMatchObject({ result: { kind: 'unknown', reasonCode: 'NATIVE_AGENT_PLUGIN_UNEXPECTED' },
    stdout: '', stderr: '', outputCompleteness: 'unavailable' });
  await expect(late.supervisor.release(request)).rejects.toThrow('SUPERVISOR_NOT_TERMINAL');
});
it('K17: confirmed redacted output survives owner release; restored control never spawns and rejects changed custody', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'native-worker-custody-')), f = fixture();
  const scoped = { ...request, workspace: join(directory, 'workspace') };
  try {
    const p = await prepareNativeCliWorker({ profile: profile(), request: scoped, ports: f.ports, fence: f.fence, custody: nativeWorkerCustodyFile(scoped) });
    if (p.state !== 'ready') throw new Error('fixture-not-ready');
    const output = await p.supervisor.execute(scoped), recorded = await p.supervisor.captureProfile(); await p.supervisor.release(scoped);
    const restored = recordedNativeCliWorkerSupervisor(recorded);
    expect(sandboxObservationSchema.parse(await restored.observe(scoped))).toEqual({ handle: output.handle, result: output.result });
    expect(await restored.recoverOutput(scoped)).toEqual({ stdout: output.stdout, stderr: output.stderr, completeness: 'partial' });
    expect(await restored.release(scoped)).toBe('absent'); expect(f.run).toHaveBeenCalledTimes(1);
    await expect(restored.execute(scoped)).rejects.toThrow('SUPERVISOR_REQUEST_INVALID');
    await expect(restored.observe({ ...scoped, identity: { ...scoped.identity, generation: 2 } })).rejects.toThrow('SUPERVISOR_IDENTITY_CONFLICT');
    const absent = { ...scoped, workspace: join(directory, 'absent', 'workspace') };
    expect(await restored.cancel(absent)).toMatchObject({ result: { kind: 'unknown', reasonCode: 'NATIVE_WORKER_CUSTODY_UNKNOWN' } });
    await expect(restored.release(absent)).rejects.toThrow('SUPERVISOR_RELEASE_UNCONFIRMED'); expect(f.run).toHaveBeenCalledTimes(1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
// Cancellation wins after the grant, before the native driver. Delivery can arrive after the supervisor has closed.
async function cancelBeforeDriver(directory: string, language: string) {
  const root = await mkdtemp(join(directory, 'grant-')), scoped = { ...request, workspace: join(root, 'workspace') };
  const store = await openSqliteAttemptStore(join(root, 'ledger.db'), { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' },
    { now: Date.now, timeoutMs: 86400000 }, 'allow', { validate: validateNativeCliWorkerSupervisorProfile });
  try {
    const { identity } = scoped, { scopeId, runId } = identity;
    await admitRunAttempts(store, [identity]);
    const verifier = verifiedPrincipal({ id: 'fixture', issuer: 'test', subject: 'service', assurance: 'os-user', scopeIds: [scopeId] });
    const policy = { async authorize() {} }, runs = new RunApplication(store, verifier, policy);
    const command = { schemaVersion: 1, action: 'cancel', commandId: 'cancel', scopeId, runId, expectedRevision: 1 };
    const f = await prepared(fixture(), language, { request: scoped, custody: nativeWorkerCustodyFile(scoped),
      cancelRequested: async () => !!(await store.loadBoundDispatch(identity))?.cancellation });
    f.fence.mockResolvedValueOnce(true).mockImplementationOnce(async () => {
      await runs.execute(command);
      return nativeCliWorkerFence(store, identity);
    });
    const artifacts = new FileArtifactStore({ root, maxBytes: 1048576 });
    const dispatch = (owner: typeof f.supervisor | ReturnType<typeof recordedNativeCliWorkerSupervisor>) =>
      new DispatchApplication(store, owner, verifier, policy, 'fixture', artifacts);
    const execution = await dispatch(f.supervisor).execute(scoped);
    await f.supervisor.close();
    expect(f.run).not.toHaveBeenCalled(); expect(f.tools.cancel).toHaveBeenCalledOnce();
    expect(execution.record.launch).toBe('granted');
    let now = 0;
    const delivery = new RunCancellationCoordinator(runs, store, dispatch(recordedNativeCliWorkerSupervisor(await f.supervisor.captureProfile())),
      { maxAttempts: 3, maxConcurrentDeliveries: 1, retryDelayMs: 1, claimTtlMs: 1000 }, { now: () => now, token: () => 'delivery-' + now });
    // Replaying the same command beyond both retry windows must still show a single terminal delivery.
    let result = await delivery.cancel(command);
    for (now = 10000; now <= 20000; now += 10000) result = await delivery.cancel(command);
    expect.soft({ delivery: result.outcomes[0]?.delivery, phase: (await store.loadRun(scopeId, runId))?.progress[0]?.phase,
      occupancy: (await store.readPoolCapacity('fixture-pool')).occupancy }, language).toMatchObject({
      delivery: { state: 'terminal', attempts: 1 }, phase: 'cancelled', occupancy: { execution: 0, inFlight: 0 } });
    expect.soft(execution.record.terminal, language).toMatchObject({ interrupted: true, interruptCause: 'cancel', exitCode: 1 });
  } finally { store.close(); }
}
it('K17: restored cancellation reaches the active owner; uncertain effects retain capacity', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'native-worker-cancel-')), f = fixture(), scoped = { ...request, workspace: join(directory, 'workspace') };
  let entered!: () => void; const started = new Promise<void>(resolve => { entered = resolve; });
  f.run.mockImplementation(async (_bridge, signal) => { entered(); await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
    return { termination: 'confirmed', status: 'cancelled', text: '' }; });
  f.tools.cancel = async () => ({ ...closure, kind: 'cancelled', effects: 'unknown', termination: 'unverified' });
  try {
    for (const language of ['en', 'tr']) await cancelBeforeDriver(directory, language);
    // 246a: the realm launcher's pid is reported at spawn (here a real detached child, alive then), retained through the dispatch hook and returned.
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore' }), exited = new Promise(resolve => child.once('exit', resolve));
    const driver = f.ports.driver; f.ports.driver = async (input, signal) => { input.onSpawn?.(child.pid!); return driver(input, signal); };
    const p = await prepareNativeCliWorker({ profile: profile(), request: scoped, ports: f.ports, fence: f.fence, custody: nativeWorkerCustodyFile(scoped) });
    if (p.state !== 'ready') throw new Error('fixture-not-ready');
    const spawned: unknown[] = [], running = p.supervisor.execute(scoped, undefined, { spawned: async worker => { spawned.push(worker); } }); await started;
    const restored = recordedNativeCliWorkerSupervisor(await p.supervisor.captureProfile());
    expect(await restored.cancel(scoped)).toMatchObject({ result: { kind: 'unknown', reasonCode: 'NATIVE_WORKER_EFFECTS_UNKNOWN' } });
    const settled = await running; await expect(restored.release(scoped)).rejects.toThrow('SUPERVISOR_NOT_TERMINAL'); expect(f.release).not.toHaveBeenCalled();
    // The launcher is gone (its group too): the supervisor's own proof for the unknown outcome; a live pid, the worker or a reused one, is none.
    expect(spawned).toEqual([settled.worker]); expect(settled.worker).toMatchObject({ kind: 'process', pid: child.pid });
    expect(await restored.observeTermination!(scoped, settled.worker!)).toBeNull(); // still alive: no proof, the slot stays held
    process.kill(-child.pid!, 'SIGKILL'); await exited;
    expect(await restored.observeTermination!(scoped, settled.worker!)).toEqual({ kind: 'worker-absent', worker: settled.worker });
    const alive = { kind: 'process' as const, pid: process.pid, startedAt: new Date(processStartedAtMs(process.pid)!).toISOString() };
    expect(await restored.observeTermination!(scoped, alive)).toBeNull();
    expect(await restored.observeTermination!(scoped, { ...alive, startedAt: '2026-01-01T00:00:00.000Z' })).toBeNull(); // a reused pid
  } finally { await rm(directory, { recursive: true, force: true }); }
});
it('K17: normalized evidence is bounded and sealed by the existing host verdict; no reported data stays unverified', () => {
  const accepted: WorkerEvent[] = [], native = resolveNativeCliWorkerProfile(profile()).nativeSubscription!, collector = createNativeWorkerEvents(native, batch => accepted.push(...batch));
  expect(collector.modelVerification()).toMatchObject({ status: 'unverified', observed: [] });
  collector.accept([{ schemaVersion: 1, sequence: 1, atMs: 1, kind: 'session.started', provider: native.provider, model: native.model!.modelId, cliVersion: execution.cliVersion },
    { schemaVersion: 1, sequence: 2, atMs: 2, kind: 'session.ended', outcome: 'success', turns: 1, durationMs: 1, apiDurationMs: null, costUsd: null, costBasis: null,
      tokens: null, permissionDenials: 0, models: [native.model!.modelId] }]);
  expect(accepted).toHaveLength(2); expect(collector.modelVerification()).toMatchObject({ status: 'verified', observed: [native.model!.modelId] });
  collector.accept([{ schemaVersion: 1, sequence: 3, atMs: 3, kind: 'model.verification', status: 'verified', admitted: 'forged', observed: [], unexpected: [] }]);
  expect(accepted).toHaveLength(2); expect(collector.statistics().eventsUnreported).toBe(1);
});

async function transportFixture(family: string, root?: string) {
  const stateDir = await mkdtemp(join(root ?? tmpdir(), 'native-worker-driver-')), f = fixture(), cli = nativeCliAgent(family)!;
  const bound = { ...binding, protocolFamily: family, definition: { ...binding.definition, stateDir, ...(root ? { configDir: root + '/login' } : {}) } };
  const profile = modelInvocationProfileSchema.parse({ schemaVersion: 2, id: 'fixture', version: 1, scopeId: 'scope', billingAxis: 'subscription',
    reference: { providerId: 'fixture', providerVersion: 1, modelId: 'fixture-model', modelVersion: 1 }, bindingDigest: 'a'.repeat(64),
    protocol: { family, version: 'v1' }, adapter: { id: 'native-cli-headless', version: 1, definition: bound.definition },
    allocation: { id: 'fixture', maxCalls: 1, maxInFlight: 1 }, limits: { requestMaxBytes: 65536, responseMaxBytes: 65536, timeoutMs: 20000 } });
  const seal = { ...execution, profileDigest: modelInvocationProfileDigest(profile), flagSetDigest: nativeAgentFlagSetDigest(cli) };
  const input = { binding: { ...bound, profileDigest: seal.profileDigest }, tools: f.tools, model: 'fixture-exact-model', system: 'worker core', user: 'scoped task', deadlineMs: 20000, outputBytes: 65536,
    execution: seal, ...(cli.command.capabilities.maxTurns ? { maxTurns: 3 } : {}) };
  const isolated = vi.fn<NativeCliWorkerTransport['runIsolated']>(async (_entry, spawn, _bounds, _signal, line) => {
    const values = cli.agent.transport.kind === 'claude-mcp' ? [initLine({ cwd: spawn.runDir, model: input.model, claude_code_version: seal.cliVersion }),
      assistantLine('answer', input.model), resultLine('answer', {}, input.model)] : [
      { type: 'thread.started', thread_id: 'thread' }, { type: 'turn.started' },
      { type: 'item.completed', item: { id: 'answer', type: 'agent_message', text: 'answer' } },
      { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1, cached_input_tokens: 0 } },
    ];
    for (const value of values) expect(line(JSON.stringify(value))).not.toBe('stop');
    return { schemaVersion: 1, requestId: '12345678-1234-4234-8234-123456789abc', started: true, reason: 'exit', exitCode: 0, signal: null,
      stdoutBase64: '', stderrBase64: '', stdoutTruncated: false, stderrTruncated: false, durationMs: 1, egress: { connected: 0, refused: 0, hosts: {}, other: 0 }, limit: null };
  });
  const transport: NativeCliWorkerTransport = { profile,
    preflight: vi.fn(async () => ({ execution: seal, preflight: { executable: seal.executable, program: { chosen: seal.executable, executable: seal.executable, identity: 'synthetic', fileStamp: 'synthetic', size: 0, mtimeMs: 0 }, version: seal.cliVersion, flagSetDigest: seal.flagSetDigest,
      runDir: stateDir, env: {}, isolation: { launcher: '/synthetic/bwrap', version: 'synthetic' } } })),
    claudeDriver: vi.fn(options => ({ ...options.port, signal: new AbortController().signal, line() {}, finish: () => ({ kind: 'completed', text: 'answer' }) })),
    runIsolated: isolated };
  const bridge = { turnToken: 'synthetic-turn-token', tokenEnvName: cli.bridge.tokenEnvName,
    url: `http://${cli.bridge.sentinelHost}${cli.bridge.path}` } as Parameters<NativeCliWorkerDriver['run']>[0];
  return { stateDir, input, transport, bridge, isolated, host: f };
}
/** One driver turn through the production collector, live sink and seal: what a reader of the retained log gets. */
async function sealedTurn(f: Awaited<ReturnType<typeof transportFixture>>, task: ReturnType<typeof profile>, prepared = new AbortController().signal) {
  const sink = await openWorkerEventSink(await mkdtemp(join(f.stateDir, 'sink-'))), collector = createNativeWorkerEvents(resolveNativeCliWorkerProfile(task).nativeSubscription!, events => sink.accept(events));
  const driver = createNativeCliWorkerDriver({ ...f.input, onEvents: batch => collector.accept(batch) }, f.transport, prepared);
  const result = await driver.run(f.bridge, new AbortController().signal); await driver.close();
  const lines = sealWorkerEventLog((await sink.close()).events, collector.modelVerification(), collector.statistics().eventsUnreported, nativeWorkerEventRetentionBytes() + WORKER_EVENT_SEAL_RESERVE_BYTES);
  return { result, lines, events: lines.map(line => workerEventSchema.parse(JSON.parse(line))) };
}
const launchBounds = (outputBytes: number, family: string) => { const limits = nativeCliAgent(family)!.headless.limits;
  return { outputBytes: 2 * outputBytes + limits.responseFramingBytes, stderrBytes: limits.stderrMaxBytes, maxLineBytes: limits.maxLineBytes, interruptGraceMs: limits.killGraceMs }; };
it('seals only received provider models after both pipes drain, including later responses and reroutes', async () => {
  const f = await transportFixture('codex-jsonl'), cli = nativeCliAgent(f.input.binding.protocolFamily)!;
  const task = compileNativeCodingWorkInput(createNativeCodingTemplate(docker, { ...invocation, provider: cli.id }, f.input.binding), workInput);
  const { identity } = request, { scopeId, runId, layoutRevision, taskId } = identity;
  const graph = { schemaVersion: 2, revision: 1, tasks: [{ id: taskId, kind: 'fixture', dependencies: [], acceptanceCriteria: ['content'] }],
    criterionDefinitions: [{ id: 'content', version: 1, description: 'Check note', evaluator: { id: 'test-evaluator', version: 1 }, parameters: {} }] };
  const execution = fixtureExecution(graph);
  const created = createRun({ scopeId, runId, layoutRevision }, graph, 0, { ...execution, tasks: [{ ...execution.tasks[0]!, profile: task }] });
  const attempt = applyAttemptObservation(createAttempt(identity), { protocolVersion: 1, identity, sequence: 1, eventId: 'exit', result: { kind: 'exited', exitCode: 0 } }, 0);
  const evaluating = observeRunAttempt(reserveRunTasks(created, 0, [identity], 0), 1, attempt);
  const stamp = '2026-12-30T10:24:54.422494Z ', prefix = stamp + 'TRACE tungstenite::protocol: Received message ';
  const frame = (type: string, model: string, tokens: number | null = 0) => prefix + JSON.stringify({ type, response: { model, output: 'private-response',
    ...(type === 'response.completed' && tokens !== null ? { usage: { output_tokens: tokens } } : {}) } }) + '\n';
  const pair = (model: string, tokens: number | null = 1) => frame('response.created', model) + frame('response.completed', model, tokens);
  const fake = pair('forged').replaceAll('private-response', 'assistant-content'), error = stamp + 'ERROR codex_core: real error\n', startup = 'Error: unknown configuration field\n';
  async function run(trace: string, notice?: string, oversizedPrefix?: string) {
    f.isolated.mockImplementationOnce(async (_, spawn, bounds, signal, line) => {
      expect(spawn.env['RUST_LOG']).toBe('error,tungstenite::protocol=trace,tungstenite::protocol::frame=off,opentelemetry_sdk=off,opentelemetry_otlp=off');
      const stdout = [{ type: 'thread.started', thread_id: 'thread' }, { type: 'turn.started' },
        ...(notice ? [{ type: 'item.completed', item: { type: 'error', id: 'err', message: notice } }] : []),
        { type: 'item.completed', item: { id: 'answer', type: 'agent_message', text: fake } },
        { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }].map(row => JSON.stringify(row)).join('\n') + '\n';
      const noise = stamp + 'TRACE tungstenite::protocol: Sending frame: ' + JSON.stringify({ prompt: 'private-prompt', tool: fake }) + '\n'
        + prefix + JSON.stringify({ type: 'response.output_text.delta', delta: fake }) + '\n';
      const script = `process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(startup)} + ${JSON.stringify(noise + 'private-prompt tail\n')}.repeat(200));
        ${oversizedPrefix ? `process.stderr.write(${JSON.stringify(oversizedPrefix)} + 'x'.repeat(${bounds.maxLineBytes}) + '\\n');` : ''}
        process.stderr.write(${JSON.stringify(trace + error)});`;
      const evidence = await runNodeProcess({ ...bounds, schemaVersion: 2, requestId: '12345678-1234-4234-8234-123456789abc',
        executable: process.execPath, args: ['-e', script], env: {}, cwd: spawn.runDir }, signal, line);
      expect(Buffer.from(evidence.stderrBase64, 'base64').toString()).toBe(startup + error); // plain text is the CLI's own only before its first log line
      return { ...evidence, egress: { connected: 0, refused: 0, hosts: {}, other: 0 }, limit: null };
    });
    const { result, lines, events } = await sealedTurn(f, task);
    expect(result.status).toBe('completed');
    expect(lines.join('')).not.toMatch(/private-prompt|private-response/u);
    const seal = events.find(event => event.kind === 'model.verification')!;
    const { provider, evidenceCapability, requested, init, usage, verdict, unexpected, evidence } = projectAttemptWorkerModels(evaluating, taskId, events)!;
    expect(seal).toMatchObject({ evidenceCapability, status: verdict });
    const decision = applyTaskEvaluation(evaluating, evaluating.revision, { schemaVersion: 1, evaluationId: 'evaluation', identity,
      graphRevision: 1, attemptRevision: attempt.revision, criteria: [{ criterionId: 'content', verdict: 'pass', evidenceIds: ['proof'] }],
      model: { provider, evidenceCapability, requested, init, usage, verdict, unexpected, evidence } }, { now: 1, timeoutMs: 1000 });
    expect(decision.snapshot.progress[0]!.phase).toBe(verdict === 'substituted' ? 'failed' : 'accepted');
    return seal;
  }
  try {
    expect(readWorkerModelPin(task.parameters)?.evidenceCapability).toBe('optional-session-events');
    const { base, binding } = resolveNativeCliWorkerProfile(task);
    expect(readWorkerModelPin(base.parameters)?.evidenceCapability).toBe('client-reported');
    expect(readWorkerModelPin({ schemaVersion: 1, base, binding })?.evidenceCapability).toBe('client-reported');
    const match = pair(f.input.model), verified = await run(match);
    expect(verified).toMatchObject({ status: 'verified', observed: [f.input.model], evidenceCapability: 'optional-session-events' });
    const delivery = (modelVerdict: typeof verified.status) => evaluateAutonomy({ operation: 'deliver', targetProtected: false, acceptanceVerdict: 'accepted', verificationPhase: 'accepted',
      modelVerdict, riskClass: 'small', sizeBucket: 'small', scope: 'in-scope', outOfScopeCount: 0 });
    expect(delivery(verified.status).verdict).toBe('would-deliver');
    expect(await run(match + frame('response.created', f.input.model) + frame('response.completed', 'other') + match)).toMatchObject({ status: 'substituted', unexpected: ['other'] });
    expect(await run('')).toMatchObject({ status: 'unverified', observed: [] });
    expect(await run(prefix + '{"type":"response.completed"\n')).toMatchObject({ status: 'unverified', observed: [] });
    expect(await run(match, 'model rerouted: fixture-exact-model -> alternate (Safety)')).toMatchObject({ status: 'substituted', unexpected: ['alternate'] });
    expect(await run(match + frame('response.created', f.input.model))).toMatchObject({ status: 'unverified' });
    const fallback = 'Falling back from WebSockets to HTTPS transport. disconnected';
    const sse = await run(match, fallback);
    expect(sse.status).toBe('unverified');
    expect(delivery(sse.status)).toMatchObject({ verdict: 'would-hold', reasons: ['model-verdict-not-eligible'] });
    expect(await run(frame('response.created', 'other'), fallback)).toMatchObject({ status: 'substituted', unexpected: ['other'] });
    expect(await run(match, undefined, stamp + 'TRACE tungstenite::protocol: Sending frame: ')).toMatchObject({ status: 'verified' });
    expect(await run(match, undefined, prefix)).toMatchObject({ status: 'unverified' });
    expect(await run(match, undefined, 'unknown prefix ')).toMatchObject({ status: 'unverified' });
    expect(await run(pair(f.input.model, 2))).toMatchObject({ status: 'unverified' });
    expect(await run(pair(f.input.model, null))).toMatchObject({ status: 'unverified' });
    expect(await run(match + pair(f.input.model, null))).toMatchObject({ status: 'unverified' });
    expect(await run(prefix + '\n' + match + prefix + 'going away\n')).toMatchObject({ status: 'verified' });
  } finally { await rm(f.stateDir, { recursive: true, force: true }); }
});
it('K17: Claude worker transport preserves task limits and private files through the shared isolated seam', async () => {
  const f = await transportFixture('claude-code-stream-json');
  try {
    const events: WorkerEvent[] = [], driver = createNativeCliWorkerDriver({ ...f.input, onEvents: batch => events.push(...batch) }, f.transport, new AbortController().signal);
    expect(await readdir(f.stateDir)).toEqual([]); expect(f.isolated).not.toHaveBeenCalled();
    expect(await driver.run(f.bridge, new AbortController().signal)).toMatchObject({ termination: 'confirmed', status: 'completed', text: 'answer' });
    const [, spawn, bounds] = f.isolated.mock.calls[0]!;
    expect(spawn.args).toEqual(expect.arrayContaining(['--max-turns', '3', f.input.model]));
    expect(spawn.args).not.toContain(f.bridge.turnToken); expect(spawn).not.toHaveProperty('workspace'); expect(spawn).not.toHaveProperty('inputs');
    expect(spawn.mcpConfigFile).toContain('worker-run-'); expect(bounds.timeoutMs).toBe(f.input.deadlineMs);
    // [floor] The turn token reaches Claude through the private MCP config only; the bounds are the chat formula (KG7 F1).
    expect(spawn.env).not.toHaveProperty(f.bridge.tokenEnvName); expect(await readFile(spawn.mcpConfigFile!, 'utf8')).toContain(f.bridge.turnToken);
    expect(bounds).toMatchObject(launchBounds(f.input.outputBytes, 'claude-code-stream-json'));
    expect(Buffer.from(bounds.stdinBase64!, 'base64').toString()).toBe(f.input.user); expect(events.some(row => row.kind === 'session.ended')).toBe(true);
    await driver.close(); expect(await readdir(f.stateDir)).toEqual([]);
    await expect(driver.run(f.bridge, new AbortController().signal)).rejects.toThrow('NATIVE_CLI_WORKER_UNAVAILABLE');
  } finally { await rm(f.stateDir, { recursive: true, force: true }); }
});
async function checkReadWatch(scenario: 'race' | 'lost' | 'parallel' | 'write' | 'approval' | 'answered' | 'timeout' | 'received') {
  const f = await transportFixture('codex-jsonl'), events: WorkerEvent[] = [];
  const started = Promise.withResolvers<void>(), allow = Promise.withResolvers<void>();
  const cards: string[] = [], done = Promise.withResolvers<void>(), ready = Promise.withResolvers<ToolSessionPort>();
  const offered = { ...session, approvalTtlMs: 600_000, readToolTimeoutMs: 120_000,
    tools: [...session.tools, { ...session.tools[0]!, name: 'write_file', toolClass: 'edit' as const }] };
  const serial = scenario === 'approval' || scenario === 'timeout';
  const turn = serial && runAgentTurn({ messages: [], tools: offered.tools, nativeSession: offered, signal: new AbortController().signal, emit() {} }, {
    async invokeRound() { throw Error('unexpected round'); }, now: Date.now, describe: () => null,
    async invokeAgent({ session: port }, _delta, signal) {
      const first = scenario === 'approval' && port.propose({ id: 'write', name: 'write_file', argumentsJson: '{}' },
        { kind: 'codex-mcp', deckentCallId: 'write', itemId: 'write', callId: 'write' }, signal);
      ready.resolve(port); await done.promise; await first;
      return { status: 'responded', content: 'done', reasoning: '', toolCalls: [], finish: 'stop', usage: null };
    },
    async authorize() { return scenario === 'approval' ? 'require-approval' : 'allow'; },
    async requestApproval({ tool }) { cards.push(tool.name); if (tool.name === 'write_file') await allow.promise; return 'allow'; },
    async execute(_tool, _args, signal) {
      if (scenario === 'timeout') {
        started.resolve();
        await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
        allow.resolve();
      }
      return { status: 'ok', text: 'workspace result' };
    },
  });
  const port = serial ? await ready.promise : f.input.tools;
  const tools: ToolSessionPort = { ...port, session: offered, async propose(...args) {
    if (scenario !== 'timeout') started.resolve();
    if (scenario === 'answered') await allow.promise;
    return port.propose(...args);
  } };
  const driver = createNativeCliWorkerDriver({ ...f.input, tools, deadlineMs: 1_200_000, onEvents: batch => events.push(...batch) }, f.transport, new AbortController().signal);
  const stops = scenario === 'race' || scenario === 'lost' || scenario === 'received' || scenario === 'parallel';
  const completes = scenario === 'answered' || scenario === 'approval' || scenario === 'timeout';
  const name = scenario === 'write' ? 'write_file' : 'read_file';
  const entry = nativeCliAgent('codex-jsonl')!;
  const bridge = await createNativeToolBridge({ port: driver.tools, bridge: entry.bridge, limits: f.host.ports.bridgeLimits, correlationKind: 'codex-mcp' });
  const gateway = await openNativeEgressGateway({ provider: entry.id, directory: f.stateDir, mcp: bridge });
  const post = (id: number, method: string, params: unknown, sessionId?: string) => new Promise<{ sessionId?: string; text: string }>((resolve, reject) => {
    const req = httpRequest({ socketPath: gateway.socketPath, path: bridge.url, method: 'POST', agent: false,
      headers: { host: bridge.sentinelHost, accept: 'application/json, text/event-stream', 'content-type': 'application/json',
        [entry.bridge.tokenHeaderName]: bridge.tokenHeader, ...(sessionId ? { 'mcp-session-id': sessionId } : {}) } }, response => {
      let text = ''; response.on('data', chunk => { text += String(chunk); }); response.on('error', reject);
      response.on('end', () => resolve({ sessionId: String(response.headers['mcp-session-id']), text }));
    });
    req.on('error', reject); req.end(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
  });
  f.isolated.mockImplementationOnce(async (cli, _spawn, _bounds, signal, line) => {
    const init = await post(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
    try {
      const send = (value: unknown) => expect(line(JSON.stringify(value))).not.toBe('stop');
      send({ type: 'thread.started', thread_id: 'fixture' }); send({ type: 'turn.started' });
      const item = { type: 'mcp_tool_call', id: 'item_1', tool: name, server: cli.bridge.serverName, arguments: {} };
      send({ type: 'item.started', item: { ...item, status: 'in_progress' } });
      if (completes || scenario === 'received') {
        if (scenario === 'answered') vi.advanceTimersByTime(6_000);
        const pending = post(2, 'tools/call', { name, arguments: {}, _meta: { callId: 'wire', itemId: 'fc' } }, init.sessionId);
        if (scenario === 'answered') {
          await started.promise; vi.advanceTimersByTime(119_000);
          expect.soft(signal.aborted, 'Y4').toBe(false); allow.resolve();
        }
        if (scenario === 'approval') {
          await started.promise;
          expect(cards).toEqual(['write_file']);
          vi.advanceTimersByTime(150_000);
          expect(signal.aborted).toBe(false);
          expect(events.some(event => event.kind === 'bridge.call' && event.phase === 'settled')).toBe(false);
          allow.resolve();
        }
        if (scenario === 'timeout') {
          await started.promise;
          vi.advanceTimersByTime(119_999);
          expect(events.some(event => event.kind === 'bridge.call' && event.phase === 'settled')).toBe(false);
          vi.advanceTimersByTime(1);
        }
        const data = (await pending).text.split('\n').find(row => row.startsWith('data: ') && row.includes('"result"'))!;
        const result = JSON.parse(data.slice(6)).result;
        if (scenario === 'approval') expect(cards).toEqual(['write_file', 'read_file']);
        if (scenario === 'timeout') await allow.promise;
        if (scenario === 'timeout') expect(result.content[0].text).toContain('NATIVE_BRIDGE_READ_TIMEOUT');
        if (scenario !== 'received')
          send({ type: 'item.completed', item: { ...item, status: scenario === 'timeout' ? 'failed' : 'completed', error: null, result } });
      }
      if (scenario === 'parallel') {
        send({ type: 'item.started', item: { ...item, id: 'item_2', arguments: { path: 'other' }, status: 'in_progress' } });
        await post(3, 'tools/call', { name, arguments: { path: 'other' }, _meta: { callId: 'other', itemId: 'other' } }, init.sessionId);
      }
      vi.advanceTimersByTime(124_999);
      expect(signal.aborted).toBe(false);
      vi.advanceTimersByTime(1);
      expect(signal.aborted).toBe(stops);
      if (scenario === 'race') expect(line(JSON.stringify({ type: 'item.completed', item: { ...item, server: 'foreign', status: 'failed', error: {}, result: null } }))).toBe('stop');
      expect(events.some(event => event.kind === 'tool.call' && event.toolId === 'item_1')).toBe(true);
      if (completes) {
        send({ type: 'item.completed', item: { id: 'answer', type: 'agent_message', text: 'after read' } });
        send({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1, cached_input_tokens: 0 } });
      }
      return { schemaVersion: 1, requestId: '12345678-1234-4234-8234-123456789abc', started: true, reason: completes ? 'exit' : 'cancelled', exitCode: completes ? 0 : null, signal: completes ? null : 'SIGTERM',
        stdoutBase64: '', stderrBase64: '', stdoutTruncated: false, stderrTruncated: false, durationMs: 1, egress: { connected: 0, refused: 0, hosts: {}, other: 0 }, limit: null };
    } finally { vi.useRealTimers(); }
  });
  try {
    const result = await driver.run(bridge, new AbortController().signal);
    if (scenario === 'race') expect(result).toMatchObject({ refusal: 'NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED' });
    else if (stops) {
      expect(result).toMatchObject({ status: 'cancelled', failureCode: 'NATIVE_WORKER_READ_CALL_UNANSWERED' });
      expect(events).toContainEqual(expect.objectContaining({ kind: 'cli.error', reason: 'NATIVE_WORKER_READ_CALL_UNANSWERED received=' + (scenario === 'received') + ' item_1' }));
      const host = fixture(); host.run.mockResolvedValueOnce(result);
      const plain = fixture(); plain.run.mockResolvedValueOnce(result);
      const normal = await prepared(plain);
      expect(await normal.supervisor.execute(request)).toMatchObject({ interrupted: false, result: { kind: 'exited', exitCode: 1 }, stderr: result.failureCode, failureCode: result.failureCode });
      await normal.supervisor.release(request);
      const { supervisor } = await prepared(host, undefined, { stallRecovery: true });
      expect(await supervisor.execute(request)).toMatchObject({ interrupted: true, interruptCause: 'inactivity', failureCode: result.failureCode, stderr: result.failureCode });
      await supervisor.release(request);
      const uncertain = fixture(); uncertain.run.mockResolvedValueOnce(result);
      vi.mocked(uncertain.tools.cancel).mockResolvedValueOnce({ ...closure, kind: 'cancelled', effects: 'unknown' });
      const held = await prepared(uncertain);
      expect((await held.supervisor.execute(request)).result.kind).toBe('unknown');
      await expect(held.supervisor.release(request)).rejects.toThrow('SUPERVISOR_NOT_TERMINAL');
    } else if (completes) expect(result).toMatchObject({ status: 'completed', text: 'after read' });
    else expect(result.failureCode).not.toBe('NATIVE_WORKER_READ_CALL_UNANSWERED');
  } finally { allow.resolve(); done.resolve(); await turn; await gateway.close(); await driver.close(); await rm(f.stateDir, { recursive: true, force: true }); }
}
it('K17: Codex worker uses the real K3 stream guard, token env and no invented turn limit', async () => {
  for (const scenario of ['race', 'lost', 'parallel', 'write', 'approval', 'answered', 'timeout', 'received'] as const) await checkReadWatch(scenario);
  const f = await transportFixture('codex-jsonl');
  try {
    const driver = createNativeCliWorkerDriver(f.input, f.transport, new AbortController().signal);
    expect(await driver.run(f.bridge, new AbortController().signal)).toMatchObject({ termination: 'confirmed', status: 'completed', text: 'answer' });
    const [, spawn, bounds] = f.isolated.mock.calls[0]!;
    expect(spawn.env[f.bridge.tokenEnvName]).toBe(f.bridge.turnToken); expect(spawn.args.join(' ')).not.toContain(f.bridge.turnToken);
    expect(spawn.args).not.toContain('--max-turns'); expect(spawn).not.toHaveProperty('mcpConfigFile'); expect(bounds).toMatchObject(launchBounds(f.input.outputBytes, 'codex-jsonl'));
    expect(f.transport.claudeDriver).not.toHaveBeenCalled(); expect(spawn.promptFile).toContain('worker-run-');
    await driver.close(); expect(await readdir(f.stateDir)).toEqual([]);
    expect(() => createNativeCliWorkerDriver({ ...f.input, maxTurns: 3 }, f.transport, new AbortController().signal)).toThrow('NATIVE_CLI_WORKER_UNAVAILABLE');
    const failed = await transportFixture('codex-jsonl', f.stateDir);
    const { configDir, stateDir } = failed.input.binding.definition, ledger = join(f.stateDir, 'ledger');
    await mkdir(configDir, { mode: 0o700 }); await writeFile(ledger, 'fixture');
    const use = { configDir, stateDir, ledger, family: 'codex-jsonl', resourceKey: failed.input.binding.resourceKey };
    expect(workerLogin(use, true)?.state).toBe('ready');
    const task = compileNativeCodingWorkInput(createNativeCodingTemplate(docker, { ...invocation, provider: 'codex' }, failed.input.binding), workInput);
    const shared = await transportFixture('codex-jsonl', f.stateDir), releaseLogin = vi.fn(async () => {});
    const sharedTask = compileNativeCodingWorkInput(createNativeCodingTemplate(docker, { ...invocation, provider: 'codex' }, shared.input.binding), workInput);
    const sharedRequest = { ...request, argv: resolveNativeCliWorkerProfile(sharedTask).argv };
    const openTools = vi.fn<NativeCliWorkerPorts['openTools']>(async (_request, _binding, _signal, context) => {
      expect(context.observe).toBeDefined();
      return shared.host.tools;
    });
    const sharedPorts: NativeCliWorkerPorts = { ...shared.host.ports, readiness: async () => ({ state: 'ready', execution: shared.input.execution }),
      f08: async () => shared.input.execution, capacity: { acquire: async () => ({ state: 'acquired', releaseLogin, release: shared.host.release }) },
      openTools, driver: async (input, signal) => createNativeCliWorkerDriver(input, shared.transport, signal) };
    const admitted = await prepareNativeCliWorker({ profile: sharedTask, request: sharedRequest, ports: sharedPorts, fence: shared.host.fence,
      resourceObservation: { intervalMs: 25, maxReadBytes: 65536, maxProcesses: 160 } });
    if (admitted.state !== 'ready') throw new Error('fixture-not-ready');
    try {
      expect(openTools).toHaveBeenCalledOnce(); expect(shared.isolated).not.toHaveBeenCalled();
      const runIsolated = shared.isolated.getMockImplementation()!;
      shared.isolated.mockImplementationOnce(async (entry, spawn, bounds, signal, line) => {
        expect(spawn.measurement).toBeDefined();
        line.spawned?.(process.pid);
        await openTools.mock.calls[0]![3].observe!.edit(async () => undefined);
        return runIsolated(entry, spawn, bounds, signal, line);
      });
      expect(await admitted.supervisor.execute(sharedRequest)).toMatchObject({ result: { kind: 'exited', exitCode: 0 } });
      expect(await admitted.supervisor.readResourceReceipt(sharedRequest)).toMatchObject({ worker: { pid: process.pid },
        receipt: { breakdown: { tools: { edits: 1, commands: 0 } } } });
      expect(releaseLogin).toHaveBeenCalledOnce();
      await admitted.supervisor.release(sharedRequest);
    } finally { await admitted.supervisor.close(); }
    for (const stage of ['bridge', 'preflight']) {
      const release = vi.fn(async () => {}), path = workerLogin(use)!.path;
      const ports: NativeCliWorkerPorts = { ...failed.host.ports, readiness: async () => ({ state: 'ready', execution: failed.input.execution }),
        f08: async () => failed.input.execution, capacity: { acquire: async () => ({ state: 'acquired', releaseLogin: release, release }) },
        openTools: async () => { if (stage === 'bridge') stopLogin(path); return failed.host.tools; },
        driver: async (input, signal) => createNativeCliWorkerDriver(input, failed.transport, signal) };
      if (stage === 'preflight') vi.mocked(failed.transport.preflight).mockImplementationOnce(async () => {
        stopLogin(path); throw ErrorRegistry.createError('HEADLESS_LOGIN_REQUIRED', { params: { reason: 'worker-stopped' } });
      });
      const prepared = await prepareNativeCliWorker({ profile: task, request: { ...request, argv: resolveNativeCliWorkerProfile(task).argv }, ports, fence: failed.host.fence });
      expect(prepared).toMatchObject({ state: 'waiting', reason: 'NATIVE_AGENT_LOGIN_REQUIRED' });
      expect(release).toHaveBeenCalledOnce(); expect(failed.isolated).not.toHaveBeenCalled();
      reopenLogin(path);
    }
    for (const [type, message, code] of [['turn.failed', 'Rate limit reached', 'HEADLESS_WORKER_RESULT__REASON_QUOTA'], ['turn.failed', 'HTTP 403 downloading asset', 'HEADLESS_WORKER_RESULT__REASON_INVALID_OUTPUT'],
      ['web_search', '', 'NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED'], ['reconnect', '', null], ['error', 'Please log in again', 'NATIVE_AGENT_LOGIN_REQUIRED'],
      // The worker's own words in the exact form of a host code stay its words.
      ['turn.failed', 'NATIVE_WORKER_OUTPUT_LIMIT', 'HEADLESS_WORKER_RESULT__REASON_INVALID_OUTPUT'], ['turn.failed', 'NATIVE_WORKER_DEADLINE_REACHED limitMs=5', 'HEADLESS_WORKER_RESULT__REASON_INVALID_OUTPUT']] as const) {
      const lapsed = message.startsWith('Please');
      failed.isolated.mockImplementationOnce(async (_entry, _spawn, _bounds, _signal, line) => {
        line(JSON.stringify({ type: 'thread.started', thread_id: 'fixture' })); line(JSON.stringify({ type: 'turn.started' }));
        expect(line(JSON.stringify({ type: 'error', message: 'Reconnecting... 1/5 (stream disconnected)' }))).not.toBe('stop');
        const text = message.startsWith('NATIVE_') ? message : `${message} ${failed.bridge.turnToken}`;
        if (type === 'reconnect') {
          for (let i = 0; i < 100; i++) if (line(JSON.stringify({ type: 'error', message: 'Reconnecting... 5/5' })) === 'stop') return { ...await f.isolated.mock.results[0]!.value, reason: 'stopped', exitCode: 1 };
          throw new Error('no reconnect limit');
        }
        expect(line(JSON.stringify(type === 'error' ? { type, message: text } : type === 'turn.failed' ? { type, error: { message: text } }
          : { type: 'item.completed', item: { id: 'search', type, query: 'fixture' } }))).toBe('stop');
        return { ...await f.isolated.mock.results[0]!.value, reason: 'stopped', exitCode: 1 };
      });
      const { events, lines } = await sealedTurn(failed, task);
      expect(workerLogin(use)?.state).toBe(lapsed ? 'stopped' : 'ready');
      // The CLI's own words without the token, apart from the host's cause; reconnect notices, even past their limit, are no failure reason.
      expect(events.flatMap(event => event.kind === 'cli.error' ? [event.reason] : [])).toEqual(message ? [expect.stringContaining(message)] : []);
      expect(events.flatMap(event => event.kind === 'worker.end' ? [event] : [])).toEqual(code ? [expect.objectContaining({ schemaVersion: 6, code, termination: 'confirmed' })] : []);
      expect(events.some(event => event.kind === 'session.ended')).toBe(type === 'turn.failed');
      expect(JSON.stringify(events)).not.toContain(failed.bridge.turnToken); expect(JSON.stringify(events)).not.toContain('Reconnecting');
      expect(events.map(event => event.sequence)).toEqual(events.map((_, index) => index + 1));
      const run = { execution: { tasks: [{ taskId: 'task', profile: task }] }, bindings: [{ identity: request.identity }] } as never;
      const receipt = { sha256: 'a'.repeat(64) } as never;
      const row = async () => (await describeRunWorkerModels(run, {} as never, { async loadWorkerEventLog() { return { schemaVersion: 1, identity: request.identity, events: receipt, eventCount: events.length, sealedAt: 1 }; } },
        { async read() { return Buffer.from(lines.join('')); } }, { async authorizeIdentity() {} } as never, workerLoginWaits))[0]!;
      const command = `deckent models login --connection codex --config-dir ${configDir}`;
      if (!lapsed) expect((await row()).endCause ?? null).toEqual(code && { code, termination: 'confirmed' });
      else {
        expect((await row()).endCause).toEqual({ code: 'NATIVE_AGENT_LOGIN_REQUIRED', termination: 'confirmed', signInCommand: command });
        reopenLogin(workerLogin(use)!.path); // Signed in again: the cause stays, the command is no longer asked for.
        expect((await row()).endCause).toEqual({ code: 'NATIVE_AGENT_LOGIN_REQUIRED', termination: 'confirmed' });
      }
    }
    // Claude: its parser's byte bound ends the worker; the ledger keeps only exit 1, so the sealed log carries the cause.
    const claude = await transportFixture('claude-code-stream-json', f.stateDir);
    vi.mocked(claude.transport.claudeDriver).mockImplementationOnce(options => ({ ...options.port, signal: new AbortController().signal, line() {},
      finish: () => ({ kind: 'refused', reason: 'NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED', field: 'size' }) }) as never);
    const bounded = await sealedTurn(claude, profile());
    expect(bounded.result).toMatchObject({ failureCode: 'NATIVE_WORKER_OUTPUT_LIMIT' }); expect(bounded.events.some(event => event.kind === 'session.ended')).toBe(true);
    expect(summarizeWorkerEvents(bounded.events).endCause).toEqual({ code: 'NATIVE_WORKER_OUTPUT_LIMIT', termination: 'confirmed' });
    // The launch preparation's timer (the driver's own signal) can end the worker before the run's does; a person's cancel is no time limit.
    // A process whose end is not proven is never recorded as stopped.
    const cleanupError = ErrorRegistry.createError('HEADLESS_WORKER_RESULT', { params: { reason: 'signal' } }), limit = { code: 'NATIVE_WORKER_DEADLINE_REACHED', limitMs: failed.input.deadlineMs };
    for (const [reason, unproven, expected] of [[new DOMException('limit', 'TimeoutError'), {}, { ...limit, termination: 'confirmed' }],
      [new DOMException('limit', 'TimeoutError'), { cleanupError }, { ...limit, termination: 'unverified' }], ['cancel', {}, undefined]] as const) {
      const prepared = new AbortController();
      failed.isolated.mockImplementationOnce(async () => { prepared.abort(reason); return { ...await f.isolated.mock.results[0]!.value, reason: 'cancelled', exitCode: null, ...unproven }; });
      expect(summarizeWorkerEvents((await sealedTurn(failed, task, prepared.signal)).events).endCause).toEqual(expected);
    }
  } finally { await rm(f.stateDir, { recursive: true, force: true }); }
});

it('a Claude worker its stream guard stopped records the fixed name of the check; a real CLI 2.1.355 session still completes', async () => {
  const f = await transportFixture('claude-code-stream-json'), [init, ...clean] = claudeCli.clean;
  const replay = async (lines: readonly unknown[]) => {
    vi.mocked(f.transport.claudeDriver).mockImplementationOnce(options => createClaudeAgentDriver(options));
    f.isolated.mockImplementationOnce(async (_entry, spawn, _bounds, signal, line) => {
      let stopped = false;
      for (const value of lines) {
        const raw = JSON.stringify(value).replaceAll('{runDir}', spawn.runDir).replaceAll('{model}', f.input.model).replaceAll('{cliVersion}', f.input.execution.cliVersion);
        stopped = await line(raw) === 'stop'; if (stopped) break;
        const content = (JSON.parse(raw) as { message?: { content: { type: string; id: string; input: unknown }[] } }).message?.content[0];
        if (content?.type === 'tool_use') await proposer!.tools.propose({ id: 'host-1', name: 'read_file', argumentsJson: JSON.stringify(content.input) },
          { kind: 'claude-tool-use', toolUseId: content.id, deckentCallId: 'host-1' }, signal ?? new AbortController().signal);
      }
      return { schemaVersion: 1, requestId: '12345678-1234-4234-8234-123456789abc', started: true, reason: stopped ? 'stopped' : 'exit', exitCode: stopped ? null : 0, signal: null,
        stdoutBase64: '', stderrBase64: '', stdoutTruncated: false, stderrTruncated: false, durationMs: 1, egress: { connected: 0, refused: 0, hosts: {}, other: 0 }, limit: null };
    });
    const events: WorkerEvent[] = [];
    const proposer: NativeCliWorkerDriver | undefined = createNativeCliWorkerDriver({ ...f.input, onEvents: batch => events.push(...batch) }, f.transport, new AbortController().signal);
    const result = await proposer.run(f.bridge, new AbortController().signal); await proposer.close();
    return { result, end: events.find(event => event.kind === 'worker.end'), events: events.map(event => workerEventSchema.parse(event)) };
  };
  try {
    const completed = await replay([init, ...clean]);
    expect(completed.result).toMatchObject({ status: 'completed' }); expect(completed.end).toBeUndefined();
    // The ledger's code is unchanged; only the sealed end names the check. The name the model chose is CLI output and stays out.
    const surface = { refusal: 'NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED' }, guard = { failureCode: 'HEADLESS_WORKER_RESULT__REASON_GUARD' };
    for (const [lines, result, check] of [[[init, claudeCli.unofferedTool], surface, 'TOOL_USE'], [[init, { type: 'system', subtype: 'local_command' }], surface, 'EVENT'],
      [[{ ...init, plugin_errors: ['private detail'] }], guard, 'INIT_BINDING']] as const) {
      const stopped = await replay(lines);
      expect(stopped.result).toMatchObject({ status: 'failed', ...result });
      expect(stopped.end).toMatchObject({ schemaVersion: 6, code: `${Object.values(result)[0]}__CHECK_${check}`, termination: 'confirmed' });
      expect(JSON.stringify(stopped.events)).not.toMatch(/read_file|local_command|private detail/u);
    }
  } finally { await rm(f.stateDir, { recursive: true, force: true }); }
});

it('WER-A worker processes a synthetic failed/null completion from the durable coordinator', async () => {
  for (const variant of ['nonzero', 'person-no', 'session', 'uncertain'] as const) {
    const f = await transportFixture('codex-jsonl');
    try {
      await withRecordedToolError(f.stateDir, variant, async host => {
        const driver = createNativeCliWorkerDriver({ ...f.input, tools: host }, f.transport, new AbortController().signal);
        f.isolated.mockImplementationOnce(async (_entry, _spawn, _bounds, signal, line) => {
          const send = (value: unknown) => line(JSON.stringify(value));
          const call = { id: 'host-id', name: 'run_shell', argumentsJson: JSON.stringify(errorCallArgs) };
          const item = { id: 'stream-id', type: 'mcp_tool_call', server: nativeCliAgent('codex-jsonl')!.bridge.serverName, tool: call.name, arguments: errorCallArgs };
          await send({ type: 'thread.started', thread_id: 'fixture' }); await send({ type: 'turn.started' });
          await send({ type: 'item.started', item: { ...item, status: 'in_progress', result: null, error: null } });
          const result = await driver.tools.propose(call, { kind: 'codex-mcp', callId: 'wire', itemId: 'fc', deckentCallId: call.id }, signal);
          const text = JSON.stringify(result);
          driver.tools.selected!(result, text, () => !signal.aborted);
          const stop = await send({ type: 'item.completed', item: { ...item, status: 'failed', error: null, result: { content: [{ type: 'text', text }] } } });
          if (!stop) {
            await send({ type: 'item.completed', item: { id: 'answer', type: 'agent_message', text: 'after error' } });
            await send({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1, cached_input_tokens: 0 } });
          }
          return { schemaVersion: 1, requestId: '12345678-1234-4234-8234-123456789abc', started: true, reason: 'exit', exitCode: 0, signal: null,
            stdoutBase64: '', stderrBase64: '', stdoutTruncated: false, stderrTruncated: false, durationMs: 1, egress: { connected: 0, refused: 0, hosts: {}, other: 0 }, limit: null };
        });
        try {
          const outcome = await driver.run({ ...f.bridge, project: value => value }, new AbortController().signal);
          expect(outcome, variant).toMatchObject(variant === 'nonzero' || variant === 'person-no' ? { status: 'completed', text: 'after error' }
            : { status: 'failed', refusal: 'NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED' });
        } finally { await driver.close(); }
      });
    } finally { await rm(f.stateDir, { recursive: true, force: true }); }
  }
});

async function checkWorkerReservation(scenario: 'settled' | 'cleanup' | 'expiry') {
  const { nativeWorkerEvidenceFile } = await import('#adapters/core/native-cli-worker/index.js');
  const { claimNativeWorkerVerification, readNativeWorkerEvidence, nativeWorkerEvidenceKey } = await import('#capabilities/index.js');
  const f = await transportFixture('codex-jsonl'), { ports } = f.host, seal = f.input.execution, reference = f.transport.profile.reference;
  const cli = nativeCliAgent(f.input.binding.protocolFamily)!;
  const task = compileNativeCodingWorkInput(createNativeCodingTemplate(docker, { ...invocation, provider: cli.id }, f.input.binding), workInput);
  const roots: string[] = [], expireApproval = scenario === 'expiry';
  let project: Awaited<ReturnType<typeof workspacePatchFixture>> | undefined;
  try {
    project = scenario === 'cleanup' ? await workspacePatchFixture({ roots, cleanup: [] }) : undefined;
    const lease = project && await new RunWorkspaceAcquisitionApplication(project.runtime.store, new GitRunWorkspaceProvider(project.runtime.workspaces)).acquire(project.identity);
    const scoped = { ...request, identity: lease?.identity ?? request.identity, workspace: lease?.workspace ?? join(f.stateDir, 'first', 'workspace'),
      argv: resolveNativeCliWorkerProfile(task).argv };
    const next = { ...scoped, workspace: join(f.stateDir, 'second', 'workspace'), identity: { ...scoped.identity, attemptId: 'next' } };
    const target = { scopeId: scoped.identity.scopeId, connectionId: f.input.binding.connectionId, reference, execution: seal };
    const file = nativeWorkerEvidenceFile(f.stateDir, process.getuid!(), 8192, nativeWorkerEvidenceKey(target));
    const prepare = (input: SandboxRequest) => prepareNativeCliWorker({ profile: task, request: input, ports, fence: f.host.fence, custody: nativeWorkerCustodyFile(input) });
    ports.readiness = async () => ({ state: 'ready', execution: seal }); ports.f08 = () => readNativeWorkerEvidence(file, target);
    ports.verification = { acquire: async input => claimNativeWorkerVerification(file, target, input.identity.attemptId) };
    let driver: NativeCliWorkerDriver;
    ports.driver = async (input, signal) => driver = createNativeCliWorkerDriver(input, f.transport, signal);
    const tool = { ...session.tools[0]!, toolClass: 'edit' as const,
      inputSchema: { type: 'object' as const, properties: { path: { type: 'string' as const } } } };
    const tools = [tool], nativeSession = { ...session, tools };
    const approvalPending = Promise.withResolvers<void>(), expire = Promise.withResolvers<void>();
    let approvalFailure: 'approval-expired' | null = null;
    const approvals = vi.fn<NonNullable<AgentTurnPorts['requestApproval']>>(async () => {
      if (!expireApproval) return 'allow';
      approvalPending.resolve(); await expire.promise; approvalFailure = 'approval-expired'; return 'expired';
    });
    const effects = vi.fn<AgentTurnPorts['execute']>(async () => agentToolResult({ status: 'ok', text: 'first result' }, 'ordinary'));
    const positions = vi.fn<NonNullable<AgentTurnPorts['settled']>>(async () => {});
    await mkdir(join(f.stateDir, 'first'), { mode: 0o700 }); await mkdir(join(f.stateDir, 'second'), { mode: 0o700 });
    const events: WorkerEvent[] = [];
    if (project) {
      await project.policy(['execute', 'read-output', 'recover-output', 'release'], [
        { id: 'scope', effect: 'allow', scopes: ['s'], principals: project.principals, actions: ['inspect'], resource: { kind: 'scope', ids: ['s'] } },
      ]);
      ports.driver = async (input, signal) => driver = createNativeCliWorkerDriver({ ...input, onEvents: batch => events.push(...batch) }, f.transport, signal);
    }
    f.isolated.mockImplementationOnce(async (_entry, _spawn, _bounds, signal, line) => {
      const args = { path: 'scoped.txt' }, propose = (id: string, callSignal = signal) => driver.tools.propose({ id, name: tool.name, argumentsJson: JSON.stringify(args) },
        { kind: 'codex-mcp', callId: id, itemId: `wire-${id}`, deckentCallId: id }, callSignal);
      await line(JSON.stringify({ type: 'thread.started', thread_id: 'thread' })); await line(JSON.stringify({ type: 'turn.started' }));
      await line(JSON.stringify({ type: 'item.started', item: { id: 'open-item', type: 'mcp_tool_call', server: cli.bridge.serverName,
        tool: tool.name, arguments: args, status: 'in_progress', result: null, error: null } }));
      const pendingFirst = propose('first', expireApproval ? new AbortController().signal : signal);
      if (expireApproval) await Promise.race([approvalPending.promise, pendingFirst.then(() => { throw new Error('First request completed without waiting for approval'); })]);
      else expect(await pendingFirst).toMatchObject({ deckentCallId: 'first', outcome: { status: 'ok', text: 'first result' } });
      try { await expect(propose('second')).rejects.toMatchObject({ code: 'NATIVE_CLI_WORKER_UNAVAILABLE' }); }
      finally { expire.resolve(); }
      expect(signal.aborted).toBe(true);
      if (expireApproval) {
        expect(await pendingFirst).toMatchObject({ deckentCallId: 'first', outcome: { status: 'error', text: expect.stringContaining('approval-expired') } });
      }
      return { schemaVersion: 1, requestId: '12345678-1234-4234-8234-123456789abc', started: true, reason: 'cancelled', exitCode: null, signal: 'SIGTERM',
        stdoutBase64: '', stderrBase64: '', stdoutTruncated: false, stderrTruncated: false, durationMs: 1, egress: { connected: 0, refused: 0, hosts: {}, other: 0 }, limit: null };
    });
    const invokeAgent = vi.fn<NonNullable<AgentTurnPorts['invokeAgent']>>(async ({ session: host }) => {
      ports.openTools = async () => ({ ...host, terminalFailure: () => approvalFailure });
      const first = await prepare(scoped); if (first.state !== 'ready') throw new Error(JSON.stringify(first));
      if (project) {
        const c = await loadConfiguredScopeContext(project.project, scoped.identity.scopeId, project.options, 'read');
        const dispatch = new DispatchApplication(project.runtime.store, first.supervisor, verifiedPrincipal(c.principal),
          contextDispatchAuthorization(c, c.document), c.principal.id, project.runtime.artifacts);
        expect(await dispatch.execute(scoped)).toMatchObject({ kind: 'terminal', record: { terminal: { exitCode: 1 }, output: { scopeId: scoped.identity.scopeId } } });
      }
      const stopped = await first.supervisor.execute(scoped);
      expect(stopped).toMatchObject({ result: { kind: 'exited', exitCode: 1 }, stderr: 'mcp-item-reservation' });
      if (expireApproval) expect(stopped.stdout).toBe('APPROVAL_EXPIRED');
      if (!project) await first.supervisor.release(scoped);
      const recorded = recordedNativeCliWorkerSupervisor(await first.supervisor.captureProfile());
      expect(await recorded.inspectActivity(scoped)).toMatchObject({ state: 'exited', diagnostic: 'mcp-item-reservation' });
      if (expireApproval) expect(await recorded.recoverOutput(scoped)).toMatchObject({ stdout: 'APPROVAL_EXPIRED', stderr: 'mcp-item-reservation' });
      return { status: 'failed', state: 'fixture turn stopped' };
    });
    await runAgentTurn({ messages: [], tools, nativeSession, signal: new AbortController().signal, emit() {} }, {
      now: Date.now, invokeRound: async () => { throw new Error('unexpected pull round'); }, describe: () => 'scoped.txt',
      authorize: async () => 'require-approval', requestApproval: approvals, execute: effects, settled: positions, invokeAgent,
    });
    await invokeAgent.mock.results[0]!.value; // Surface assertions that the turn turns into a failed outcome.
    expect(positions.mock.calls.map(([row]) => [row.index, row.call.id, row.status, row.content])).toEqual(expireApproval
      ? [[0, 'first', 'approval-expired', expect.stringContaining('nothing ran')]] : [[0, 'first', 'ok', 'first result']]);
    expect(approvals.mock.calls.map(([row]) => row.call.id)).toEqual(['first']);
    if (expireApproval) expect(effects).not.toHaveBeenCalled();
    else expect(effects).toHaveBeenCalledOnce();
    if (project) {
      const { runtime, identity } = project;
      expect(await sealAttemptWorkerEvents(identity, runtime.artifacts, runtime.store,
        { events, verification: null, unreported: 0, projectionComplete: true, maxBytes: 65536 })).toMatchObject({ status: 'sealed' });
      expect((await project.prepare()).custody).toMatchObject({ status: 'released', workspace: 'removed' });
      await expect(lstat(dirname(scoped.workspace))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect(await file.read()).toBeNull();
    ports.openTools = async () => f.host.tools;
    const second = await prepare(next); if (second.state !== 'ready') throw new Error(JSON.stringify(second));
    expect(await second.supervisor.execute(next)).toMatchObject({ result: { kind: 'exited', exitCode: 0 } }); await second.supervisor.release(next);
    expect(await file.read()).toMatchObject({ attemptId: next.identity.attemptId, verdict: { state: 'verified' } });
    if (project) {
      const { runtime, identity } = project, receipt = (await runtime.store.loadBoundDispatch(identity))!.output!;
      const { path } = await runtime.artifacts.prepareReadOnlyFile(identity.scopeId, receipt);
      const inspect = async (locale: string) => (await promisify(execFile)(process.execPath,
        [resolve('dist/composition/core/cli/internal/entry.js'), 'workers', '--scope', identity.scopeId, '--verbose', '--lang', locale],
        { cwd: project.project, env: { ...process.env, ...project.options.env } })).stdout;
      const en = await inspect('en'), tr = await inspect('tr');
      expect(en).toContain('A repeated or ambiguous tool request was refused before approval or execution.');
      expect(en).toContain('check the operation record and the target system before retrying.');
      expect(en).toContain('You can continue with a new message or a new worker attempt.');
      expect(tr).toContain('onaya sunulmadan ve çalıştırılmadan reddedildi.');
      expect(tr).toContain('yeniden denemeden önce işlem kaydını ve hedef sistemi kontrol edin.');
      expect(tr).toContain('Yeni bir mesajla veya yeni bir işçi denemesiyle devam edebilirsiniz.');
      const scopeInspect = { id: 'scope', effect: 'allow', scopes: ['s'], principals: project.principals, actions: ['inspect'], resource: { kind: 'scope', ids: ['s'] } };
      await project.policy(['execute', 'release'], [scopeInspect]);
      expect(await inspect('en')).not.toContain('A repeated or ambiguous tool request');
      await project.policy(['read-output'], [scopeInspect]);
      await writeFile(path, 'unreadable retained output');
      expect(await inspect('en')).not.toContain('A repeated or ambiguous tool request');
      await unlink(path);
      expect(await inspect('en')).not.toContain('A repeated or ambiguous tool request');
    }
  } finally {
    project?.runtime.store.close();
    for (const root of [...roots, f.stateDir]) await rm(root, { recursive: true, force: true });
  }
}

it('Card 168 stops only the conflicting Codex worker turn before a second position, approval or effect', async () => {
  await checkWorkerReservation('settled');
});
it.skipIf(!process.env.DECKENT_TEST_DOCKER_IMAGE)('Card 168 keeps the reservation reason readable after normal attempt cleanup', async () => {
  await checkWorkerReservation('cleanup');
});
it('Card 168 retains approval expiry alongside a reservation refusal', async () => {
  await checkWorkerReservation('expiry');
});

it('fails a worker whose isolated process returns valid output with a cleanup error', async () => {
  const f = await transportFixture('codex-jsonl'), signal = new AbortController().signal;
  const isolated = f.isolated.getMockImplementation()!;
  f.isolated.mockImplementation(async (...args) => ({ ...await isolated(...args),
    cleanupError: ErrorRegistry.createError('HEADLESS_PREFLIGHT_FAILED', { params: { check: 'realm-program-close' } }) }));
  try {
    const driver = createNativeCliWorkerDriver(f.input, f.transport, signal);
    expect(await driver.run(f.bridge, signal)).toMatchObject({ status: 'failed', text: '',
      cleanupError: { code: 'HEADLESS_PREFLIGHT_FAILED', params: { check: 'realm-program-close' } } });
    await driver.close();
    expect(await readdir(f.stateDir)).toEqual([]);
    const completed = f.isolated.mock.results[0]!.value;
    for (const finding of [
      { reason: 'exit', exitCode: 23, signal: null, code: 'HEADLESS_WORKER_RESULT__REASON_EXIT__23' },
      { reason: 'signal', exitCode: null, signal: 'SIGTERM', code: 'HEADLESS_WORKER_RESULT__REASON_SIGNAL' },
      { reason: 'stopped', exitCode: 1, signal: null, code: 'HEADLESS_WORKER_RESULT__REASON_QUOTA' },
    ] as const) {
      f.isolated.mockImplementationOnce(async (_entry, _spawn, _bounds, _signal, line) => {
        if (finding.reason === 'stopped')
          expect(line(JSON.stringify({ type: 'turn.failed', error: { message: 'Rate limit reached' } }))).toBe('stop');
        const { reason, exitCode, signal } = finding;
        return { ...await completed, reason, exitCode, signal };
      });
      const stopped = createNativeCliWorkerDriver(f.input, f.transport, signal);
      const result = await stopped.run(f.bridge, signal);
      expect.soft(result, finding.reason).toMatchObject({ termination: 'unverified', status: 'failed', text: '', failureCode: finding.code,
        cleanupError: { params: { check: 'realm-program-close' } } });
      expect.soft(result, finding.reason).not.toHaveProperty('refusal');
      await stopped.close();
    }
    // C2: the deadline decides the outcome class; a provider status read from the Claude result keeps the reason, otherwise the deadline does.
    const settle = (finished: Parameters<typeof nativeWorkerProcessResult>[3]) => nativeWorkerProcessResult({ reason: 'timeout', limit: null, exitCode: null, signal: null,
      stdoutTruncated: false, stderrTruncated: false }, false, false, finished);
    expect(settle({ kind: 'failed', rejection: { refusal: 'quota', status: 429, resetsAtMs: null } }))
      .toEqual({ termination: 'confirmed', text: '', status: 'cancelled', failureCode: 'HEADLESS_WORKER_RESULT__REASON_QUOTA' });
    expect(settle({ kind: 'failed' })).toEqual({ termination: 'confirmed', text: '', status: 'cancelled', failureCode: 'NATIVE_WORKER_DEADLINE_REACHED' });
    // C6: the Claude parser's own byte bound keeps the bound reason, not the general guard; the stop class is unchanged.
    expect(nativeWorkerProcessResult({ reason: 'cancelled', limit: null, stdoutTruncated: false, stderrTruncated: false }, false, false,
      { kind: 'refused', reason: 'NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED', field: 'size' }))
      .toEqual({ termination: 'confirmed', text: '', status: 'failed', stopped: true, failureCode: 'NATIVE_WORKER_OUTPUT_LIMIT' });
  } finally { await rm(f.stateDir, { recursive: true, force: true }); }
});

it('K22: first Attempt verifies once, retains F08 only after terminal custody, then the next Attempt uses its seal', async () => {
  const { nativeWorkerEvidenceFile } = await import('#adapters/core/native-cli-worker/index.js');
  const { nativeWorkerVerificationPorts, readNativeWorkerEvidence, nativeWorkerEvidenceKey } = await import('#capabilities/index.js');
  const { mkdir } = await import('node:fs/promises');
  const root = await mkdtemp(join(tmpdir(), 'k22-verification-')), state = join(root, 'state'); await mkdir(state, { mode: 0o700 });
  const f = fixture(), target = { scopeId: request.identity.scopeId, connectionId: binding.connectionId,
    reference: { providerId: 'fixture', providerVersion: 1, modelId: 'fixture', modelVersion: 1 }, execution };
  const file = nativeWorkerEvidenceFile(state, process.getuid!(), 8192, nativeWorkerEvidenceKey(target));
  f.ports.f08 = () => readNativeWorkerEvidence(file, target);
  const verification = nativeWorkerVerificationPorts(async () => ({ value: target, file, shared: { waitMs: 500, pollMs: 10 }, pollMs: nativeWorkerPolicy.pollMs })).verification;
  f.ports.verification = verification;
  const busy = () => verification.busy(target.scopeId, binding, execution);
  const scoped = { ...request, workspace: join(root, 'workspace') }, options = { profile: profile(), request: scoped, ports: f.ports, fence: f.fence, custody: nativeWorkerCustodyFile(scoped) };
  try {
    expect(await inspectNativeCliWorker(binding, f.ports)).toMatchObject({ state: 'ready', verification: true });
    expect(await busy()).toBe(false);
    const locks = await import('#adapters/core/file-lock/index.js');
    const reader = await locks.withSharedFileLock(join(state, `worker-f08-${nativeWorkerEvidenceKey(target)}.json.lock`), { waitMs: 0, pollMs: 0 });
    expect(reader).toBeTruthy();
    const exclusive = locks.withExclusiveFileLock;
    const writer = vi.spyOn(locks, 'withExclusiveFileLock').mockImplementationOnce((path, bounds) => {
      const pending = exclusive(path, bounds); // The first synchronous acquisition sees the reader.
      reader!.release();
      return pending;
    });
    const first = await prepareNativeCliWorker(options);
    expect(writer).toHaveBeenCalledWith(expect.any(String), { pollMs: nativeWorkerPolicy.pollMs, waitMs: nativeWorkerPolicy.pollMs * 2 });
    writer.mockRestore();
    if (first.state !== 'ready') throw Error('not-ready');
    expect(await busy()).toBe(true);
    expect(await prepareNativeCliWorker({ ...options, request: { ...scoped, identity: { ...scoped.identity, attemptId: 'concurrent' } } }))
      .toEqual({ state: 'waiting', reason: 'NATIVE_WORKER_VERIFICATION_WAIT' });
    expect(f.ports.driver).not.toHaveBeenCalled();
    expect(await first.supervisor.execute(scoped)).toMatchObject({ result: { kind: 'exited', exitCode: 0 } });
    expect(await file.read()).toBeNull(); // Realm exit alone is not retained Dispatch output.
    expect(await busy()).toBe(true);
    await first.supervisor.release(scoped);
    expect(await busy()).toBe(false);
    expect(await file.read()).toMatchObject({ attemptId: scoped.identity.attemptId, verdict: { state: 'verified' } });
    expect(await inspectNativeCliWorker(binding, f.ports)).toEqual({ state: 'ready', execution });
    const sealed = await file.read();
    for (const variant of ['timeout', 'early', 'overflow'] as const) {
      const failed = await transportFixture('codex-jsonl', state);
      const events: WorkerEvent[] = [];
      failed.isolated.mockImplementationOnce(async (_entry, _spawn, _bounds, _signal, line) => {
        line(JSON.stringify({ type: 'thread.started', thread_id: 'fixture' }));
        if (variant !== 'early') line(JSON.stringify({ type: 'turn.started' }));
        if (variant === 'timeout') {
          const rows = (await readFile('tests/fixtures/native-agent-a0/codex-timeout/stdout.jsonl', 'utf8')).trim().split('\n');
          for (const index of [4, 5]) {
            const row = JSON.parse(rows[index]!);
            row.item.tool = 'read_file';
            expect(line(JSON.stringify(row))).toBe(index === 5 ? 'stop' : undefined);
          }
        } else {
          const error = JSON.stringify({ type: 'item.completed', item: { id: 'err', type: 'error', message: 'tool timeout' } });
          const guards = _entry.headless.guards;
          if (variant === 'overflow' && 'maxNotices' in guards)
            for (let i = 0; i < guards.maxNotices; i++) expect(line(error)).not.toBe('stop');
          expect(line(error)).toBe('stop');
        }
        return { schemaVersion: 1, requestId: '12345678-1234-4234-8234-123456789abc', started: true, reason: 'stopped', exitCode: 1, signal: null, stdoutBase64: '', stderrBase64: '', stdoutTruncated: false, stderrTruncated: false,
          durationMs: 1, egress: { connected: 0, refused: 0, hosts: {}, other: 0 }, limit: null };
      });
      const driver = createNativeCliWorkerDriver({ ...failed.input, onEvents: batch => events.push(...batch) }, failed.transport, new AbortController().signal);
      const failure = await driver.run(failed.bridge, new AbortController().signal);
      await driver.close();
      expect(failure).toMatchObject({ status: 'failed', failureCode: 'NATIVE_WORKER_ITEM_ERROR' });
      if (variant !== 'timeout') expect(events).toContainEqual(expect.objectContaining({ kind: 'cli.error', reason: 'tool timeout' }));
      f.run.mockResolvedValueOnce(failure);
      const attempt = { ...scoped, identity: { ...scoped.identity, attemptId: variant } };
      const interrupted = await prepareNativeCliWorker({ ...options, request: attempt });
      if (interrupted.state !== 'ready') throw Error('not-ready');
      expect(await interrupted.supervisor.execute(attempt)).toMatchObject({ result: { kind: 'exited', exitCode: 1 }, stderr: 'NATIVE_WORKER_ITEM_ERROR', failureCode: 'NATIVE_WORKER_ITEM_ERROR' });
      await interrupted.supervisor.release(attempt);
      expect(await file.read()).toEqual(sealed);
    }
    const secondRequest = { ...scoped, identity: { ...scoped.identity, attemptId: 'second' } };
    const second = await prepareNativeCliWorker({ ...options, request: secondRequest }); if (second.state !== 'ready') throw Error('not-ready');
    expect(await second.supervisor.execute(secondRequest)).toMatchObject({ result: { kind: 'exited', exitCode: 0 } }); await second.supervisor.release(secondRequest);
    expect(f.run).toHaveBeenCalledTimes(5);
    const refused = { ...scoped, identity: { ...scoped.identity, attemptId: 'init' } };
    f.run.mockResolvedValueOnce(nativeWorkerProcessResult({ reason: 'stopped', limit: null, stdoutTruncated: false, stderrTruncated: false },
      false, false, { kind: 'refused', reason: 'NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED', field: 'init' }));
    const bad = await prepareNativeCliWorker({ ...options, request: refused });
    if (bad.state !== 'ready') throw Error('not-ready');
    await bad.supervisor.execute(refused); await bad.supervisor.release(refused);
    expect(await file.read()).toMatchObject({ verdict: { state: 'refused', reason: 'NATIVE_WORKER_TOOL_SURFACE_UNEXPECTED' } });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('K22: guard rejection is a terminal negative; corrupted, linked and writable retained evidence never opens verification', async () => {
  const { nativeWorkerEvidenceFile } = await import('#adapters/core/native-cli-worker/index.js');
  const { claimNativeWorkerVerification, readNativeWorkerEvidence, nativeWorkerEvidenceKey } = await import('#capabilities/index.js');
  const { mkdir, symlink, link, chmod, unlink } = await import('node:fs/promises');
  const root = await mkdtemp(join(tmpdir(), 'k22-negative-')), state = join(root, 'state'); await mkdir(state, { mode: 0o700 });
  const f = fixture(), target = { scopeId: request.identity.scopeId, connectionId: binding.connectionId,
    reference: { providerId: 'fixture', providerVersion: 1, modelId: 'fixture', modelVersion: 1 }, execution };
  const key = nativeWorkerEvidenceKey(target), file = nativeWorkerEvidenceFile(state, process.getuid!(), 8192, key), path = join(state, `worker-f08-${key}.json`);
  f.ports.f08 = () => readNativeWorkerEvidence(file, target);
  f.ports.verification = { acquire: async request => claimNativeWorkerVerification(file, target, request.identity.attemptId) };
  f.run.mockResolvedValue({ termination: 'confirmed', status: 'failed', text: '', refusal: 'NATIVE_AGENT_PLUGIN_UNEXPECTED' });
  const scoped = { ...request, workspace: join(root, 'workspace') };
  try {
    const first = await prepareNativeCliWorker({ profile: profile(), request: scoped, ports: f.ports, fence: f.fence, custody: nativeWorkerCustodyFile(scoped) });
    if (first.state !== 'ready') throw Error('not-ready');
    expect(await first.supervisor.execute(scoped)).toMatchObject({ result: { kind: 'exited', exitCode: 1 }, stderr: 'NATIVE_WORKER_PLUGIN_UNEXPECTED' });
    await first.supervisor.release(scoped);
    expect(await inspectNativeCliWorker(binding, f.ports)).toEqual({ state: 'waiting', reason: 'NATIVE_WORKER_PLUGIN_UNEXPECTED' });
    expect(await inspectNativeCliWorker(binding, f.ports)).toEqual({ state: 'waiting', reason: 'NATIVE_WORKER_PLUGIN_UNEXPECTED' }); expect(f.run).toHaveBeenCalledOnce();
    const record = await readFileText(path);
    await chmod(path, 0o666); await expect(readNativeWorkerEvidence(file, target)).rejects.toMatchObject({ code: 'NATIVE_WORKER_F08_INVALID' }); await chmod(path, 0o600);
    await link(path, join(state, 'hardlink')); await expect(file.read()).rejects.toMatchObject({ code: 'NATIVE_WORKER_F08_INVALID' }); await unlink(join(state, 'hardlink'));
    await unlink(path); await symlink(join(state, 'absent'), path); await expect(readNativeWorkerEvidence(file, target)).rejects.toMatchObject({ code: 'NATIVE_WORKER_F08_INVALID' }); await unlink(path);
    await writeFile(path, 'x'.repeat(8193), { mode: 0o600 }); await expect(file.read()).rejects.toMatchObject({ code: 'NATIVE_WORKER_F08_INVALID' });
    // Owner B2-11: an unsafe evidence directory refuses the claim with the typed F08 reason, not a bare error.
    await chmod(state, 0o755); await expect(file.claim()).rejects.toMatchObject({ code: 'NATIVE_WORKER_F08_INVALID' }); await chmod(state, 0o700);
    await writeFile(path, '{', { mode: 0o600 }); await expect(readNativeWorkerEvidence(file, target)).rejects.toMatchObject({ code: 'NATIVE_WORKER_F08_INVALID' });
    await writeFile(path, record, { mode: 0o600 }); expect(await file.read()).toMatchObject({ verdict: { state: 'refused' } });
  } finally { await rm(root, { recursive: true, force: true }); }
});
async function readFileText(path: string) { return (await import('node:fs/promises')).readFile(path, 'utf8'); }

it('K24 cancellation during preflight settles without spawning; a genuine preflight error still fails', async () => {
  const f = await transportFixture('claude-code-stream-json'), cancel = new AbortController();
  try {
    const error = Object.assign(new Error('preflight stopped before model spawn'), { code: 'HEADLESS_PREFLIGHT_FAILED' });
    const preflight = vi.spyOn(f.transport, 'preflight').mockImplementation(async signal => {
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true })); signal.throwIfAborted();
      throw error;
    });
    const driver = createNativeCliWorkerDriver(f.input, f.transport, cancel.signal), pending = driver.run(f.bridge, cancel.signal);
    cancel.abort();
    expect(await pending).toMatchObject({ status: 'cancelled', termination: 'confirmed' });
    await driver.close(); expect(f.isolated).not.toHaveBeenCalled(); expect(await readdir(f.stateDir)).toEqual([]);
    const race = new AbortController();
    preflight.mockImplementationOnce(async signal => {
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
      throw error;
    });
    const racing = createNativeCliWorkerDriver(f.input, f.transport, race.signal), racingResult = racing.run(f.bridge, race.signal);
    race.abort();
    await expect.soft(racingResult).rejects.toBe(error);
    await racing.close();
    preflight.mockRejectedValue(error);
    const live = createNativeCliWorkerDriver(f.input, f.transport, new AbortController().signal);
    await expect(live.run(f.bridge, new AbortController().signal)).rejects.toBe(error); await live.close();
    expect(f.isolated).not.toHaveBeenCalled();
  } finally { await rm(f.stateDir, { recursive: true, force: true }); }
});
