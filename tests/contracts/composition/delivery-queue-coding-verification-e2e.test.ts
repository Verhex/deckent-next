import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applyModelCatalog, evaluateTask, inspectModelCatalog, prepareConfiguredWorkspacePatch } from '../../../src/index.js';
import { configuredTargetQueueTerminal } from '../../../src/composition/core/runtime-service/index.js';
import { executeConfiguredTask } from '../../../src/composition/core/execution/index.js';
import { createConfiguredRun, reserveConfiguredRunTasks } from '../../../src/composition/core/runs/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { nativeClaudeWorkers } from '../support/native-claude-worker.js';
import { seedCatalog, SEED_CHANNEL } from '../support/model-catalog.js';
import { witnessedModelActivation } from '../support/witnessed-model-activation.js';
import { retainScriptedReport } from '../support/scripted-native-report.js';
import { startTestRuntimeService, stopTestRuntimeService, stopTestRuntimeServices } from '../support/runtime-service.js';
import { DockerSupervisor, readLocalOsIdentity } from '#adapters/index.js';
import { FIRST_RUN_TOOL_NAMES, queueCommandIds } from '#engine/index.js';
import { firstRunPolicyTemplate, type AttemptIdentity } from '#domain/index.js';
import { clearConfigCache, productResourcePath } from '#platform/index.js';
import { cliInPty, criterion, git, graph, queueProject, SCOPE, TARGET } from '../support/delivery-queue-fixture.js';

// BeUser permit RED 2: the verification kind an installation writes for itself is its coding template. The queue verifies with the input the
// person approved on the shipped CLI's own card, on a real Git target through the real runtime service; only the model's answer is scripted.
const roots: string[] = [], cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { await stopTestRuntimeServices();
  for (const close of cleanup.splice(0).reverse()) await close();
  clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const f = await queueProject({ roots, prefix: 'dn-queue-coding-', workers: { write: "require('node:fs').writeFileSync('a.txt','first\\n')" }, revision: 'queue-coding', targetQueue: { batchWindowMs: 100 } });
  const { project, options } = f, configPath = join(project, '.deckent/config.json'), policyPath = productResourcePath(f.layout, 'policy');
  const loadRun = async (runId: string) => { const { store } = await openConfiguredAttemptStore(project, options); try { return await store.loadRun(SCOPE, runId); } finally { store.close(); } };
  const reserve = async (runId: string) => (await reserveConfiguredRunTasks(project, { schemaVersion: 1, scopeId: SCOPE, runId, commandId: `reserve-${runId}`, expectedRevision: 0 }, options)).reservation.identities[0]!;
  const evaluate = async (identity: AttemptIdentity) => expect((await evaluateTask(project, { schemaVersion: 1, commandId: `evaluate-${identity.runId}`, identity,
    expectedRevision: (await loadRun(identity.runId))!.revision }, options)).evaluation.run.tasks[0]!.phase).toBe('accepted');
  // The delivered work: one accepted Run in Docker whose patch the queue takes.
  await createConfiguredRun(project, { schemaVersion: 1, scopeId: SCOPE, runId: 'work', commandId: 'create-work', graph: graph('write') }, options);
  const work = await reserve('work');
  cleanup.push(async () => { const { store } = await openConfiguredAttemptStore(project, options);
    try { const record = await store.loadBoundDispatch(work); if (record) { const supervisor = await DockerSupervisor.restoreProfile(record.profile); await supervisor.cancel(record.request); await supervisor.release(record.request); } } finally { store.close(); } });
  expect((await executeConfiguredTask(project, work, options)).execution.terminal?.exitCode).toBe(0);
  await prepareConfiguredWorkspacePatch(project, work, options); await evaluate(work);
  // The installation as setup leaves it: the first-run policy, a signed-in subscription worker and `coding` as the verification kind.
  const owner = readLocalOsIdentity(), solo = firstRunPolicyTemplate({ scopeId: SCOPE, principal: { issuer: owner.issuer, subject: owner.subject }, ...FIRST_RUN_TOOL_NAMES });
  const target = (JSON.parse(await readFile(policyPath, 'utf8')) as { grants: { id: string }[] }).grants.filter(row => row.id === 'target');
  await writeFile(policyPath, JSON.stringify({ ...solo.policy, grants: [...solo.policy.grants, ...target] }), { mode: 0o600 });
  await writeFile(productResourcePath(f.layout, 'bindings'), JSON.stringify(solo.bindings), { mode: 0o600 });
  await writeFile(configPath, JSON.stringify({ ...JSON.parse(await readFile(configPath, 'utf8')), terminal: { scopeId: SCOPE } })); clearConfigCache();
  const workers = await nativeClaudeWorkers(project, SCOPE, options, '2.1.321'), config = JSON.parse(await readFile(configPath, 'utf8')), { executable: _executable, ...bounds } = config.execution.docker; void _executable;
  const template = workers.template('coding-worker', bounds), { registry } = config.admission;
  registry.profiles.push(template); registry.kinds.push({ kind: 'coding', profile: { id: template.id, version: template.version } });
  config.execution.adoption.verification = { kind: 'coding', required: false, criteria: [{ evaluator: criterion.evaluator, parameters: criterion.parameters }] };
  await writeFile(configPath, JSON.stringify(config)); clearConfigCache();
  await applyModelCatalog(project, { schemaVersion: 1, commandId: 'catalog', scopeId: SCOPE, action: 'register', catalog: await seedCatalog() }, options);
  for (const modelId of [null, 'claude-opus-5-5']) {
    const channel = (await inspectModelCatalog(project, { schemaVersion: 1, scopeId: SCOPE, channelId: SEED_CHANNEL }, options)).channels.find(row => row.access === 'allowed');
    const current = channel?.access !== 'allowed' ? null : modelId === null ? channel.activation : channel.models.find(row => row.modelId === modelId)?.activation;
    if (current?.state !== 'active') await witnessedModelActivation('applyModelCatalog', project, options, { schemaVersion: 1, commandId: `enable-${modelId ?? 'channel'}`,
      scopeId: SCOPE, action: 'activate', channelId: SEED_CHANNEL, modelId, expectedRevision: current?.revision ?? 0 });
  }
  return { ...f, configPath, work, loadRun, reserve, evaluate };
}

async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, label: string): Promise<T> {
  for (const deadline = Date.now() + 60_000; ;) {
    const value = await read(); if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}: ${JSON.stringify(value)}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

describe.skipIf(process.platform !== 'linux' || !process.env['DECKENT_TEST_DOCKER_IMAGE'])('delivery queue with the installation\'s own coding template as the verification kind', () => {
  it('names the approval command while no input is approved; after the person approves it the queue verifies with exactly that input and the delivery is adopted', { timeout: 600_000 }, async () => {
    const f = await fixture(), client = configuredTargetQueueTerminal(f.project, f.options).deliveryQueue;
    const view = async (commandId: string) => (await client.inspectTargetQueue({ schemaVersion: 1, scopeId: SCOPE, commandId })).record;
    const enqueue = (commandId: string) => client.enqueueTargetQueue({ schemaVersion: 1, commandId, identity: f.work, target: { kind: 'git-ref', id: TARGET } });
    const service = await startTestRuntimeService(f.project, f.options.env); cleanup.push(() => stopTestRuntimeService(service));
    await enqueue('early');
    const early = await until(() => view('early'), record => !!record?.reason, 'the refusal without an approved input');
    expect(early).toMatchObject({ state: 'settled', reason: 'ADOPTION_VERIFICATION_NOT_CONFIGURED' });
    const shown = await cliInPty(f.project, f.options.env, ['task', 'integration-queue-inspect', '--scope', SCOPE, '--command-id', 'early', '--lang', 'tr'], []);
    expect(shown.output.replace(/\s+/gu, ' ')).toContain('deckent coding template --approve-verification');

    const card = await cliInPty(f.project, f.options.env, ['coding', 'template', '--approve-verification', '--lang', 'en'], [['y confirm', 'y'], ['press Yes again', 'y', 'fresh']]); // the first y only shows the rest of the card
    expect(card.status, card.output).toBe(0);
    const approved = JSON.parse(await readFile(f.configPath, 'utf8')).admission.registry.kinds.find((row: { kind: string }) => row.kind === 'coding').verificationInput;
    expect(approved).toMatchObject({ schemaVersion: 2, noChangeAllowed: true }); clearConfigCache();

    await enqueue('q');
    const runId = queueCommandIds({ request: { identity: { scopeId: SCOPE }, commandId: 'q' } } as never).verificationRun;
    expect(await until(() => view('q'), record => record?.state === 'verifying' && record.reason === null || !!record?.reason, 'the verification')).toMatchObject({ state: 'verifying' });
    const run = await until(() => f.loadRun(runId), value => value !== null, 'the verification Run');
    expect(run!.graph.tasks).toEqual([{ id: 't', kind: 'coding', workInput: approved, dependencies: [], acceptanceCriteria: ['exit', 'queue-bar-0'] }]);
    const identity = await f.reserve(runId); await retainScriptedReport(f.project, f.options, identity, true); await f.evaluate(identity);
    expect(await until(() => view('q'), record => record?.state !== 'verifying', 'the accepted verification')).toMatchObject({ state: 'awaiting-confirmation', verification: { phase: 'accepted' } });
    expect(await git(f.target, 'rev-parse', TARGET)).toBe(f.base);

    const confirmed = await cliInPty(f.project, f.options.env, ['task', 'integration-queue-confirm', '--scope', SCOPE, '--command-id', 'q'], [['y/N: ', 'y\r'], ['Adopt the verified prefix', 'y\r', 'fresh'], ['Confirmed batch', '']]);
    expect(confirmed.status, confirmed.output).toBe(0);
    expect(await view('q')).toMatchObject({ state: 'settled', outcome: 'adopted' });
    expect(await git(f.target, 'show', `${TARGET}:a.txt`)).toBe('first');
  });
});
