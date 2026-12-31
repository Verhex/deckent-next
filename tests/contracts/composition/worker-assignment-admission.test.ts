import { writeFakeAgentCli } from '../../fixtures/native-headless/agent.js';
import { createConfiguredNativeCliWorkerPorts, createConfiguredNativeCliWorkerRuntime } from '#composition/core/execution/index.js';
import { writeFakeCli } from '../../fixtures/native-headless/stream.js';
import { measureTestShellHost } from '../../fixtures/shell-host.js';
import { renderBriefLines } from '#surfaces/core/monitor/index.js';
import { witnessedModelActivation } from '../support/witnessed-model-activation.js';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { applyModelCatalog, createRun, proposeRun } from '../../../src/index.js';
import { brainProposalLines } from '#surfaces/core/run-planning/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { classifyConfiguredRunSpending, inspectConfiguredWorkerReadiness } from '../../../src/composition/core/runs/index.js';
import { inspectNativeCliWorker, resolveNativeCliWorkerProfile, isNativeCliWorkerProfile, openSqliteModelActivationReader, openSqliteModelCatalogReader, readLocalOsIdentity } from '#adapters/index.js';
import { readWorkerModelPin } from '#domain/index.js';
import { readFailureReasonText, ErrorRegistry, globalStateRoot, clearConfigCache, loadConfig, prepareProductDirectory } from '#platform/index.js';
import { seedCatalog, SEED_CHANNEL } from '../support/model-catalog.js';
import { nativeClaudeWorkers } from '../support/native-claude-worker.js';
import { verifyAdoption } from '#engine/core/workspace-adoption/index.js';

// ATAMA-1 end to end on the product admission path: the configured registry, the ledger catalog and the scope's activation rows decide the
// worker of a work input v2 task; the Run freezes the seal; a refusal creates no Run; a replay is the same Run.
const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const docker = { imageId: 'sha256:' + 'a'.repeat(64), memoryBytes: 268435456, pids: 64, cpus: 1, logMaxSizeKiB: 64, logMaxFiles: 2, tmpBytes: 16777216,
  deadlineMs: 20000, controlTimeoutMs: 10000, outputBytes: 65536 };
// Owner 2026-11-08: the Claude candidates run tokenless on the person's login, so the kind is bound to the v2 template (`coding template --connection`).
const registry = (template: object) => ({ schemaVersion: 1, revision: 'atama-1', profiles: [template], kinds: [{ kind: 'coding', profile: { id: 'coding', version: 1 } }],
  evaluators: [{ id: 'process-exit', version: 1, implementation: { id: 'process-exit', version: 1 } }] });
const input = { schemaVersion: 2, task: 'Append the line "done" to note.txt.', scope: { paths: ['note.txt'] }, acceptance: 'note.txt ends with "done".' };
const run = (runId: string, workClass?: string) => ({ schemaVersion: 1 as const, commandId: `create-${runId}`, scopeId: 's', runId, graph: { schemaVersion: 4, revision: 1,
  tasks: [{ id: 't', kind: 'coding', dependencies: [], acceptanceCriteria: ['exit'], ...(workClass ? { workClass } : {}), workInput: input }],
  criterionDefinitions: [{ id: 'exit', version: 1, description: 'Accept zero exit', evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }] } });

async function seeded(fixture = false, legacy = false) {
  const project = await mkdtemp(join(tmpdir(), 'dn-assignment-')); roots.push(project); const data = join(project, 'd');
  await mkdir(join(project, '.deckent'), { recursive: true }); const options = { env: { HOME: join(project, 'h') } }, configPath = join(project, '.deckent/config.json');
  await writeFile(configPath, JSON.stringify({ layout: { root: data }, cancellation: { maxConcurrentDeliveries: 1, recoveryPageSize: 1, maxAttempts: 1, retryDelayMs: 1, claimTtlMs: 10 } }));
  const { store, path } = await openConfiguredAttemptStore(project, options);
  try { await store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 1 } }); } finally { store.close(); }
  const principals = [{ issuer: hostname(), subject: String(userInfo().uid) }];
  await writeFile(join(data, 'policy.json'), JSON.stringify({ schemaVersion: 1, revision: 'p', restrictions: [], grants: [
    { id: 'run', effect: 'allow', actions: ['create', 'inspect', 'reserve'], scopes: ['s'], principals, resource: { kind: 'run', ids: 'all' } },
    { id: 'pool', effect: 'allow', actions: ['use'], scopes: ['s'], principals, resource: { kind: 'pool', ids: ['p'] } },
    { id: 'scope', effect: 'allow', actions: ['inspect'], scopes: ['s'], principals, resource: { kind: 'scope', ids: ['s'] } },
    { id: 'catalog', effect: 'allow', actions: ['activate', 'deactivate'], scopes: 'all', principals, resource: { kind: 'model-activation', ids: 'all' } },
  ] }), { mode: 0o600 });
  // FABLE52: this fixture must admit both candidates before exercising stale-proposal refusal, including Fable's new CLI minimum.
  const configDir = join(globalStateRoot(options.env)!, 'login'), stateDir = join(globalStateRoot(options.env)!, 'state');
  const change = (version: string) => writeFakeCli(project, { logPath: join(configDir, '.claude.json'), version });
  // The recorded-version branch also needs a login inside the fixture installation for the readiness check.
  for (const dir of [configDir, stateDir]) await mkdir(dir, { recursive: true, mode: 0o700 });
  const workers = await nativeClaudeWorkers(project, 's', options, '2.1.321', { executable: fixture ? await change('2.1.321') : join(project, 'missing-cli'), configDir, stateDir }), config = JSON.parse(await readFile(configPath, 'utf8'));
  await writeFile(configPath, JSON.stringify({ ...config, admission: { poolId: 'p', executionSlots: 1, inFlightSlots: 1, ordering: 'input-order',
    registry: registry(workers.template('coding', { ...docker })) } })); clearConfigCache();
  let sequence = 0;
  const command = (fields: Record<string, unknown>) => ({ schemaVersion: 1, commandId: `catalog-${++sequence}`, scopeId: 's', ...fields });
  const catalog = (fields: Record<string, unknown>) => fields['action'] === 'activate'
    ? witnessedModelActivation('applyModelCatalog', project, options, command(fields))
    : applyModelCatalog(project, command(fields), options);
  const activate = (modelId: string | null, action = 'activate', expectedRevision = 0) => catalog({ action, channelId: SEED_CHANNEL, modelId, expectedRevision });
  const seed = await seedCatalog();
  if (legacy) for (const model of seed.providers[0].models) { delete model.familyId; delete model.generation; }
  await catalog({ action: 'register', catalog: seed });
  await witnessedModelActivation('applyModelCatalog', project, options, [null, 'claude-sonnet-5-5'].map(modelId =>
    command({ action: 'activate', channelId: SEED_CHANNEL, modelId, expectedRevision: 0 })));
  const read = <T>(sql: string, ...args: string[]) => { const db = new DatabaseSync(path, { readOnly: true }); try { return db.prepare(sql).all(...args) as T[]; } finally { db.close(); } };
  const runs = () => read<{ n: number }>('SELECT count(*) AS n FROM runs')[0]!.n;
  const execution = (runId: string) => (JSON.parse(read<{ snapshot: string }>('SELECT snapshot FROM runs WHERE run_id = ?', runId)[0]!.snapshot) as
    { execution: { tasks: { profile: { parameters: Record<string, unknown> }; assignment?: Record<string, unknown> }[] } }).execution.tasks[0]!;
  return { project, options, path, activate, runs, execution, catalog, change, configDir };
}

it('assigns from a legacy ledger without rewriting the catalog, activation revisions or binding digest', async () => {
  const f = await seeded(false, true), modelId = 'claude-opus-5-5', options = { busyTimeoutMs: 1000 };
  await f.activate(modelId);
  const snapshot = async () => {
    const catalog = await openSqliteModelCatalogReader(f.path, options);
    try {
      const bindings = await openSqliteModelActivationReader(f.path, options);
      try {
        return { rows: await catalog.models(SEED_CHANNEL), activation: await catalog.activation('s', SEED_CHANNEL, modelId),
          binding: await bindings.loadRecord('s', { providerId: SEED_CHANNEL, providerVersion: 1, modelId, modelVersion: 1 }) };
      } finally { bindings.close(); }
    } finally { catalog.close(); }
  };
  const before = await snapshot();
  expect(before.rows.every(row => row.model.familyId === undefined)).toBe(true);
  expect(before.binding).toMatchObject({ revision: 1, binding: { digest: expect.stringMatching(/^[a-f0-9]{64}$/) } });
  await createRun(f.project, run('legacy', 'architecture'), f.options);
  expect(f.execution('legacy').assignment).toMatchObject({ modelId, candidateIndex: 0, activationRevision: 1, effort: { level: 'high', source: 'candidate' },
    skipped: [{ modelId: 'claude-opus-5-6', reason: 'WORKER_MODEL_NOT_ACTIVE' }] });
  expect(await snapshot()).toEqual(before);
});

it('feature work with no listed model active in the scope is refused naming every candidate; no Run is created', async () => {
  const f = await seeded();
  // feature → standard: Opus is registered but not active here; the Codex and Cursor channels are not in this ledger at all.
  await expect(createRun(f.project, run('feature-none'), f.options)).rejects.toMatchObject({ code: 'WORKER_ASSIGNMENT_NONE', params: expect.objectContaining({ taskId: 't',
    workClass: 'feature', skipped: 'claude-cli-subscription/claude-opus-5-6: WORKER_MODEL_NOT_ACTIVE; claude-cli-subscription/claude-opus-5-5: WORKER_MODEL_NOT_ACTIVE; '
      + 'cursor-cli-subscription/claude-opus-5-thinking-high: WORKER_CHANNEL_NOT_ACTIVE' }) });
  // The same ledger cannot supply a Docker profile for a different CLI. Resolve the repair from the connection registry.
  const file = join(f.project, '.deckent/config.json'), config = JSON.parse(await readFile(file, 'utf8'));
  config.admission.registry = registry({ id: 'coding', version: 1, adapter: { id: 'native-coding-template', version: 1 },
    parameters: { schemaVersion: 1, docker, invocation: { provider: 'codex', cliVersion: 'codex-cli 0.169.0', discovery: { schemaVersion: 1, mode: 'repository' }, permissionMode: 'unattended' } } });
  await writeFile(file, JSON.stringify(config)); clearConfigCache();
  expect(await inspectConfiguredWorkerReadiness(f.project, 's', f.options, 'coding')).toEqual({ ready: false, code: 'WORKER_CHANNEL_MISMATCH',
    cli: ['deckent', 'models', 'connect', '--scope', 's', '--connection', 'codex-cli-subscription'] });
  expect(f.runs()).toBe(0);
});

it('small work takes the active listed model; the Run freezes the pin and its seal, and a replay is the same Run', async () => {
  const isolated = process.platform === 'linux' && (await measureTestShellHost()).bubblewrap.status === 'available';
  const f = await seeded(isolated);
  const created = await createRun(f.project, run('small', 'small'), f.options);
  const task = f.execution('small');
  expect(readWorkerModelPin(task.profile.parameters)!.pin).toEqual({ channelId: SEED_CHANNEL, modelId: 'claude-sonnet-5-5', auxiliaryModelIds: [] });
  expect(isNativeCliWorkerProfile(task.profile as never)).toBe(true); // the tokenless worker on the person's login, never a Docker profile
  expect(task.assignment).toMatchObject({ workClass: 'small', workClassRevision: 'work-classes-2026-12-30', candidatePolicy: { id: 'light', version: 4 }, candidateIndex: 0,
    modelId: 'claude-sonnet-5-5', effort: { level: null, source: 'cli-default' }, skipped: [{ modelId: 'claude-sonnet-5-6', reason: 'WORKER_MODEL_NOT_ACTIVE' }] });
  const replay = await createRun(f.project, run('small', 'small'), f.options);
  expect(replay.admission).toEqual(created.admission); expect(f.runs()).toBe(1);
  // Activating Opus later does not move an admitted Run: its frozen choice stays.
  await f.activate('claude-opus-5-5');
  await createRun(f.project, run('small', 'small'), f.options);
  expect(f.execution('small').assignment).toEqual(task.assignment);
  // An image refresh cannot authorize an outdated subscription CLI.
  await f.activate('claude-sonnet-5-6');
  const home = join(await prepareProductDirectory((await loadConfig(f.project, f.options)).productLayout, 'workspaces'), 'toolchains');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'refresh-state.json'), JSON.stringify({ schemaVersion: 1, phase: 'updating', trigger: 'startup', startedAt: new Date().toISOString(),
    finishedAt: null, expiresAt: new Date(Date.now() + 600_000).toISOString(), imageVersion: null, imageId: null, staleProviders: ['claude'], appliedProfiles: 0, reason: null }));
  const refreshing = await createRun(f.project, run('refresh', 'small'), f.options);
  const comparison = { index: 0, modelId: 'claude-sonnet-5-6', reason: 'WORKER_MODEL_CLI_TOO_OLD', minCliVersion: '2.1.354', cliVersion: '2.1.321' };
  expect(f.execution('refresh').assignment).toMatchObject({ schemaVersion: 3, modelId: 'claude-sonnet-5-5', candidateIndex: 0,
    skipped: [{ ...comparison, source: isolated ? 'measured' : 'recorded' }] });
  const pinned = (id: string) => {
    const command = run(id, 'small');
    return { ...command, graph: { ...command.graph, tasks: [{ ...command.graph.tasks[0]!, workInput: { ...input,
      model: { channelId: SEED_CHANNEL, modelId: comparison.modelId, auxiliaryModelIds: [] } } }] } };
  };
  await expect(createRun(f.project, pinned('too-old'), f.options)).rejects.toMatchObject({ code: comparison.reason, params: { subscription: 'yes' } });
  for (const locale of ['en', 'tr'] as const) {
    const params = { taskId: 't', modelId: comparison.modelId, minCliVersion: comparison.minCliVersion, cliVersion: comparison.cliVersion };
    const message = (extra: Record<string, string>) => ErrorRegistry.createError('WORKER_MODEL_CLI_TOO_OLD', { locale, params: { ...params, ...extra } }).message;
    expect(message({})).toContain('deckent toolchains update --apply');
    const subscription = message({ subscription: 'yes', source: 'recorded' });
    expect(subscription).toContain(locale === 'en' ? 'recorded CLI version' : 'kayıtlı');
    expect(subscription).not.toContain('toolchains');
  }
  const count = f.runs();
  await expect(createRun(f.project, run('cancelled', 'small'), { ...f.options, signal: AbortSignal.abort() })).rejects.toThrow();
  expect(f.runs()).toBe(count);
  if (isolated) {
    await f.change('2.1.354');
    for (const command of [run('up', 'small'), pinned('explicit')]) {
      const first = await createRun(f.project, command, f.options);
      expect(first.admission.run.tasks[0]!.taskBrief?.workerCli).toMatchObject({ source: 'measured', cliVersion: '2.1.354' });
      expect(await createRun(f.project, command, f.options)).toEqual(first);
      const profile = f.execution(command.runId).profile;
      expect(readWorkerModelPin(profile.parameters)!.pin.modelId).toBe(comparison.modelId);
      expect(resolveNativeCliWorkerProfile(profile as never).nativeSubscription!.preflight!.cliVersion).toBe('2.1.354');
    }
    expect(f.execution('up').assignment).toMatchObject({ schemaVersion: 2, skipped: [] });
    expect((await createRun(f.project, run('refresh', 'small'), f.options)).admission).toEqual(refreshing.admission);
    await f.change('2.1.321');
    await createRun(f.project, run('down', 'small'), f.options);
    expect(f.execution('down').assignment).toMatchObject({ modelId: 'claude-sonnet-5-5', skipped: [{ ...comparison, source: 'measured' }] });
    await expect(readFile(join(f.configDir, '.claude.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    const { binding } = resolveNativeCliWorkerProfile(f.execution('up').profile as never);
    const runtime = createConfiguredNativeCliWorkerRuntime(f.project, f.options)!;
    const ports = createConfiguredNativeCliWorkerPorts(f.project, 's', {} as never, f.options, runtime);
    const program = await readFile(await writeFakeAgentCli(f.project, binding.protocolFamily), 'utf8');
    for (const version of ['2.1.321', '2.1.354']) {
      await writeFile(binding.definition.executable, program.replaceAll('9.1.0', version));
      expect(await ports.prepare!(binding)).toBeNull();
      const check = await inspectNativeCliWorker(binding, ports);
      if (version === '2.1.354') expect(check).toMatchObject({ state: 'ready', execution: { cliVersion: version } });
      else {
        expect(check.state).toBe('waiting');
        if (check.state === 'waiting') for (const locale of ['en', 'tr'] as const) {
          const message = readFailureReasonText(check.reason, locale);
          for (const text of [version, comparison.minCliVersion, locale === 'en' ? 'Update the CLI' : 'CLI’ı güncelle']) expect(message).toContain(text);
        }
      }
    }
    await f.change('invalid');
  }
  const fallback = await createRun(f.project, run('fallback', 'small'), f.options);
  expect(fallback.warnings).toContainEqual({ code: 'WORKER_CLI_VERSION_RECORDED', taskId: 't', cliVersion: '2.1.321' });
  expect(f.execution('fallback').assignment).toMatchObject({ skipped: [{ ...comparison, source: 'recorded' }] });
  expect(await createRun(f.project, run('fallback', 'small'), f.options)).toEqual(fallback);
  const explicit = pinned('recorded-explicit');
  explicit.graph.tasks[0]!.workInput.model.modelId = 'claude-sonnet-5-5';
  const first = await createRun(f.project, explicit, f.options);
  expect(first.warnings).toEqual(fallback.warnings);
  expect(await createRun(f.project, explicit, f.options)).toEqual(first);
  const doc = await seedCatalog(), model = doc.providers[0].models.find((row: { nativeId: string }) => row.nativeId === comparison.modelId);
  model.minCliVersion = model.minClientVersion = '2.1.399';
  await f.catalog({ action: 'register', catalog: { ...doc, revision: 'raised-minimum' } });
  await f.activate('claude-opus-5-6');
  expect(await inspectConfiguredWorkerReadiness(f.project, 's', f.options, 'coding')).toMatchObject({ ready: true,
    cliGap: { model: 'claude-opus-5-6', minimum: '2.1.354', update: 'claude update',
    check: 'claude --version' } }); // L161: only a recorded version is known here, so the person is told how to check, not that the CLI is old
  for (const [id, minimum] of [['fallback', '2.1.354'], ['later', '2.1.399']] as const) {
    const result = await createRun(f.project, run(id, 'small'), f.options);
    const brief = result.admission.run.tasks[0]!.taskBrief;
    for (const [locale, action] of [['en', 'Update the CLI'], ['tr', 'CLI’ı güncelleyip']] as const) {
      const lines = renderBriefLines(brief, undefined, locale).join('\n');
      for (const text of [comparison.modelId, comparison.cliVersion, minimum, action]) expect(lines).toContain(text);
    }
  }
}, 60000);

it('a delivery check stays valid evidence when the CLI was updated after its profile was registered', async context => {
  if (process.platform !== 'linux' || (await measureTestShellHost()).bubblewrap.status !== 'available') return context.skip();
  const f = await seeded(true), file = join(f.project, '.deckent/config.json'), config = JSON.parse(await readFile(file, 'utf8'));
  await f.activate('claude-opus-5-5');
  config.admission.registry.kinds[0].verificationInput = input;
  await writeFile(file, JSON.stringify(config)); clearConfigCache();
  await f.change('2.1.354');
  await createRun(f.project, run('check'), f.options);
  expect(resolveNativeCliWorkerProfile(f.execution('check').profile as never).nativeSubscription!.preflight!.cliVersion).toBe('2.1.354');
  const { store } = await openConfiguredAttemptStore(f.project, f.options);
  try {
    const saved = (await store.loadRun('s', 'check'))!, commit = 'a'.repeat(40);
    const custody = { schemaVersion: 1 as const, scopeId: 's', runId: 'check', baseRevision: commit,
      source: { schemaVersion: 1 as const, adapter: { id: 'git', version: 1 }, sourceFingerprint: 'b'.repeat(64) } };
    // The accepted phase and custody are supplied; the sealed profile and the configured registry are the real ones.
    await expect(verifyAdoption({
      async loadRun() { return { ...saved, progress: [{ ...saved.progress[0]!, phase: 'accepted' as const }],
        bindings: [{ observedRevision: 1, observedKind: 'exited' as const, identity: { ...saved.identity, taskId: 't', attemptId: 'a', generation: 1 } }] }; },
      async loadRunWorkspaceCustody() { return custody; },
    }, { registry: config.admission.registry, requirement: null, criterionWithin: () => true, async authorizeRun() {}, source: { async captureSource() { return custody; } } },
    { id: 'p', issuer: 'os', subject: '1', assurance: 'os-user', scopeIds: ['s'] }, { scopeId: 's', runId: 'check', kind: 'coding', commit, deliveryCommandId: 'd' }))
      .resolves.toMatchObject({ runId: 'check', commit });
  } finally { store.close(); }
}, 30000);

it('once the scope activates Opus, feature work is assigned to it; spending classification sees the same subscription worker', async () => {
  const f = await seeded(); await f.activate('claude-opus-5-5');
  await createRun(f.project, run('feature'), f.options);
  expect(f.execution('feature').assignment).toMatchObject({ workClass: 'feature', candidateIndex: 0, modelId: 'claude-opus-5-5' });
  const { graph } = run('feature-proposal');
  const proposal = { schemaVersion: 1 as const, commandId: 'p', proposalId: 'p', scopeId: 's', runId: 'feature-proposal', proposer: { id: 'o', issuer: 'test', subject: 'o' },
    source: { kind: 'human' as const }, budgetCeiling: { currency: 'USD', limitMinorUnits: 0 }, requiredPermissions: [], graph };
  const basis = await classifyConfiguredRunSpending(f.project, proposal as never, f.options, async () => openSqliteModelCatalogReader(f.path, { busyTimeoutMs: 1000 }));
  expect(basis.semantics).toBe('not-metered');
  // Without a catalog reader the unassigned input is the typed refusal, never a guessed worker.
  await expect(classifyConfiguredRunSpending(f.project, proposal as never, f.options)).rejects.toMatchObject({ code: 'WORKER_MODEL_UNASSIGNED' });
});

const proposal = (runId: string, workClass: string) => { const { graph } = run(runId, workClass);
  return { schemaVersion: 1 as const, commandId: `propose-${runId}`, proposalId: `proposal-${runId}`, scopeId: 's', runId, proposer: (({ id, issuer, subject }) => ({ id, issuer, subject }))(readLocalOsIdentity()), source: { kind: 'human' as const }, budgetCeiling: { currency: 'USD', limitMinorUnits: 0 }, requiredPermissions: [], graph }; };
it('a proposal no listed worker can run is rejected with the task, class and every skipped candidate on its response and card (EN/TR)', async () => {
  const f = await seeded(), result = await proposeRun(f.project, proposal('none', 'feature'), f.options);
  expect(result.proposal).toMatchObject({ status: 'rejected', reason: 'WORKER_ASSIGNMENT_NONE' });
  expect(result.reasonParams).toEqual({ taskId: 't', workClass: 'feature', skipped: expect.stringContaining('claude-opus-5-5: WORKER_MODEL_NOT_ACTIVE') });
  expect(brainProposalLines(result, 'en').join('\n')).toContain('Task t: no listed worker of work class feature can run in this scope (claude-cli-subscription/claude-opus-5-6: WORKER_MODEL_NOT_ACTIVE;');
  expect(brainProposalLines(result, 'tr').join('\n')).toContain('Görev t: feature iş sınıfının listesindeki hiçbir çalışan bu kapsamda çalışamıyor');
  // A replay renders the stored code with the plain text (the detail is response-only), never placeholders.
  const replay = await proposeRun(f.project, proposal('none', 'feature'), f.options);
  expect(replay.reasonParams).toBeUndefined(); expect(brainProposalLines(replay, 'en').join('\n')).toContain("No listed worker of the task's work class can run in this scope");
  expect(brainProposalLines(replay, 'en').join('\n')).not.toContain('{');
  expect(f.runs()).toBe(0);
  await f.activate('claude-opus-5-6');
  const refused = await proposeRun(f.project, proposal('old-cli', 'feature'), f.options);
  expect(refused.reasonParams).toMatchObject({ source: 'recorded', cliVersion: '2.1.321' });
  for (const locale of ['en', 'tr'] as const) {
    const lines = brainProposalLines(refused, locale).join(' ');
    for (const part of ['2.1.321', '2.1.354', locale === 'en' ? 'recorded value' : 'kayıtlı değer']) expect(lines).toContain(part);
  }
});
it('a pending proposal whose assignment would change is parked as stale on resubmission, never re-assigned to the next listed model', async () => {
  const f = await seeded(); await f.activate('claude-opus-5-5'); await f.activate('claude-fable-5-2');
  const first = await proposeRun(f.project, proposal('deep', 'design'), f.options);
  expect(first.proposal.status).toBe('pending');
  await f.activate('claude-opus-5-5', 'deactivate', 1);
  const again = await proposeRun(f.project, proposal('deep', 'design'), f.options);
  expect(again.proposal).toMatchObject({ status: 'parked', reason: 'RUN_PROPOSAL_BASIS_STALE' }); expect(f.runs()).toBe(0);
});
