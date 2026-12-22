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
import { isNativeCliWorkerProfile, openSqliteModelCatalogReader, readLocalOsIdentity } from '#adapters/index.js';
import { readWorkerModelPin } from '#domain/index.js';
import { clearConfigCache, loadConfig, prepareProductDirectory } from '#platform/index.js';
import { seedCatalog, SEED_CHANNEL } from '../support/model-catalog.js';
import { nativeClaudeWorkers } from '../support/native-claude-worker.js';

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

async function seeded() {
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
  const workers = await nativeClaudeWorkers(project, 's', options, '2.1.321'), config = JSON.parse(await readFile(configPath, 'utf8'));
  await writeFile(configPath, JSON.stringify({ ...config, admission: { poolId: 'p', executionSlots: 1, inFlightSlots: 1, ordering: 'input-order',
    registry: registry(workers.template('coding', { ...docker })) } })); clearConfigCache();
  let sequence = 0;
  const command = (fields: Record<string, unknown>) => ({ schemaVersion: 1, commandId: `catalog-${++sequence}`, scopeId: 's', ...fields });
  const catalog = (fields: Record<string, unknown>) => fields['action'] === 'activate'
    ? witnessedModelActivation('applyModelCatalog', project, options, command(fields))
    : applyModelCatalog(project, command(fields), options);
  const activate = (modelId: string | null, action = 'activate', expectedRevision = 0) => catalog({ action, channelId: SEED_CHANNEL, modelId, expectedRevision });
  await catalog({ action: 'register', catalog: await seedCatalog() });
  await witnessedModelActivation('applyModelCatalog', project, options, [null, 'claude-sonnet-5-5'].map(modelId =>
    command({ action: 'activate', channelId: SEED_CHANNEL, modelId, expectedRevision: 0 })));
  const read = <T>(sql: string, ...args: string[]) => { const db = new DatabaseSync(path, { readOnly: true }); try { return db.prepare(sql).all(...args) as T[]; } finally { db.close(); } };
  const runs = () => read<{ n: number }>('SELECT count(*) AS n FROM runs')[0]!.n;
  const execution = (runId: string) => (JSON.parse(read<{ snapshot: string }>('SELECT snapshot FROM runs WHERE run_id = ?', runId)[0]!.snapshot) as
    { execution: { tasks: { profile: { parameters: Record<string, unknown> }; assignment?: Record<string, unknown> }[] } }).execution.tasks[0]!;
  return { project, options, path, activate, runs, execution };
}

it('feature work with no listed model active in the scope is refused naming every candidate; no Run is created', async () => {
  const f = await seeded();
  // feature → standard: Opus is registered but not active here; the Codex and Cursor channels are not in this ledger at all.
  await expect(createRun(f.project, run('feature-none'), f.options)).rejects.toMatchObject({ code: 'WORKER_ASSIGNMENT_NONE', params: expect.objectContaining({ taskId: 't',
    workClass: 'feature', skipped: 'claude-cli-subscription/claude-opus-5-6: WORKER_MODEL_NOT_ACTIVE; claude-cli-subscription/claude-opus-5-5: WORKER_MODEL_NOT_ACTIVE; codex-cli-subscription/gpt-6.2-sol: WORKER_CHANNEL_NOT_ACTIVE; '
      + 'codex-cli-subscription/gpt-6.1-sol: WORKER_CHANNEL_NOT_ACTIVE; '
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
  const f = await seeded();
  const created = await createRun(f.project, run('small', 'small'), f.options);
  const task = f.execution('small');
  expect(readWorkerModelPin(task.profile.parameters)!.pin).toEqual({ channelId: SEED_CHANNEL, modelId: 'claude-sonnet-5-5', auxiliaryModelIds: [] });
  expect(isNativeCliWorkerProfile(task.profile as never)).toBe(true); // the tokenless worker on the person's login, never a Docker profile
  expect(task.assignment).toMatchObject({ workClass: 'small', workClassRevision: 'work-classes-2026-12-22', candidatePolicy: { id: 'light', version: 3 }, candidateIndex: 1,
    modelId: 'claude-sonnet-5-5', effort: { level: null, source: 'cli-default' }, skipped: [{ modelId: 'claude-sonnet-5-6', reason: 'WORKER_MODEL_NOT_ACTIVE' }] });
  const replay = await createRun(f.project, run('small', 'small'), f.options);
  expect(replay.admission).toEqual(created.admission); expect(f.runs()).toBe(1);
  // Activating Opus later does not move an admitted Run: its frozen choice stays.
  await f.activate('claude-opus-5-5');
  await createRun(f.project, run('small', 'small'), f.options);
  expect(f.execution('small').assignment).toEqual(task.assignment);
  // A newer active model needs a newer CLI. The refresh warning belongs to the skip, not the admitted Run.
  await f.activate('claude-sonnet-5-6');
  const home = join(await prepareProductDirectory((await loadConfig(f.project, f.options)).productLayout, 'workspaces'), 'toolchains');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'refresh-state.json'), JSON.stringify({ schemaVersion: 1, phase: 'updating', trigger: 'startup', startedAt: new Date().toISOString(),
    finishedAt: null, expiresAt: new Date(Date.now() + 600_000).toISOString(), imageVersion: null, imageId: null, staleProviders: ['claude'], appliedProfiles: 0, reason: null }));
  const refreshing = await createRun(f.project, run('refresh', 'small'), f.options);
  expect(refreshing.warnings).toEqual([]);
  expect(f.execution('refresh').assignment).toMatchObject({ modelId: 'claude-sonnet-5-5', candidateIndex: 1,
    skipped: [{ index: 0, modelId: 'claude-sonnet-5-6', reason: 'WORKER_IMAGE_REFRESHING' }] });
});

it('once the scope activates Opus, feature work is assigned to it; spending classification sees the same subscription worker', async () => {
  const f = await seeded(); await f.activate('claude-opus-5-5');
  await createRun(f.project, run('feature'), f.options);
  expect(f.execution('feature').assignment).toMatchObject({ workClass: 'feature', candidateIndex: 1, modelId: 'claude-opus-5-5' });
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
});
it('a pending proposal whose assignment would change is parked as stale on resubmission, never re-assigned to the next listed model', async () => {
  const f = await seeded(); await f.activate('claude-opus-5-5'); await f.activate('claude-fable-5-2');
  const first = await proposeRun(f.project, proposal('deep', 'design'), f.options);
  expect(first.proposal.status).toBe('pending');
  await f.activate('claude-opus-5-5', 'deactivate', 1);
  const again = await proposeRun(f.project, proposal('deep', 'design'), f.options);
  expect(again.proposal).toMatchObject({ status: 'parked', reason: 'RUN_PROPOSAL_BASIS_STALE' }); expect(f.runs()).toBe(0);
});
