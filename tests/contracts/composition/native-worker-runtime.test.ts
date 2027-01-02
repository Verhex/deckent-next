import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { brainProviderFixture } from '../support/brain-provider.js';
import { seedCatalog } from '../support/model-catalog.js';
import { applyModelCatalog, previewConfiguredWorkspacePatch } from '../../../src/index.js';
import { fixtureExecution } from '../support/execution-registry.js';
import { createConfiguredNativeCliWorkerRuntime, nativeWorkerAdmission, createConfiguredNativeCliWorkerPorts, type NativeCliWorkerRuntime } from '#composition/core/execution/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { parkConfiguredRunProgression, inspectConfiguredRun, applyConfiguredRunLifecycle, recheckNativeWorkerUse } from '#composition/core/runs/index.js';
import * as adapterExports from '#adapters/index.js';
import { createNativeCodingTemplate, compileNativeCodingWorkInput, nativeCliAgent, nativeAgentFlagSetDigest,
  resolveNativeCliWorkerProfile, inspectNativeCliWorker, readLocalOsIdentity, localPrincipalChannel, type NativeCliWorkerBinding, type NativeCliWorkerPorts } from '#adapters/index.js';
import { openSqliteLedgerReadOnly, findCapacityResource } from '#adapters/core/sqlite-ledger/index.js';
import { headlessCapacityBinding } from '#adapters/core/sqlite-model-invocation/index.js';
import { advanceConfiguredRun } from '#composition/core/run-progression/index.js';
import { awaitingDeliveryTargets } from '#surfaces/core/delivery-port/index.js';
import { HubClientError, RunProgressionTurn, FIRST_RUN_TOOL_NAMES, modelInvocationProfileDigest, connectedModelProfile } from '#engine/index.js';
import { personaDigest, skillContentDigest, skillSetDigest } from '#engine/core/agent-catalog/index.js';
import { FIRST_RUN_UPGRADE_RULE_IDS, firstRunPolicyTemplate, modelInvocationProfileSchema } from '#domain/index.js';
import { clearConfigCache, ErrorRegistry, headlessDiagnostic, productResourcePath } from '#platform/index.js';

const COPY_CONTENT = { text: 'Follow the job.' } as never, COPY_SKILLS = [{ skillId: 'beceri', revision: 1, digest: skillContentDigest(COPY_CONTENT) }];
const COPY_AGENT = { schemaVersion: 1, agentId: 'yazar', revision: 1, workClass: 'small', personaDigest: personaDigest('Author'), skillSetDigest: skillSetDigest(COPY_SKILLS), skills: COPY_SKILLS,
  standing: 'active', standingRevision: 1, selection: { eligible: 1, position: 0, reason: 'active-agent' } };
/** The catalog rows that seal was made from. */
const COPY_CATALOG = { loadAgent: async () => ({ ...COPY_AGENT, scopeId: 's', content: { persona: 'Author', workClasses: ['small'], skills: COPY_SKILLS } }),
  loadSkill: async () => ({ schemaVersion: 1, scopeId: 's', skillId: 'beceri', revision: 1, contentDigest: COPY_SKILLS[0]!.digest, content: COPY_CONTENT }), close() {} } as never;

it('K17: worker ports use fresh K5 workload authority and the existing K6 reservation without an invocation claim', async () => {
  const owner = readLocalOsIdentity(), f = await brainProviderFixture({ headless: { executable: process.execPath,
    configDir: '/synthetic/login', stateDir: '/synthetic/state', delegatedUse: { consentedBy: { issuer: owner.issuer, subject: owner.subject }, atMs: 1, classes: ['ai'] } } });
  try {
    // R4a: the real first-run template (v19), never an injected MCP grant: the worker pin runs as the MCP actor on its v19 model rule.
    const policyPath = join(f.data, 'policy.json'), firstRun = firstRunPolicyTemplate({ scopeId: 's', principal: { issuer: owner.issuer, subject: owner.subject }, ...FIRST_RUN_TOOL_NAMES });
    const policy = JSON.parse(JSON.stringify(firstRun.policy)) as { grants: { id: string }[] };
    await writeFile(policyPath, JSON.stringify(policy), { mode: 0o600 }); await writeFile(join(f.data, 'bindings.json'), JSON.stringify(firstRun.bindings), { mode: 0o600 }); clearConfigCache();
    const context = await loadConfiguredScopeContext(f.project, 's', f.options, 'write'), profile = modelInvocationProfileSchema.parse(f.config.provider_invocation_profiles.profiles[0]);
    const db = openSqliteLedgerReadOnly(f.path, context.config.storage.sqlite);
    let resource;
    try { resource = findCapacityResource(db, headlessCapacityBinding(profile.adapter.definition))!; } finally { db.close(); }
    const entry = nativeCliAgent(profile.protocol.family)!;
    const binding: NativeCliWorkerBinding = { schemaVersion: 1, connectionId: '12345678-1234-4234-8234-123456789abc', protocolFamily: profile.protocol.family,
      profileDigest: modelInvocationProfileDigest(profile), definition: profile.adapter.definition as NativeCliWorkerBinding['definition'], resourceKey: resource.resourceKey };
    const template = createNativeCodingTemplate({ imageId: 'sha256:' + 'a'.repeat(64), memoryBytes: 268435456, pids: 64, cpus: 1,
      logMaxSizeKiB: 64, logMaxFiles: 2, tmpBytes: 16777216, deadlineMs: 20000, controlTimeoutMs: 10000, outputBytes: 65536 },
    { provider: entry.id, cliVersion: '9.0.0', discovery: { schemaVersion: 1, mode: 'disabled' }, permissionMode: 'unattended' }, binding);
    const work = { schemaVersion: 1, task: 'Record the business result.', scope: { paths: ['result.txt'] }, acceptance: 'The result has a durable receipt.',
      model: { channelId: profile.reference.providerId, modelId: 'vendor/model', auxiliaryModelIds: [] } }, compiled = compileNativeCodingWorkInput(template, work);
    const graph = { schemaVersion: 2, revision: 1, tasks: [{ id: 't', kind: 'custom', dependencies: [], acceptanceCriteria: ['criterion'] }],
      criterionDefinitions: [{ id: 'criterion', version: 1, description: 'Evidence', evaluator: { id: 'test-evaluator', version: 1 }, parameters: {} }] };
    // R9: an assigned model runs on the same login's connected profile for it; another login or an undeclared model has none.
    const model = { channelId: profile.reference.providerId, modelId: 'vendor/model' };
    expect(await connectedModelProfile(context.config, 's', binding, model)).toEqual({ profileDigest: binding.profileDigest, definition: binding.definition });
    // Same login, another profile's own state dir: still that login's profile; another login dir or an undeclared model: none.
    expect(await connectedModelProfile(context.config, 's', { ...binding, definition: { ...binding.definition, stateDir: '/synthetic/other-state' } }, model)).toMatchObject({ profileDigest: binding.profileDigest });
    expect(await connectedModelProfile(context.config, 's', binding, { ...model, modelId: 'vendor/other' })).toBeNull();
    expect(await connectedModelProfile(context.config, 's', { ...binding, definition: { ...binding.definition, configDir: '/other/login' } }, model)).toBeNull();
    const admission = nativeWorkerAdmission(f.project, 's', f.options);
    const ceiling = { mode: 'standart', askEdits: true } as const;
    const execution = await admission.modelUse.pin({ ...fixtureExecution(graph), tasks: [{ taskId: 't', profile: compiled }] }, context.principal, ceiling);
    // X4: the run owner check is the strict principal compare; the same issuer and subject with another id or assurance is not the owner.
    for (const other of [{ ...context.principal, id: 'other' }, { ...context.principal, assurance: 'token-verified' as const }])
      await expect(admission.modelUse.pin({ ...fixtureExecution(graph), tasks: [{ taskId: 't', profile: compiled }] }, other)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
    const frozen = resolveNativeCliWorkerProfile(execution.tasks[0]!.profile).binding;
    expect(frozen.modelUsePin?.principal).toMatchObject({ issuer: `${owner.issuer}/mcp`, assurance: 'workload-verified' });
    expect(await admission.resources(execution)).toEqual([{ taskId: 't', resourceKey: resource.resourceKey }]);
    const identity = { scopeId: 's', runId: 'run', taskId: 't', attemptId: 'attempt', generation: 1, layoutRevision: context.layout.revision };
    const run = { state: { kind: 'running' }, cancelRequested: false, bindings: [{ identity }], progress: [{ taskId: 't', phase: 'active' }], execution };
    const resourceState = { bindings: [{ taskId: 't', resourceKey: resource.resourceKey }], resources: [{ ...resource, occupancy: { execution: 1, inFlight: 1 } }] };
    const store = { loadRun: vi.fn(async () => run), load: vi.fn(async () => ({ identity, cancelRequested: false })), loadBoundDispatch: vi.fn(async () => null),
      loadRunReceipt: vi.fn(async () => null), loadRunResourceCapacity: vi.fn(async () => resourceState) };
    const seal = { schemaVersion: 1 as const, capability: 'NativeAgentExecution' as const, executable: process.execPath, cliVersion: '9.0.0', ownerUid: process.getuid!(),
      profileDigest: binding.profileDigest, flagSetDigest: nativeAgentFlagSetDigest(entry) };
    const tools = { session: { schemaVersion: 1 as const, turnId: 'turn', generation: 1, approvalTtlMs: 1000, tools: [] },
      propose: vi.fn(), cancel: vi.fn(), revoke: vi.fn() };
    const runtime: NativeCliWorkerRuntime = { readiness: { read: vi.fn(async () => ({ cli: true, login: true, environment: true, plugins: true, toolSurface: true, bridge: true, execution: seal })) },
      prepare: vi.fn(async () => null), f08: vi.fn(async () => seal), openTools: vi.fn(async request => { expect(localPrincipalChannel()).toBe('mcp'); expect(request.workspace).toBe('/synthetic/attempt/workspace'); return tools; }),
      driver: vi.fn(), bridgeLimits: { idleMs: 1000, maxConnections: 2, replayMaxEntries: 2, replayMaxBytes: entry.bridge.frameMaxBytes * 2 } };
    const ports = createConfiguredNativeCliWorkerPorts(f.project, 's', store as never, f.options, runtime), signal = new AbortController().signal;
    const request = { protocolVersion: 1 as const, identity, workspace: '/synthetic/attempt/workspace', argv: resolveNativeCliWorkerProfile(execution.tasks[0]!.profile).argv };
    // This fixture pins directly, without the catalog registration normally required at admission.
    await expect(ports.readiness(frozen)).rejects.toMatchObject({ code: 'MODEL_CATALOG_UNAVAILABLE' });
    const catalog = await seedCatalog(), provider = catalog.providers[0];
    provider.id = model.channelId;
    catalog.recommendedActivations = [{ channelId: model.channelId, modelIds: [model.modelId] }];
    provider.models = [{ ...provider.models[0], nativeId: model.modelId, channelModelId: model.modelId }];
    await applyModelCatalog(f.project, { schemaVersion: 1, commandId: 'worker-catalog', action: 'register', scopeId: 's', catalog }, f.options);
    expect(await ports.readiness(frozen)).toEqual({ state: 'ready', execution: seal }); expect(await ports.f08(frozen)).toEqual(seal);
    // KG6 F1/F2: the production readiness point reads the observation once and its F08 reuses that seal and the point's K5 resolution.
    const reads = vi.mocked(runtime.readiness.read).mock.calls.length;
    expect(await inspectNativeCliWorker(frozen, ports)).toEqual({ state: 'ready', execution: seal }); expect(runtime.readiness.read).toHaveBeenCalledTimes(reads + 1);
    expect(runtime.f08).toHaveBeenLastCalledWith(expect.objectContaining({ execution: seal, use: expect.objectContaining({ pin: frozen.modelUsePin }) }));
    expect(await ports.prepare!(frozen, signal)).toBeNull(); expect(runtime.prepare).toHaveBeenCalledWith(profile, signal, resource.resourceKey);
    await ports.recheck(request, frozen, signal);
    const contested = createConfiguredNativeCliWorkerPorts(f.project, 's', store as never, f.options, { ...runtime, reserveLogin: async () => null });
    expect(await contested.capacity.acquire(request, frozen, signal)).toEqual({ state: 'waiting' });
    const slot = await ports.capacity.acquire(request, frozen, signal); expect(slot.state).toBe('acquired');
    await ports.openTools(request, frozen, signal, { inputs: [] }); expect(runtime.openTools).toHaveBeenCalledOnce();
    expect(runtime.openTools).toHaveBeenLastCalledWith(request, frozen, signal, { inputs: [] }, ceiling, false, null);
    store.loadRun.mockResolvedValueOnce(run).mockResolvedValueOnce({ ...run, previousBindings: [{ identity, restartRequired: 'a'.repeat(64) }] } as typeof run);
    await ports.openTools(request, frozen, signal, { inputs: [] });
    expect(runtime.openTools).toHaveBeenLastCalledWith(request, frozen, signal, { inputs: [] }, ceiling, true, null);
    const restarted = { ...run, bindings: [{ identity, restartReceipt: { renewal: { expiresAt: 1 } } }] };
    const granted = { launch: 'granted', grant: { generation: identity.generation }, owner: 'owner', request } as never;
    store.loadRun.mockResolvedValueOnce(restarted);
    store.loadBoundDispatch.mockResolvedValueOnce(granted);
    await ports.recheck(request, frozen, signal);
    const heldCall = () => {
      store.loadRun.mockResolvedValueOnce({ ...run, state: { kind: 'parked', reason: 'operator-hold', note: 'later', since: 1, deadline: Date.now() + 60000 } } as typeof run);
      store.loadBoundDispatch.mockResolvedValueOnce(granted);
      return ports.recheck(request, frozen, signal);
    };
    await heldCall();
    for (const worker of [run, restarted]) {
      store.loadRun.mockResolvedValueOnce({ ...worker, state: { kind: 'parked' } });
      store.loadBoundDispatch.mockResolvedValueOnce(granted);
      await expect(ports.recheck(request, frozen, signal)).rejects.toMatchObject({ code: 'DISPATCH_FENCED' });
    }
    store.loadRun.mockResolvedValueOnce({ ...run, state: { kind: 'parked' } });
    await expect(ports.recheck(request, frozen, signal)).rejects.toMatchObject({ code: 'DISPATCH_FENCED' });
    if (slot.state === 'acquired') await slot.release();
    resourceState.resources[0]!.occupancy.execution = resource.capacity.executionSlots + 1;
    expect(await ports.capacity.acquire(request, frozen, signal)).toEqual({ state: 'waiting' });
    // Preserve the pinned principal/profile/company snapshot; changing it never silently repins it.
    await expect(ports.recheck(request, { ...frozen, modelUsePin: { ...frozen.modelUsePin, companyId: 'other' } }, signal)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
    await expect(ports.prepare!({ ...frozen, modelUsePin: { ...frozen.modelUsePin, companyId: 'other' } })).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
    // Withdrawing the MCP actor's v19 model rule (what `policy upgrade --rollback` removes) stops every later spawn and tool session.
    policy.grants = policy.grants.filter(row => row.id !== FIRST_RUN_UPGRADE_RULE_IDS.mcpModelInvocation);
    await writeFile(policyPath, JSON.stringify(policy), { mode: 0o600 }); clearConfigCache();
    await expect(heldCall()).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    await expect(ports.openTools(request, frozen, signal, {})).rejects.toBeTruthy(); expect(runtime.openTools).toHaveBeenCalledTimes(2); expect(runtime.driver).not.toHaveBeenCalled();
    await expect(ports.prepare!(frozen)).rejects.toBeTruthy(); expect(runtime.prepare).toHaveBeenCalledOnce();
    // KG6 OQ1: the guard that passed before the change and the execute recheck after it each read a fresh snapshot, as does every readiness point.
    for (const point of [() => ports.recheck(request, frozen, signal), () => recheckNativeWorkerUse(f.project, 's', frozen, f.options), () => ports.readiness(frozen), () => ports.readinessPoint!(frozen), () => ports.f08(frozen)])
      await expect(point()).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    const check = new DatabaseSync(f.path, { readOnly: true });
    try { expect(check.prepare('SELECT count(*) AS n FROM model_invocations').get()).toEqual({ n: 0 }); } finally { check.close(); }
    expect(f.posts).toBe(0);
  } finally { await f.close(); }
});

it('refuses a stored native task prompt before any probe or driver even when argv carries only a placeholder', () => exerciseWorker(undefined, true));
it('K17: reserved native task reaches retained dispatch output without Docker probes or host credential projection', () => exerciseWorker());

async function writeControlledDocker(root: string) {
  // A controlled Docker executable records actual start invocations and edits only the mounted checkout.
  await writeFile(join(root, 'starts'), '');
  await writeFile(join(root, 'docker'), `#!${process.execPath}
const fs = require('node:fs'), args = process.argv.slice(2), path = __dirname + '/container';
const [verb, ref] = args[0] === '--host' ? args.slice(2) : args;
const id = 'c'.repeat(64);
if (verb === 'context') console.log(JSON.stringify({ Host: 'unix:///fixture/docker.sock' }));
else if (verb === 'info') console.log('fixture-daemon');
else if (verb === 'create') {
  const Source = args[args.indexOf('--mount') + 1].split(',')[1].slice(4);
  fs.writeFileSync(path, JSON.stringify({ Id: id, Image: 'sha256:' + 'a'.repeat(64),
    Config: { Labels: { 'deckent.request': args[args.indexOf('--label') + 1].split('=')[1] } },
    Mounts: [{ Type: 'bind', Source, Destination: '/workspace', RW: true }], HostConfig: { NetworkMode: 'none' }, State: { Status: 'created', ExitCode: 0 } }));
  console.log(id);
} else if (verb === 'inspect' && !fs.existsSync(path)) { console.error('No such object: ' + ref); process.exit(1); }
else {
  const row = JSON.parse(fs.readFileSync(path));
  if (verb === 'inspect') console.log(JSON.stringify([row]));
  else if (verb === 'rm' && ref === id && row.State.Status === 'created') fs.unlinkSync(path);
  else if (verb === 'start') {
    fs.appendFileSync(__dirname + '/starts', '1');
    fs.writeFileSync(row.Mounts[0].Source + '/note.txt', 'updated\\n');
    console.log(JSON.stringify({ schemaVersion: 1, kind: 'native-worker-report', status: 'reported',
      report: { schemaVersion: 1, summary: 'updated', changedFiles: ['note.txt'], checks: [], openIssues: [] } }));
    row.State.Status = 'exited'; fs.writeFileSync(path, JSON.stringify(row));
  } else process.exit(1);
}`, { mode: 0o700 });
}

const holdPoints = ['reserved', 'claimed', 'spawn', 'docker', 'running'] as const;
it.each(holdPoints)('operator hold at %s keeps one result and one delivery without leaking capacity', point => exerciseWorker(point));

async function exerciseWorker(holdPoint?: typeof holdPoints[number], legacySecret = false) {
  const { mkdtemp, mkdir, rm } = await import('node:fs/promises');
  const { tmpdir, hostname, userInfo } = await import('node:os');
  const { execFileSync } = await import('node:child_process');
  const { openConfiguredAttemptStore } = await import('../support/configured-open.js');
  const { executeConfiguredTask } = await import('#composition/core/execution/index.js');
  const { main } = await import('#surfaces/index.js');
  const nativeConnection = await import('#adapters/core/native-connection/index.js');
  const { recordedNativeCliWorkerSupervisor, nativeWorkerCustodyFile, readRecordedNativeWorkerResult } = await import('#adapters/core/native-cli-worker/index.js');
  const root = await mkdtemp(join(tmpdir(), 'native-task-dispatch-')), project = join(root, 'project'), data = join(root, 'data');
  const credential = vi.spyOn(nativeConnection, 'readLocalNativeCredential');
  try {
    await mkdir(join(project, '.deckent'), { recursive: true });
    const git = (...args: string[]) => execFileSync('/usr/bin/git', ['-C', project, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
    await writeFile(join(project, 'note.txt'), 'fixed base\n'); await writeFile(join(project, '.npmrc'), 'engine-strict=true\n');
    git('add', 'note.txt'); git('commit', '-m', 'fixture');
    const limits = { imageId: 'sha256:' + 'a'.repeat(64), memoryBytes: 268435456, pids: 64, cpus: 1, logMaxSizeKiB: 64, logMaxFiles: 2,
      tmpBytes: 16777216, deadlineMs: 20000, controlTimeoutMs: 10000, outputBytes: 65536 };
    await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ layout: { root: data }, execution: {
      docker: { ...limits, executable: join(root, 'docker') }, git: { gitExecutable: '/usr/bin/git', timeoutMs: 10000, outputBytes: 65536 } } }));
    const options = { env: { HOME: join(root, 'home'), DECKENT_GLOBAL_HOME: join(root, 'global') } };
    const opened = await openConfiguredAttemptStore(project, options), store = opened.store;
    try {
      const principals = [{ issuer: hostname(), subject: String(userInfo().uid) }];
      await writeFile(join(data, 'policy.json'), JSON.stringify({ schemaVersion: 1, revision: 'native-fixture', restrictions: [], grants: [
        { id: 'attempt', effect: 'allow', principals, scopes: ['s'], actions: ['execute', 'read-output', 'reconcile', 'evaluate', 'recover-output'], resource: { kind: 'attempt', ids: 'all' } },
        { id: 'run', effect: 'allow', principals, scopes: ['s'], actions: ['inspect', 'cancel', 'reserve'], resource: { kind: 'run', ids: 'all' } },
        { id: 'resume', effect: 'allow', principals, scopes: ['s'], actions: ['resume'], resource: { kind: 'run-decision', ids: 'all' } },
      ] }), { mode: 0o600 }); clearConfigCache();
      const entry = nativeCliAgent('claude-code-stream-json')!, identity = { scopeId: 's', runId: 'run', taskId: 't', attemptId: 'attempt', generation: 1, layoutRevision: opened.layout.revision };
      const bound: NativeCliWorkerBinding = { schemaVersion: 1, connectionId: '12345678-1234-4234-8234-123456789abc', resourceKey: 'synthetic-resource',
        protocolFamily: 'claude-code-stream-json', profileDigest: 'b'.repeat(64), definition: { schemaVersion: 1, executable: '/synthetic/cli', configDir: '/synthetic/login', stateDir: '/synthetic/state', ownerUid: userInfo().uid,
          minCliVersion: '9.0.0', delegatedUse: null } };
      const environment = { schemaVersion: 1, requirements: [{ id: 'native-tool', kind: 'executable', target: 'node' }] };
      const compiled = compileNativeCodingWorkInput(createNativeCodingTemplate({ ...limits, environment }, {
        provider: entry.id, cliVersion: '9.0.0', discovery: { schemaVersion: 1, mode: 'disabled' }, permissionMode: 'unattended' }, bound),
      { schemaVersion: 1, task: legacySecret ? 'Use hf_' + 'U'.repeat(34) : 'Read the fixed note.', scope: { paths: ['note.txt'] }, acceptance: 'A retained answer exists.', model: { channelId: 'fixture', modelId: 'exact-model', auxiliaryModelIds: [] } });
      const graph = { schemaVersion: 2, revision: 1, tasks: [{ id: 't', kind: 'fixture', dependencies: [], acceptanceCriteria: ['criterion'] }],
        criterionDefinitions: [{ id: 'criterion', version: 1, description: legacySecret ? 'Check token === null' : 'Evidence', evaluator: { id: 'test-evaluator', version: 1 }, parameters: {} }] };
      const actor = { id: 'fixture', issuer: hostname(), subject: String(userInfo().uid) };
      await store.createExecutionPool({ schemaVersion: 1, poolId: 'pool', capacity: { executionSlots: 1, inFlightSlots: 1 } });
      const seal = { schemaVersion: 1 as const, capability: 'NativeAgentExecution' as const, executable: bound.definition.executable, cliVersion: '9.0.0', ownerUid: userInfo().uid,
        profileDigest: bound.profileDigest, flagSetDigest: nativeAgentFlagSetDigest(entry) };
      const run = vi.fn(async () => ({ termination: 'confirmed' as const, status: 'completed' as const, text: JSON.stringify({ schemaVersion: 1, summary: 'fixed note read', changedFiles: [], checks: [], openIssues: [] }) }));
      // N0: the worker reports its start and one count-only observation with the provider's first overage fact; release must follow the seal.
      const observation = { schemaVersion: 1, cliVersion: '9.0.0', builtinPlugins: { names: [], omitted: 3 }, paidExtraUsage: { kind: 'overage', status: 'allowed', window: 'five_hour', resetsAtMs: null } } as const;
      const reported = [{ schemaVersion: 1, sequence: 1, atMs: 1, kind: 'session.started', provider: 'claude', model: 'exact-model', cliVersion: '9.0.0' },
        { schemaVersion: 1, sequence: 2, atMs: 2, kind: 'cli.observation', observation }] as const, sealedAtRelease: boolean[] = []; let report = true;
      const release = vi.fn(async () => { sealedAtRelease.push(!!await store.loadWorkerEventLog('s', 'attempt')); }), session = { schemaVersion: 1 as const, turnId: 'worker', generation: 1, approvalTtlMs: 1000, tools: [] };
      const ports = { readiness: async () => ({ state: 'ready' as const, execution: seal }), f08: async () => seal, recheck: async () => undefined,
        capacity: { acquire: async () => ({ state: 'acquired' as const, release }) },
        checkEnvironment: vi.fn<NonNullable<NativeCliWorkerPorts['checkEnvironment']>>(async (request, _binding, requirements) => {
          expect(await readFile(join(request.workspace, 'note.txt'), 'utf8')).toBe('fixed base\n'); expect(requirements).toEqual(environment);
        }),
        openTools: vi.fn(async (request, _binding, _signal, context) => {
          expect(await readFile(join(request.workspace, 'note.txt'), 'utf8')).toBe('fixed base\n'); expect(context).toEqual({ observe: { shell: expect.any(Function), edit: expect.any(Function) } });
          return { session, propose: vi.fn(), revoke: vi.fn(), cancel: async () => ({ kind: 'cancelled' as const, turnId: session.turnId, generation: session.generation,
            termination: 'unverified' as const, effects: 'settled' as const, pendingCallIds: [] }) };
        }), driver: vi.fn(async input => { expect(input).not.toHaveProperty('workspace'); return { tools: input.tools, run: (...args: Parameters<typeof run>) => { if (report) input.onEvents?.(reported); return run(...args); }, close: async () => undefined }; }),
        bridgeLimits: { idleMs: 1000, maxConnections: 2, replayMaxEntries: 2, replayMaxBytes: entry.bridge.frameMaxBytes * 2 } };
      // One real pool slot, ledger and checkout. Stop at the exact call boundary, without timers.
      async function race(point: typeof holdPoints[number], cancel: boolean) {
        const runId = 'hold-' + point + (cancel ? '-cancel' : '');
        const coding = { ...identity, runId, attemptId: runId }, query = { schemaVersion: 1 as const, scopeId: 's', runId: coding.runId };
        const workInput = { schemaVersion: 1, task: 'Update note.txt', scope: { paths: ['note.txt'] }, acceptance: 'The note changed.',
          model: { channelId: 'fixture', modelId: 'exact-model', auxiliaryModelIds: [] } };
        const exit = { id: 'process-exit', version: 1 }, codingGraph = { ...graph, schemaVersion: 3, tasks: [{ ...graph.tasks[0]!, workInput }],
          criterionDefinitions: [{ ...graph.criterionDefinitions[0]!, evaluator: exit, parameters: { acceptedExitCodes: [0] } }] };
        const profile = point === 'docker' ? { id: 'fixture-docker', version: 1, adapter: { id: 'docker', version: 2 }, parameters: { ...limits, argv: ['node', 'task.js'] } } : compiled;
        const create = (id: string) => store.createRun({ commandId: 'create-' + id, actor, identity: { scopeId: 's', runId: id, layoutRevision: identity.layoutRevision }, graph: codingGraph,
          execution: { ...fixtureExecution(graph), tasks: [{ taskId: 't', profile }], criteria: [{ ...fixtureExecution({ ...codingGraph, tasks: graph.tasks }).criteria[0]!, evaluator: { ...exit, implementation: exit } }] },
          now: Date.now(), policy: { schemaVersion: 2, poolId: 'pool', capacity: { executionSlots: 1, inFlightSlots: 1 }, ordering: ['t'] } });
        const reserve = (job: typeof coding) => store.reserveRunTasks({ commandId: 'reserve-' + job.runId, actor, scopeId: 's', runId: job.runId, expectedRevision: 0, now: Date.now(), identities: [job] });
        await create(runId);
        await reserve(coding);
        const other = { ...coding, runId: 'second', attemptId: 'second' };
        const compete = !cancel && (point === 'running' || point === 'spawn');
        if (compete) await create(other.runId);
        const pause = vi.fn(async () => {
          await applyConfiguredRunLifecycle(project, { ...query, commandId: 'pause-' + runId, action: 'hold', expectedRevision: 1, holdReason: 'Pause new tasks' }, options);
          if (compete) await expect(reserve(other)).rejects.toMatchObject({ code: 'RUN_POOL_FULL' });
          if (cancel) await store.cancelRun({ commandId: 'cancel-' + runId, actor, scopeId: 's', runId, expectedRevision: 2 });
        });
        const journal = Object.getPrototypeOf(store) as typeof store;
        const { claimDispatch, grantLaunch, retainDispatchContainer } = journal;
        const hook = point === 'reserved' ? vi.spyOn(journal, 'claimDispatch').mockImplementationOnce(async function (this: typeof store, claim) {
          await pause(); return claimDispatch.call(this, claim);
        }) : point === 'claimed' ? vi.spyOn(journal, 'grantLaunch').mockImplementationOnce(async function (this: typeof store, input) {
          await pause(); return grantLaunch.call(this, input);
        }) : point === 'docker' ? vi.spyOn(journal, 'retainDispatchContainer').mockImplementationOnce(async function (this: typeof store, claim, id) {
          await pause(); return retainDispatchContainer.call(this, claim, id);
        }) : undefined;
        let starts = 0, secondStarts = 0;
        const worker = (second: boolean): NativeCliWorkerPorts => ({ ...ports, capacity: { acquire: async () => ({ state: 'acquired', release: async () => {} }) }, driver: async input => ({ tools: input.tools, close: async () => {}, async run(_bridge, signal) {
          if (!second && point === 'spawn') await pause();
          await input.beforeSpawn!();
          if (second) secondStarts++; else starts++;
          input.onEvents?.([reported[0]]);
          if (!second && point === 'running') await pause();
          await input.tools.propose({ id: 'edit', name: 'edit_file', argumentsJson: '{}' }, { kind: 'claude-tool-use', toolUseId: 'edit', deckentCallId: 'edit' }, signal).catch(error => { if (!signal.aborted) throw error; });
          input.onEvents?.([{ schemaVersion: 1, sequence: 2, atMs: 2, kind: 'session.ended', outcome: 'success', turns: 1, durationMs: 1, apiDurationMs: null,
            costUsd: null, costBasis: null, tokens: null, permissionDenials: 0, models: ['exact-model'] }]);
          return { termination: 'confirmed', status: 'completed', text: JSON.stringify({ schemaVersion: 1, summary: 'updated', changedFiles: ['note.txt'], checks: [], openIssues: [] }) };
        } }), openTools: async request => ({ session, revoke: vi.fn(), cancel: async () => ({ kind: 'cancelled', turnId: session.turnId, generation: 1,
          termination: 'confirmed', effects: 'settled', pendingCallIds: [] }), propose: async () => { await writeFile(join(request.workspace, 'note.txt'), 'updated\n');
            return { schemaVersion: 1, turnId: session.turnId, generation: 1, deckentCallId: 'edit', outcome: { status: 'ok', text: 'updated' } }; } }) });
        const execute = () => executeConfiguredTask(project, coding, { ...options, nativeCliWorker: { ports: worker(false), projectionRetired: true } });
        const evaluations = () => {
          const db = new DatabaseSync(opened.path, { readOnly: true });
          try { return db.prepare("SELECT count(*) AS n FROM run_receipts WHERE json_extract(command,'$.action')='apply-task-evaluation' AND json_extract(command,'$.evaluation.identity.attemptId')=?").get(runId)!.n; }
          finally { db.close(); }
        };
        const deliveries = async () => awaitingDeliveryTargets([(await inspectConfiguredRun(project, query, options)).run!], '');
        const resume = async (expectedRevision: number) => applyConfiguredRunLifecycle(project, { ...query, commandId: 'resume-' + runId, action: 'resume', expectedRevision }, options);
        const free = async () => expect((await store.readPoolCapacity('pool')).occupancy).toEqual({ execution: 0, inFlight: 0 });
        const count = async () => point === 'docker' ? (await readFile(join(root, 'starts'), 'utf8')).length : starts;
        try {
          if (point === 'reserved') {
            await expect(execute()).rejects.toMatchObject({ code: 'DISPATCH_NOT_ADMITTED' });
            expect(await store.loadBoundDispatch(coding)).toBeNull();
            expect(starts).toBe(0);
            if (!cancel) await resume(2);
          }
          if (cancel) {
            if (point !== 'reserved') expect((await execute()).execution).toMatchObject(point === 'claimed'
              ? { status: 'prevented' } : { status: 'terminal', terminal: { interrupted: true, interruptCause: 'cancel' } });
            expect(await count()).toBe(0);
            if (point === 'docker') await expect(readFile(join(root, 'container'))).rejects.toMatchObject({ code: 'ENOENT' });
            expect((await store.loadRun('s', runId))!.progress[0]!.phase).toBe('cancelled');
            expect(await deliveries()).toEqual([]);
            await free();
            return;
          }
          const stopped = await execute();
          expect(stopped.execution).toMatchObject({ status: 'terminal', outputRecorded: true, terminal: { exitCode: 0, interrupted: false } });
          expect((await execute()).execution).toEqual(stopped.execution);
          const output = (await store.loadBoundDispatch(coding))!.output;
          expect(output).toBeDefined();
          let heldPatch;
          if (point !== 'reserved') {
            const heldTurn = await advanceConfiguredRun(project, query, new AbortController().signal, options);
            expect(heldTurn.run.state).toMatchObject({ kind: 'parked', reason: 'operator-hold' });
            expect(await deliveries()).toEqual([]);
            heldPatch = (await store.loadBoundDispatch(coding))?.patch;
            expect(heldPatch?.byteLength).toBeGreaterThan(0);
            expect(evaluations()).toBe(0);
            expect(heldTurn.run.tasks[0]!.deferredExit).toBe(true);
            await free();
            if (compete) {
              await reserve(other);
              if (point === 'spawn') await resume(heldTurn.run.revision);
              expect((await store.readPoolCapacity('pool')).occupancy).toEqual({ execution: 1, inFlight: 1 });
              await executeConfiguredTask(project, other, { ...options, nativeCliWorker: { ports: worker(true), projectionRetired: true } });
              const done = await advanceConfiguredRun(project, { ...query, runId: other.runId }, new AbortController().signal, options);
              expect(done.run.state).toMatchObject({ kind: 'terminal', outcome: 'completed' });
              expect(secondStarts).toBe(1);
              await free();
              expect(await deliveries()).toEqual([]);
            }
            if (point !== 'spawn') await resume(heldTurn.run.revision);
          }
          const continued = await advanceConfiguredRun(project, query, new AbortController().signal, options);
          expect(continued.run.state).toMatchObject({ kind: 'terminal', outcome: 'completed' }); expect(continued.attempted).toBe(0);
          expect(await deliveries()).toMatchObject([{ runId: coding.runId, taskId: coding.taskId, attemptId: coding.attemptId }]);
          const repeated = await advanceConfiguredRun(project, query, new AbortController().signal, options);
          expect(repeated.run.revision).toBe(continued.run.revision);
          expect(evaluations()).toBe(1);
          expect((await store.loadRun('s', runId))!.progress[0]).not.toHaveProperty('deferredExit');
          expect(await deliveries()).toHaveLength(1);
          const { patch, output: retained } = (await store.loadBoundDispatch(coding))!;
          if (point !== 'reserved') expect(patch).toEqual(heldPatch);
          expect(retained).toEqual(output);
          expect(await count()).toBe(1);
          await free();
          const preview = await previewConfiguredWorkspacePatch(project, coding, options);
          expect(preview.receipt).toEqual(patch);
          expect(preview.patch.changes).toMatchObject([{ path: 'note.txt', after: { text: 'updated\n' } }]);
        } finally { hook?.mockRestore(); expect(pause).toHaveBeenCalledOnce(); }
      }
      if (holdPoint) {
        if (holdPoint === 'docker') await writeControlledDocker(root);
        if (holdPoint !== 'running') await race(holdPoint, true);
        await race(holdPoint, false);
        expect(credential).not.toHaveBeenCalled();
        return;
      }
      await store.createRun({ commandId: 'create', actor, identity: { scopeId: 's', runId: 'run', layoutRevision: identity.layoutRevision }, graph,
        execution: { ...fixtureExecution(graph), tasks: [{ taskId: 't', profile: compiled }] }, now: 0,
        policy: { schemaVersion: 2, poolId: 'pool', capacity: { executionSlots: 1, inFlightSlots: 1 }, ordering: ['t'] } });
      await store.reserveRunTasks({ commandId: 'reserve', actor, scopeId: 's', runId: 'run', expectedRevision: 0, now: 0, identities: [identity] });
      if (legacySecret) {
        const { run: view } = await inspectConfiguredRun(project, { schemaVersion: 1, scopeId: 's', runId: 'run' }, options);
        expect.soft(view!.criteria[0]!.description).toBe('Check token === null');
        expect.soft(view!.tasks[0]!.taskBrief!.criteria[0]!.description).toBe('Check token === null');
        const failure = await executeConfiguredTask(project, identity, { ...options, nativeCliWorker: { ports } }).then(() => null, (error: unknown) => error);
        expect(failure).toMatchObject({ code: 'WORKER_TREE_SECRET_REFUSED', params: { paths: 'prompt:task (pattern:provider-access-token)' } });
        expect(ports.driver).not.toHaveBeenCalled();
        expect(ports.checkEnvironment).not.toHaveBeenCalled();
        expect(await store.loadBoundDispatch(identity)).toBeNull();
        return;
      }
      const result = await executeConfiguredTask(project, identity, { ...options, nativeCliWorker: { ports, projectionRetired: false } });
      expect(result.execution).toMatchObject({ status: 'terminal', outputRecorded: true, terminal: { exitCode: 0 } });
      const dispatch = await store.loadBoundDispatch(identity); expect(dispatch?.profile.adapterId).toBe('native-cli-worker'); expect(dispatch?.containerId).toBeUndefined();
      expect(await store.loadWorkerEventLog('s', 'attempt')).toMatchObject({ eventCount: 3 }); expect(result.execution).not.toHaveProperty('eventLog'); expect(sealedAtRelease).toEqual([true]);
      const { inspectConfiguredWorkerTranscript } = await import('../../../src/index.js'), sealed = await inspectConfiguredWorkerTranscript(project, identity, options);
      expect(sealed.events.filter(event => event.kind === 'cli.observation')).toEqual([{ ...reported[1], sequence: 3, atMs: 2 }]);
      const restored = recordedNativeCliWorkerSupervisor(dispatch!.profile);
      expect(await restored.recoverOutput(dispatch!.request)).toMatchObject({ completeness: 'partial', stdout: expect.stringContaining('fixed note read') });
      await executeConfiguredTask(project, identity, { ...options, nativeCliWorker: { ports, projectionRetired: true } });
      expect(run).toHaveBeenCalledOnce(); expect(release).toHaveBeenCalledOnce(); expect(ports.checkEnvironment).toHaveBeenCalledOnce(); expect(credential).not.toHaveBeenCalled();
      await store.cancelRun({ commandId: 'cancel-finished', actor, scopeId: 's', runId: 'run', expectedRevision: (await store.loadRun('s', 'run'))!.revision });
      await store.settleCancelledAttempt(identity);
      for (const cause of ['run-cancel', 'service-stop', 'service-stop-unknown']) {
        const probing = { ...identity, runId: cause, attemptId: cause }, stop = new AbortController();
        await store.createRun({ commandId: `create-${cause}`, actor, identity: { scopeId: 's', runId: cause, layoutRevision: identity.layoutRevision }, graph,
          execution: { ...fixtureExecution(graph), tasks: [{ taskId: 't', profile: compiled }] }, now: 0,
          policy: { schemaVersion: 2, poolId: 'pool', capacity: { executionSlots: 1, inFlightSlots: 1 }, ordering: ['t'] } });
        await store.reserveRunTasks({ commandId: `reserve-${cause}`, actor, scopeId: 's', runId: cause, expectedRevision: 0, now: 0, identities: [probing] });
        let started!: () => void, finish!: () => void, probeSignal!: AbortSignal, probeWorkspace!: string;
        const entered = new Promise<void>(resolve => { started = resolve; });
        ports.checkEnvironment.mockImplementationOnce(async (request, _binding, _requirements, _resources, signal) => {
          probeSignal = signal; probeWorkspace = request.workspace; started();
          await new Promise<void>(resolve => { finish = resolve; signal.addEventListener('abort', () => resolve(), { once: true }); });
          if (cause === 'service-stop-unknown') throw ErrorRegistry.createError('NATIVE_WORKER_CUSTODY_UNKNOWN');
        });
        const pending = executeConfiguredTask(project, probing, { ...options, nativeCliWorker: { ports, projectionRetired: true } }, stop.signal);
        const outcome = pending.then(result => ({ result }), (error: unknown) => ({ error }));
        await entered;
        try {
          if (cause === 'run-cancel') await store.cancelRun({ commandId: `cancel-${cause}`, actor, scopeId: 's', runId: cause, expectedRevision: (await store.loadRun('s', cause))!.revision });
          else stop.abort();
          await vi.waitFor(() => expect(probeSignal.aborted).toBe(true), { timeout: 3000 });
        } finally { finish(); }
        expect(await outcome).toMatchObject({ error: { code: cause === 'service-stop-unknown' ? 'NATIVE_WORKER_CUSTODY_UNKNOWN' : 'DISPATCH_FENCED' } });
        if (cause === 'service-stop-unknown') expect(await readFile(join(probeWorkspace, 'note.txt'), 'utf8')).toBe('fixed base\n');
        else await expect(readFile(join(probeWorkspace, 'note.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await readdir(join(productResourcePath(opened.layout, 'crashes'), 'dispatch-preparation'))).toHaveLength(cause === 'service-stop-unknown' ? 1 : 0);
        expect(await store.loadBoundDispatch(probing)).toBeNull();
        expect(run).toHaveBeenCalledOnce(); expect(ports.openTools).toHaveBeenCalledOnce();
        if (cause !== 'run-cancel') await store.cancelRun({ commandId: `cancel-${cause}`, actor, scopeId: 's', runId: cause, expectedRevision: (await store.loadRun('s', cause))!.revision });
      }
      // N0: two separate close faults, each through task.ts on its own Attempt: (unheld) an observation offered before the provider's start, healthy sink;
      // (sink) a held observation whose live sink close rejects. Both: terminal exit 0, the failure value (`cause: null`), no sealed log, one spawn, capacity
      // released once and the supervisor closed once. Without the offered flag the first would seal and the second would reject the task.
      const prepare = adapterExports.prepareNativeCliWorker;
      for (const fault of ['unheld', 'sink'] as const) {
        const faulted = { ...identity, runId: fault, attemptId: fault }, settled = vi.fn(async () => undefined), closes = vi.fn();
        await store.createRun({ commandId: `create-${fault}`, actor, identity: { scopeId: 's', runId: fault, layoutRevision: identity.layoutRevision }, graph,
          execution: { ...fixtureExecution(graph), tasks: [{ taskId: 't', profile: compiled }] }, now: 0,
          policy: { schemaVersion: 2, poolId: 'pool', capacity: { executionSlots: 1, inFlightSlots: 1 }, ordering: ['t'] } });
        await store.reserveRunTasks({ commandId: `reserve-${fault}`, actor, scopeId: 's', runId: fault, expectedRevision: 0, now: 0, identities: [faulted] });
        const once = vi.fn(async () => ({ termination: 'confirmed' as const, status: 'completed' as const, text: JSON.stringify({ schemaVersion: 1, summary: 'fixed note read', changedFiles: [], checks: [], openIssues: [] }) }));
        vi.spyOn(adapterExports, 'prepareNativeCliWorker').mockImplementationOnce(async (...args: Parameters<typeof prepare>) => {
          const ready = await prepare(...args); if (ready.state !== 'ready') return ready;
          const close = ready.supervisor.close.bind(ready.supervisor); ready.supervisor.close = async () => { closes(); return close(); }; return ready; });
        if (fault === 'sink') vi.spyOn(adapterExports, 'openWorkerEventSink').mockResolvedValueOnce({ accept() {}, close: async () => { throw new Error('sink-close-failed'); } } as never);
        const lost = await executeConfiguredTask(project, faulted, { ...options, nativeCliWorker: { projectionRetired: true, ports: { ...ports, capacity: { acquire: async () => ({ state: 'acquired' as const, release: settled }) },
          driver: vi.fn(async input => ({ tools: input.tools, run: () => { for (const row of fault === 'unheld' ? [reported[1], reported[0]] : reported) input.onEvents?.([row]); return once(); },
            close: async () => undefined })) } } });
        expect(lost.execution).toMatchObject({ status: 'terminal', terminal: { exitCode: 0 }, eventLog: { status: 'failed', code: 'WORKER_EVENTS_SEAL_FAILED', cause: null } });
        // The unverifiable record leaves the close owner's failure row, never a sealed log.
        const failureRow = await store.loadWorkerEventLog('s', fault);
        expect(failureRow).toMatchObject({ identity: faulted, outcome: 'unverified' }); expect(failureRow).not.toHaveProperty('events');
        expect(settled).toHaveBeenCalledOnce(); expect(once).toHaveBeenCalledOnce(); expect(closes).toHaveBeenCalledOnce();
        await store.cancelRun({ commandId: `cancel-${fault}`, actor, scopeId: 's', runId: fault, expectedRevision: (await store.loadRun('s', fault))!.revision });
        await store.settleCancelledAttempt(faulted);
      }
      // An invocation after which the same Attempt can still be dispatched (here: login capacity busy, the Run parks) seals neither
      // a verdict-only nor a failure row; the parked Run is resumed by command (no wait) and the same Attempt's real start and close then seal ITS log.
      const artifactReader = adapterExports.FileArtifactStore.reader(async () => productResourcePath(opened.layout, 'artifacts'), 65536);
      const reserveRun = async (runId: string, poolId = 'pool', now = 0) => {
        await store.createRun({ commandId: `create-${runId}`, actor, identity: { scopeId: 's', runId, layoutRevision: identity.layoutRevision }, graph,
          execution: { ...fixtureExecution(graph), tasks: [{ taskId: 't', profile: compiled }] }, now: 0,
          policy: { schemaVersion: 2, poolId, capacity: { executionSlots: 1, inFlightSlots: 1 }, ordering: ['t'] } });
        const reserved = { ...identity, runId, attemptId: runId };
        await store.reserveRunTasks({ commandId: `reserve-${runId}`, actor, scopeId: 's', runId, expectedRevision: 0, now, identities: [reserved] }); return reserved;
      };
      const finish = async (done: typeof identity) => {
        await store.cancelRun({ commandId: `cancel-${done.runId}`, actor, scopeId: 's', runId: done.runId, expectedRevision: (await store.loadRun('s', done.runId))!.revision });
        await store.settleCancelledAttempt(done);
      };
      const own = (run: () => Promise<{ termination: 'confirmed'; status: 'completed' | 'cancelled'; text: string }>, rows: readonly (typeof reported)[number][] = []) => ({ ...ports,
        capacity: { acquire: async () => ({ state: 'acquired' as const, release: async () => undefined }) },
        driver: vi.fn(async (input: Parameters<NativeCliWorkerPorts['driver']>[0]) => ({ tools: input.tools, run: () => { for (const row of rows) input.onEvents?.([row]); return run(); }, close: async () => undefined })) });
      const waited = await reserveRun('waited'), done = JSON.stringify({ schemaVersion: 1, summary: 'fixed note read', changedFiles: [], checks: [], openIssues: [] });
      // Eight cold reservations share one preparation. Keep the winner behind a barrier until all seven contenders arrive.
      const ids = Array.from({ length: 8 }, (_, i) => ({ ...identity, runId: 'cold', taskId: 'cold-' + i, attemptId: 'cold-' + i }));
      const capacity = { executionSlots: ids.length, inFlightSlots: ids.length };
      const wave = { ...graph, tasks: ids.map(id => ({ ...graph.tasks[0]!, id: id.taskId })) };
      await store.createExecutionPool({ schemaVersion: 1, poolId: 'cold', capacity });
      await store.createRun({ commandId: 'create-cold', actor, identity: { scopeId: 's', runId: 'cold', layoutRevision: identity.layoutRevision }, graph: wave,
        execution: { ...fixtureExecution(wave), tasks: ids.map(id => ({ taskId: id.taskId, profile: compiled })) }, now: Date.now(),
        policy: { schemaVersion: 2, poolId: 'cold', capacity, ordering: ids.map(id => id.taskId) } });
      await store.reserveRunTasks({ commandId: 'reserve-cold', actor, scopeId: 's', runId: 'cold', expectedRevision: 0, now: Date.now(), identities: ids });
      const barrier = Promise.withResolvers<void>();
      let reads = 0, warm = false;
      const start = vi.fn(async () => ({ termination: 'confirmed' as const, status: 'completed' as const, text: done }));
      const stateDir = join(root, 'cold-state'); await mkdir(stateDir, { mode: 0o700 });
      const fixture = await brainProviderFixture({ headless: { executable: process.execPath, configDir: '/synthetic/login', stateDir, delegatedUse: null } });
      const profile = modelInvocationProfileSchema.parse(fixture.config.provider_invocation_profiles.profiles[0]);
      const runtime = createConfiguredNativeCliWorkerRuntime(project, options)!;
      const read = vi.spyOn(adapterExports, 'readNativeAgentObservation').mockImplementation(async () => {
        if (++reads <= ids.length) {
          if (reads === ids.length) barrier.resolve();
          await barrier.promise; return null;
        }
        return warm ? { execution: seal } as never : null;
      });
      const preflight = vi.spyOn(adapterExports, 'preflightNativeAgent').mockImplementation(async () => {
        await new Promise(resolve => setTimeout(resolve, entry.headless.isolation.refreshLock.pollMs));
        warm = true; return {} as never;
      });
      const coldPorts = { ...own(start), prepare: () => runtime.prepare!(profile) };
      const execute = (id: typeof identity, worker: NativeCliWorkerPorts, serviceStartedAt?: number) => executeConfiguredTask(project, id, { ...options, serviceStartedAt, nativeCliWorker: { projectionRetired: true, ports: worker } });
      const evaluated = new Set<string>();
      const turn = new RunProgressionTurn({
        read: async () => (await store.loadRun('s', 'cold'))!,
        reserve: async () => { throw new Error('unexpected new reservation'); },
        execute: async id => { await execute(id, coldPorts); },
        evaluate: async command => { evaluated.add(command.identity.attemptId); return 'recorded'; },
        evaluationRecorded: async id => evaluated.has(id.attemptId),
      }, capacity.executionSlots, { commandId: () => 'cold-turn' });
      try {
        expect((await turn.advance({ schemaVersion: 1, scopeId: 's', runId: 'cold' }, new AbortController().signal)).attempted).toBe(ids.length);
        expect.soft(start).toHaveBeenCalledTimes(ids.length);
        expect.soft(evaluated.size).toBe(ids.length);
        expect(preflight).toHaveBeenCalledOnce();
        expect((await store.loadRun('s', 'cold'))!.state.kind).toBe('running');
        for (const id of ids) expect((await execute(id, coldPorts)).execution.status).toBe('terminal');
        expect(start).toHaveBeenCalledTimes(ids.length);
      } finally { read.mockRestore(); preflight.mockRestore(); await fixture.close(); }
      await store.cancelRun({ commandId: 'cancel-cold', actor, scopeId: 's', runId: 'cold', expectedRevision: (await store.loadRun('s', 'cold'))!.revision });
      for (const id of ids) await store.settleCancelledAttempt(id);
      await store.createExecutionPool({ schemaVersion: 1, poolId: 'stale-observation', capacity: { executionSlots: 1, inFlightSlots: 1 } });
      const stale = await reserveRun('stale-observation', 'stale-observation');
      const diagnostic = headlessDiagnostic('HEADLESS_PREFLIGHT_FAILED', { check: 'agent-observation-identity-unverified' });
      const reprepare = vi.fn(async () => null);
      const stalePorts = { ...own(start), prepare: reprepare, readiness: async () => ({ state: 'unknown' as const, reason: 'NATIVE_AGENT_CLI_UNAVAILABLE' as const, diagnostic }) };
      await execute(stale, stalePorts);
      expect(reprepare).toHaveBeenCalledTimes(2);
      expect(stalePorts.driver).not.toHaveBeenCalled();
      expect((await store.loadRun('s', stale.runId))!.state).toMatchObject({ kind: 'parked', reason: 'progression-failed',
        failureCode: 'HEADLESS_PREFLIGHT_FAILED__CHECK_AGENT_OBSERVATION_IDENTITY_UNVERIFIED' });
      expect(await store.loadBoundDispatch(stale)).toBeNull();
      await finish(stale);
      const probe = vi.fn(async () => true), acquire = vi.fn(async () => null);
      const verify = { ...own(start), f08: async () => null, verification: { busy: probe, acquire } };
      const ledger = new DatabaseSync(opened.path);
      const exclusions = () => ledger.prepare("SELECT count(*) AS n FROM audit_events WHERE kind='worker-tree-excluded'").get()!.n;
      expect.soft(ledger.prepare(`SELECT count(*) AS n FROM audit_events WHERE kind='worker-tree-excluded'
        AND json_extract(record,'$.event.subject.runId')='cold'
        AND EXISTS (SELECT 1 FROM json_each(record,'$.event.subject.entries') WHERE json_extract(value,'$.path')='.npmrc')`).get()!.n).toBe(ids.length);
      // The first reservation never ran. A live dispatch on the second must veto a Run-wide maintenance park.
      const maintenance = { ...identity, runId: 'maintenance', attemptId: 'untouched' };
      const sibling = { ...maintenance, taskId: 'sibling', attemptId: 'sibling' };
      const pair = [maintenance, sibling], slots = { executionSlots: pair.length, inFlightSlots: pair.length };
      const concurrent = { ...graph, tasks: pair.map(id => ({ ...graph.tasks[0]!, id: id.taskId })) };
      await store.createExecutionPool({ schemaVersion: 1, poolId: maintenance.runId, capacity: slots });
      await store.createRun({ commandId: 'create-maintenance', actor, identity: { scopeId: 's', runId: maintenance.runId, layoutRevision: identity.layoutRevision },
        graph: concurrent, execution: { ...fixtureExecution(concurrent), tasks: pair.map(id => ({ taskId: id.taskId, profile: compiled })) }, now: Date.now(),
        policy: { schemaVersion: 2, poolId: maintenance.runId, capacity: slots, ordering: pair.map(id => id.taskId) } });
      await store.reserveRunTasks({ commandId: 'reserve-maintenance', actor, scopeId: 's', runId: maintenance.runId, expectedRevision: 0, now: Date.now(), identities: pair });
      const admit = vi.fn(async () => { throw new Error('maintenance must never start work'); });
      const maintain = () => advanceConfiguredRun(project, { schemaVersion: 1, scopeId: 's', runId: maintenance.runId },
        new AbortController().signal, options, admit, undefined, true);
      expect((await maintain()).attempted).toBe(0);
      expect((await store.loadRun('s', maintenance.runId))!.state.kind).toBe('running');
      const during = vi.fn(async () => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + limits.deadlineMs);
        try { await maintain(); } finally { clock.mockRestore(); }
        const live = (await store.loadRun('s', maintenance.runId))!;
        expect.soft(live.state.kind).toBe('running');
        // A claim arriving after the maintenance read must veto even a matching-revision write.
        await expect(parkConfiguredRunProgression(project, { schemaVersion: 1, scopeId: 's', runId: maintenance.runId,
          commandId: 'race-park', expectedRevision: live.revision, failureCode: 'NATIVE_WORKER_RESERVATION_EXPIRED' }, options))
          .rejects.toMatchObject({ code: 'RUN_STORE_CONFLICT' });
        return { termination: 'confirmed' as const, status: 'completed' as const, text: done };
      });
      expect((await execute(sibling, own(during))).execution.status).toBe('terminal');
      expect(during).toHaveBeenCalledOnce();
      const timeout = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + limits.deadlineMs);
      try { expect((await maintain()).attempted).toBe(0); } finally { timeout.mockRestore(); }
      expect(admit).not.toHaveBeenCalled();
      expect(await store.loadBoundDispatch(maintenance)).toBeNull();
      expect.soft((await store.loadRun('s', maintenance.runId))!.state).toMatchObject({ kind: 'parked', failureCode: 'NATIVE_WORKER_RESERVATION_EXPIRED' });
      expect((await inspectConfiguredRun(project, { schemaVersion: 1, scopeId: 's', runId: maintenance.runId }, options)).run?.pool?.activeDispatch).toBe(false);
      // Reverse order: a late claim cannot start a worker once maintenance has parked the Run.
      const completed = (await store.loadBoundDispatch(sibling))!;
      await expect(store.claimDispatch({ owner: 'late', profile: completed.profile, request: { ...completed.request, identity: maintenance } }))
        .rejects.toMatchObject({ code: 'DISPATCH_NOT_ADMITTED' });
      expect(await store.loadBoundDispatch(maintenance)).toBeNull();
      await finish(maintenance); await store.settleCancelledAttempt(sibling);
      for (const [name, worker, failureCode] of [['expired-prep', { ...own(start), prepare: async () => 'NATIVE_WORKER_PREPARATION_BUSY' as const }, 'NATIVE_WORKER_PREPARATION_BUSY'],
        ['expired-verify', verify, 'NATIVE_WORKER_VERIFICATION_WAIT']] as const) {
        await store.createExecutionPool({ schemaVersion: 1, poolId: name, capacity: { executionSlots: 1, inFlightSlots: 1 } });
        const expired = await reserveRun(name, name);
        await execute(expired, worker);
        expect((await store.loadRun('s', name))!.state).toMatchObject({ kind: 'parked', failureCode });
        expect(await store.loadBoundDispatch(expired)).toBeNull();
        const parked = (await store.loadRun('s', name))!;
        await applyConfiguredRunLifecycle(project, { schemaVersion: 1, scopeId: 's', runId: name, commandId: 'resume-' + name, action: 'resume', expectedRevision: parked.revision }, options);
        const before = exclusions();
        await execute(expired, worker);
        expect((await store.loadRun('s', name))!.state.kind, name).toBe('running');
        await execute(expired, worker);
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + limits.deadlineMs);
        try { await execute(expired, worker); } finally { clock.mockRestore(); }
        expect.soft(exclusions(), name).toBe(before);
        expect((await store.loadRun('s', name))!.state).toMatchObject({ kind: 'parked', failureCode });
        expect(await store.loadBoundDispatch(expired)).toBeNull();
        await finish(expired);
      }
      expect.soft(acquire).not.toHaveBeenCalled();
      expect(probe).toHaveBeenCalledTimes(4);
      const busyWorker = { ...own(start), prepare: async () => 'NATIVE_WORKER_PREPARATION_BUSY' as const };
      await store.createExecutionPool({ schemaVersion: 1, poolId: 'retry', capacity: { executionSlots: 1, inFlightSlots: 1 } });
      const retry = await reserveRun('retry', 'retry', Date.now());
      const attempts = [busyWorker, verify, own(start)];
      const retryTurn = new RunProgressionTurn({
        read: async () => (await store.loadRun('s', 'retry'))!,
        reserve: async () => { throw new Error('unexpected new reservation'); },
        execute: async id => { await execute(id, attempts.shift()!); },
        evaluate: async () => 'recorded', evaluationRecorded: async () => true,
      }, 1, { commandId: () => 'retry-turn' });
      const advance = (maintenance = false) => retryTurn.advance({ schemaVersion: 1, scopeId: 's', runId: 'retry' }, new AbortController().signal, maintenance);
      expect((await advance()).attempted).toBe(1);
      expect((await advance(true)).attempted).toBe(0);
      expect((await advance()).attempted).toBe(1);
      expect(await store.loadBoundDispatch(retry)).toBeNull();
      expect((await advance()).attempted).toBe(1);
      expect(start).toHaveBeenCalledTimes(ids.length + 1);
      await finish(retry);
      const restarted = await reserveRun('restarted', 'retry'), boot = Date.now();
      await execute(restarted, busyWorker, boot);
      expect((await store.loadRun('s', 'restarted'))!.state.kind).toBe('running');
      const later = vi.spyOn(Date, 'now').mockReturnValue(boot + entry.headless.limits.preflightTimeoutMs);
      try { await execute(restarted, busyWorker, boot); } finally { later.mockRestore(); }
      expect((await store.loadRun('s', 'restarted'))!.state).toMatchObject({ kind: 'parked', failureCode: 'NATIVE_WORKER_PREPARATION_BUSY' });
      await finish(restarted);
      for (const name of ['future', 'missing']) {
        await store.createExecutionPool({ schemaVersion: 1, poolId: name, capacity: { executionSlots: 1, inFlightSlots: 1 } });
        const id = await reserveRun(name, name, Date.now() + limits.deadlineMs);
        if (name === 'missing') ledger.prepare("DELETE FROM run_receipts WHERE command_id=?").run('reserve-' + name);
        ledger.prepare("INSERT INTO run_receipts VALUES('s',?,'{','{')").run('broken-' + name);
        expect(store.reservationTime(id)).toEqual(name === 'missing' ? null : expect.any(Number));
        await execute(id, busyWorker, boot);
        expect((await store.loadRun('s', name))!.state).toMatchObject({ kind: 'parked', failureCode: 'NATIVE_WORKER_PREPARATION_BUSY' });
        await finish(id);
      }
      ledger.close();
      const observedDispatch = async (runId: string) => (await inspectConfiguredRun(project, { schemaVersion: 1, scopeId: 's', runId }, options)).run?.pool?.activeDispatch;
      const busy = await executeConfiguredTask(project, waited, { ...options, nativeCliWorker: { projectionRetired: true,
        ports: { ...ports, capacity: { acquire: async () => ({ state: 'busy' }) as never } } } });
      expect(busy.execution).toMatchObject({ status: 'unresolved', waiting: { reason: 'NATIVE_WORKER_CAPACITY_WAIT' } });
      expect(await store.loadWorkerEventLog('s', 'waited')).toBeNull();
      expect(await observedDispatch('waited')).toBe(false);
      const parkedWaited = (await store.loadRun('s', 'waited'))!; expect(parkedWaited.state.kind).toBe('parked');
      await applyConfiguredRunLifecycle(project, { schemaVersion: 1, scopeId: 's', runId: 'waited', commandId: 'resume-waited', action: 'resume', expectedRevision: parkedWaited.revision }, options);
      const resumed = await executeConfiguredTask(project, waited, { ...options, nativeCliWorker: { projectionRetired: true,
        ports: own(async () => ({ termination: 'confirmed' as const, status: 'completed' as const, text: done }), [reported[0]]) } });
      expect(resumed.execution).toMatchObject({ status: 'terminal', terminal: { exitCode: 0 } });
      const waitedRow = (await store.loadWorkerEventLog('s', 'waited'))!; expect(waitedRow).toMatchObject({ identity: waited, eventCount: 2 });
      // What custody reads (custody.ts `unsealed`): the Attempt's own sealed stream, read back.
      expect((await store.loadSealedWorkerEvents(waitedRow.identity, artifactReader))?.map(event => event.kind)).toEqual(['session.started', 'model.verification']);
      await finish(waited);
      // A declared cost: capacity wait -> resume of the same Attempt -> terminal end whose offered observation cannot be verified (it
      // precedes the provider's start). If the wait had sealed a readable verdict-only row first, custody's log check would pass; the wait writes
      // nothing and the close owner's failure row is the first: custody reads no sealed log (custody.ts `unsealed`) and holds `events-unsealed`.
      // Scope of this hold: any Attempt whose wait would have left an early readable row and whose real run leaves NO readable seal: this failed offered
      // seal; an offer-less terminal end whose `supervisor.close()` fails before the seal (pinned with the clean-up case below); and an inner race where
      // the loser's verdict-only row would take the first slot and the winner's seal then fails (only the claim owner seals; the store keeps the first row).
      const rewaited = await reserveRun('rewaited');
      expect((await executeConfiguredTask(project, rewaited, { ...options, nativeCliWorker: { projectionRetired: true,
        ports: { ...ports, capacity: { acquire: async () => ({ state: 'busy' }) as never } } } })).execution).toMatchObject({ status: 'unresolved', waiting: { reason: 'NATIVE_WORKER_CAPACITY_WAIT' } });
      expect(await store.loadWorkerEventLog('s', 'rewaited')).toBeNull();
      await applyConfiguredRunLifecycle(project, { schemaVersion: 1, scopeId: 's', runId: 'rewaited', commandId: 'resume-rewaited', action: 'resume',
        expectedRevision: (await store.loadRun('s', 'rewaited'))!.revision }, options);
      const unverifiedEnd = await executeConfiguredTask(project, rewaited, { ...options, nativeCliWorker: { projectionRetired: true,
        ports: own(async () => ({ termination: 'confirmed' as const, status: 'completed' as const, text: done }), [reported[1], reported[0]]) } });
      expect(unverifiedEnd.execution).toMatchObject({ status: 'terminal', terminal: { exitCode: 0 }, eventLog: { status: 'failed', code: 'WORKER_EVENTS_SEAL_FAILED' } });
      const rewaitedRow = (await store.loadWorkerEventLog('s', 'rewaited'))!;
      expect(rewaitedRow).toMatchObject({ identity: rewaited, outcome: 'unverified' }); expect(await store.loadSealedWorkerEvents(rewaitedRow.identity, artifactReader)).toBeNull();
      await finish(rewaited);
      // A cancel during the driver's preflight (before any process) is terminal for the Attempt (its claim never launches again), so it
      // seals the host verdict alone. Custody reads it as sealed (custody.ts `unsealed` is false): releasable.
      // The fake returns exactly what the real driver returns for a preflight cancel (driver.ts:52) and reports no event.
      const unstarted = await reserveRun('unstarted');
      const settledQuiet = await executeConfiguredTask(project, unstarted, { ...options, nativeCliWorker: { projectionRetired: true,
        ports: own(async () => ({ termination: 'confirmed' as const, status: 'cancelled' as const, text: '' })) } });
      expect(settledQuiet.execution).toMatchObject({ status: 'terminal', terminal: { exitCode: 1 } });
      const unstartedRow = (await store.loadWorkerEventLog('s', 'unstarted'))!; expect(unstartedRow).toMatchObject({ identity: unstarted, eventCount: 1, events: expect.any(Object) });
      expect((await store.loadSealedWorkerEvents(unstartedRow.identity, artifactReader))?.map(event => event.kind)).toEqual(['model.verification']);
      await finish(unstarted);
      // An install whose connected worker has no `execution` parks the Run with that code (run inspect names it and its next step) instead of
      // failing the task; once the Git setting is written the same Attempt resumes and runs.
      const unconfigured = await reserveRun('unconfigured'), configPath = join(project, '.deckent/config.json'), configured = await readFile(configPath, 'utf8');
      await writeFile(configPath, JSON.stringify({ layout: { root: data } })); clearConfigCache();
      const quiet = own(async () => ({ termination: 'confirmed' as const, status: 'completed' as const, text: done }));
      expect((await executeConfiguredTask(project, unconfigured, { ...options, nativeCliWorker: { projectionRetired: true, ports: quiet } })).execution)
        .toMatchObject({ status: 'unresolved', terminal: null, waiting: { reason: 'EXECUTION_NOT_CONFIGURED' } });
      const parked = (await store.loadRun('s', 'unconfigured'))!;
      expect(parked.state).toMatchObject({ kind: 'parked', reason: 'progression-failed', failureCode: 'EXECUTION_NOT_CONFIGURED' });
      expect(parked.progress[0]!.phase).not.toBe('failed'); expect(await store.loadBoundDispatch(unconfigured)).toBeNull(); expect(quiet.driver).not.toHaveBeenCalled();
      await writeFile(configPath, configured); clearConfigCache();
      await applyConfiguredRunLifecycle(project, { schemaVersion: 1, scopeId: 's', runId: 'unconfigured', commandId: 'resume-unconfigured', action: 'resume', expectedRevision: parked.revision }, options);
      expect((await executeConfiguredTask(project, unconfigured, { ...options, nativeCliWorker: { projectionRetired: true, ports: quiet } })).execution)
        .toMatchObject({ status: 'terminal', terminal: { exitCode: 0 } });
      await finish(unconfigured);
      // A selected skill whose kept package copy cannot be read fails the task with that reason and gives its place back at once; nothing waits on it.
      const uncopied = await reserveRun('uncopied'), runRows = Object.getPrototypeOf(store) as typeof store, loadRun = runRows.loadRun;
      const seen = () => inspectConfiguredRun(project, { schemaVersion: 1, scopeId: 's', runId: 'uncopied' }, options), taken = (await seen()).run!.pool!.occupancy;
      const agentStart = vi.spyOn(runRows, 'loadRun').mockImplementation(async function (this: typeof store, ...args: Parameters<typeof loadRun>) { const row = await loadRun.apply(this, args);
        return row && { ...row, execution: { ...row.execution, tasks: row.execution.tasks.map(task => ({ ...task, agent: COPY_AGENT })) } } as never; });
      vi.spyOn(adapterExports, 'openSqliteAgentCatalogStore').mockResolvedValueOnce(COPY_CATALOG);
      vi.spyOn(adapterExports, 'openSqliteHubClientStore').mockReturnValueOnce({ loadSkill: async () => { throw new HubClientError('HUB_SKILL_COPY_UNREADABLE'); }, close() {} } as never);
      await expect(executeConfiguredTask(project, uncopied, { ...options, nativeCliWorker: { projectionRetired: true, ports: quiet } })).rejects.toMatchObject({ code: 'HUB_SKILL_COPY_UNREADABLE' });
      agentStart.mockRestore(); const refused = (await store.loadRun('s', 'uncopied'))!; expect(refused.progress[0]!.phase).toBe('failed'); expect(refused.bindings[0]).toMatchObject({ observedKind: 'launch-refused' });
      expect(taken).toMatchObject({ execution: 1, inFlight: 1 }); const shown = await seen(); expect(shown.run!.pool!.occupancy).toMatchObject({ execution: 0, inFlight: 0 });
      // The job's own screen names the recorded reason.
      expect(shown.models).toMatchObject([{ taskId: uncopied.taskId, endCause: { code: 'HUB_SKILL_COPY_UNREADABLE', termination: 'confirmed' } }]);
      // A rejecting earlier clean-up (the supervisor's close) still closes the opened sink and the caller keeps that same rejection. The hold's scope
      // above: this Attempt first waited for capacity and was resumed, so its wait leaves no readable row; its terminal, offer-less end whose close
      // fails before the seal leaves no readable seal, and (owner decision) the failure row records that its log could not be verified.
      const cleanup = await reserveRun('cleanup'), sinkClose = vi.fn(async () => ({ events: [], projectionComplete: true }));
      expect((await executeConfiguredTask(project, cleanup, { ...options, nativeCliWorker: { projectionRetired: true,
        ports: { ...ports, capacity: { acquire: async () => ({ state: 'busy' }) as never } } } })).execution).toMatchObject({ waiting: { reason: 'NATIVE_WORKER_CAPACITY_WAIT' } });
      await applyConfiguredRunLifecycle(project, { schemaVersion: 1, scopeId: 's', runId: 'cleanup', commandId: 'resume-cleanup', action: 'resume',
        expectedRevision: (await store.loadRun('s', 'cleanup'))!.revision }, options);
      vi.spyOn(adapterExports, 'prepareNativeCliWorker').mockImplementationOnce(async (...args: Parameters<typeof prepare>) => {
        const ready = await prepare(...args); if (ready.state !== 'ready') return ready;
        ready.supervisor.close = async () => { throw ErrorRegistry.createError('NATIVE_WORKER_CUSTODY_UNKNOWN'); }; return ready; });
      vi.spyOn(adapterExports, 'openWorkerEventSink').mockResolvedValueOnce({ accept() {}, close: sinkClose } as never);
      await expect(executeConfiguredTask(project, cleanup, { ...options, nativeCliWorker: { projectionRetired: true,
        ports: own(async () => ({ termination: 'confirmed' as const, status: 'completed' as const, text: done }), [reported[0]]) } })).rejects.toMatchObject({ code: 'NATIVE_WORKER_CUSTODY_UNKNOWN' });
      const cleanupRow = (await store.loadWorkerEventLog('s', 'cleanup'))!;
      expect(sinkClose).toHaveBeenCalledOnce(); expect(cleanupRow).toMatchObject({ identity: cleanup, outcome: 'unverified' }); expect(cleanupRow).not.toHaveProperty('events');
      expect((await store.loadBoundDispatch(cleanup))?.terminal).toMatchObject({ exitCode: 0 }); expect(await store.loadSealedWorkerEvents(cleanupRow.identity, artifactReader)).toBeNull();
      expect(await inspectConfiguredWorkerTranscript(project, cleanupRow.identity, options)).toMatchObject({ sealed: null, logFailure: 'unverified' });
      await finish(cleanup);
      // A terminal, offer-less end whose ordinary log artifact cannot be written also records the failure row (the caller sees the typed failure).
      const unwritten = await reserveRun('unwritten'), put = adapterExports.FileArtifactStore.prototype.put;
      const refusePut = vi.spyOn(adapterExports.FileArtifactStore.prototype, 'put').mockImplementation(function (this: InstanceType<typeof adapterExports.FileArtifactStore>, ...args: Parameters<typeof put>) {
        return Buffer.from(args[1]).includes('"kind":"model.verification"') ? Promise.reject(Object.assign(new Error('disk full'), { code: 'ENOSPC' })) : put.apply(this, args); });
      try {
        expect((await executeConfiguredTask(project, unwritten, { ...options, nativeCliWorker: { projectionRetired: true,
          ports: own(async () => ({ termination: 'confirmed' as const, status: 'completed' as const, text: done }), [reported[0]]) } })).execution)
          .toMatchObject({ status: 'terminal', terminal: { exitCode: 0 }, eventLog: { status: 'failed', code: 'WORKER_EVENTS_SEAL_FAILED', cause: 'ENOSPC' } });
      } finally { refusePut.mockRestore(); }
      const unwrittenRow = (await store.loadWorkerEventLog('s', 'unwritten'))!; expect(unwrittenRow).toMatchObject({ identity: unwritten, outcome: 'unverified' });
      expect(await inspectConfiguredWorkerTranscript(project, unwrittenRow.identity, options)).toMatchObject({ sealed: null, logFailure: 'unverified' });
      await finish(unwritten);
      const heldIdentity = { ...identity, runId: 'held', attemptId: 'held-attempt' };
      await store.createRun({ commandId: 'create-held', actor, identity: { scopeId: 's', runId: 'held', layoutRevision: identity.layoutRevision }, graph,
        execution: { ...fixtureExecution(graph), tasks: [{ taskId: 't', profile: compiled }] }, now: 0,
        policy: { schemaVersion: 2, poolId: 'pool', capacity: { executionSlots: 1, inFlightSlots: 1 }, ordering: ['t'] } });
      await store.reserveRunTasks({ commandId: 'reserve-held', actor, scopeId: 's', runId: 'held', expectedRevision: 0, now: 0, identities: [heldIdentity] });
      run.mockResolvedValue({ termination: 'confirmed', status: 'failed', text: '', refusal: 'NATIVE_AGENT_PLUGIN_UNEXPECTED' }); report = false;
      const held = await executeConfiguredTask(project, heldIdentity, { ...options, nativeCliWorker: { ports, projectionRetired: true } });
      expect(held.execution).toMatchObject({ status: 'unresolved', outputRecorded: false, waiting: { reason: 'NATIVE_AGENT_PLUGIN_UNEXPECTED', legacy: false } });
      // R2 M4: a worker that reported nothing still seals the host verdict alone (the no-emitted-events, verdict-only log).
      expect(await store.loadWorkerEventLog('s', 'held-attempt')).toMatchObject({ eventCount: 1 });
      expect((await store.loadRun('s', 'held'))?.state.kind).toBe('parked');
      const request = ['task', 'execute', '--scope', 's', '--run', heldIdentity.runId, '--task', heldIdentity.taskId,
        '--attempt', heldIdentity.attemptId, '--generation', String(heldIdentity.generation), '--layout-revision', heldIdentity.layoutRevision, '--lang', 'en'];
      let text = '';
      const context = { root: project, env: options.env, stdout: { write(value: string) { text += value; } },
        executeTask: (root: string, input: typeof heldIdentity) => executeConfiguredTask(root, input, { ...options, nativeCliWorker: { ports, projectionRetired: true } }) };
      expect(await main([...request, '--json'], context)).toBe(0);
      expect.soft(JSON.parse(text).execution).toEqual(held.execution);
      text = '';
      expect(await main(request, context)).toBe(0);
      expect.soft(text).toContain('The record contains the error code NATIVE_AGENT_PLUGIN_UNEXPECTED. The specific cause could not be determined.');
      expect(await observedDispatch('held')).toBe(true);
      const heldDispatch = (await store.loadBoundDispatch(heldIdentity))!;
      expect(heldDispatch.terminal).toBeNull();
      const heldRun = await store.loadRun('s', 'held');
      const custody = nativeWorkerCustodyFile(heldDispatch.request);
      const saved = await custody.read();
      if (saved.kind !== 'ready') throw new Error('fixture-missing-custody');
      const savedRecord = saved.value as { result: { handle: string } };
      await custody.write({ ...savedRecord, result: { handle: savedRecord.result.handle, result: { kind: 'exited', exitCode: 1 },
        stdout: '', stderr: '', outputCompleteness: 'complete', interrupted: false } });
      expect(await readRecordedNativeWorkerResult(heldDispatch.profile, heldDispatch.request)).toMatchObject({ result: { kind: 'exited', exitCode: 1 } });
      text = '';
      expect(await main(request, context)).toBe(0);
      expect.soft(text).toContain('This attempt has no final dispatch record, so its outcome is unknown.');
      expect.soft(text).not.toContain('No process exit has been recorded');
      expect(await store.loadBoundDispatch(heldIdentity)).toEqual(heldDispatch);
      expect(await store.loadRun('s', 'held')).toEqual(heldRun);
      // The invocation that acquired the durable claim seals the log, whatever follows it: a cancel that prevents the launch grant,
      // or a grant that fails after the claim was written. Neither identity is dispatched again (replay) and neither supervisor ran. (Their own pool: their claims keep its slots.)
      const storeType = Object.getPrototypeOf(store) as typeof store, grantLaunch = storeType.grantLaunch, grant = vi.spyOn(storeType, 'grantLaunch');
      await store.createExecutionPool({ schemaVersion: 1, poolId: 'claims', capacity: { executionSlots: 2, inFlightSlots: 2 } });
      const prevented = await reserveRun('prevented', 'claims'), never = async (): Promise<never> => { throw new Error('the supervisor must not run'); };
      grant.mockImplementationOnce(async function (this: typeof store, input) { await this.requestDispatchCancellation(input.claim.request, input.principal); return grantLaunch.call(this, input); });
      expect((await executeConfiguredTask(project, prevented, { ...options, nativeCliWorker: { projectionRetired: true, ports: own(never) } })).execution).toMatchObject({ status: 'prevented' });
      grant.mockRejectedValueOnce(ErrorRegistry.createError('ATTEMPT_STORE_BUSY'));
      const ungranted = await reserveRun('ungranted', 'claims');
      await expect(executeConfiguredTask(project, ungranted, { ...options, nativeCliWorker: { projectionRetired: true, ports: own(never) } })).rejects.toMatchObject({ code: 'ATTEMPT_STORE_BUSY' });
      grant.mockRestore();
      for (const claimed of [prevented, ungranted]) {
        const claimedRow = (await store.loadWorkerEventLog('s', claimed.attemptId))!; expect(claimedRow).toMatchObject({ identity: claimed, eventCount: 1, events: expect.any(Object) });
        expect((await store.loadSealedWorkerEvents(claimedRow.identity, artifactReader))?.map(event => event.kind)).toEqual(['model.verification']);
        expect(await store.loadBoundDispatch(claimed)).not.toBeNull();
      }
      expect(run).toHaveBeenCalledTimes(2);
      expect(release).toHaveBeenCalledOnce(); expect(credential).not.toHaveBeenCalled();
    } finally { store.close(); }
  } finally { credential.mockRestore(); await rm(root, { recursive: true, force: true }); clearConfigCache(); }
}
