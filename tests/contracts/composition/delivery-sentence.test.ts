import { DatabaseSync } from 'node:sqlite';
import { rm, readFile, writeFile } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { mcpPrincipalRef } from '#domain/index.js';
import { productResourcePath, clearConfigCache, prepareProductDirectory, getConfigFieldDefault, automationMarker } from '#platform/index.js';
import { ensureConfiguredTerminalIdentity } from '#composition/core/scoped-request/index.js';
import { RUNTIME_SERVICE_SCHEMA_VERSION, fingerprintGitSource, patchDigest, patchExclusions, queueTicketCommandIds } from '#engine/index.js';
import { readLocalOsIdentity, FileArtifactStore, openSqliteAttemptStore } from '#adapters/index.js';
import { evaluateConfiguredTask } from '#composition/core/runs/index.js';
import { bindChatOperations, deliveryRunIds } from '#composition/core/chat-operations/index.js';
// Same queue host without a listening service.
// eslint-disable-next-line no-restricted-imports
import { createTargetQueueHost } from '#composition/core/runtime-service/internal/queue-host.js';
import { git, TARGET, queueProject, graph } from '../support/delivery-queue-fixture.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { fixtureExecution } from '../support/execution-registry.js';
import { custodyProfiles, dispatchAdmission, grantTestLaunch } from '../support/custody.js';

const tty = vi.hoisted(() => ({ open: true }));
vi.mock('#adapters/index.js', async original => ({ ...await original<object>(), attestLocalInteractiveTerminal: async () => tty.open,
  captureLocalInteractiveTerminal: async () => tty.open ? { processStart: 'start', terminal: '/dev/pts/1' } : null }));
const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); clearConfigCache(); await Promise.all(roots.map(root => rm(root, { recursive: true, force: true }))); });

it.skipIf(process.platform !== 'linux')('runs a personal order through the queue host and real Git after losing the terminal and restarting the service', async () => {
  for (const [name, value] of Object.entries(process.env)) if (automationMarker({ [name]: value }, getConfigFieldDefault('cli').agentEnvironment)) vi.stubEnv(name, '');
  vi.stubEnv('DECKENT_TEST_DOCKER_IMAGE', 'sha256:' + 'a'.repeat(64));
  const { project, target, options, layout, base } = await queueProject({ roots, prefix: 'dn-order-', workers: { verify: '0', small: '0' }, revision: 'test',
    targetQueue: { batchWindowMs: 1, ttlMs: 3_600_000, verificationTimeoutMs: 1_800_000 } });
  const { path, store: opened } = await openConfiguredAttemptStore(project, options); opened.close();
  const { id, issuer, subject, assurance } = readLocalOsIdentity(), actor = { id, issuer, subject }, scopeId = 's', person = { ...actor, assurance, scopeIds: [scopeId] };
  const policy = productResourcePath(layout, 'policy'), document = JSON.parse(await readFile(policy, 'utf8'));
  for (const kind of ['run', 'scope', 'attempt']) document.grants.push({ id: 'chat-' + kind, principals: [mcpPrincipalRef(person)], scopes: [scopeId],
    resource: { kind, ids: 'all' }, actions: [kind === 'attempt' ? 'read-output' : 'inspect'], effect: 'allow' });
  await writeFile(policy, JSON.stringify(document)); clearConfigCache();
  await ensureConfiguredTerminalIdentity(project, scopeId, options);
  const registry = new DatabaseSync(path);
  try {
    const company = String(registry.prepare('SELECT company_id FROM companies').get()?.company_id ?? 'default');
    registry.prepare('INSERT OR IGNORE INTO companies(company_id) VALUES(?)').run(company);
    registry.prepare("INSERT OR IGNORE INTO scope_registry(scope_id,company_id,origin) VALUES(?,?,'admission')").run(scopeId, company);
  } finally { registry.close(); }
  const artifacts = new FileArtifactStore({ root: await prepareProductDirectory(layout, 'artifacts'), maxBytes: 65536 });
  const store = await openSqliteAttemptStore(path, { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'forbid', custodyProfiles);
  const ids = ['a', 'b', 'c', 'd', 'e'];
  // Replace only the worker process with its retained output. Use real evaluation, acceptance, preparation and Git effects.
  const execute = async (runId: string, file?: string, exitCode = 0) => {
    const identity = { scopeId, runId, taskId: 't', attemptId: 'worker-' + runId, generation: 1, layoutRevision: layout.revision };
    if (file) {
      const simple = graph('small'), execution = structuredClone(fixtureExecution(simple));
      execution.criteria[0]!.evaluator.implementation = { id: 'process-exit', version: 1 };
      const tasks = simple.tasks.map(task => ({ ...task, workInput: { schemaVersion: 1, task: 'Add file', scope: { paths: [file] }, acceptance: 'Added',
        model: { channelId: 'test-channel', modelId: 'test-model', auxiliaryModelIds: [] } } }));
      await store.createRun({ commandId: 'create-' + runId, actor, identity: { runId, scopeId, layoutRevision: layout.revision },
        graph: { ...simple, schemaVersion: 3, tasks }, execution, now: Date.now(), policy: { schemaVersion: 2, poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 1 }, ordering: ['t'] } });
    }
    await store.reserveRunTasks({ commandId: 'reserve-' + runId, actor, scopeId, runId, expectedRevision: 0, now: Date.now(), identities: [identity] });
    const claim = { owner: 'fixture', request: { protocolVersion: 1 as const, identity, workspace: '/private/workspace', argv: ['test'] } };
    await store.claimDispatch(dispatchAdmission(claim)); await grantTestLaunch(store, claim);
    const stdout = file ? JSON.stringify({ schemaVersion: 1, kind: 'native-worker-report', status: 'reported', report: { schemaVersion: 1, summary: 'done', changedFiles: [file],
      checks: [{ command: 'npm test', checkId: 'unit', role: 'acceptance', outcome: runId === 'c' ? 'unknown' : 'passed' }], openIssues: [] } }) : '';
    await store.retainDispatchOutput(claim, await artifacts.put(scopeId, Buffer.from(JSON.stringify({ schemaVersion: 1, identity, completeness: 'complete', stdout, stderr: '' }))));
    await store.finishDispatch(claim, { handle: 'h', exitCode, interrupted: false });
    if (file) await store.retainDispatchPatch(claim, await artifacts.put(scopeId, Buffer.from(JSON.stringify({ schemaVersion: 1, kind: 'workspace-patch', identity,
      source: { schemaVersion: 1, adapter: { id: 'git', version: 1 }, sourceFingerprint: fingerprintGitSource({ schemaVersion: 1, sourceRoot: target, repositoryRoot: target }) },
      baseCommit: base, snapshotDigest: 'b'.repeat(64), exclusions: patchExclusions, changes: [{ path: file, before: null, after: { mode: '100644', text: 'test\n', digest: patchDigest('test\n') } }] }))));
    const result = await evaluateConfiguredTask(project, { schemaVersion: 1, commandId: 'evaluate-' + runId, identity, expectedRevision: 2 }, options);
    expect(result.evaluation.run.tasks[0]!.phase).toBe(exitCode ? 'failed' : runId === 'c' ? 'awaiting-decision' : 'accepted');
  };
  const db = new DatabaseSync(path, { readOnly: true });
  const ticket = (id: string) => db.prepare('SELECT record FROM target_queue').all().map(row => JSON.parse(String(row.record))).find(r => r.request.identity.runId === id);
  try {
    for (const id of ids) await execute(id, id === 'e' ? '.github/workflows/check.yml' : id + '.txt');
    const start = (id: string) => createTargetQueueHost(project, id, options, (scope, prefix) => deliveryRunIds(project, options, scope, prefix));
    let host = await start('one');
    const peer = { pid: process.pid, uid: process.getuid!(), gid: process.getgid!(), assurance: 'linux-so-peercred' as const };
    const words = 'işleri teslim al', signal = new AbortController().signal, request = vi.fn();
    const order = await host.deliverySentence(scopeId, peer, person, words, 'turn');
    const tool = bindChatOperations()({ projectRoot: project, options, scopeId, person, peer, reference: {} as never, language: 'tr',
      steps: { words, request, deliver: order!, cardWindows: { version: 1, deliveries: true, typedDelivery: true } } });
    expect(await tool.execute({ operation: 'deliveries.open' }, signal, 'one')).toMatchObject({ status: 'ok' });
    expect(await tool.openCard!(signal, true)).toBe('4 iş teslim ediliyor, 1 bekliyor. Hassas değişiklikler /deliver içinde kararınızı bekliyor: e.');
    await expect(order!(ids, signal)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
    const accepted = db.prepare("SELECT record FROM audit_events WHERE kind='run-lifecycle'").all().map(r => JSON.parse(String(r.record)).event);
    expect(accepted).toContainEqual(expect.objectContaining({ schemaVersion: 6, principal: { issuer, subject }, subject: expect.objectContaining({
      action: 'accept', runId: 'c', patchShown: false, sentencePatch: ticket('c').request.outputDigest, evidence: 'worker-check-unknown' }) }));
    tty.open = false;
    for (const id of ['d', 'c', 'b', 'a']) {
      await host.tick();
      const row = ticket(id);
      expect(row, JSON.stringify([row?.reason, row?.outcome])).toMatchObject({ state: 'verifying' });
      if (id === 'c') { const clock = Date.now; vi.spyOn(Date, 'now').mockImplementation(() => clock() + 13 * 60_000); host = await start('two'); expect(await host.recover()).toEqual([]); }
      await execute(queueTicketCommandIds(scopeId, row.request.commandId).verificationRun, undefined, id === 'd' ? 1 : 0);
      await host.tick();
      expect(ticket(id)).toMatchObject({ state: 'settled', outcome: id === 'd' ? 'verification-failed' : id === 'c' ? 'adopted' : 're-prepared+adopted' });
    }
    tty.open = true;
    const reopened = await start('three');
    const summary = await reopened.execute({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'ask', operation: 'challengeTargetQueue',
      input: { schemaVersion: 1, scopeId, ask: 'waiting' }, delivery: { maxResultBytes: 1 << 16 } } as never, peer, 1 << 17);
    expect(summary).toMatchObject({ waiting: expect.arrayContaining(ids.slice(0, 4).map(runId => expect.objectContaining({
      runId, reason: runId === 'd' ? 'order-failed' : 'order-done' }))) });
    expect(await git(target, 'ls-tree', '--name-only', TARGET)).toBe('a.txt\nb.txt\nc.txt\nnote.txt');
    expect(await git(target, 'rev-list', '--count', base + '..' + TARGET)).toBe('3');
  } finally { db.close(); store.close(); }
}, 60000);
