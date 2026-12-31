import { resolve } from 'node:path';
import { rm, readFile } from 'node:fs/promises';
import { afterEach, expect, it } from 'vitest';
import { loadConfig, clearConfigCache } from '#platform/index.js';
import { readLocalOsIdentity } from '#adapters/index.js';
import { resolveExecutionRegistry } from '#engine/index.js';
import { ensureConfiguredTerminalIdentity } from '#composition/core/scoped-request/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { git, graph, queueProject, TARGET } from '../support/delivery-queue-fixture.js';
import { personMarkersUnset } from '../support/person-env.js';
import { inPty } from '../support/pty-steps.js';

const roots: string[] = [];
afterEach(async () => {
  clearConfigCache();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it.skipIf(process.platform !== 'linux' || !process.env.DECKENT_TEST_DOCKER_IMAGE)('delivers a sensitive Docker job from the built workline with one typed order and one y', { timeout: 180_000 }, async () => {
  const report = { schemaVersion: 1, kind: 'native-worker-report', status: 'reported', report: { schemaVersion: 1, summary: 'Created manifest', changedFiles: ['package.json'],
    checks: [{ command: 'node --check', checkId: 'unit', role: 'acceptance', outcome: 'passed' }], openIssues: [] } };
  const { root, project, target, base, options, layout } = await queueProject({ roots, prefix: 'dn-order-pty-', revision: 'order-pty', targetQueue: { batchWindowMs: 1 },
    workers: { small: `require('node:fs').writeFileSync('package.json','{}\\n'); console.log(JSON.stringify(${JSON.stringify(report)}))`, verify: "require('node:fs').accessSync('package.json')" } });
  const scopeId = 's', runId = 'ship', { id, issuer, subject } = readLocalOsIdentity();
  await ensureConfiguredTerminalIdentity(project, scopeId, options);
  const { store } = await openConfiguredAttemptStore(project, options);
  try {
    // Give the deterministic Docker worker the task description normally supplied by a coding planner.
    const simple = graph('small'), config = await loadConfig(project, options);
    const execution = resolveExecutionRegistry(simple, config.admission.registry, { profile() {}, criterion() {} });
    const tasks = simple.tasks.map(task => ({ ...task, workInput: { schemaVersion: 1, task: 'Ship manifest', scope: { paths: ['package.json'] },
      acceptance: 'File added', model: { channelId: 'test-channel', modelId: 'test-model', auxiliaryModelIds: [] } } }));
    await store.createRun({ commandId: 'create-ship', actor: { id, issuer, subject }, identity: { runId, scopeId, layoutRevision: layout.revision },
      graph: { ...simple, schemaVersion: 3, tasks }, execution, now: Date.now(), policy: { schemaVersion: 2, poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 1 }, ordering: ['t'] } });
  } finally { store.close(); }
  const { output } = await inPty(resolve('tests/fixtures/order-card-application.mjs'), project, { ...options.env, ...personMarkersUnset() }, 'order',
    [['READY', '/do ship manifest\r'], ['PLAN-RESULT', '\x0f'], ['', '\x1b'],
      ['Background work (live)', '', 'fresh', [resolve(root, 'live-visible'), 'ready']],
      ['Delivery · Ship manifest', 'işleri teslim al\r'], ['Sensitive changes', 'yarın bakarız', 'fresh'],
      ['yarın bakarız', '', 'fresh'], ['', ''], ['', '\x0f'], ['y all', 'y', 'fresh', [resolve(root, 'reconfirmed'), 'ready']], ['QUEUE-settled', '']], 'tty', false, [48, 120], 90);
  expect(output).not.toMatch(/RUN_STORE_CONFLICT|queue-verify-/u);
  expect(await readFile(resolve(root, 'before-answer'), 'utf8')).toBe(base);
  expect(await git(target, 'rev-list', '--count', base + '..' + TARGET)).toBe('1');
  expect(await git(target, 'show', TARGET + ':package.json')).toBe('{}');
});
