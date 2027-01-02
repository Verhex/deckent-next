import { openLedgerDatabase } from '#adapters/core/sqlite-ledger/index.js';
import { awaitingDeliveryTargets } from '#surfaces/core/delivery-port/index.js';
import { join } from 'node:path';
import { applyModelCatalog } from '../../../src/index.js';
import { nativeClaudeWorkers } from '../support/native-claude-worker.js';
import { seedCatalog, SEED_CHANNEL } from '../support/model-catalog.js';
import { witnessedModelActivation } from '../support/witnessed-model-activation.js';
import { retainScriptedReport } from '../support/scripted-native-report.js';
import { DatabaseSync } from 'node:sqlite';
import { rm, readFile, writeFile } from 'node:fs/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { mcpPrincipalRef } from '#domain/index.js';
import { productResourcePath, clearConfigCache, prepareProductDirectory, getConfigFieldDefault, automationMarker } from '#platform/index.js';
import { ensureConfiguredTerminalIdentity } from '#composition/core/scoped-request/index.js';
import { RUNTIME_SERVICE_SCHEMA_VERSION, sensitiveDeliveryClient, deliveryAskClient, runtimeTargetQueueTerminal, queueCommandIds, type TargetQueueView, fingerprintGitSource, patchDigest, patchExclusions, queueTicketCommandIds, type WaitingDelivery } from '#engine/index.js';
import { readLocalOsIdentity, FileArtifactStore, openSqliteAttemptStore } from '#adapters/index.js';
import { readConfiguredDeliveryRuns, reserveConfiguredRunTasks, evaluateConfiguredTask, inspectConfiguredRun } from '#composition/core/runs/index.js';
import { configuredTargetQueueTerminal } from '#composition/core/runtime-service/index.js';
import { deliveryWindowLabels } from '#surfaces/core/work-labels/index.js';
import { terminalDeliveryPort } from '#surfaces/core/delivery-port/index.js';
import { previewConfiguredWorkspacePatch } from '#composition/core/workspace-patch/index.js';
import { recordingPort } from '../support/recording-delivery-port.js';
import { mountWorkline, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';
import { SLASH_WINDOW_TEST_LABELS } from '../support/slash-window-labels.js';
import { waitingDeliveriesNotice } from '#surfaces/core/cli-terminal/index.js';
import { inspectStatusRuns, inspectSurfaceRunIds } from '#composition/core/monitor/index.js';
import { bindChatOperations, deliveryRunIds } from '#composition/core/chat-operations/index.js';
// Same queue host without a listening service.
// eslint-disable-next-line no-restricted-imports
import { createTargetQueueHost } from '#composition/core/runtime-service/internal/queue-host.js';
import { git, TARGET, queueProject, graph } from '../support/delivery-queue-fixture.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { fixtureExecution } from '../support/execution-registry.js';
import { custodyProfiles, dispatchAdmission, grantTestLaunch } from '../support/custody.js';

const tty = vi.hoisted(() => ({ open: true }));
vi.mock('#adapters/core/local-principal/internal/interactive.js', async original => ({ ...await original<object>(), attestLocalInteractiveTerminal: async () => tty.open,
  captureLocalInteractiveTerminal: async () => tty.open ? { processStart: 'start', terminal: '/dev/pts/1' } : null }));
const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); clearConfigCache(); await Promise.all(roots.map(root => rm(root, { recursive: true, force: true }))); });

it.skipIf(process.platform !== 'linux').each(['rollback', 'two rounds', 'legacy checks', 'sensitive yes', 'sensitive partial', 'sensitive no', 'preview', 'decline', 'decline and restart', 'batch decline', 'manual after no', 'manual behind a card', 'three behind a card', 'three orders', 'unanswered', 'write failure', 'defaults', 'long checks', 'no system check', 'restart and failure'] as const)('checks delivery orders through the queue host and real Git with %s', async scenario => {
  tty.open = true;
  const card = ['rollback', 'preview', 'decline', 'decline and restart', 'batch decline', 'manual after no', 'manual behind a card', 'three behind a card', 'three orders', 'unanswered', 'write failure'].includes(scenario);
  const rounds = scenario === 'two rounds' || scenario === 'legacy checks', manual = scenario.startsWith('manual');
  const defaults = scenario === 'defaults' || card, absent = scenario === 'no system check', failure = scenario === 'restart and failure';
  for (const [name, value] of Object.entries(process.env)) if (automationMarker({ [name]: value }, getConfigFieldDefault('cli').agentEnvironment)) vi.stubEnv(name, '');
  vi.stubEnv('DECKENT_TEST_DOCKER_IMAGE', 'sha256:' + 'a'.repeat(64));
  const { project, target, options, layout, base } = await queueProject({ roots, prefix: 'dn-order-', workers: { verify: '0', small: '0' }, revision: 'test',
    withoutVerification: absent, targetQueue: defaults ? {} : { batchWindowMs: 1, ttlMs: 900_000, verificationTimeoutMs: 900_000 } });
  const { path, store: opened } = await openConfiguredAttemptStore(project, options); opened.close();
  const { id, issuer, subject, assurance } = readLocalOsIdentity(), actor = { id, issuer, subject }, scopeId = 's', person = { ...actor, assurance, scopeIds: [scopeId] };
  const policy = productResourcePath(layout, 'policy'), document = JSON.parse(await readFile(policy, 'utf8'));
  for (const kind of ['run', 'scope', 'attempt']) document.grants.push({ id: 'chat-' + kind, principals: [mcpPrincipalRef(person)], scopes: [scopeId],
    resource: { kind, ids: 'all' }, actions: [kind === 'attempt' ? 'read-output' : 'inspect'], effect: 'allow' });
  if (rounds) document.grants.push({ id: 'catalog', effect: 'allow', actions: ['activate', 'deactivate'], scopes: 'all',
    principals: [{ issuer, subject }], resource: { kind: 'model-activation', ids: 'all' } });
  await writeFile(policy, JSON.stringify(document)); clearConfigCache();
  await ensureConfiguredTerminalIdentity(project, scopeId, options);
  if (rounds) {
    const workers = await nativeClaudeWorkers(project, scopeId, options, '2.1.321'), configPath = join(project, '.deckent/config.json');
    const config = JSON.parse(await readFile(configPath, 'utf8')), { executable: _executable, ...bounds } = config.execution.docker; void _executable;
    const template = workers.template('coding-worker', bounds), model = { channelId: SEED_CHANNEL, modelId: 'claude-sonnet-5-5', auxiliaryModelIds: [] };
    config.admission.registry.profiles.push(template);
    config.admission.registry.kinds.push({ kind: 'coding', profile: { id: template.id, version: template.version },
      verificationInput: { schemaVersion: 1, task: 'Verify', scope: { paths: ['**'] }, acceptance: 'Checked', noChangeAllowed: true, model } });
    config.execution.adoption.verification.kind = 'coding';
    await writeFile(configPath, JSON.stringify(config)); clearConfigCache();
    await applyModelCatalog(project, { schemaVersion: 1, commandId: 'catalog', scopeId, action: 'register', catalog: await seedCatalog() }, options);
    await witnessedModelActivation('applyModelCatalog', project, options, [null, model.modelId].map(modelId => ({
      schemaVersion: 1, commandId: 'enable-' + modelId, scopeId, action: 'activate', channelId: SEED_CHANNEL, modelId, expectedRevision: 0 })));
  }
  const registry = new DatabaseSync(path);
  try {
    const company = String(registry.prepare('SELECT company_id FROM companies').get()?.company_id ?? 'default');
    registry.prepare('INSERT OR IGNORE INTO companies(company_id) VALUES(?)').run(company);
    registry.prepare("INSERT OR IGNORE INTO scope_registry(scope_id,company_id,origin) VALUES(?,?,'admission')").run(scopeId, company);
  } finally { registry.close(); }
  const artifacts = new FileArtifactStore({ root: await prepareProductDirectory(layout, 'artifacts'), maxBytes: 65536 });
  const store = await openSqliteAttemptStore(path, { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'forbid', custodyProfiles);
  const separate = scenario === 'three orders', behind = scenario === 'three behind a card' || separate;
  const mixed = scenario.startsWith('sensitive');
  const ids = scenario === 'rollback' ? ['a'] : rounds ? ['queue-verify-person', 'b', 'd', 'f', 'g'] : mixed ? ['a', 'b', 'd', 'e', 'f'] : behind ? ['a', 'b', 'd', 'f'] : card ? ['a', 'b'] : ['a', 'b', 'c', 'd', 'e'];
  // Replace only the worker process with its retained output. Use real evaluation, acceptance, preparation and Git effects.
  const execute = async (runId: string, file?: string, exitCode = 0) => {
    const identity = { scopeId, runId, taskId: 't', attemptId: 'worker-' + runId, generation: 1, layoutRevision: layout.revision };
    if (file) {
      const simple = graph('small'), execution = structuredClone(fixtureExecution(simple));
      execution.criteria[0]!.evaluator.implementation = { id: 'process-exit', version: 1 };
      const tasks = simple.tasks.map(task => ({ ...task, workInput: { schemaVersion: 1, task: 'Add file', ...(runId === 'empty' ? { noChangeAllowed: true } : {}), scope: { paths: [file] }, acceptance: 'Added',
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
      baseCommit: base, snapshotDigest: 'b'.repeat(64), exclusions: patchExclusions, changes: runId === 'empty' ? [] : [{ path: file, before: null, after: { mode: '100644', text: 'test\n', digest: patchDigest('test\n') } }] }))));
    const result = await evaluateConfiguredTask(project, { schemaVersion: 1, commandId: 'evaluate-' + runId, identity, expectedRevision: 2 }, options);
    expect(result.evaluation.run.tasks[0]!.phase).toBe(exitCode ? 'failed' : runId === 'c' ? 'awaiting-decision' : 'accepted');
  };
  const db = new DatabaseSync(path, { readOnly: true });
  const ticket = (id: string) => db.prepare('SELECT record FROM target_queue').all().map(row => JSON.parse(String(row.record))).filter(r => r.request.identity.runId === id).sort((a, b) => b.ordinal - a.ordinal)[0];
  const unmark = (runId: string) => {
    const ledger = openLedgerDatabase(path);
    try { ledger.prepare("UPDATE runs SET list_v1=NULL,snapshot=json_remove(snapshot,'$.execution.verificationFor') WHERE scope_id=? AND run_id=?").run(scopeId, runId); }
    finally { ledger.close(); }
  };
  try {
    for (const id of rounds ? [] : separate ? ['a', 'f'] : ids) await execute(id, mixed && id === 'd' ? 'package.json' : mixed && id === 'f' ? 'scripts/check.sh' : (behind || manual) && id === 'a' ? 'package.json' : id === 'e' ? '.github/workflows/check.yml' : id + '.txt');
    const start = (id: string) => createTargetQueueHost(project, id, options, (scope, prefix) => deliveryRunIds(project, options, scope, prefix));
    let host = await start('one');
    const peer = { pid: process.pid, uid: process.getuid!(), gid: process.getgid!(), assurance: 'linux-so-peercred' as const };
    const words = 'işleri teslim al', signal = new AbortController().signal, request = vi.fn();
    const say = async (turn: string) => {
      const order = vi.fn((await host.deliverySentence(scopeId, peer, person, words, turn))!);
      const tool = bindChatOperations()({ projectRoot: project, options, scopeId, person, peer, reference: {} as never, language: 'tr',
        steps: { words, request, deliver: order!, cardWindows: { version: 1, deliveries: true, typedDelivery: true } } });
      expect(await tool.execute({ operation: 'deliveries.open' }, signal, turn)).toMatchObject({ status: 'ok' });
      const line = await tool.openCard!(signal, true);
      if (scenario === 'rollback') expect(order).not.toHaveBeenCalled();
      else await expect(order(ids, signal)).rejects.toThrow();
      return line;
    };
    if (scenario === 'defaults') {
      // A job behind an unanswered card has no Run yet: nothing matches, which is neither a partial nor an ambiguous list.
      const missing = bindChatOperations()({ projectRoot: project, options, scopeId, person, peer, reference: {} as never, language: 'tr', steps: { words: 'ffffffff işini teslim al', request, deliver: vi.fn(), cardWindows: { version: 1, deliveries: true, typedDelivery: true } } });
      await missing.execute({ operation: 'deliveries.open' }, signal, 'missing'); expect(await missing.openCard!(signal, true)).toBe('Böyle bir iş bulunamadı ya da iş henüz başlamadı. Bekleyen kart için /approvals açın.');
    }
    if (rounds) {
      const checks: string[] = [];
      await execute('empty', 'nothing.txt');
      for (const group of [ids.slice(0, 3), ids.slice(3)]) {
        for (const id of group) await execute(id, id + '.txt');
        const line = await say('round-' + group.length);
        expect.soft(line).toContain(group.length + ' iş teslim ediliyor');
        expect.soft(ticket('empty')).toBeUndefined();
        for (const id of group.reverse()) {
          await host.tick();
          const row = ticket(id);
          expect(row, id).toMatchObject({ state: 'verifying' });
          const { verificationRun: runId, delivery } = queueCommandIds(row);
          checks.push(runId);
          expect.soft((await store.loadRun(scopeId, runId))?.execution.verificationFor).toBe(delivery);
          const identity = (await reserveConfiguredRunTasks(project, { schemaVersion: 1, scopeId, runId, commandId: 'reserve-' + runId, expectedRevision: 0 }, options)).reservation.identities[0]!;
          await retainScriptedReport(project, options, identity);
          await evaluateConfiguredTask(project, { schemaVersion: 1, commandId: 'evaluate-' + runId, identity, expectedRevision: 2 }, options);
          await host.tick();
          expect(ticket(id)).toMatchObject({ state: 'settled' });
          if (scenario === 'legacy checks') unmark(runId);
          if (checks.length === 1) await expect(host.execute({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'manual', operation: 'enqueueTargetQueue',
            input: { schemaVersion: 1, commandId: 'manual-check', identity, target: { kind: 'git-ref', id: TARGET } },
            delivery: { maxResultBytes: 1 << 16 } } as never, peer, 1 << 17)).rejects.toMatchObject({ code: 'QUEUE_AUTHORITY_REQUIRED' });
        }
        expect.soft(await deliveryRunIds(project, options, scopeId, null)).toEqual([]);
        const runs = await readConfiguredDeliveryRuns(project, scopeId, [...checks, 'empty'], options);
        expect(runs).toHaveLength(checks.length + 1);
        expect.soft(awaitingDeliveryTargets(runs, 'fallback')).toEqual([]);
        for (const run of runs) {
          expect.soft(run.deliveryStatus).toBe('none');
          expect.soft(run.tasks[0]!.resultBrief?.deliveryOutlook).not.toBe('awaiting-delivery');
          if (run.runId !== 'empty') expect.soft(run.tasks[0]!.resultBrief?.verificationFor).toBeTruthy();
        }
      }
      const jobs = [...ids, 'empty'].sort();
      expect([...(await inspectSurfaceRunIds(project, scopeId, options))].sort()).toEqual(jobs);
      const status = await inspectStatusRuns(project, scopeId, options);
      expect(status.installs[0]!.runs.map(run => run.runId).sort()).toEqual(jobs);
      expect(status.installs[0]!.runs.some(run => run.deliveryPending)).toBe(false);
      const commits = (await git(target, 'rev-list', base + '..' + TARGET)).split('\n');
      expect(commits).toHaveLength(5);
      for (const commit of commits) expect(await git(target, 'diff-tree', '--no-commit-id', '--name-only', '-r', commit)).not.toBe('');
      const notices = await host.execute({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'ask', operation: 'challengeTargetQueue',
        input: { schemaVersion: 1, scopeId, ask: 'waiting' }, delivery: { maxResultBytes: 1 << 16 } } as never, peer, 1 << 17) as { waiting: WaitingDelivery[] };
      expect(notices.waiting.map(item => item.runId).sort()).toEqual([...ids].sort());
      return;
    }
    if (failure) {
      const note = (words: string, typedDelivery?: true) => bindChatOperations()({ projectRoot: project, options, scopeId, person, peer, reference: {} as never, language: 'tr',
        steps: { words, request, deliver: vi.fn(), cardWindows: { version: 1, deliveries: true, ...(typedDelivery ? { typedDelivery } : {}) } } }).openCard!(signal, true);
      expect.soft(await note(words, true)).toContain('Yardımcı');
      expect.soft(await note(words)).toContain('klavyeden');
      expect.soft(await note('işleri teslim al artık')).toContain('işleri teslim al');
      expect(await note('son durumu göster')).toBeUndefined();
      expect.soft(await note('sonucu teslim et')).toBeUndefined();
      expect.soft(await note('deliver a summary of the report')).toBeUndefined();
    }
    if (mixed) {
      const call = (operation: string, input: unknown) => host.execute({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: operation, operation, input,
        delivery: { maxResultBytes: 1 << 16 } } as never, peer, 1 << 17);
      const read = () => call('challengeTargetQueue', { schemaVersion: 1, scopeId, ask: 'sensitive' });
      const yes = scenario !== 'sensitive no', partial = scenario === 'sensitive partial';
      if (yes) {
        const { port } = recordingPort();
        port.sensitiveDelivery = sensitiveDeliveryClient(call, async () => {});
        const typed = vi.fn(say);
        const terminal = mountWorkline({
          labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, delivery: deliveryWindowLabels('en') },
          delivery: { port, confirmTimeoutMs: 60_000 },
          ledger: { scopeId, workerHeartbeatMs: 100, listRunIds: async () => ids,
            inspectRun: async runId => (await inspectConfiguredRun(project, { schemaVersion: 1, scopeId, runId }, options)).run!,
            listWorkers: async () => ({ schemaVersion: 1, scopeId, sources: [] }) },
          async *streamTurn(_messages, _signal, input) {
            expect(input?.cardWindows?.typedDelivery).toBe(true);
            yield { kind: 'text', text: (await typed('first'))! }; yield { kind: 'done', finish: 'stop' };
          },
        }, 160, { rows: 48 });
        try {
          await settle(60);
          for (const letter of words) { terminal.stdin.write(letter); await settle(12); }
          terminal.stdin.write('\r');
          await until(() => terminal.stdout.frame.includes('Sensitive changes'), 'one question');
          expect(terminal.stdout.text).toContain('2 iş teslim ediliyor');
          expect(terminal.stdout.frame).toContain('changes package settings');
          expect(terminal.stdout.frame.match(/files: 1/gu)).toHaveLength(3);
          expect(await read()).toBeNull();
          await settle(100); terminal.stdin.write('d');
          await until(() => terminal.stdout.frame.includes('package.json'), 'delivery details');
          for (const fact of ['scripts/check.sh', '.github/workflows/check.yml', 'Lines +1', 'Worker report: done', 'System check pending'])
            expect(terminal.stdout.frame).toContain(fact);
          expect(ticket('d')).toBeUndefined();
          await execute('late', 'late/package.json');
          terminal.stdin.write('d'); await until(() => terminal.stdout.frame.includes('Sensitive changes'), 'back');
          await settle(100); terminal.stdin.write('y');
          await until(() => terminal.stdout.text.includes('Queued: f, e, d'), 'one answer');
          expect(typed).toHaveBeenCalledOnce();
        } finally { terminal.instance.unmount(); }
      } else {
        expect(await say('first')).toContain('2 iş teslim ediliyor');
        expect(await read()).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ runId: 'd', paths: ['package.json'] })]) });
        expect(await read()).toBeNull();
        expect(ticket('d')).toBeUndefined();
        await say('after-esc');
        const open = await read() as { digest: string; capability: string; items: { runId: string }[] };
        expect(open.items.map(item => item.runId).sort()).toEqual(['d', 'e', 'f']);
        const answer = () => call('answerTargetQueue', { schemaVersion: 1, scopeId, digest: open.digest, capability: open.capability, answer: 'decline' });
        await expect(answer()).rejects.toMatchObject({ code: 'DELIVERY_CONFIRMATION_DECLINED' });
        host = await start('again');
        expect(await say('repeat')).toMatch(/hayır dediğiniz.*f, e, d/iu);
        await expect(answer()).rejects.toThrow();
      }
      expect(ticket('late')).toBeUndefined();
      const clock = Date.now;
      vi.spyOn(Date, 'now').mockImplementation(() => clock() + 1000);
      for (const id of yes ? ['b', 'a', 'f', 'e', 'd'] : ['b', 'a']) {
        await host.tick();
        const row = ticket(id);
        expect(row, id).toMatchObject({ state: 'verifying' });
        const fail = partial && id === 'e';
        await execute(queueCommandIds(row).verificationRun, undefined, fail ? 1 : 0); await host.tick();
        expect(ticket(id), id).toMatchObject({ state: 'settled', outcome: fail ? 'verification-failed' : expect.stringMatching(/adopted$/u) });
      }
      expect(await git(target, 'rev-list', '--count', base + '..' + TARGET)).toBe(partial ? '4' : yes ? '5' : '2');
      const ordinary = 'a.txt\nb.txt\nnote.txt', accepted = ordinary + '\npackage.json\nscripts/check.sh';
      expect(await git(target, 'ls-tree', '-r', '--name-only', TARGET)).toBe(partial ? accepted : yes ? '.github/workflows/check.yml\n' + accepted : ordinary);
      if (partial) {
        host = await start('reopened');
        const said: (string | null)[] = [];
        const tick = waitingDeliveriesNotice({ queued: async () => true, read: async () =>
          (await call('challengeTargetQueue', { schemaVersion: 1, scopeId, ask: 'waiting' }) as { waiting: WaitingDelivery[] }).waiting,
          text: part => part.runId + ' ' + part.reason, many: String }, line => said.push(line));
        await tick(); await tick();
        const group = said.filter(line => line?.includes('e order-failed'));
        expect(group).toHaveLength(1);
        expect(group[0]).toContain('d order-done'); expect(group[0]).toContain('f order-done');
      }
      return;
    }
    if (card) {
      const call = (operation: string, input: unknown) => host.execute({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: operation, operation, input,
        delivery: { maxResultBytes: 1 << 16 } } as never, peer, 1 << 17);
      const confirm = runtimeTargetQueueTerminal(call, async () => {});
      const clock = Date.now;
      let elapsed = 0;
      vi.spyOn(Date, 'now').mockImplementation(() => clock() + elapsed);
      const enqueue = async (runId: string, commandId: string) => {
        const identity = { scopeId, runId, taskId: 't', attemptId: 'worker-' + runId, generation: 1, layoutRevision: layout.revision };
        await call('enqueueTargetQueue', { schemaVersion: 1, commandId, identity, target: { kind: 'git-ref', id: TARGET } });
      };
      const prepare = async (commandId: string) => {
        elapsed += 1000; await host.tick();
        await execute(queueTicketCommandIds(scopeId, commandId).verificationRun); await host.tick();
      };
      if (scenario === 'preview') {
        const askDelivery = deliveryAskClient({ queued: async () => true, carriesPermit: async () => false, carries: async () => null, direct: async () => null, interactive: async () => {}, call });
        const port = terminalDeliveryPort(project, { askDelivery, previewWorkspacePatch: previewConfiguredWorkspacePatch,
          inspectInventory: async () => ({ page: { entries: ids.map(runId => ({ identity: { scopeId, runId, taskId: 't', attemptId: 'worker-' + runId, generation: 1, layoutRevision: layout.revision } })), nextAfter: null } }),
          checkWorkspaceIntegration: async () => ({ observation: { source: 'src', head: base }, proposal: 'p', scope: { status: 'in-scope' } }),
          prepareWorkspaceIntegration: vi.fn(), renderUnifiedDiff: () => '@@ -0,0 +1 @@\n+test\n', interactiveDelivery: () => ({ assertAvailable: async () => {} }),
          deliveryQueue: { enqueueTargetQueue: (input: unknown) => call('enqueueTargetQueue', input), inspectTargetQueue: (input: unknown) => call('inspectTargetQueue', input) },
          confirmDeliveryQueue: confirm } as never, options)!;
        const press = async (id: string, key: string, step = 'y prepare a queue ticket') => {
          const terminal = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, delivery: deliveryWindowLabels('en') },
            delivery: { port, confirmTimeoutMs: 60_000 }, ledger: { scopeId, workerHeartbeatMs: 100, listRunIds: async () => [id],
              inspectRun: async runId => (await inspectConfiguredRun(project, { schemaVersion: 1, scopeId, runId }, options)).run!,
              listWorkers: async () => ({ schemaVersion: 1, scopeId, sources: [] }) } }, 160, { rows: 48 });
          try {
            terminal.stdin.write('/deliver\r');
            await until(() => terminal.stdout.frame.includes(step), step).catch(error => { throw new Error(String(error) + terminal.stdout.frame); });
            await settle(80); terminal.stdin.write(key);
            await until(() => key === 'y' ? !!ticket(id) : key === 'n' ? /Could not confirm your No|Your No was recorded/u.test(terminal.stdout.text)
              : terminal.stdout.text.includes('Delivery left waiting'), 'the answer on the preview');
            return terminal.stdout.text;
          } finally { terminal.instance.unmount(); }
        };
        const ledger = new DatabaseSync(path);
        try {
          ledger.exec("CREATE TRIGGER no_decision BEFORE INSERT ON audit_events WHEN NEW.kind='target-batch-decision' BEGIN SELECT RAISE(ABORT,'full'); END");
          const failed = await press('a', 'n');
          expect.soft(failed).toContain('Could not confirm your No'); expect(failed).not.toContain('Your No was recorded');
          ledger.exec('DROP TRIGGER no_decision');
        } finally { ledger.close(); }
        expect.soft(await press('a', 'n')).toContain('Your No was recorded');
        expect(await press('b', '\u001b')).not.toContain('Your No was recorded');
        expect.soft(await say('after-preview')).toMatch(/hayır dediğiniz.*a\./iu);
        expect(ticket('a')).toBeUndefined();
        await prepare(ticket('b').request.commandId);
        expect(await git(target, 'ls-tree', '--name-only', TARGET)).toBe('b.txt\nnote.txt');
        host = await start('two'); await host.recover();
        expect(await say('after-restart')).toMatch(/hayır dediğiniz.*a\./iu);
        expect(ticket('a')).toBeUndefined();
        await press('a', 'y');
        const commandId = ticket('a').request.commandId;
        await prepare(commandId);
        expect(await press('a', 'n', 'Awaiting human confirmation')).toContain('Your No was recorded');
        expect(ticket('a').state).toBe('awaiting-confirmation');
        expect(db.prepare("SELECT 1 FROM audit_events WHERE kind='target-batch-decision'").all()).toHaveLength(2);
        await confirm({ schemaVersion: 1, scopeId, commandId }, async () => 'yes');
        expect(await git(target, 'ls-tree', '--name-only', TARGET)).toBe('a.txt\nb.txt\nnote.txt');
        return;
      }
      await enqueue('a', 'mine');
      if (scenario === 'decline and restart' || scenario === 'batch decline') await enqueue('b', 'unanswered');
      await prepare('mine');
      const query = { schemaVersion: 1 as const, scopeId, commandId: 'mine' };
      if (scenario === 'rollback') {
        await confirm(query, async () => 'yes');
        const delivered = new Set([queueCommandIds(ticket('a')).delivery]);
        let sourceCommandId = 'mine';
        for (const round of [1, 2]) {
          const undo = 'undo-' + round, again = 'again-' + round;
          await call('enqueueTargetQueueRollback', { ...query, commandId: undo, sourceCommandId });
          await confirm({ ...query, commandId: undo }, async () => 'yes');
          expect(await git(target, 'rev-parse', TARGET)).toBe(base);
          const runs = await readConfiguredDeliveryRuns(project, scopeId, ['a'], options);
          expect(runs[0]!.deliveryStatus).toBe('rolled-back');
          expect(awaitingDeliveryTargets(runs, 'task')).toMatchObject([{ afterRollback: expect.any(String) }]);
          expect(await say('after-' + undo)).toContain('/deliver');
          expect(await git(target, 'rev-parse', TARGET)).toBe(base);
          await enqueue('a', again);
          await prepare(again);
          const cards: string[] = [];
          await confirm({ ...query, commandId: again }, async card => { cards.push(card.operation); return 'yes'; });
          expect(cards).toEqual(['publish', 'adopt']);
          delivered.add(queueCommandIds(ticket('a')).delivery);
          expect(delivered.size).toBe(round + 1);
          expect(await git(target, 'show', TARGET + ':a.txt')).toBe('test');
          expect((await readConfiguredDeliveryRuns(project, scopeId, ['a'], options))[0]!.deliveryStatus).toBe('delivered');
          sourceCommandId = again;
        }
        return;
      }
      if (manual) {
        const original = queueCommandIds(ticket('a'));
        unmark(original.verificationRun);
        if (scenario === 'manual after no') await expect(confirm(query, async () => 'no')).rejects.toMatchObject({ code: 'DELIVERY_CONFIRMATION_DECLINED' });
        expect(ticket('a').state).toBe('awaiting-confirmation');
        await enqueue('b', 'manual');
        expect(ticket('b').state).toBe('queued');
        const line = await say('move-manual');
        expect(line).toContain(scenario === 'manual after no' ? 'Hayır dediğiniz işler' : 'Hassas değişiklikler kararınızı bekliyor: a.');
        expect(line).toContain('1 iş teslim ediliyor');
        elapsed += 1000;
        await host.tick(); await host.tick();
        expect(ticket('b')).toMatchObject({ state: 'verifying', schedule: { role: 'probe' } });
        await execute(queueCommandIds(ticket('b')).verificationRun);
        await host.tick(); await host.tick();
        expect(ticket('b').state).toBe('settled');
        expect(await git(target, 'ls-tree', '--name-only', TARGET)).toBe('b.txt\nnote.txt');
        expect(Date.now()).toBeLessThan(ticket('a').request.deadline);
        expect(ticket('a').state).toBe('queued');
        const check = await inspectConfiguredRun(project, { schemaVersion: 1, scopeId, runId: original.verificationRun }, options);
        expect(check.run?.tasks[0]?.resultBrief?.verificationFor).toBe(original.delivery);
        expect(db.prepare("SELECT 1 FROM audit_events WHERE kind='target-batch-decision'").all()).toHaveLength(scenario === 'manual after no' ? 1 : 0);
        return;
      }
      if (behind) {
        const { port } = recordingPort();
        port.ask = deliveryAskClient({ queued: async () => true, carriesPermit: async () => false, carries: async () => null, direct: async () => null, interactive: async () => {}, call });
        port.queue = {
          reattempt: async () => false, prepareCurrent: async () => { throw new Error('unexpected preparation'); },
          inspect: async (scopeId, commandId) => (await call('inspectTargetQueue', { schemaVersion: 1, scopeId, commandId }) as { record: TargetQueueView }).record,
          confirm: (scopeId, commandId, ask) => confirm({ schemaVersion: 1, scopeId, commandId }, view => ask(view, [])),
        };
        const typed = vi.fn(say);
        const terminal = mountWorkline({
          labels: { ...WORKLINE_TEST_LABELS, windows: SLASH_WINDOW_TEST_LABELS, delivery: deliveryWindowLabels('en') },
          delivery: { port, confirmTimeoutMs: 60_000 },
          ledger: { scopeId, workerHeartbeatMs: 100, listRunIds: async () => ids,
            inspectRun: async runId => (await inspectConfiguredRun(project, { schemaVersion: 1, scopeId, runId }, options)).run!,
            listWorkers: async () => ({ schemaVersion: 1, scopeId, sources: [] }) },
          async *streamTurn(messages, _signal, input) {
            expect(input?.cardWindows?.typedDelivery).toBe(true);
            expect(messages.at(-1)?.content).toContain(words);
            const line = await typed('turn-' + typed.mock.calls.length);
            yield { kind: 'text', text: line! }; yield { kind: 'done', finish: 'stop' };
          },
        }, 160, { rows: 48 });
        try {
          expect(ticket('a').state).toBe('awaiting-confirmation');
          if (!separate) elapsed += 9 * 60_000;
          const submit = async (count: number, turn: number) => {
            await settle(60);
            for (const letter of words) { terminal.stdin.write(letter); await settle(10); }
            terminal.stdin.write('\r');
            await until(() => typed.mock.calls.length === turn, 'typed delivery order');
            const line = await typed.mock.results.at(-1)!.value;
            expect(line).toContain(count + ' iş teslim ediliyor');
            expect(line).toContain('Add file (a)');
            expect(request).not.toHaveBeenCalled();
            elapsed += 1000;
          };
          const verify = async (id: string) => {
            await host.tick();
            const row = ticket(id);
            expect(row.state, id).toBe('verifying');
            if (!separate && id !== 'a') elapsed += 4 * 60_000;
            await execute(queueCommandIds(row).verificationRun); await host.tick();
          };
          for (const [i, id] of ['f', 'd', 'b'].entries()) {
            const probe = separate || !i;
            if (separate && i) await execute(id, id + '.txt');
            if (probe) { await submit(separate ? 1 : 3, i + 1); await host.tick(); }
            await verify(id);
            if (probe) {
              expect(ticket(id)).toMatchObject({ state: 'awaiting-confirmation', schedule: { role: 'probe' } });
              await host.tick();
            }
            expect(ticket(id), id).toMatchObject({ state: 'settled', outcome: id === 'f' ? 'adopted' : 're-prepared+adopted' });
            if (separate) elapsed += 4 * 60_000;
            if (separate || i === 2) await verify('a');
          }
          expect(await git(target, 'rev-list', '--count', base + '..' + TARGET)).toBe('3');
          expect(await git(target, 'ls-tree', '--name-only', TARGET)).toBe('b.txt\nd.txt\nf.txt\nnote.txt');
          expect(ticket('a')).toMatchObject({ state: 'awaiting-confirmation', request: { commandId: 'mine' },
            candidate: { effectiveVersion: await git(target, 'rev-parse', TARGET) }, schedule: { passed: 0 } });
          expect(db.prepare("SELECT 1 FROM audit_events WHERE kind='target-batch-decision'").all()).toEqual([]);
          expect(terminal.stdout.frame).not.toMatch(/refresh queue|Delivering…/u);
          if (!separate) elapsed += 9 * 60_000; // Past the probe extension, still within the waiting ticket's own ten minutes.
          terminal.stdin.write('/deliver\r');
          // Only one task remains, so /deliver opens it directly.
          await until(() => terminal.stdout.frame.includes('Awaiting human confirmation'), 'the waiting ticket')
            .catch(error => { throw new Error(String(error) + terminal.stdout.frame); });
          expect(terminal.stdout.frame).toContain('mine');
          await expect(confirm(query, async view => {
            expect(view.items.map(item => item.commandId)).toEqual(['mine']);
            return 'no';
          })).rejects.toMatchObject({ code: 'DELIVERY_CONFIRMATION_DECLINED' });
          expect(await git(target, 'rev-list', '--count', base + '..' + TARGET)).toBe('3');
        } finally { terminal.instance.unmount(); }
        return;
      }
      if (scenario === 'unanswered') {
        await expect(confirm(query, async () => 'closed')).rejects.toMatchObject({ code: 'DELIVERY_CONFIRMATION_UNANSWERED' });
        expect(await say('after-esc')).toContain('Teslim edildi: a.');
        expect(await git(target, 'ls-tree', '--name-only', TARGET)).toContain('a.txt');
        return;
      }
      if (scenario === 'write failure') {
        const ledger = new DatabaseSync(path);
        try {
          ledger.exec("CREATE TRIGGER no_decision BEFORE INSERT ON audit_events WHEN NEW.kind='target-batch-decision' BEGIN SELECT RAISE(ABORT,'full'); END");
          await expect(confirm(query, async () => 'no')).rejects.toThrow();
          ledger.exec('DROP TRIGGER no_decision');
        } finally { ledger.close(); }
        const reply = await say('after-failure');
        expect(reply).toContain('a için teslim durdu. İşi /deliver');
        expect(reply).not.toContain('denetimi bekliyor: a');
        expect(ticket('a').state).toBe('parked');
        expect(await git(target, 'rev-parse', TARGET)).toBe(base);
        return;
      }
      if (scenario === 'batch decline') {
        await execute(queueTicketCommandIds(scopeId, 'unanswered').verificationRun); await host.tick();
        await expect(confirm(query, async view => {
          expect(view.items.map(item => item.commandId)).toEqual(['mine', 'unanswered']); return 'no';
        })).rejects.toMatchObject({ code: 'DELIVERY_CONFIRMATION_DECLINED' });
        expect(await say('after-batch')).toMatch(/hayır dediğiniz.*b, a\./iu);
        expect(await git(target, 'rev-parse', TARGET)).toBe(base);
        expect(await confirm(query, async view => {
          expect(view.items.map(item => item.commandId)).toEqual(['mine']); return 'yes';
        })).toMatchObject({ settledPrefix: 1 });
        expect(await git(target, 'ls-tree', '--name-only', TARGET)).toBe('a.txt\nnote.txt');
        return;
      }
      await expect(confirm(query, async () => 'no')).rejects.toMatchObject({ code: 'DELIVERY_CONFIRMATION_DECLINED' });
      if (scenario === 'decline and restart') {
        expect(ticket('b').state).toBe('verifying');
        host = await start('two'); expect(await host.recover()).toEqual([]);
        expect(ticket('b').state).toBe('parked');
        expect(await say('again')).toMatch(/hayır dediğiniz.*a\./iu);
        expect(ticket('b').request.commandId).toBe('unanswered');
        expect(ticket('a').request.commandId).toBe('mine');
        expect(await git(target, 'rev-parse', TARGET)).toBe(base);
        return;
      }
      elapsed += 11 * 60_000; await host.tick();
      expect(ticket('a').reason).toBe('QUEUE_DEADLINE_PASSED');
      expect(await say('after')).toMatch(/hayır dediğiniz.*a\./iu);
      expect(ticket('a').request.commandId).toBe('mine');
      elapsed += 1000; await host.tick();
      await execute(queueTicketCommandIds(scopeId, ticket('b').request.commandId).verificationRun); await host.tick();
      expect(await git(target, 'ls-tree', '--name-only', TARGET)).toBe('b.txt\nnote.txt');
      await enqueue('a', 'manual'); await prepare('manual');
      expect(await confirm({ ...query, commandId: 'manual' }, async () => 'yes')).toMatchObject({ settledPrefix: 1, items: [{ state: 'settled', published: true }] });
      expect(await git(target, 'ls-tree', '--name-only', TARGET)).toBe('a.txt\nb.txt\nnote.txt');
      return;
    }
    const initial = await say('turn');
    expect(initial).toContain('Hassas değişiklikler kararınızı bekliyor: e.');
    expect(request).not.toHaveBeenCalled();
    if (absent) {
      expect(initial).toContain('c için sistem denetimi ayarlanmamış');
      expect(ticket('c')).toBeUndefined();
      await host.tick();
      await execute(queueTicketCommandIds(scopeId, ticket('d').request.commandId).verificationRun);
      await host.tick();
      expect(ticket('d')).toMatchObject({ state: 'settled', outcome: 'adopted' });
      return;
    }
    expect(initial).toContain('4 iş teslim ediliyor');
    const accepted = db.prepare("SELECT record FROM audit_events WHERE kind='run-lifecycle'").all().map(r => JSON.parse(String(r.record)).event);
    expect(accepted).toContainEqual(expect.objectContaining({ schemaVersion: 6, principal: { issuer, subject }, subject: expect.objectContaining({
      action: 'accept', runId: 'c', patchShown: false, sentencePatch: ticket('c').request.outputDigest, evidence: 'worker-check-unknown' }) }));
    const clock = Date.now;
    let elapsed = 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock() + elapsed);
    for (const id of ['d', 'c', 'b', 'a']) {
      await host.tick();
      const row = ticket(id);
      expect(row, id).toMatchObject({ state: 'verifying' });
      if (id === 'd' && failure) {
        const repeated = await say('again');
        expect(repeated).toContain('4 iş zaten teslim ediliyor');
        expect(repeated).toContain('Denetleniyor: d.');
        expect(repeated).toContain('Sırada: c, b, a.');
        expect(ticket(id).request.commandId).toBe(row.request.commandId);
      }
      tty.open = false;
      elapsed += 5 * 60_000;
      if (id === 'c') { host = await start('two'); expect(await host.recover()).toEqual([]); }
      await host.tick();
      if (defaults) expect(ticket(id)).toMatchObject({ state: 'parked', reason: 'QUEUE_VERIFICATION_TIMED_OUT' });
      else expect(ticket(id).state).toBe('verifying');
      elapsed += 8 * 60_000;
      await execute(queueTicketCommandIds(scopeId, row.request.commandId).verificationRun, undefined, failure && id === 'd' ? 1 : 0);
      if (defaults) continue;
      await host.tick();
      expect(ticket(id)).toMatchObject({ state: 'settled', outcome: failure && id === 'd' ? 'verification-failed' : id === 'd' || failure && id === 'c' ? 'adopted' : 're-prepared+adopted' });
    }
    tty.open = true;
    const reopened = await start('three');
    const summary = await reopened.execute({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'ask', operation: 'challengeTargetQueue',
      input: { schemaVersion: 1, scopeId, ask: 'waiting' }, delivery: { maxResultBytes: 1 << 16 } } as never, peer, 1 << 17);
    expect(summary).toMatchObject({ waiting: expect.arrayContaining(ids.slice(0, 4).map(runId => expect.objectContaining({
      runId, reason: defaults ? 'order-timeout' : failure && runId === 'd' ? 'order-failed' : 'order-done' }))) });
    if (defaults) {
      const old = ticket('c').request.commandId;
      expect(await git(target, 'rev-parse', TARGET)).toBe(base);
      expect(await say('retry')).toContain('4 iş teslim ediliyor');
      expect(ticket('c').request.commandId).not.toBe(old);
      expect(ticket('c').state).toBe('queued');
      elapsed += 1000;
      await host.tick(); expect(ticket('d').state).toBe('verifying');
      elapsed += 86_400_000;
      host = await start('after-expiry'); expect(await host.recover()).toEqual([]);
      for (const id of ['c', 'b', 'a']) { await host.tick(); expect(ticket(id).state).toBe('expired'); }
      const retry = await say('after-expiry');
      expect(retry).toContain('4 iş teslim ediliyor');
      expect(retry).not.toContain('Kabul veya kuyruk denetimi bekliyor');
      return;
    }
    if (!failure) {
      const said: (string | null)[] = [];
      const open = () => {
        const terminal = configuredTargetQueueTerminal(project, options);
        return waitingDeliveriesNotice({ queued: async () => true, read: async () => (summary as { waiting: readonly WaitingDelivery[] }).waiting,
          unseen: keys => terminal.unseenOrders(scopeId, keys), text: String, many: String, summary: n => 'completed ' + n }, text => said.push(text));
      };
      await open()(); await open()();
      expect(said).toEqual(['completed 4']);
    }
    expect(await git(target, 'ls-tree', '--name-only', TARGET)).toBe(failure ? 'a.txt\nb.txt\nc.txt\nnote.txt' : 'a.txt\nb.txt\nc.txt\nd.txt\nnote.txt');
    expect(await git(target, 'rev-list', '--count', base + '..' + TARGET)).toBe(failure ? '3' : '4');
  } finally { db.close(); store.close(); }
}, 60000);
