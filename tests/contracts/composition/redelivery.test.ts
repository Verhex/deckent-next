import { startTestRuntimeService, stopTestRuntimeServices } from '../support/runtime-service.js';
import { access, chmod, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { openLedgerSurfaceTail, openSqliteAttemptStore, readLocalOsIdentity, FileArtifactStore, workerTreeDenied } from '#adapters/index.js';
import { captureWorkingTreeBase } from '#adapters/core/git-patch/index.js';
import { ensureConfiguredTerminalIdentity, loadConfiguredScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { evaluateConfiguredTask, readConfiguredDeliveryRuns } from '#composition/core/runs/index.js';
import { inspectSurfaceRunIds } from '#composition/core/monitor/index.js';
import { fingerprintGitSource, patchDigest, patchExclusions, recordAttemptHandoffStart } from '#engine/index.js';
import { clearConfigCache, prepareProductDirectory } from '#platform/index.js';
import { awaitingDeliveryTargets } from '#surfaces/core/delivery-port/index.js';
import { cliInPty, graph, queueProject } from '../support/delivery-queue-fixture.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { fixtureExecution } from '../support/execution-registry.js';
import { custodyProfiles, dispatchAdmission, grantTestLaunch } from '../support/custody.js';
import { deliveryTerminalCli } from '../support/delivery-cli-terminal.js';

afterEach(async () => { await stopTestRuntimeServices(); clearConfigCache(); vi.unstubAllEnvs(); });

// Retain only the worker's output. Evaluation, Git, the person's terminal and the ledger are real.
async function setup(mode?: 'two-files' | 'chain') {
  vi.stubEnv('DECKENT_TEST_DOCKER_IMAGE', 'sha256:' + 'a'.repeat(64));
  const { project, layout, options } = await queueProject({ roots: [], prefix: 'dn-redelivery-', workers: { small: '0' }, revision: 'test' });
  const configPath = join(project, '.deckent/config.json'), config = JSON.parse(await readFile(configPath, 'utf8'));
  delete config.execution.workTargets; delete config.execution.adoption;
  config.execution.deliveryMode = 'working-tree';
  await writeFile(configPath, JSON.stringify(config)); clearConfigCache();
  const scopeId = 's', runId = 'r', taskId = 't', file = 'result.txt', path = join(project, file);
  const files = mode === 'two-files' ? [file, 'second.txt'] : [file];
  await ensureConfiguredTerminalIdentity(project, scopeId, options);
  const opened = await openConfiguredAttemptStore(project, options); opened.store.close();
  const workspaceRoot = await prepareProductDirectory(layout, 'workspaces');
  const base = await captureWorkingTreeBase({ ...config.execution.git, workspaceRoot, sourceRoot: project, workingTree: true }, { scopeId, runId },
    { maxBytes: 65536, maxEntries: 1000, maxDepth: 32, maxPathBytes: 1024 }, workerTreeDenied);
  const source = { schemaVersion: 1 as const, adapter: { id: 'git', version: 2 }, sourceFingerprint: fingerprintGitSource({ schemaVersion: 1, sourceRoot: project, repositoryRoot: project }) };
  const { id, issuer, subject } = readLocalOsIdentity(), actor = { id, issuer, subject };
  const identity = { scopeId, runId, taskId, attemptId: 'worker', generation: 1, layoutRevision: layout.revision };
  const artifacts = new FileArtifactStore({ root: await prepareProductDirectory(layout, 'artifacts'), maxBytes: 65536 });
  const store = await openSqliteAttemptStore(opened.path, { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'forbid', custodyProfiles);
  try {
    const first = graph('small'), simple = { ...first, schemaVersion: 4 as const, tasks: mode === 'chain' ?
      [...first.tasks, { ...first.tasks[0]!, id: 'b', dependencies: [{ taskId, startFrom: 'accepted-patch' as const }] }] : first.tasks };
    const execution = structuredClone(fixtureExecution(simple));
    execution.criteria[0]!.evaluator.implementation = { id: 'process-exit', version: 1 };
    const tasks = simple.tasks.map(task => ({ ...task, workInput: { schemaVersion: 1, task: 'Add file', scope: { paths: files }, acceptance: 'Added',
      model: { channelId: 'test-channel', modelId: 'test-model', auxiliaryModelIds: [] } } }));
    await store.createRun({ commandId: 'create', actor, identity: { runId, scopeId, layoutRevision: layout.revision },
      graph: { ...simple, tasks }, execution, now: Date.now(), policy: { schemaVersion: 2, poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 1 }, ordering: tasks.map(task => task.id) } },
    { schemaVersion: 1, scopeId, runId, source, baseRevision: base.commit });
    let previous: string | undefined;
    for (const task of tasks) {
      const current = task.id === taskId ? identity : { ...identity, taskId: task.id, attemptId: 'worker-b' };
      const revision = async () => (await store.loadRun(scopeId, runId))!.revision;
      await store.reserveRunTasks({ commandId: 'reserve-' + task.id, actor, scopeId, runId, expectedRevision: await revision(), now: Date.now(), identities: [current] });
      const claim = { owner: 'fixture', request: { protocolVersion: 1 as const, identity: current, workspace: '/private/workspace', argv: ['test'] } };
      if (previous) await recordAttemptHandoffStart(store, current, [{ kind: 'workspace-started-from-patch', source: identity, digest: previous }]);
      await store.claimDispatch(dispatchAdmission(claim)); await grantTestLaunch(store, claim);
      const stdout = JSON.stringify({ schemaVersion: 1, kind: 'native-worker-report', status: 'reported', report: { schemaVersion: 1, summary: 'done', changedFiles: files, checks: [], openIssues: [] } });
      await store.retainDispatchOutput(claim, await artifacts.put(scopeId, Buffer.from(JSON.stringify({ schemaVersion: 1, identity: current, completeness: 'complete', stdout, stderr: '' }))));
      await store.finishDispatch(claim, { handle: 'h', exitCode: 0, interrupted: false });
      const text = previous ? 'B\n' : 'test\n';
      const patch = await artifacts.put(scopeId, Buffer.from(JSON.stringify({ schemaVersion: 1, kind: 'workspace-patch', identity: current,
        source, baseCommit: base.commit, snapshotDigest: 'b'.repeat(64), exclusions: patchExclusions, changes: files.map(path => ({ path, before: null, after: { mode: '100644', text, digest: patchDigest(text) } })) })));
      await store.retainDispatchPatch(claim, patch);
      previous = patch.digest;
      const result = await evaluateConfiguredTask(project, { schemaVersion: 1, commandId: 'evaluate-' + task.id, identity: current, expectedRevision: await revision() }, options);
      expect(result.evaluation.run.tasks.find(row => row.id === task.id)!.phase).toBe('accepted');
    }
  } finally { store.close(); }
  await startTestRuntimeService(project, options.env);
  const args = ['--scope', scopeId, '--run', runId, '--task', taskId];
  const view = async () => (await readConfiguredDeliveryRuns(project, scopeId, [runId], options))[0]!;
  const deliver = (answer = 'y') => cliInPty(project, options.env, ['task', 'deliver', ...args], [['Deliver task t', answer]]);
  const first = await deliver();
  expect(first.status, first.output).toBe(0);
  expect(await readFile(path, 'utf8')).toBe('test\n');
  const receipt = (await view()).tasks[0]!.resultBrief!.runDelivery!;
  const seals = async () => withScopeAudit(await loadConfiguredScopeContext(project, scopeId, options, 'read'),
    audit => audit.listKind(scopeId, 'delivery-rolled-back', 0, 10).map(row => row.event.subject), false, 'read');
  const undo = (extra: string[] = [], answer = 'y', env: NodeJS.ProcessEnv = options.env) => deliveryTerminalCli(project, env, ['task', 'integration-rollback', ...args, ...extra], answer);
  return { ledger: opened.path, project, options, workspaceRoot, view, path, receipt, deliver, undo, args, identity, seals };
}

it.skipIf(process.platform !== 'linux')('offers a fresh card and receipt after each rollback, preserving exact replay', async () => {
  const { project, options, view, path, receipt, deliver, undo, args, identity } = await setup();
  const ids = new Set([receipt.commandId]);
  for (let round = 0; round < 2; round++) {
    const back = await undo();
    expect(back.exit, back.output).toBe(0);
    await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' });
    const current = await view();
    expect.soft(current.deliveryStatus).toBe('rolled-back');
    expect.soft(awaitingDeliveryTargets([current], 'task')).toHaveLength(1);
    expect.soft(await inspectSurfaceRunIds(project, 's', options, undefined, 'unfinished')).toContain('r');
    const list = await cliInPty(project, options.env, ['run', 'list', '--scope', 's', '--lang', 'tr'], []);
    expect.soft(list.output).toContain('Geri alındı');
    expect.soft(list.output).not.toMatch(/Kısmi teslim|Hedefe yazıldı/u);
    const detail = await cliInPty(project, options.env, ['run', 'inspect', '--scope', 's', '--id', 'r'], []);
    expect.soft(detail.output).toContain('Rolled back');
    expect.soft(detail.output).toContain('/deliver');
    const replay = await deliveryTerminalCli(project, options.env, ['task', 'integration-deliver', ...args, '--attempt', identity.attemptId, '--generation', '1',
      '--layout-revision', identity.layoutRevision, '--command-id', receipt.commandId!, '--candidate-command-id', receipt.receipts!.find(row => row.state === 'integrated')!.commandId!, '--json'], '');
    expect(replay.exit, replay.output).toBe(0);
    expect(JSON.parse(replay.stdout).plan.ref).toBe(receipt.targetRef);
    await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' });
    if (!round) expect((await deliver('n')).status).toBe(1);
    await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' });
    const again = await deliver();
    expect(again.status, again.output).toBe(0);
    expect(await readFile(path, 'utf8')).toBe('test\n');
    const after = await view();
    expect(after.deliveryStatus).toBe('delivered');
    const id = after.tasks[0]!.resultBrief!.runDelivery!.commandId;
    expect(again.output).toContain('Delivery receipt ' + id);
    ids.add(id);
    expect(ids.size).toBe(round + 2);
    expect(await inspectSurfaceRunIds(project, 's', options, undefined, 'unfinished')).not.toContain('r');
  }
}, 120_000);

it.skipIf(process.platform !== 'linux')('refuses a working-tree rollback without its settlement instead of printing success', async () => {
  const { view, project, options, args, workspaceRoot, receipt } = await setup();
  const directory = join(workspaceRoot, 'working-tree-deliveries', receipt.targetRef!.split('/').pop()! + '.rollback');
  const { mkdir } = await import('node:fs/promises');
  await mkdir(directory);
  await writeFile(join(directory, 'journal.json'), JSON.stringify({ state: 'partial' }));
  const current = await view();
  expect.soft(current.deliveryStatus).toBe('unknown');
  expect.soft(awaitingDeliveryTargets([current], 'task')).toEqual([]);
  const stopped = await cliInPty(project, options.env, ['task', 'deliver', ...args], []);
  expect.soft(stopped.status).toBe(1);
  expect(stopped.output).toContain('Rollback could not be verified');
  const list = await cliInPty(project, options.env, ['run', 'list', '--scope', 's', '--lang', 'tr'], []);
  expect(list.output).toContain('Geri alma doğrulanamadı');
  expect(list.output).toContain(rollbackCommand);
  expect(list.output).not.toContain('Hedefe yazıldı');
}, 60_000);

it.skipIf(process.platform !== 'linux')('publishes rollback to an open run list and protects edits during the new card', async () => {
  const { project, ledger, options, args, path, undo, receipt } = await setup();
  const same = await cliInPty(project, options.env, ['task', 'deliver', ...args], []);
  expect(same.output).toContain('Delivery receipt ' + receipt.commandId);
  const tail = openLedgerSurfaceTail(ledger, { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' }, 's', ['run']);
  try {
    expect((await undo()).exit).toBe(0);
    expect.soft(tail.read().map(row => row.id)).toContain('r');
  } finally { tail.close(); }
  const result = await cliInPty(project, options.env, ['task', 'deliver', ...args], [['Deliver task t', 'y', 'fresh', [path, 'owner\n']]]);
  expect(result.status).toBe(1);
  expect(await readFile(path, 'utf8')).toBe('owner\n');
}, 60_000);

const rollbackCommand = 'deckent task integration-rollback --scope s --run r --task t';

it.skipIf(process.platform !== 'linux')('P8 resumes the exact partial file rollback after restoring the delivered bytes', async () => {
  const { undo, path, project, options, args, view, receipt } = await setup('two-files');
  const second = join(project, 'second.txt');
  await unlink(second);
  expect(await undo(['--json'])).toMatchObject({ exit: 1, code: 'PATCH_WORKING_TREE_PARTIAL' });
  expect((await view()).deliveryStatus).toBe('unknown');
  const blocked = await cliInPty(project, options.env, ['task', 'deliver', ...args], []);
  expect(blocked.status).toBe(1);
  expect.soft(blocked.output).toContain(rollbackCommand);
  await writeFile(second, 'test\n'); await chmod(second, 0o644);
  const resumed = await undo(['--json']);
  expect(resumed.exit, resumed.output).toBe(0);
  expect(JSON.parse(resumed.stdout).command.deliveryCommandId).toBe(receipt.commandId);
  for (const name of [path, second]) await expect(access(name)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await view()).deliveryStatus).toBe('rolled-back');
}, 90_000);

it.skipIf(process.platform !== 'linux')('P3 seals an interrupted CLI rollback without claiming a fresh write and allows redelivery', async () => {
  const { undo, path, deliver, view, options, seals } = await setup();
  const cut = await undo([], 'y', { ...options.env, NODE_OPTIONS: '--import=' + resolve('tests/fixtures/rollback-interrupt.mjs') });
  expect(cut.exit, cut.output).toBe(137);
  await expect(access(path)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await view()).deliveryStatus).toBe('unknown');
  expect(await seals()).toEqual([]);
  const declined = await undo([], 'n');
  expect(declined.exit).toBe(1);
  expect(await seals()).toEqual([]);
  const resumed = await undo();
  expect(resumed.exit, resumed.output).toBe(0);
  expect(resumed.output).toContain('Rollback record completed');
  expect(resumed.output).not.toContain('Put back:');
  expect((await view()).deliveryStatus).toBe('rolled-back');
  expect((await deliver()).status).toBe(0);
  expect(await readFile(path, 'utf8')).toBe('test\n');
}, 90_000);

it.skipIf(process.platform !== 'linux')('P2 refuses an old delivery before the card and replays only its exact rollback receipt', async () => {
  const { undo, receipt, deliver, path, view, seals } = await setup();
  const old = ['--delivery-command-id', receipt.commandId!], replay = [...old, '--command-id', 'undo-first', '--json'];
  const original = await undo(replay);
  expect(original.exit, original.output).toBe(0);
  expect((await deliver()).status).toBe(0);
  const refused = await undo(old);
  expect.soft(refused.exit, refused.output).toBe(1);
  expect.soft(refused.output).toContain('This delivery was already rolled back');
  expect.soft(refused.output).toContain(rollbackCommand);
  expect.soft(refused.output).not.toMatch(/y\/N:|Put back:/u);
  const tr = await undo([...old, '--lang', 'tr']);
  expect(tr.exit).toBe(1);
  expect(tr.output).toContain('Bu teslim zaten geri alındı');
  expect(tr.output).toContain(rollbackCommand);
  const again = await undo(replay);
  expect(again.exit, again.output).toBe(0);
  expect(again.stdout).toBe(original.stdout);
  expect.soft(again.output).not.toContain('y/N:');
  expect(await seals()).toMatchObject([{ commandId: 'undo-first', deliveryCommandId: receipt.commandId }]);
  expect(await readFile(path, 'utf8')).toBe('test\n');
  expect((await view()).deliveryStatus).toBe('delivered');
}, 90_000);

it.skipIf(process.platform !== 'linux')('A → B on one file refuses ambiguous rollback and restores only B to A', async () => {
  const { project, options, args, view, path } = await setup('chain');
  const run = args.slice(0, 4), b = [...run, '--task', 'b'];
  const second = await cliInPty(project, options.env, ['task', 'deliver', ...b], [['Deliver task b', 'y']]);
  expect(second.status, second.output).toBe(0);
  expect(await readFile(path, 'utf8')).toBe('B\n');
  const ambiguous = await deliveryTerminalCli(project, options.env, ['task', 'integration-rollback', ...run], 'n');
  expect(ambiguous.exit).toBe(1);
  expect.soft(ambiguous.output).toContain('More than one delivery');
  expect.soft(ambiguous.output).not.toContain('y/N:');
  const back = await deliveryTerminalCli(project, options.env, ['task', 'integration-rollback', ...b], 'y');
  expect(back.exit, back.output).toBe(0);
  expect(await readFile(path, 'utf8')).toBe('test\n');
  const current = await view();
  expect(current.tasks.map(task => task.resultBrief?.runDelivery?.state)).toEqual(['delivered', 'rolled-back']);
  expect(awaitingDeliveryTargets([current], 'task').map(task => task.taskId)).toEqual(['b']);
}, 90_000);

it.skipIf(process.platform !== 'linux')('P3 finishes only the missing seal when a later explicit delivery has arrived', async () => {
  const { undo, receipt, identity, options, args, project, path, view } = await setup();
  const cut = await undo([], 'y', { ...options.env, NODE_OPTIONS: '--import=' + resolve('tests/fixtures/rollback-interrupt.mjs') });
  expect(cut.exit, cut.output).toBe(137);
  const second = await deliveryTerminalCli(project, options.env, ['task', 'integration-deliver', ...args, '--attempt', identity.attemptId, '--generation', '1',
    '--layout-revision', identity.layoutRevision, '--command-id', 'later', '--candidate-command-id', receipt.receipts!.find(row => row.state === 'integrated')!.commandId!], 'y');
  expect(second.exit, second.output).toBe(0);
  const blocked = await cliInPty(project, options.env, ['task', 'deliver', ...args], []);
  expect(blocked.output).toContain(rollbackCommand + ' --delivery-command-id ' + receipt.commandId);
  const ambiguous = await undo([], 'n');
  expect.soft(ambiguous.output).toContain('More than one delivery');
  const resumed = await undo(['--delivery-command-id', receipt.commandId!]);
  expect(resumed.exit, resumed.output).toBe(0);
  expect(resumed.output).toContain('Rollback record completed');
  expect(resumed.output).not.toContain('Put back:');
  expect(await readFile(path, 'utf8')).toBe('test\n');
  expect((await view()).tasks[0]!.resultBrief!.runDelivery).toMatchObject({ state: 'delivered', commandId: 'later' });
}, 90_000);
