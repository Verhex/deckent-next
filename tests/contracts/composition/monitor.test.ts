import { runtimeSocketLocation } from '#adapters/core/local-runtime-socket/index.js';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { hostname, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Socket } from 'node:net';
import { createHash } from 'node:crypto';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { chmod } from 'node:fs/promises';
import { main } from '../../../src/surfaces/index.js';
import { type WorkerEvent } from '#domain/index.js';
import * as monitor from '#composition/core/monitor/index.js';
import { PassThrough, Readable, Writable } from 'node:stream';
import { createElement } from 'react';
import { render } from 'ink';
import { resolveWorklinePalette } from '#surfaces/core/terminal-kit/index.js';
import { readConfiguredDeliveryRuns } from '#composition/core/runs/index.js';
import { createConfiguredRuntimeClient, inspectConfiguredWorkers, inspectConfiguredRun, inspectMonitor } from '#composition/index.js';
import { mcpApplications } from '#composition/core/mcp/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { openSqliteAttemptStore } from '#adapters/index.js';
import { CURRENT_LEDGER_VERSION, openLedgerDatabase } from '#adapters/core/sqlite-ledger/index.js';
import { loadConfig, clearConfigCache, prepareProductDirectory, productResourcePath, t } from '#platform/index.js';
import { prepareMonitorInstall, readMonitorRunResults, FileArtifactStore } from '#adapters/index.js';
import { scopeRunSummary } from '#surfaces/core/run-result/index.js';
import { loadMonitorSurface } from '#surfaces/core/monitor/index.js';
import { patchExclusions, patchFile } from '#engine/index.js';
import { fixtureExecution } from '../support/execution-registry.js';
import { custodyPrincipal, custodyProfiles, dispatchAdmission, grantTestLaunch } from '../support/custody.js';

// MONITOR-DATA: the one composed monitor snapshot over real project ledgers (current + a configured next-project source).
beforeEach(context => {
  if (process.platform === 'win32') context.skip('LOCAL_OS_PRINCIPAL_UNSUPPORTED: monitor policy fixture requires verified POSIX UID; native local capability refusal is tested separately');
});
const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const actor = { id: 'fixture', issuer: 'test', subject: 'service' };
const graph = { schemaVersion: 2 as const, revision: 1, tasks: [{ id: 't', kind: 'fixture', dependencies: [], acceptanceCriteria: ['verified'] }],
  criterionDefinitions: [{ id: 'verified', version: 1, description: 'fixture', evaluator: { id: 'test', version: 1 }, parameters: {} }] };
const capacity = { executionSlots: 4, inFlightSlots: 4 };

async function project(root: string, name: string, scopes: readonly string[], granted: readonly string[], extra: readonly ('output' | 'approvals' | 'runs')[] = [], workspace = '/monitor-fixture') {
  const dir = join(root, name); await mkdir(join(dir, '.deckent'), { recursive: true, mode: 0o700 });
  const config = { layout: { root: join(root, name + '-data') }, inspection: { workers: { sources: [] as { id: string; kind: string; path: string; scopeId: string }[] } } };
  const configPath = join(dir, '.deckent/config.json'); await writeFile(configPath, JSON.stringify(config));
  const options = { env: { HOME: join(root, 'home') } };
  const opened = await openConfiguredAttemptStore(dir, options); opened.store.close();
  await writeFile(productResourcePath(opened.layout, 'policy'), JSON.stringify({ schemaVersion: 1, revision: 'monitor', restrictions: [], grants: [
    { id: 'inspect', effect: 'allow', scopes: [...granted], principals: [{ issuer: hostname(), subject: String(userInfo().uid) }], actions: ['inspect'], resource: { kind: 'scope', ids: [...granted] } },
    ...(extra.includes('runs') ? [{ id: 'runs', effect: 'allow', scopes: [...granted], principals: [{ issuer: hostname(), subject: String(userInfo().uid) }], actions: ['inspect'], resource: { kind: 'run', ids: 'all' } }] : []),
    ...(extra.includes('output') ? [{ id: 'output', effect: 'allow', scopes: [...granted], principals: [{ issuer: hostname(), subject: String(userInfo().uid) }], actions: ['read-output'], resource: { kind: 'attempt', ids: 'all' } }] : []),
    ...(extra.includes('approvals') ? [{ id: 'approvals', effect: 'allow', scopes: [...granted], principals: [{ issuer: hostname(), subject: String(userInfo().uid) }], actions: ['inspect'], resource: { kind: 'approval', ids: [...granted] } }] : []),
    // M-VIS: the monitor shows a pool only on the viewer's `pool inspect` allow (the first-run owner holds it); negatives in monitor-pool-visibility.test.ts.
    { id: 'pools', effect: 'allow', scopes: [...granted], principals: [{ issuer: hostname(), subject: String(userInfo().uid) }], actions: ['inspect'], resource: { kind: 'pool', ids: 'all' } },
  ] }), { mode: 0o600 });
  const store = await openSqliteAttemptStore(opened.path, { busyTimeoutMs: 100, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'allow', custodyProfiles);
  try {
    await store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity });
    for (const [index, scopeId] of scopes.entries()) {
      const runId = `${name}-${scopeId}`;
      await store.createRun({ commandId: 'create-' + runId, actor, identity: { scopeId, runId, layoutRevision: 'layout' }, graph, execution: fixtureExecution(graph),
        now: 10_000 + index, policy: { schemaVersion: 2, poolId: 'p', capacity, ordering: ['t'] } });
      if (index !== 0) continue;
      // The first scope's Run is reserved and claimed (launch still pending); every other Run is never dispatched.
      const identity = { scopeId, runId, taskId: 't', attemptId: runId + '-t', layoutRevision: 'layout', generation: 1 };
      await store.reserveRunTasks({ commandId: 'reserve-' + runId, actor, scopeId, runId, expectedRevision: 0, now: 20_000, identities: [identity] });
      await store.claimDispatch(dispatchAdmission({ owner: 'worker', request: { protocolVersion: 1, identity, workspace, argv: ['x'] } }));
    }
  } finally { store.close(); }
  return { dir, config, configPath, options, ledger: opened.path, layout: opened.layout };
}
const files = async (path: string) => Promise.all(['', '-wal'].map(async suffix => {
  try { const info = await stat(path + suffix); return { suffix, mtimeMs: info.mtimeMs, bytes: (await readFile(path + suffix)).toString('base64') }; }
  catch { return { suffix, missing: true }; }
}));
/** Read-only proof: the ledger file is byte- and mtime-identical; its WAL is unchanged, or — when no writer had it open — created empty by
 * SQLite's WAL reader bookkeeping (no frame, so no content), as for the existing read-only inventory reader. */
const unchanged = (before: Awaited<ReturnType<typeof files>>, after: Awaited<ReturnType<typeof files>>) => {
  expect(after[0]).toEqual(before[0]);
  if (!('missing' in before[1]!) || 'missing' in after[1]!) expect(after[1]).toEqual(before[1]); else expect(after[1]).toMatchObject({ bytes: '' });
};

describe('inspectMonitor composition', () => {
  it('shows the installation ceiling as effective pool capacities while retaining actual occupancy', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-monitor-ceiling-')); roots.push(root);
    const current = await project(root, 'current', ['s'], ['s']);
    await writeFile(current.configPath, JSON.stringify({ ...current.config, max_workers: 1 })); clearConfigCache();
    const snapshot = await inspectMonitor(current.dir, current.options);
    expect(snapshot.installs[0]!.pools).toMatchObject([{ poolId: 'p', capacity: 1, inFlight: 1, executionCapacity: 1, executing: 1 }]);
    await writeFile(current.configPath, JSON.stringify({ ...current.config, max_workers: 'auto' })); clearConfigCache();
    expect((await inspectMonitor(current.dir, current.options)).installs[0]!.pools).toMatchObject([{ poolId: 'p', capacity: 4, executionCapacity: 4 }]);
  });
  it('lists never-dispatched Runs of every admitted scope across installs, read-only, without a running service', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-monitor-')); roots.push(root);
    const current = await project(root, 'current', ['s', 's2', 'hidden'], ['s', 's2']), other = await project(root, 'other', ['s'], ['s']);
    const gone = join(root, 'gone'), legacy = join(root, 'legacy');
    await mkdir(legacy, { mode: 0o700 });
    await writeFile(join(legacy, 'task-t.hb'), '{}');
    current.config.inspection.workers.sources = [{ id: 'dogfood', kind: 'next-project', path: other.dir, scopeId: 's' },
      { id: 'legacy', kind: 'legacy-tasks', path: legacy, scopeId: 's' }, { id: 'gone', kind: 'next-project', path: gone, scopeId: 's' }];
    await writeFile(current.configPath, JSON.stringify(current.config)); clearConfigCache();
    const before = [await files(current.ledger), await files(other.ledger)];
    const snapshot = await inspectMonitor(current.dir, current.options);
    unchanged(before[0]!, await files(current.ledger)); unchanged(before[1]!, await files(other.ledger));
    await expect(stat(gone)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(snapshot).toMatchObject({ schemaVersion: 1, control: 'observe-only' }); expect(snapshot.installs.map(install => install.id)).toEqual(['current', 'dogfood', 'gone']);
    const [mine, dogfood, missing] = snapshot.installs;
    if (process.platform === 'linux') {
      const report = await inspectConfiguredWorkers(current.dir, { schemaVersion: 1, scopeId: 's', source: 'legacy' }, current.options);
      expect(report.sources[0]?.workers).toMatchObject([{ taskId: 't', identity: null, authority: 'legacy-activity' }]);
    }
    for (const [install, runId] of [[mine, 'current-s'], [dogfood, 'other-s']] as const)
      expect(install!.workers).toMatchObject([{ taskId: 't', authority: 'next-ledger', identity: {
        scopeId: 's', runId, taskId: 't', attemptId: runId + '-t', generation: 1, layoutRevision: 'layout',
      } }]);
    expect(mine).toMatchObject({ path: current.dir, status: 'available', scopeIds: ['s', 's2'], ledgerVersion: CURRENT_LEDGER_VERSION, service: { state: process.platform === 'linux' ? 'stopped' : 'unknown', build: null } });
    expect(mine!.diagnostics).toContain('scopes-denied:1'); expect(JSON.stringify(mine)).not.toMatch(/hidden(?!Pools)/);
    if (process.platform !== 'linux') expect(mine!.diagnostics).toContain('service-unavailable:LOCAL_RUNTIME_UNSUPPORTED');
    const runs = Object.fromEntries(mine!.runs.map(run => [run.runId, run]));
    expect(Object.keys(runs).sort()).toEqual(['current-s', 'current-s2']);
    expect(runs['current-s2']).toMatchObject({ scopeId: 's2', state: 'progressing', createdAtMs: 10_001, phaseCounts: { pending: 1 },
      blocker: { code: 'none', taskId: 't', detail: 'reservation-pending' }, tasks: [{ taskId: 't', phase: 'pending', attempts: 0, lastAttempt: null }] });
    expect(runs['current-s']).toMatchObject({ state: 'progressing', blocker: { code: 'none', detail: 'launch-pending', sinceMs: 20_000 },
      tasks: [{ phase: 'active', attempts: 1, lastAttempt: { attemptId: 'current-s-t', launch: 'pending', startedAtMs: null } }] });
    expect(mine!.workers.map(worker => worker.identity?.attemptId)).toEqual(['current-s-t']);
    expect(mine!.pools).toMatchObject([{ poolId: 'p', capacity: 4, inFlight: 1, held: false, executionCapacity: 4, executing: 1 }]);
    expect(dogfood).toMatchObject({ path: other.dir, status: 'available', scopeIds: ['s'], service: { state: process.platform === 'linux' ? 'stopped' : 'unknown' } });
    expect(dogfood!.runs.map(run => run.runId)).toEqual(['other-s']);
    expect(missing).toMatchObject({ status: 'unavailable', runs: [], service: { state: expect.stringMatching(/stopped|unknown/) } });
    expect(missing!.diagnostics.some(code => code.startsWith('ledger-unavailable:'))).toBe(true);
  });
  it('reports a fully denied install as denied instead of failing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-monitor-')); roots.push(root);
    const current = await project(root, 'current', ['s'], ['other-scope']);
    const snapshot = await inspectMonitor(current.dir, current.options, { schemaVersion: 1, install: 'current' });
    expect(snapshot.sourcesRead).toEqual(['current']);
    expect(snapshot.installs[0]).toMatchObject({ status: 'denied', runs: [], approvals: [], pools: [], scopeIds: [] });
    expect(snapshot.installs[0]!.diagnostics).toContain('scopes-denied:1');
  });
  it('selected MCP monitor keeps its distinct actor and cannot use a terminal-owner scope grant', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-monitor-mcp-')); roots.push(root);
    const current = await project(root, 'current', ['s'], ['s']);
    const applications = mcpApplications({ inspectMonitor: () => inspectMonitor(current.dir, current.options, { schemaVersion: 1, install: 'current' }) });
    const snapshot = await applications.inspectMonitor();
    expect(snapshot.sourcesRead).toEqual(['current']);
    expect(snapshot.installs[0]).toMatchObject({ status: 'denied', runs: [], workers: [], approvals: [], pools: [], scopeIds: [] });
    expect(snapshot.installs[0]!.diagnostics).toContain('scopes-denied:1');
  });
  it('opt-in open filter keeps terminal process facts in the ledger and withholds private resources under the same read-output gate', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-monitor-')); roots.push(root);
    const current = await project(root, 'current', ['s'], ['s']);
    const store = await openSqliteAttemptStore(current.ledger, { busyTimeoutMs: 100, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'allow', custodyProfiles);
    try {
      const identity = { scopeId: 's', runId: 'r-done', taskId: 't', attemptId: 'done-t', layoutRevision: 'layout', generation: 1 };
      await store.createRun({ commandId: 'create-r-done', actor, identity: { scopeId: 's', runId: 'r-done', layoutRevision: 'layout' }, graph, execution: fixtureExecution(graph),
        now: 10_500, policy: { schemaVersion: 2, poolId: 'p', capacity, ordering: ['t'] } });
      await store.reserveRunTasks({ commandId: 'reserve-r-done', actor, scopeId: 's', runId: 'r-done', expectedRevision: 0, now: 20_500, identities: [identity] });
      const claim = { owner: 'worker', request: { protocolVersion: 1 as const, identity, workspace: '/monitor-fixture-done', argv: ['x'] } };
      await store.claimDispatch(dispatchAdmission(claim)); await grantTestLaunch(store, claim, 30_000);
      await store.finishDispatch(claim, { handle: 'h-done', exitCode: 3, interrupted: false });
    } finally { store.close(); }
    const query = { schemaVersion: 1 as const, scopeId: 's', source: 'current' };
    const byId = (list: readonly { identity: { attemptId: string } | null }[]) => Object.fromEntries(list.map(worker => [worker.identity!.attemptId, worker]));
    const all = byId((await inspectConfiguredWorkers(current.dir, query, current.options)).sources[0]!.workers);
    const open = byId((await inspectConfiguredWorkers(current.dir, { ...query, open: true }, current.options)).sources[0]!.workers);
    // Default: every entry goes through the attempt read-output decision (denied here) and Docker/sidecar inspection.
    expect(all['done-t']).toMatchObject({ terminal: { exitCode: 3 }, diagnostics: ['output-denied'] });
    expect(open['done-t']).toEqual({ ...all['done-t'], diagnostics: ['info:ledger-only', 'output-denied'] });
    expect(open['done-t']).not.toHaveProperty('resources');
    expect(open['current-s-t']).toEqual(all['current-s-t']);
    const monitor = (await inspectMonitor(current.dir, current.options)).installs[0]!;
    expect(monitor.workers.find(worker => worker.identity?.attemptId === 'done-t')).toMatchObject({ terminal: { exitCode: 3 }, diagnostics: ['info:ledger-only', 'output-denied'] });
    expect(monitor.workers.find(worker => worker.identity?.attemptId === 'done-t')).not.toHaveProperty('resources');
    expect(monitor.runs.find(run => run.runId === 'r-done')!.tasks[0]!.lastAttempt).toMatchObject({ exitCode: 3, startedAtMs: 30_000 });
  });
  it('describes the service with one current-protocol attempt: an unanswering endpoint is unknown + diagnostic, no version fan-out', async context => {
    if (process.platform !== 'linux') context.skip('LOCAL_RUNTIME_UNSUPPORTED: authenticated runtime socket and live peer identity require Linux');
    const root = await mkdtemp(join(tmpdir(), 'deckent-monitor-')); roots.push(root);
    const current = await project(root, 'current', ['s'], ['s']); const endpoint = runtimeSocketLocation(current.layout); roots.push(join(endpoint, '..'));
    await mkdir(join(endpoint, '..'), { recursive: true, mode: 0o700 });
    let connections = 0; const sockets: Socket[] = [];
    const peer = createServer(socket => { connections++; sockets.push(socket); socket.on('error', () => undefined); socket.destroy(); });
    await new Promise<void>(done => peer.listen(endpoint, () => done())); await chmod(endpoint, 0o600);
    try {
      await expect(createConfiguredRuntimeClient(current.dir, current.options).describeService()).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_TRANSPORT' });
      // Every version in the window refuses by name, so a closed connection is not asked again in an older one.
      expect(connections).toBe(1); connections = 0;
      await expect(createConfiguredRuntimeClient(current.dir, current.options).describeService(undefined, 'current')).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_TRANSPORT' });
      expect(connections).toBe(1); connections = 0;
      const install = (await inspectMonitor(current.dir, current.options)).installs[0]!;
      expect(install.service).toEqual({ state: 'unknown', instanceId: null, processId: null, build: null });
      expect(install.diagnostics).toContain('service-unavailable:LOCAL_RUNTIME_TRANSPORT'); expect(connections).toBe(1);
    } finally { sockets.forEach(socket => socket.destroy()); await new Promise(done => peer.close(done)); }
  });
  it('v1.1: a failed attempt shows the first failing line of its recorded output, and the install map names layers, policy and memory', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-monitor-')); roots.push(root);
    const current = await project(root, 'current', ['s'], ['s'], ['output']);
    const artifacts = new FileArtifactStore({ root: await prepareProductDirectory(current.layout, 'artifacts'), maxBytes: 1_048_576 });
    const store = await openSqliteAttemptStore(current.ledger, { busyTimeoutMs: 100, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'allow', custodyProfiles);
    const identity = { scopeId: 's', runId: 'r-fail', taskId: 't', attemptId: 'fail-t', layoutRevision: 'layout', generation: 1 };
    try {
      await store.createRun({ commandId: 'create-r-fail', actor, identity: { scopeId: 's', runId: 'r-fail', layoutRevision: 'layout' }, graph, execution: fixtureExecution(graph),
        now: 10_700, policy: { schemaVersion: 2, poolId: 'p', capacity, ordering: ['t'] } });
      await store.reserveRunTasks({ commandId: 'reserve-r-fail', actor, scopeId: 's', runId: 'r-fail', expectedRevision: 0, now: 20_700, identities: [identity] });
      const claim = { owner: 'worker', request: { protocolVersion: 1 as const, identity, workspace: '/monitor-fixture-fail', argv: ['x'] } };
      await store.claimDispatch(dispatchAdmission(claim)); await grantTestLaunch(store, claim, 30_700);
      const stdout = 'lint-arch: 870 src files\n\u001b[31m✗ [unit-budget] src/surfaces/core/cli — 2025 lines > unit budget 2000\u001b[39m\ncore-memory: 0 violation(s)\n';
      await store.retainDispatchOutput(claim, await artifacts.put('s', new TextEncoder().encode(JSON.stringify({ schemaVersion: 1, identity, completeness: 'complete', stdout, stderr: '' }))));
      await store.finishDispatch(claim, { handle: 'h-fail', exitCode: 1, interrupted: false });
      const event = { schemaVersion: 1, sequence: 1, atMs: 5, kind: 'tool.call', toolId: 't1', name: 'Bash', toolClass: 'shell', target: 'npm test', detail: null };
      await store.saveWorkerEventLog({ schemaVersion: 1, identity, events: await artifacts.put('s', new TextEncoder().encode(JSON.stringify(event) + '\n')), eventCount: 1, sealedAt: 40_000 });
    } finally { store.close(); }
    const install = (await inspectMonitor(current.dir, current.options)).installs[0]!;
    const failed = install.runs.find(run => run.runId === 'r-fail')!;
    expect(failed.tasks[0]!.lastAttempt).toMatchObject({ exitCode: 1, provider: 'test-supervisor', firstFailure: '✗ [unit-budget] src/surfaces/core/cli — 2025 lines > unit budget 2000' });
    expect(failed.tasks[0]!.lastAttempt).toMatchObject({ endedAtMs: 40_000, recentEvents: [{ atMs: 5, kind: 'tool.call', summary: 'shell Bash npm test' }] });
    expect(install.runs[0]!.runId).toBe('r-fail');
    expect(install.map).toMatchObject({ memory: { available: false }, models: [], registry: { profiles: [], kinds: [] },
      policy: { grants: 3, byResourceKind: { scope: 1, attempt: 1, pool: 1 }, separationOfDuties: 0, permissionModes: [] } });
    expect(install.map!.config.map(layer => layer.layer)).toEqual(['default', 'global', 'project', 'environment']);
    expect(install.map!.config[2]).toMatchObject({ path: current.configPath, sections: ['inspection', 'layout'] });
    expect(JSON.stringify(install.map)).not.toContain(join(root, 'current-data'));
  });
});
describe('inspectMonitor content authorization (security)', () => {
  async function failedAttempt(current: Awaited<ReturnType<typeof project>>) {
    const artifacts = new FileArtifactStore({ root: await prepareProductDirectory(current.layout, 'artifacts'), maxBytes: 1_048_576 });
    const store = await openSqliteAttemptStore(current.ledger, { busyTimeoutMs: 100, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'allow', custodyProfiles);
    const identity = { scopeId: 's', runId: 'r-fail', taskId: 't', attemptId: 'fail-t', layoutRevision: 'layout', generation: 1 };
    try {
      await store.createRun({ commandId: 'create-r-fail', actor, identity: { scopeId: 's', runId: 'r-fail', layoutRevision: 'layout' }, graph, execution: fixtureExecution(graph),
        now: 10_700, policy: { schemaVersion: 2, poolId: 'p', capacity, ordering: ['t'] } });
      await store.reserveRunTasks({ commandId: 'reserve-r-fail', actor, scopeId: 's', runId: 'r-fail', expectedRevision: 0, now: 20_700, identities: [identity] });
      const claim = { owner: 'worker', request: { protocolVersion: 1 as const, identity, workspace: '/monitor-fixture-fail', argv: ['x'] } };
      await store.claimDispatch(dispatchAdmission(claim)); await grantTestLaunch(store, claim, 30_700);
      const output = await artifacts.put('s', new TextEncoder().encode(JSON.stringify({ schemaVersion: 1, identity, completeness: 'complete', stdout: '✗ [secret-rule] confidential detail', stderr: '' })));
      await store.retainDispatchOutput(claim, output); await store.finishDispatch(claim, { handle: 'h-fail', exitCode: 1, interrupted: false });
      const events = await artifacts.put('s', new TextEncoder().encode(JSON.stringify({ schemaVersion: 1, sequence: 1, atMs: 5, kind: 'tool.call', toolId: 't1', name: 'Bash',
        toolClass: 'shell', target: 'confidential', detail: null }) + '\n'));
      await store.saveWorkerEventLog({ schemaVersion: 1, identity, events, eventCount: 1, sealedAt: 40_000 });
      return { output, events };
    } finally { store.close(); }
  }
  it('security: without attempt read-output no recorded output or worker event is read; the attempt says output-denied', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-monitor-')); roots.push(root);
    const current = await project(root, 'current', ['s'], ['s']); const { output, events } = await failedAttempt(current);
    // Remove the stored bytes: any read attempt would surface as attempt-files-unavailable instead of a clean denial.
    const directory = join(await prepareProductDirectory(current.layout, 'artifacts'), createHash('sha256').update('s').digest('hex'));
    await rm(join(directory, output.digest)); await rm(join(directory, events.digest));
    const install = (await inspectMonitor(current.dir, current.options)).installs[0]!;
    const attempt = install.runs.find(run => run.runId === 'r-fail')!.tasks[0]!.lastAttempt!;
    expect(attempt).toMatchObject({ exitCode: 1, firstFailure: null, diagnostics: ['output-denied'] }); expect(attempt.recentEvents).toBeUndefined();
    expect(install.diagnostics.filter(code => code.startsWith('attempt-files-unavailable'))).toEqual([]);
    expect(JSON.stringify(install)).not.toContain('confidential');
  });
  it('security: approval summaries need the approval list decision; without it the summary text is withheld', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-monitor-')); roots.push(root);
    const insert = async (ledger: string) => {
      const record = { request: { schemaVersion: 1, approvalId: 'ap-1', scopeId: 's', runId: 'current-s', taskId: 't', requester: { id: 'r', issuer: 'test', subject: 'r' },
        actionDigest: 'a'.repeat(64), policyRevision: 'p1', summary: 'confidential approval text', createdAt: 1, expiresAt: 9_000_000_000_000 }, revision: 0, status: 'pending', decision: null,
        keyId: 'k1', mac: 'b'.repeat(64) };
      const writer = new DatabaseSync(ledger);
      writer.prepare('INSERT INTO approvals(scope_id,approval_id,subject_kind,run_id,task_id,action_digest,revision,snapshot,current) VALUES(?,?,?,?,?,?,?,?,1)')
        .run('s', 'ap-1', 'task', 'current-s', 't', 'a'.repeat(64), 0, JSON.stringify(record)); writer.close();
    };
    const hidden = await project(root, 'hidden', ['s'], ['s']); await insert(hidden.ledger);
    const withheld = (await inspectMonitor(hidden.dir, hidden.options)).installs[0]!;
    expect(withheld.approvals).toMatchObject([{ approvalId: 'ap-1', summary: '' }]); expect(withheld.diagnostics).toContain('approvals-denied:s');
    expect(JSON.stringify(withheld)).not.toContain('confidential');
    const shown = await project(root, 'shown', ['s'], ['s'], ['approvals']); await insert(shown.ledger);
    expect((await inspectMonitor(shown.dir, shown.options)).installs[0]!.approvals).toMatchObject([{ approvalId: 'ap-1', summary: 'confidential approval text' }]);
  });
  it('reads the selected Attempt’s host-observed exit and refusal audit loss only under exact read-output', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-monitor-')); roots.push(root);
    const loss = 'refusal-audit-loss';
    const run = async (name: string, extra: readonly ('output' | 'approvals' | 'runs')[], mismatch: { attemptId?: string; generation?: number } = {}) => {
      const current = await project(root, name, ['s'], ['s'], extra);
      const attemptDir = join(root, name + '-attempt'); await mkdir(attemptDir, { mode: 0o700 }); await chmod(attemptDir, 0o700);
      const identity = { scopeId: 's', runId: 'r-verify', taskId: 't', attemptId: 'verify-t', layoutRevision: 'layout', generation: 1 };
      const workspace = join(attemptDir, 'tree'), terminal = { handle: 'h', exitCode: 1, interrupted: false };
      await writeFile(join(attemptDir, 'worker.log'), [JSON.stringify({ schemaVersion: 1, sequence: 1, observedAt: 30_900, process: 'running', terminal: null, outputRecorded: false }),
        JSON.stringify({ schemaVersion: 1, sequence: 2, observedAt: 498_000, process: 'exited', terminal, outputRecorded: false })].join('\n') + '\n', { mode: 0o600 });
      await writeFile(join(attemptDir, 'worker.result'), JSON.stringify({ schemaVersion: 1, identity: { ...identity, ...mismatch },
        backend: 'native-cli-worker', provider: 'codex', workspace, process: 'exited', handle: 'h', observedAt: 498_000,
        terminal, outputRecorded: false, refusalAuditLoss: loss }), { mode: 0o600 });
      const store = await openSqliteAttemptStore(current.ledger, { busyTimeoutMs: 100, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'allow', custodyProfiles);
      try {
        await store.createRun({ commandId: 'create-r-verify', actor, identity: { scopeId: 's', runId: 'r-verify', layoutRevision: 'layout' }, graph, execution: fixtureExecution(graph),
          now: 10_800, policy: { schemaVersion: 2, poolId: 'p', capacity, ordering: ['t'] } });
        await store.reserveRunTasks({ commandId: 'reserve-r-verify', actor, scopeId: 's', runId: 'r-verify', expectedRevision: 0, now: 20_800, identities: [identity] });
        const claim = { owner: 'worker', request: { protocolVersion: 1 as const, identity, workspace, argv: ['x'] } };
        await store.claimDispatch(dispatchAdmission(claim)); await grantTestLaunch(store, claim, 30_800);
        await store.finishDispatch(claim, terminal);
      } finally { store.close(); }
      if (name === 'granted') {
        const readOutput = vi.fn(async () => true);
        const captured = await prepareMonitorInstall(await loadConfig(current.dir, current.options), current.options.env, readOutput);
        expect(JSON.stringify(captured.reading)).not.toContain(loss);
        const summary = await captured.readShown([], [identity]);
        expect(readOutput).toHaveBeenCalledExactlyOnceWith(identity);
        expect(JSON.stringify(summary)).not.toContain(loss);
        expect(summary.runs.find(row => row.snapshot.identity.runId === identity.runId)!.attempts[0]!.firstFailure).toBeNull();
      }
      const install = (await inspectMonitor(current.dir, current.options)).installs[0]!;
      expect(install.workers.find(worker => worker.identity?.attemptId === identity.attemptId)?.diagnostics).toContain('info:ledger-only');
      expect(JSON.stringify(install.workers)).not.toContain(loss);
      return install.runs.find(value => value.runId === 'r-verify')!.tasks[0]!.lastAttempt!;
    };
    const granted = await run('granted', ['output']);
    expect(granted).toMatchObject({ startedAtMs: 30_800,
      endedAtMs: process.platform === 'linux' ? 498_000 : null, endedAtSource: process.platform === 'linux' ? 'observed' : null });
    if (process.platform === 'linux') expect(granted.diagnostics).toEqual([loss]);
    else expect(granted.diagnostics ?? []).not.toContain(loss);
    // macOS has no /proc/self/fd custody: the same sidecar cannot prove a host-observed end there.
    expect(await run('denied', [])).toMatchObject({ endedAtMs: null, endedAtSource: null, diagnostics: ['output-denied'] });
    // Sidecars bound to another attempt prove nothing about this one.
    for (const [name, mismatch] of [['wrong-attempt', { attemptId: 'other-attempt' }], ['wrong-generation', { generation: 2 }]] as const) {
      const hidden = await run(name, ['output'], mismatch);
      expect(hidden).toMatchObject({ endedAtMs: null, endedAtSource: null });
      expect(hidden.diagnostics ?? []).not.toContain(loss);
    }
  });

  it.skipIf(process.platform !== 'linux')('binds selected Monitor content to each full Attempt identity when the old keys collide', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-monitor-')); roots.push(root);
    const loss = 'refusal-audit-loss';
    const first = { scopeId: 's', runId: 'a/b', taskId: 't', attemptId: 'a/a', layoutRevision: 'layout', generation: 1 };
    const second = { ...first, scopeId: 's/a', runId: 'b', attemptId: 'a' };
    // N3-8R: a recorded zero-file patch (third) and a denied or unreadable one (fourth) under the same old key, both rejected as no-change-produced.
    const third = { ...first, runId: 'z/c', attemptId: 'z/z' }, fourth = { ...first, scopeId: 's/z', runId: 'c', attemptId: 'z' };
    const scopes = [first.scopeId, second.scopeId, fourth.scopeId];
    let unreadable: { scopeId: string; digest: string } | undefined;
    const current = await project(root, 'collision', scopes, scopes, ['output', 'runs']);
    const artifacts = new FileArtifactStore({ root: await prepareProductDirectory(current.layout, 'artifacts'), maxBytes: 1_048_576 });
    const store = await openSqliteAttemptStore(current.ledger, { busyTimeoutMs: 100, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'allow', custodyProfiles);
    try {
      for (const [identity, name, createdAt, reservedAt, grantedAt, observedAt, refusalAuditLoss] of [
        [first, 'first', 10_800, 20_800, 30_800, 40_000, loss], [second, 'second', 11_800, 21_800, 31_800, 50_000, undefined],
      ] as const) {
        const { scopeId, runId, layoutRevision } = identity;
        const attemptDir = join(root, name), workspace = join(attemptDir, 'tree');
        await mkdir(attemptDir, { mode: 0o700 });
        const terminal = { handle: 'h', exitCode: 1, interrupted: false };
        await writeFile(join(attemptDir, 'worker.result'), JSON.stringify({ schemaVersion: 1, identity,
          backend: 'native-cli-worker', provider: 'codex', workspace, process: 'exited', handle: 'h', observedAt,
          terminal, outputRecorded: false, refusalAuditLoss }), { mode: 0o600 });
        await writeFile(join(attemptDir, 'worker.log'), JSON.stringify({ sequence: 1, observedAt, process: 'exited', terminal }) + '\n', { mode: 0o600 });
        await store.createRun({ commandId: 'create-' + runId, actor, identity: { scopeId, runId, layoutRevision }, graph, execution: fixtureExecution(graph),
          now: createdAt, policy: { schemaVersion: 2, poolId: 'p', capacity, ordering: ['t'] } });
        await store.reserveRunTasks({ commandId: 'reserve-' + runId, actor, scopeId, runId, expectedRevision: 0, now: reservedAt, identities: [identity] });
        const claim = { owner: 'worker', request: { protocolVersion: 1 as const, identity, workspace, argv: ['x'] } };
        await store.claimDispatch(dispatchAdmission(claim));
        await store.grantLaunch({ claim, principal: { ...custodyPrincipal, scopeIds: [scopeId] }, now: grantedAt });
        const report = { schemaVersion: 1, kind: 'native-worker-report', status: 'reported',
          report: { schemaVersion: 1, summary: name + ' report', changedFiles: [name + '.txt'], checks: [], openIssues: [] } };
        await store.retainDispatchOutput(claim, await artifacts.put(scopeId, Buffer.from(JSON.stringify({
          schemaVersion: 1, identity, completeness: 'complete', stdout: JSON.stringify(report), stderr: '',
        }))));
        await store.finishDispatch(claim, terminal);
        await store.retainDispatchPatch(claim, await artifacts.put(scopeId, Buffer.from(JSON.stringify({
          schemaVersion: 1, kind: 'workspace-patch', identity,
          source: { schemaVersion: 1, adapter: { id: 'fixture', version: 1 }, sourceFingerprint: 'a'.repeat(64) },
          baseCommit: 'b'.repeat(40), snapshotDigest: 'c'.repeat(64), exclusions: patchExclusions,
          changes: [{ path: name + '.txt', before: null, after: patchFile(Buffer.from(name), '100644') }],
        }))));
        await store.resolveRunWorkspaceCustody({ schemaVersion: 1, scopeId, runId,
          source: { schemaVersion: 1, adapter: { id: 'git', version: name === 'first' ? 2 : 1 }, sourceFingerprint: 'a'.repeat(64) }, baseRevision: 'b'.repeat(40) });
      }
      const workInput = { schemaVersion: 1 as const, task: 'Change a file', scope: { paths: ['src/**'] }, acceptance: 'A file changes',
        model: { channelId: 'fixture', modelId: 'fixture-model-1', auxiliaryModelIds: [] }, effort: 'high' as const, noChangeAllowed: false };
      for (const [identity, name, checks] of [[third, 'third', ['passed', 'not-run']], [fourth, 'fourth', ['not-run', 'not-run']]] as const) {
        const { scopeId, runId, layoutRevision } = identity;
        await store.createRun({ commandId: 'create-' + runId, actor, identity: { scopeId, runId, layoutRevision }, graph: { ...graph, schemaVersion: 3 as const,
          tasks: graph.tasks.map(task => ({ ...task, workInput })) }, execution: fixtureExecution(graph), now: 12_800, policy: { schemaVersion: 2, poolId: 'p', capacity, ordering: ['t'] } });
        await store.reserveRunTasks({ commandId: 'reserve-' + runId, actor, scopeId, runId, expectedRevision: 0, now: 22_800, identities: [identity] });
        const claim = { owner: 'worker', request: { protocolVersion: 1 as const, identity, workspace: join(root, name, 'tree'), argv: ['x'] } };
        await store.claimDispatch(dispatchAdmission(claim));
        await store.grantLaunch({ claim, principal: { ...custodyPrincipal, scopeIds: [scopeId] }, now: 32_800 });
        const report = { schemaVersion: 1, kind: 'native-worker-report', status: 'reported', report: { schemaVersion: 1, summary: name + ' report', changedFiles: [],
          checks: checks.map((outcome, index) => ({ command: `check-${index}`, outcome })), openIssues: [] } };
        await store.retainDispatchOutput(claim, await artifacts.put(scopeId, Buffer.from(JSON.stringify({ schemaVersion: 1, identity, completeness: 'complete', stdout: JSON.stringify(report), stderr: '' }))));
        await store.finishDispatch(claim, { handle: 'h-' + name, exitCode: 0, interrupted: false });
        const patch = await artifacts.put(scopeId, Buffer.from(JSON.stringify({ schemaVersion: 1, kind: 'workspace-patch', identity,
          source: { schemaVersion: 1, adapter: { id: 'fixture', version: 1 }, sourceFingerprint: 'a'.repeat(64) }, baseCommit: 'b'.repeat(40), snapshotDigest: 'c'.repeat(64),
          exclusions: patchExclusions, changes: [] })));
        await store.retainDispatchPatch(claim, patch);
        const dispatch = (await store.readDispatch(claim.request))!, run = (await store.loadRun(scopeId, runId))!;
        await store.commitTaskEvaluation({ commandId: 'evaluate-' + name, actor, expectedRevision: run.revision, dispatch, evaluation: { schemaVersion: 1, evaluationId: 'evaluate-' + name,
          identity, graphRevision: 1, attemptRevision: 1, criteria: [{ criterionId: 'verified', verdict: 'pass', evidenceIds: ['fixture'] }],
          workspaceChange: { schemaVersion: 1, patchDigest: patch.digest, changedFiles: 0 } } });
        if (identity === fourth) unreadable = { scopeId, digest: patch.digest };
      }
    } finally { store.close(); }
    // The fourth Attempt's patch bytes are gone: with read-output it is unreadable, without it denied; its own report stays readable.
    await rm(join(await prepareProductDirectory(current.layout, 'artifacts'), createHash('sha256').update(unreadable!.scopeId).digest('hex'), unreadable!.digest));

    const config = await loadConfig(current.dir, current.options);
    const permitFirst = vi.fn(async (identity: typeof first) => identity.scopeId === first.scopeId);
    const captured = await prepareMonitorInstall(config, current.options.env, permitFirst);
    const selected = await captured.readShown([first]);
    const attempt = (reading: typeof selected, identity: typeof first) => {
      const run = reading.runs.find(({ snapshot }) => snapshot.identity.scopeId === identity.scopeId && snapshot.identity.runId === identity.runId)!;
      expect(run.snapshot.bindings[0]?.identity).toEqual(identity);
      expect(run.attempts[0]?.attemptId).toBe(identity.attemptId);
      return run.attempts[0]!;
    };
    expect(permitFirst).toHaveBeenCalledExactlyOnceWith(first);
    expect(attempt(selected, first)).toMatchObject({ diagnostics: [loss], observedEndAtMs: 40_000 });
    expect.soft(attempt(selected, second).diagnostics ?? []).not.toContain(loss);
    expect.soft(attempt(selected, second).observedEndAtMs).toBeUndefined();

    const permitBoth = vi.fn(async () => true);
    const both = await (await prepareMonitorInstall(config, current.options.env, permitBoth)).readShown([first, second]);
    expect(permitBoth).toHaveBeenCalledTimes(2);
    expect(permitBoth).toHaveBeenCalledWith(first);
    expect(permitBoth).toHaveBeenCalledWith(second);
    expect.soft(attempt(both, first)).toMatchObject({ diagnostics: [loss], observedEndAtMs: 40_000 });
    expect.soft(attempt(both, second).diagnostics ?? []).not.toContain(loss);
    expect.soft(attempt(both, second).observedEndAtMs).toBe(50_000);
    expect.soft(attempt(both, first).reservedAtMs).toBe(20_800);
    expect.soft(attempt(both, second).reservedAtMs).toBe(21_800);

    const firstDelivery = { schemaVersion: 2, application: 'working-tree', commandId: 'deliver-first', state: 'delivered', commit: '1'.repeat(40), targetRef: 'refs/heads/first' };
    const secondDelivery = { schemaVersion: 2, application: 'reference-only', commandId: 'deliver-second', state: 'delivered', commit: '2'.repeat(40), targetRef: 'refs/heads/second' };
    const writer = new DatabaseSync(current.ledger);
    try {
      const insert = writer.prepare('INSERT INTO workspace_deliveries(scope_id,command_id,intent,delivered) VALUES(?,?,?,1)');
      for (const [identity, delivery] of [[first, firstDelivery], [second, secondDelivery]] as const) {
        insert.run(identity.scopeId, delivery.commandId, JSON.stringify({ command: { identity }, plan: { commit: delivery.commit, ref: delivery.targetRef } }));
      }
    } finally { writer.close(); }

    const policyPath = productResourcePath(current.layout, 'policy');
    const policy = JSON.parse(await readFile(policyPath, 'utf8')) as { grants: { id: string; scopes: string[] }[] };
    const surface = await loadMonitorSurface();
    for (const bothAllowed of [false, true]) {
      await writeFile(policyPath, JSON.stringify({ ...policy, revision: bothAllowed ? 'both' : 'first-only',
        grants: policy.grants.map(grant => grant.id === 'output' ? { ...grant, scopes: bothAllowed ? scopes : [first.scopeId] } : grant) }));
      const snapshot = await inspectMonitor(current.dir, current.options), install = snapshot.installs[0]!;
      const worker = (identity: typeof first) => install.workers.find(row => row.identity?.scopeId === identity.scopeId && row.identity.runId === identity.runId);
      const run = (identity: typeof first) => install.runs.find(row => row.scopeId === identity.scopeId && row.runId === identity.runId);
      const lastAttempt = (identity: typeof first) => run(identity)?.tasks[0]?.lastAttempt;
      const ownFirst = { ...firstDelivery, receipts: [firstDelivery] };
      const ownSecond = bothAllowed ? { ...secondDelivery, receipts: [secondDelivery] } : null;
      expect.soft(run(first)).toMatchObject({ createdAtMs: 10_800, delivery: ownFirst });
      expect.soft(run(second)).toMatchObject({ createdAtMs: 11_800, delivery: ownSecond });
      expect.soft(worker(first)?.human?.resultBrief?.runDelivery).toEqual(ownFirst);
      expect.soft(worker(second)?.human?.resultBrief?.runDelivery).toEqual(ownSecond);
      expect.soft(worker(second)).toMatchObject({ identity: second, human: { startedAtMs: 31_800, endedAtMs: bothAllowed ? 50_000 : null,
        endedAtSource: bothAllowed ? 'observed' : null,
        patch: bothAllowed ? { state: 'recorded', files: ['second.txt'] } : { state: 'denied', files: [] },
        finalReport: bothAllowed ? { status: 'reported', report: { summary: 'second report' } } : null } });
      expect.soft(worker(first)).toMatchObject({ identity: first, human: { startedAtMs: 30_800, endedAtMs: 40_000, endedAtSource: 'observed',
        patch: { state: 'recorded', files: ['first.txt'] }, finalReport: { status: 'reported', report: { summary: 'first report' } } } });
      expect.soft(worker(first)?.diagnostics).toEqual(['info:ledger-only']);
      expect.soft(worker(second)?.diagnostics).toEqual(bothAllowed ? ['info:ledger-only'] : ['info:ledger-only', 'output-denied']);
      expect.soft(lastAttempt(first)).toMatchObject({ endedAtMs: 40_000, diagnostics: [loss] });
      expect.soft(lastAttempt(second)?.endedAtMs).toBe(bothAllowed ? 50_000 : null);
      expect.soft(lastAttempt(second)?.diagnostics ?? []).toEqual(bothAllowed ? [] : ['output-denied']);
      const collidedWorkers = install.workers.filter(row => row.identity?.runId === first.runId || row.identity?.runId === second.runId);
      expect.soft(collidedWorkers.map(row => row.identity)).toEqual([second, first]);
      // N3-8R: the final worker detail keeps the zero-file sentence and the not-run count on the Attempt that recorded them.
      expect.soft(worker(third)?.human).toMatchObject({ patch: { state: 'recorded', fileCount: 0 }, resultBrief: { evaluation: { reason: 'no-change-produced' } } });
      expect.soft(worker(fourth)?.human).toMatchObject({ patch: { state: bothAllowed ? 'unavailable' : 'denied' }, resultBrief: { evaluation: { reason: 'no-change-produced' } },
        ...(bothAllowed ? { finalReport: { status: 'reported', report: { summary: 'fourth report' } } } : {}) });
      const detail = (identity: typeof first, locale: 'en' | 'tr') => surface.buildMonitorView({ ...snapshot, installs: [{ ...install, workers: [worker(identity)!] }] }, locale, true)
        .tabs.workers.flatMap(block => block.kind === 'table' ? block.rows : [])[0]!.detail().map(line => line.map(span => span.text).join('')).join('\n');
      for (const locale of ['en', 'tr'] as const) {
        const zero = t('monitor.human.verifiedNoFileChanges', { files: 0 }, locale), notRun = (count: number) => t('monitor.human.reportedChecksNotRun', { count }, locale);
        const own = detail(third, locale), other = detail(fourth, locale);
        expect.soft(own).toContain(`${zero}\n${notRun(1)}`);
        expect.soft(other).toContain(t(bothAllowed ? 'monitor.human.patchUnavailable' : 'monitor.human.patchDenied', {}, locale));
        expect.soft(other).toContain(t('task.acceptance.noChangeProduced', {}, locale));
        for (const text of [zero, notRun(1), notRun(2)]) expect.soft(other).not.toContain(text);
      }
    }
  });
});

// MONITOR-H1: retained artifacts survive finished-worker sidecar release on the real composed read path.
describe('monitor human worker evidence', () => {
  it.each([{ allowed: true, count: 0, transcript: 'sealed', noChange: false }, { allowed: true, count: 1, transcript: 'missing', noChange: false }, { allowed: true, count: 1, transcript: 'invalid', noChange: false }, { allowed: false, count: 0, transcript: 'sealed', noChange: false }, { allowed: true, count: 0, transcript: 'sealed', noChange: true }])('reads retained results/claims with $allowed / $count files / $transcript transcript', async ({ allowed, count, transcript, noChange }) => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-monitor-h1-')); roots.push(root);
    const current = await project(root, 'current', ['s'], ['s'], allowed ? ['output', 'runs'] : ['runs']);
    const input = { schemaVersion: 1 as const, task: noChange ? ['sk', 'SK'].join('-') + ' ve secret=true' : 'Fix the worker result', scope: { paths: ['src/**'] }, acceptance: 'No missing results',
      model: { channelId: 'fixture', modelId: 'fixture-model-1', auxiliaryModelIds: [] }, effort: 'high' as const, noChangeAllowed: !noChange };
    const humanGraph = { ...graph, schemaVersion: 3 as const, tasks: graph.tasks.map(task => ({ ...task, workInput: input })) };
    const identity = { scopeId: 's', runId: 'r-human', taskId: 't', attemptId: 'human-t', layoutRevision: 'layout', generation: 1 };
    const store = await openSqliteAttemptStore(current.ledger, { busyTimeoutMs: 100, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'allow', custodyProfiles);
    const artifacts = new FileArtifactStore({ root: await prepareProductDirectory(current.layout, 'artifacts'), maxBytes: 1_048_576 });
    try {
      await store.createRun({ commandId: 'create-human', actor, identity: { scopeId: 's', runId: 'r-human', layoutRevision: 'layout' }, graph: humanGraph, execution: fixtureExecution(graph), now: 10_000,
        policy: { schemaVersion: 2, poolId: 'p', capacity, ordering: ['t'] } });
      await store.reserveRunTasks({ commandId: 'reserve-human', actor, scopeId: 's', runId: 'r-human', expectedRevision: 0, now: 20_000, identities: [identity] });
      const claim = { owner: 'worker', request: { protocolVersion: 1 as const, identity, workspace: join(root, 'gone', 'workspace'), argv: ['x'] } };
      await store.claimDispatch(dispatchAdmission(claim)); await grantTestLaunch(store, claim, 30_000);
      const report = { schemaVersion: 1, kind: 'native-worker-report', status: 'reported', report: { schemaVersion: 1, summary: 'tests passed secret=private-value', changedFiles: [], checks: [{ command: 'test', outcome: 'passed', checkId: 'unit secret=private-value', role: 'acceptance' }], openIssues: [] } };
      await store.retainDispatchOutput(claim, await artifacts.put('s', Buffer.from(JSON.stringify({ schemaVersion: 1, identity, completeness: 'complete', stdout: JSON.stringify(report), stderr: '' }))));
      const events = [{ schemaVersion: 1, sequence: 1, atMs: 5, kind: 'message', role: 'assistant', excerpt: 'checked secret=private-value', textBytes: 34, thinking: false },
        { schemaVersion: 1, sequence: 2, atMs: 7, kind: 'session.ended', outcome: 'success', turns: 3, durationMs: 2000, apiDurationMs: null, costUsd: null, costBasis: null, tokens: null, permissionDenials: 0 }];
      if (transcript !== 'missing') await store.saveWorkerEventLog({ schemaVersion: 1, identity, events: await artifacts.put('s', Buffer.from(transcript === 'invalid' ? 'broken log' : events.map(e => JSON.stringify(e)).join('\n') + '\n')), eventCount: 2, sealedAt: 40_000 });
      await store.finishDispatch(claim, { handle: 'human-handle', exitCode: 0, interrupted: false });
      const patchReceipt = await artifacts.put('s', Buffer.from(JSON.stringify({ schemaVersion: 1, kind: 'workspace-patch', identity,
        source: { schemaVersion: 1, adapter: { id: 'fixture', version: 1 }, sourceFingerprint: 'a'.repeat(64) }, baseCommit: 'b'.repeat(40), snapshotDigest: 'c'.repeat(64), exclusions: patchExclusions,
        changes: count ? [{ path: 'note.txt', before: null, after: patchFile(Buffer.from('written'), '100644') }] : [] })));
      await store.retainDispatchPatch(claim, patchReceipt);
      const dispatch = (await store.readDispatch(claim.request))!, run = (await store.loadRun('s', 'r-human'))!;
      await store.commitTaskEvaluation({ commandId: 'evaluate-human', actor, expectedRevision: run.revision, dispatch,
        evaluation: { schemaVersion: 1, evaluationId: 'evaluate-human', identity, graphRevision: 1, attemptRevision: 1, criteria: [{ criterionId: 'verified', verdict: noChange ? 'pass' : 'fail', evidenceIds: ['fixture-failure'] }], ...(noChange ? { workspaceChange: { schemaVersion: 1, patchDigest: patchReceipt.digest, changedFiles: 0 } } : {}) } });
    } finally { store.close(); }
    const before = await files(current.ledger), configBefore = await readFile(current.configPath);
    const snapshot = await inspectMonitor(current.dir, current.options), install = snapshot.installs[0]!;
    const inspected = await inspectConfiguredRun(current.dir, { schemaVersion: 1, scopeId: 's', runId: 'r-human' }, current.options);
    expect(inspected.run!.tasks[0]!.taskBrief).toMatchObject({ schemaVersion: 1, task: input.task, scopePaths: ['src/**'], acceptance: input.acceptance, effort: 'high', contextRefs: [] });
    // /deliver's one read of several Runs takes the same decisions as a single one: the same recorded view (without its cost report), and nothing for a person who may not inspect.
    const { costReport: _cost, ...recorded } = inspected.run!; void _cost;
    expect(await readConfiguredDeliveryRuns(current.dir, 's', ['r-human', 'absent'], current.options)).toEqual([recorded]);
    const closed = await project(root, 'closed', ['s'], ['s'], ['output']), refusal = { code: 'POLICY_DENIED' };
    await expect(inspectConfiguredRun(closed.dir, { schemaVersion: 1, scopeId: 's', runId: 'r-human' }, closed.options)).rejects.toMatchObject(refusal);
    await expect(readConfiguredDeliveryRuns(closed.dir, 's', ['r-human'], closed.options)).rejects.toMatchObject(refusal);
    if (allowed) expect(inspected.run!.tasks[0]!.resultBrief).toMatchObject({ schemaVersion: 1, claimLabel: 'CLAIM', evaluation: { verdict: 'rejected' }, openIssues: [] });
    else expect(inspected.run!.tasks[0]).not.toHaveProperty('resultBrief');
    expect(install.workers.find(worker => worker.identity?.attemptId === identity.attemptId)!.human!.taskBrief).toEqual(inspected.run!.tasks[0]!.taskBrief);
    const config = await loadConfig(current.dir, { ...current.options, heal: false });
    for (const expected of [{ revision: inspected.run!.revision + 1, layoutRevision: inspected.run!.layoutRevision }, { revision: inspected.run!.revision, layoutRevision: 'foreign-layout' }]) {
      let outputDecisions = 0;
      const refused = await readMonitorRunResults(config, current.options.env, { scopeId: 's', runId: 'r-human' }, expected, async () => { outputDecisions++; return true; });
      expect(refused.size).toBe(0); expect(outputDecisions).toBe(0);
    }

    const humanText = (await loadMonitorSurface()).renderMonitorText(snapshot, { locale: 'tr', width: 80, ascii: true, verbose: true }); // PRE-5: worker detail is the --verbose text
    const worker = install.workers.find(w => w.identity?.attemptId === identity.attemptId)!;
    if (allowed) {
      expect(worker).toMatchObject({ human: { transcript: { state: transcript === 'invalid' ? 'unavailable' : transcript }, patch: { state: 'recorded', fileCount: count, files: count ? ['note.txt'] : [] }, finalReport: { status: 'reported' }, evaluation: 'rejected', title: input.task, titleEvidence: 'task' } });
      if (transcript === 'sealed') expect(worker).toMatchObject({ usageEvidence: 'sealed', usage: { turns: 3 } });
      else expect(worker).not.toHaveProperty('usage');
      expect(JSON.stringify(worker)).toContain('tests passed');
      expect(humanText).toContain('İşçinin beyanı'); expect(humanText).toContain('tests passed'); expect(humanText).toContain('Değerlendirme: ret');
      if (noChange) expect(humanText).toContain(input.task);
      if (noChange) expect(worker.human!.resultBrief!.evaluation.reason).toBe('no-change-produced');
      else expect(humanText).toContain(count ? 'note.txt' : 'Boş yama');
      expect(humanText).not.toContain('private-value');
      expect(JSON.stringify(worker)).not.toContain('private-value');
    } else {
      expect(worker).not.toHaveProperty('usage');
      expect(worker).toMatchObject({ human: { transcript: { state: 'denied' }, finalReport: null } });
      expect(JSON.stringify(worker)).not.toContain('tests passed');
      expect(humanText).toContain('politika izin vermedi'); expect(humanText).not.toContain('tests passed');
    }
    for (const lang of ['en', 'tr']) {
      let output = ''; const stdout = new Writable({ write(chunk, _encoding, done) { output += chunk.toString(); done(); } });
      expect(await main(['run', 'inspect', '--scope', 's', '--id', 'r-human', '--lang', lang, '--no-color'], { root: current.dir, env: current.options.env, stdout, inspectRun: inspectConfiguredRun })).toBe(0);
      expect(output).toContain(input.task); expect(output).toContain('src/**');
      if (allowed) expect(output).toContain(lang === 'en' ? "Worker's claim" : 'İşçinin beyanı');
      expect(output).not.toContain('private-value'); expect(output).not.toContain('\u001b');
    }
    unchanged(before, await files(current.ledger)); expect(await readFile(current.configPath)).toEqual(configBefore);
    await expect(stat(join(root, 'gone'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

// REVIEW 2304: real ledger/artifact + live sidecar producers, composed through the production observation and monitor paths.
describe('MONITOR-H1-R usage evidence', () => {
  const start: WorkerEvent = { schemaVersion: 1, sequence: 1, atMs: 1, kind: 'session.started', provider: 'codex', model: null, cliVersion: null };
  const tokenEvent = (amount: number | null, ended = false): WorkerEvent[] => amount === null && !ended ? [start] : [start, ended
    ? { schemaVersion: 1, sequence: 2, atMs: 2, kind: 'session.ended', outcome: 'success', turns: 2, durationMs: 1000, apiDurationMs: null,
      costUsd: amount === null ? null : amount === 0 ? 0 : amount === 987 ? 0.1234 : 0.0017, costBasis: null, tokens: amount === null ? null : { input: amount, output: amount, cacheRead: 0, cacheWrite: 0, thinking: null }, permissionDenials: 0 }
    : { schemaVersion: 1, sequence: 2, atMs: 2, kind: 'usage', tokens: { input: amount!, output: amount!, cacheRead: 0, cacheWrite: 0, thinking: null } }];
  async function evidence(sealed: readonly WorkerEvent[] | 'invalid' | 'mismatch' | 'unreadable' | 'unavailable' | null, live: readonly WorkerEvent[], finished = false) {
    const root = await mkdtemp(join(tmpdir(), 'deckent-monitor-h1-r-')); roots.push(root);
    const directory = join(root, 'attempt'); await mkdir(directory, { mode: 0o700 });
    const current = await project(root, 'current', ['s'], ['s'], ['output'], join(directory, 'workspace'));
    const identity = { scopeId: 's', runId: 'current-s', taskId: 't', attemptId: 'current-s-t', layoutRevision: 'layout', generation: 1 };
    await writeFile(join(directory, 'worker.events'), live.map(event => JSON.stringify({ receivedAt: Date.now(), event })).join('\n') + '\n', { mode: 0o600 });
    await writeFile(join(directory, 'worker.hb'), JSON.stringify({ identity, provider: 'codex', process: 'running' }), { mode: 0o600 });
    const store = await openSqliteAttemptStore(current.ledger, { busyTimeoutMs: 100, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'allow', custodyProfiles);
    const artifactRoot = await prepareProductDirectory(current.layout, 'artifacts');
    const artifacts = new FileArtifactStore({ root: artifactRoot, maxBytes: 1_048_576 });
    try {
      if (sealed !== null) {
        const events = await artifacts.put('s', Buffer.from(typeof sealed === 'string' ? 'broken log' : sealed.map(event => JSON.stringify(event)).join('\n') + '\n'));
        const record = await store.saveWorkerEventLog({ schemaVersion: 1, identity, events, eventCount: typeof sealed === 'string' ? 1 : sealed.length, sealedAt: 40_000 });
        if (sealed === 'unreadable') await rm(join(artifactRoot, createHash('sha256').update('s').digest('hex'), events.digest));
        if (sealed === 'unavailable') {
          const db = new DatabaseSync(current.ledger);
          try { db.exec('ALTER TABLE worker_event_logs RENAME TO unavailable_event_logs'); } finally { db.close(); }
        }
        if (sealed === 'mismatch') {
          const db = new DatabaseSync(current.ledger);
          try { db.prepare('UPDATE worker_event_logs SET record=? WHERE scope_id=? AND attempt_id=?').run(JSON.stringify({ ...record, identity: { ...identity, generation: 2 } }), 's', identity.attemptId); }
          finally { db.close(); }
        }
      }
      if (finished) {
        const claim = { owner: 'worker', request: { protocolVersion: 1 as const, identity, workspace: join(directory, 'workspace'), argv: ['x'] } };
        await grantTestLaunch(store, claim, 30_000); await store.finishDispatch(claim, { handle: 'usage-handle', exitCode: 0, interrupted: false });
      }
    } finally { store.close(); }
    return current;
  }
  async function workers(current: Awaited<ReturnType<typeof project>>, command: 'list' | 'watch', locale: 'en' | 'tr') {
    const out: string[] = [];
    const code = await main(['workers', command, '--scope', 's', '--verbose', '--lang', locale, ...(command === 'watch' ? ['--samples', '1'] : [])], {
      root: current.dir, env: current.options.env, initialize() {}, stdout: { write(value: string) { out.push(value); } }, stderr: { write() {} },
      inspectWorkers: inspectConfiguredWorkers,
    });
    expect(code).toBe(0); return out.join('');
  }
  it.each(['invalid', 'mismatch', 'unreadable', 'unavailable'] as const)('R1: %s sealed + differing live tokens/cost cannot fill usage (unpinned worker, EN/TR list/watch)', async sealed => {
    const current = await evidence(sealed, tokenEvent(987, true));
    const reason = sealed === 'unavailable' ? { en: 'sealed evidence unavailable', tr: 'mühürlü kanıt alınamıyor' } : { en: 'sealed log invalid', tr: 'mühürlü günlük geçersiz' };
    for (const command of ['list', 'watch'] as const) for (const locale of ['en', 'tr'] as const) {
      const text = await workers(current, command, locale);
      expect(text).toContain(reason[locale]);
      expect(text).not.toMatch(/(?:tokens? 987|987 (?:in|giriş))/); expect(text).not.toMatch(/0[.,]1234/u);
    }
    const value = (await inspectConfiguredWorkers(current.dir, { schemaVersion: 1, scopeId: 's' }, current.options)).sources[0]!.workers[0]!;
    expect(value.usageEvidence).toBe(sealed === 'unavailable' ? 'unavailable' : 'invalid');
    if (process.platform === 'linux') expect(value.files).toMatchObject({ heartbeat: { state: 'available' }, activity: { phase: 'finished' }, usage: { tokens: { input: 987 } } });
    else expect(value.files).toMatchObject({ heartbeat: { state: 'missing' }, activity: null, usage: null });
    expect(value).not.toHaveProperty('usage');
    const snapshot = await inspectMonitor(current.dir, current.options), surface = await loadMonitorSurface();
    for (const locale of ['en', 'tr'] as const) {
      const text = surface.renderMonitorText(snapshot, { locale, width: 120, ascii: true, verbose: true });
      if (sealed === 'unavailable') expect(snapshot.installs[0]).toMatchObject({ status: 'unavailable', workers: [] });
      else {
        expect(text).toContain(reason[locale]); expect(await inkDetail(snapshot, locale)).toContain(reason[locale]);
        const legacyView = { ...snapshot, installs: snapshot.installs.map(install => ({ ...install, workers: install.workers.map(worker => { const { human, ...observation } = worker; void human; return observation; }) })) };
        const detail = surface.buildMonitorView(legacyView, locale, true).tabs.workers.flatMap(block => block.kind === 'table' ? block.rows : [])[0]!.detail().flat().map(span => span.text).join('\n');
        expect(detail).toContain(reason[locale]); expect(detail).not.toMatch(/(?:tokens? 987|987 (?:in|giriş))/);
      }
      expect(text).not.toMatch(/(?:tokens? 987|987 (?:in|giriş))/); expect(text).not.toMatch(/0[.,]1234/u);
    }
  });
  async function inkDetail(snapshot: Awaited<ReturnType<typeof inspectMonitor>>, locale: 'en' | 'tr') {
    const surface = await loadMonitorSurface(); let frame = '';
    const stdout = Object.assign(new Writable({ write(chunk, _encoding, done) { if (String(chunk).trim()) frame = String(chunk); done(); } }), { isTTY: true, columns: 120, rows: 36 });
    const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
    const instance = render(createElement(surface.MonitorApp, { initial: snapshot, load: async () => snapshot, intervalMs: 60_000, locale, ascii: true,
      palette: resolveWorklinePalette('none'), errorText: () => 'unexpected monitor failure', size: { columns: 120, rows: 36 } }),
    { stdout: stdout as NodeJS.WriteStream, stdin: stdin as NodeJS.ReadStream, debug: true, exitOnCtrlC: false, patchConsole: false });
    const settle = () => new Promise(resolve => setTimeout(resolve, 30));
    try { await settle(); stdin.write('3'); await settle(); stdin.write('\r'); await settle(); return frame; }
    finally { instance.unmount(); stdin.destroy(); stdout.destroy(); }
  }
  const cases = (['live', 'sealed', 'finished-sealed'] as const).flatMap(source => [null, 0, 17].flatMap(amount => [false, true].map(ended => ({ source, amount, ended }))));
  it.for(cases)('R2: $source tokens=$amount ended=$ended through production inference → shared JSON/text/Ink detail and list/watch', async ({ source, amount, ended }, context) => {
    const current = await evidence(source === 'live' ? null : tokenEvent(amount, ended), source === 'live' ? tokenEvent(amount, ended) : tokenEvent(987, true), source === 'finished-sealed');
    if (source === 'live' && process.platform !== 'linux') {
      // The real adapter pins sidecars through Linux /proc/self/fd; never replace
      // that custody floor with a path-based read to make a platform test pass.
      const observation = (await inspectConfiguredWorkers(current.dir, { schemaVersion: 1, scopeId: 's' }, current.options)).sources[0]!.workers[0]!;
      expect(observation).toMatchObject({ usageEvidence: 'none', files: { heartbeat: { state: 'missing' }, activity: null, usage: null } });
      expect(observation).not.toHaveProperty('usage');
      const snapshot = await inspectMonitor(current.dir, current.options);
      expect(snapshot.installs[0]!.workers).toHaveLength(1);
      expect(snapshot.installs[0]!.workers[0]).toMatchObject({ usageEvidence: 'none' });
      expect(snapshot.installs[0]!.workers[0]).not.toHaveProperty('usage');
      context.skip('WORKER_SIDECAR_CUSTODY_UNAVAILABLE: live sidecars require Linux /proc/self/fd; real adapter exposes no live usage on this platform');
    }
    const snapshot = await inspectMonitor(current.dir, current.options), worker = snapshot.installs[0]!.workers[0]!, surface = await loadMonitorSurface();
    const expected = amount === null ? '—/—' : `${amount}/${amount}`;
    for (const locale of ['en', 'tr'] as const) {
      expect(surface.renderMonitorText(snapshot, { locale, width: 120, ascii: true, verbose: true })).toContain(`token${locale === 'en' ? 's' : ''} ${expected}`);
      expect(await inkDetail(snapshot, locale)).toContain(`token${locale === 'en' ? 's' : ''} ${expected}`);
      // The Ink detail renderer reads this same production snapshot; no hand-set usage flag.
      const detail = surface.buildMonitorView(snapshot, locale, true).tabs.workers.flatMap(block => block.kind === 'table' ? block.rows : [])[0]!.detail().flat().map(span => span.text).join('\n');
      expect(detail).toContain(`token${locale === 'en' ? 's' : ''} ${expected}`);
      const legacyView = { ...snapshot, installs: snapshot.installs.map(install => ({ ...install, workers: install.workers.map(worker => { const { human, ...observation } = worker; void human; return observation; }) })) };
      const legacyDetail = surface.buildMonitorView(legacyView, locale, true).tabs.workers.flatMap(block => block.kind === 'table' ? block.rows : [])[0]!.detail().flat().map(span => span.text).join('\n');
      const count = amount === null ? '—' : String(amount);
      expect(legacyDetail).toContain(locale === 'en' ? `${count} in / ${count} out tokens` : `${count} giriş / ${count} çıkış token`);
      expect(legacyDetail).not.toMatch(/(?:tokens? 987|987 (?:in|giriş))/);
      for (const command of ['list', 'watch'] as const) {
        const text = await workers(current, command, locale), count = amount === null ? '-' : String(amount);
        expect(text).toContain(locale === 'en' ? `tokens ${count} in / ${count} out` : `token ${count} giriş / ${count} çıkış`);
        expect(text).not.toMatch(/(?:tokens? 987|987 (?:in|giriş))/);
        // PRE-5: the cost reads in the locale's own form through the shared formatter (`$0.0017`, `0,0017 USD`).
        if (source !== 'live' && ended && amount !== null) { expect(text).toContain(locale === 'en' ? (amount === 0 ? '· $0 ·' : '· $0.0017 ·') : (amount === 0 ? 'maliyet 0 USD ·' : 'maliyet 0,0017 USD ·')); expect(text).not.toMatch(/0[.,]1234/u); }
      }
    }
    expect(JSON.parse(JSON.stringify(worker))).toMatchObject({ usageEvidence: source === 'live' ? 'live' : 'sealed',
      usage: { tokenUsageRecorded: amount !== null }, human: { tokenUsageRecorded: amount !== null } });
  });
});

// MONITOR-H1B RED: history artifacts must follow the finished-worker viewport, never precede it.
it('reads artifacts only for shown workers when finished history exceeds the limit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-monitor-h1b-')); roots.push(root);
  const current = await project(root, 'current', ['s'], ['s'], ['output']);
  const artifacts = new FileArtifactStore({ root: await prepareProductDirectory(current.layout, 'artifacts'), maxBytes: 1_048_576 });
  const store = await openSqliteAttemptStore(current.ledger, { busyTimeoutMs: 100, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'allow', custodyProfiles);
  try {
    await store.createExecutionPool({ schemaVersion: 1, poolId: 'history', capacity: { executionSlots: 64, inFlightSlots: 64 } });
    for (let n = 0; n < 31; n++) {
      const runId = 'history-' + n, identity = { scopeId: 's', runId, taskId: 't', attemptId: runId + '-t', layoutRevision: 'layout', generation: 1 };
      await store.createRun({ commandId: 'create-' + runId, actor, identity: { scopeId: 's', runId, layoutRevision: 'layout' }, graph, execution: fixtureExecution(graph), now: n,
        policy: { schemaVersion: 2, poolId: 'history', capacity: { executionSlots: 64, inFlightSlots: 64 }, ordering: ['t'] } });
      await store.reserveRunTasks({ commandId: 'reserve-' + runId, actor, scopeId: 's', runId, expectedRevision: 0, now: n, identities: [identity] });
      const claim = { owner: 'worker', request: { protocolVersion: 1 as const, identity, workspace: join(root, runId, 'workspace'), argv: ['x'] } };
      await store.claimDispatch(dispatchAdmission(claim)); await grantTestLaunch(store, claim, n);
      await store.retainDispatchOutput(claim, await artifacts.put('s', Buffer.from(JSON.stringify({ schemaVersion: 1, identity, completeness: 'complete', stdout: '', stderr: '' }))));
      await store.saveWorkerEventLog({ schemaVersion: 1, identity, events: await artifacts.put('s', Buffer.from('')), eventCount: 0, sealedAt: n });
      await store.finishDispatch(claim, { handle: runId, exitCode: 0, interrupted: false });
      await store.retainDispatchPatch(claim, await artifacts.put('s', Buffer.from(JSON.stringify({ schemaVersion: 1, kind: 'workspace-patch', identity,
        source: { schemaVersion: 1, adapter: { id: 'fixture', version: 1 }, sourceFingerprint: 'a'.repeat(64) }, baseCommit: 'b'.repeat(40), snapshotDigest: 'c'.repeat(64), exclusions: patchExclusions, changes: [] }))));
    }
  } finally { store.close(); }
  const reads: string[] = [], original = FileArtifactStore.reader;
  const spy = vi.spyOn(FileArtifactStore, 'reader').mockImplementation((...args) => {
    const reader = original(...args);
    return { read: async (scopeId, receipt) => { reads.push(receipt.digest); return reader.read(scopeId, receipt); } };
  });
  try {
    const install = (await inspectMonitor(current.dir, current.options)).installs[0]!;
    expect(install.workers.filter(worker => worker.terminal)).toHaveLength(20);
    expect(install.workers.find(worker => worker.identity?.attemptId === 'history-30-t')).toBeDefined();
    expect(reads).toHaveLength(20 * 3);
    expect(install.diagnostics).toContain('info:workers-finished-capped:11');
  } finally { spy.mockRestore(); }
});

// M2/M3: the delivery outlook and the failed tests on the real composed read path (ledger + artifacts + read-output gate), monitor and `run inspect`.
describe('monitor delivery outlook and failed tests (M2/M3)', () => {
  const input = { schemaVersion: 1 as const, task: 'Add the edge tests', scope: { paths: ['tests/**'] }, acceptance: 'Tests pass', model: { channelId: 'fixture', modelId: 'fixture-model-1', auxiliaryModelIds: [] } };
  const workGraph = { ...graph, schemaVersion: 3 as const, tasks: graph.tasks.map(task => ({ ...task, workInput: input })) };
  async function finished(current: Awaited<ReturnType<typeof project>>, runId: string, options: { exitCode: number; stdout?: string; patch?: boolean; accept?: boolean; work?: boolean }) {
    const identity = { scopeId: 's', runId, taskId: 't', attemptId: runId + '-t', layoutRevision: 'layout', generation: 1 };
    const store = await openSqliteAttemptStore(current.ledger, { busyTimeoutMs: 100, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'allow', custodyProfiles);
    const artifacts = new FileArtifactStore({ root: await prepareProductDirectory(current.layout, 'artifacts'), maxBytes: 1_048_576 });
    try {
      await store.createRun({ commandId: 'create-' + runId, actor, identity: { scopeId: 's', runId, layoutRevision: 'layout' }, graph: options.work === false ? graph : workGraph, execution: fixtureExecution(graph),
        now: 10_000, policy: { schemaVersion: 2, poolId: 'p', capacity, ordering: ['t'] } });
      await store.reserveRunTasks({ commandId: 'reserve-' + runId, actor, scopeId: 's', runId, expectedRevision: 0, now: 20_000, identities: [identity] });
      const claim = { owner: 'worker', request: { protocolVersion: 1 as const, identity, workspace: join(current.dir, 'gone', runId), argv: ['x'] } };
      await store.claimDispatch(dispatchAdmission(claim)); await grantTestLaunch(store, claim, 30_000);
      await store.retainDispatchOutput(claim, await artifacts.put('s', Buffer.from(JSON.stringify({ schemaVersion: 1, identity, completeness: 'complete', stdout: options.stdout ?? '', stderr: '' }))));
      const events = [{ schemaVersion: 1, sequence: 1, atMs: 5, kind: 'session.ended', outcome: 'success', turns: 8, durationMs: 59_000, apiDurationMs: null, costUsd: null, costBasis: null, tokens: null, permissionDenials: 0 }];
      await store.saveWorkerEventLog({ schemaVersion: 1, identity, events: await artifacts.put('s', Buffer.from(events.map(event => JSON.stringify(event)).join('\n') + '\n')), eventCount: 1, sealedAt: 89_000 });
      await store.finishDispatch(claim, { handle: runId, exitCode: options.exitCode, interrupted: false });
      let patchDigest = 'c'.repeat(64);
      if (options.patch) {
        const receipt = await artifacts.put('s', Buffer.from(JSON.stringify({ schemaVersion: 1, kind: 'workspace-patch', identity, source: { schemaVersion: 1, adapter: { id: 'fixture', version: 1 }, sourceFingerprint: 'a'.repeat(64) },
          baseCommit: 'b'.repeat(40), snapshotDigest: 'c'.repeat(64), exclusions: patchExclusions, changes: [{ path: 'tests/a.test.ts', before: null, after: patchFile(Buffer.from('x'), '100644') }] })));
        await store.retainDispatchPatch(claim, receipt); patchDigest = receipt.digest;
      }
      if (options.accept) {
        const dispatch = (await store.readDispatch(claim.request))!, run = (await store.loadRun('s', runId))!;
        await store.commitTaskEvaluation({ commandId: 'evaluate-' + runId, actor, expectedRevision: run.revision, dispatch,
          evaluation: { schemaVersion: 1, evaluationId: 'evaluate-' + runId, identity, graphRevision: 1, attemptRevision: 1, criteria: [{ criterionId: 'verified', verdict: 'pass', evidenceIds: ['fixture-ok'] }],
            ...(options.work === false ? {} : { workspaceChange: { schemaVersion: 1, patchDigest, changedFiles: 1 } }) } });
      }
    } finally { store.close(); }
  }
  const text = async (current: Awaited<ReturnType<typeof project>>, locale: 'en' | 'tr') => (await loadMonitorSurface()).renderMonitorText(await inspectMonitor(current.dir, current.options), { locale, width: 200, ascii: true });
  /** Every Run's expanded detail (what Enter opens in the fullscreen view), flattened to text. */
  const details = async (current: Awaited<ReturnType<typeof project>>, locale: 'en' | 'tr') => (await loadMonitorSurface()).buildMonitorView(await inspectMonitor(current.dir, current.options), locale, true).tabs.runs
    .flatMap(block => block.kind === 'table' ? block.rows : []).flatMap(row => row.detail().map(line => line.map(item => item.text).join(''))).join('\n');
  /** A ledger written before patches were retained at evaluation (the state a legacy accepted Run is in): the dispatch record has no retained patch. */
  const withoutPatchRecord = (ledger: string, runId: string) => { const db = new DatabaseSync(ledger); try { db.prepare("UPDATE dispatches SET record=json_remove(record,'$.patch') WHERE attempt_id=?").run(runId + '-t'); } finally { db.close(); } };
  async function statusText(current: Awaited<ReturnType<typeof project>>, scopeId = 's', locale = 'tr') {
    let output = '';
    const stdout = new Writable({ write(chunk, _encoding, done) { output += chunk.toString(); done(); } });
    const stdin = Object.assign(Readable.from(['/status\n', '/exit\n']), { isTTY: false });
    expect(await main(['terminal', 'session', '--scope', scopeId, '--lang', locale], { ...monitor, root: current.dir, env: current.options.env,
      stdin, stdout, async completeTerminalChat() { throw new Error('unexpected turn'); } })).toBe(0);
    return output;
  }
  it('/status reads one open job once and adds no queries as closed jobs accumulate', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-status-')); roots.push(root);
    const workspace = join(root, 'live', 'workspace');
    const current = await project(root, 'current', ['s'], ['s'], ['output', 'runs'], workspace);
    const measure = async () => {
      const all = vi.spyOn(StatementSync.prototype, 'all'), get = vi.spyOn(StatementSync.prototype, 'get');
      const prepared = vi.spyOn(DatabaseSync.prototype, 'prepare');
      try {
        expect(await statusText(current)).toContain('1 sırada');
        const count = (pattern: RegExp) => prepared.mock.calls.filter(([sql]) => pattern.test(sql)).length;
        return { reads: all.mock.calls.length + get.mock.calls.length, pages: count(/ORDER BY open DESC/iu),
          resources: count(/FROM attempt_resource_receipts/iu), intents: count(/FROM run_execution_intents/iu) };
      } finally { prepared.mockRestore(); all.mockRestore(); get.mockRestore(); }
    };
    await finished(current, 'pending', { exitCode: 0, accept: true, patch: true });
    const first = await measure();
    for (let i = 0; i < 5; i++) await finished(current, 'closed-' + i, { exitCode: 0, accept: true, work: false });
    const more = await measure();
    expect.soft(more).toEqual(first);
    expect(more).toMatchObject({ pages: 1, resources: 0, intents: 1 });
    const identity = { scopeId: 's', runId: 'current-s', taskId: 't', attemptId: 'current-s-t', layoutRevision: 'layout', generation: 1 };
    const store = await openSqliteAttemptStore(current.ledger, { busyTimeoutMs: 100, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }, 'allow', custodyProfiles);
    try { await grantTestLaunch(store, { owner: 'worker', request: { protocolVersion: 1, identity, workspace, argv: ['x'] } }, 30_000); }
    finally { store.close(); }
    const live = await monitor.inspectStatusRuns(current.dir, 's', current.options);
    expect(live.installs[0]!.workers.map(worker => worker.identity?.attemptId)).toEqual([identity.attemptId]);
    expect(scopeRunSummary(live, 's', 'tr')).toEqual(scopeRunSummary(await inspectMonitor(current.dir, current.options), 's', 'tr'));
  });
  it('/status matches the full monitor on the same mixed ledger and counts only this scope’s corrupt jobs', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-status-')); roots.push(root);
    const current = await project(root, 'current', ['s', 'second', 'hidden'], ['s', 'second'], ['output', 'runs']);
    await finished(current, 'pending', { exitCode: 0, accept: true, patch: true });
    await finished(current, 'done', { exitCode: 0, accept: true, work: false });
    await finished(current, 'bad', { exitCode: 0, accept: true, work: false });
    const db = openLedgerDatabase(current.ledger);
    try {
      db.prepare("UPDATE runs SET list_v1=NULL,snapshot=json_set(snapshot,'$.state',json(?)) WHERE scope_id='second'")
        .run(JSON.stringify({ kind: 'parked', reason: 'operator-hold', note: 'wait', since: 1, deadline: 2 }));
      db.prepare("UPDATE dispatches SET record='{}' WHERE attempt_id='bad-t'").run();
    } finally { db.close(); }
    const full = await inspectMonitor(current.dir, current.options, { schemaVersion: 1, install: 'current' });
    expect(full.installs[0]!.runs.map(run => run.state).sort()).toEqual(['accepted', 'accepted', 'parked', 'progressing']);
    for (const scopeId of ['s', 'second', 'hidden']) {
      const fast = await monitor.inspectStatusRuns(current.dir, scopeId, current.options);
      const lines = scopeRunSummary(fast, scopeId, 'tr');
      expect(lines).toEqual(scopeRunSummary(full, scopeId, 'tr'));
      expect(lines.includes('1 iş okunamadı')).toBe(scopeId === 's');
      if (scopeId === 's') expect(scopeRunSummary(fast, scopeId, 'en')).toContain('1 run not read');
    }
  });
  it('/status reads delivery afresh without reading the worker inventory or its resource receipts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-status-')); roots.push(root);
    const current = await project(root, 'current', [], ['s'], ['output', 'runs']);
    await finished(current, 'pending', { exitCode: 0, accept: true, patch: true });
    const status = async () => {
      const queries = vi.spyOn(DatabaseSync.prototype, 'prepare');
      try {
        const output = await statusText(current, 's', 'en');
        expect.soft(queries.mock.calls.filter(([sql]) => /FROM attempt_resource_receipts/iu.test(sql))).toHaveLength(0);
        return output;
      } finally { queries.mockRestore(); }
    };
    expect(await status()).toContain('1 on hold · 0 done');
    withoutPatchRecord(current.ledger, 'pending');
    expect(await status()).toContain(t('monitor.result.missing', {}, 'en'));
    const db = new DatabaseSync(current.ledger);
    try { db.prepare("UPDATE dispatches SET record='{}' WHERE attempt_id='pending-t'").run(); } finally { db.close(); }
    expect(await status()).toContain(t('monitor.result.unavailable', {}, 'en'));
  });
  it('DT-1 shape: an accepted Run whose patch was never prepared reads "accepted · patch not prepared" in the monitor and in run inspect; a retained patch reads awaiting delivery', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-monitor-m2-')); roots.push(root);
    const current = await project(root, 'current', ['s'], ['s'], ['output', 'runs']);
    await finished(current, 'dt-like', { exitCode: 0, accept: true, patch: true }); withoutPatchRecord(current.ledger, 'dt-like'); await finished(current, 'with-patch', { exitCode: 0, accept: true, patch: true }); await finished(current, 'no-work', { exitCode: 0, accept: true, work: false });
    const install = (await inspectMonitor(current.dir, current.options)).installs[0]!;
    const outlook = (runId: string) => install.runs.find(run => run.runId === runId)!;
    expect(outlook('dt-like')).toMatchObject({ state: 'accepted', deliveryOutlook: 'patch-not-prepared' });
    expect(outlook('with-patch')).toMatchObject({ state: 'accepted', deliveryOutlook: 'awaiting-delivery' });
    expect(outlook('no-work')).toMatchObject({ state: 'accepted', deliveryOutlook: 'none' });
    for (const id of ['dt-like', 'with-patch', 'no-work']) {
      const inspected = await inspectConfiguredRun(current.dir, { schemaVersion: 1, scopeId: 's', runId: id }, current.options);
      expect(inspected.run!.deliveryStatus).toBe(outlook(id).deliveryOutlook);
      expect(outlook(id).deliveryStatus).toBe(inspected.run!.deliveryStatus);
    }
    expect(outlook('dt-like').tasks[0]!.lastAttempt).toMatchObject({ closeReason: 'exit-ok', turns: 8, sessionOutcome: 'success' });
    expect(await text(current, 'en')).toContain('! dt-like · accepted · patch not prepared'); expect(await text(current, 'tr')).toContain('dt-like · kabul edildi · yama hazırlanamadı');
    expect(await details(current, 'en')).toContain('Accepted · patch not prepared: no retained patch exists'); expect(await details(current, 'tr')).toContain('Kabul edildi · yama hazırlanamadı');
    const inspected = await inspectConfiguredRun(current.dir, { schemaVersion: 1, scopeId: 's', runId: 'dt-like' }, current.options);
    expect(inspected.run!.tasks[0]!.resultBrief).toMatchObject({ deliveryOutlook: 'patch-not-prepared' });
    for (const [lang, expected] of [['en', 'Accepted · patch not prepared'], ['tr', 'Kabul edildi · yama hazırlanamadı']] as const) {
      let output = ''; const stdout = new Writable({ write(chunk, _encoding, done) { output += chunk.toString(); done(); } });
      expect(await main(['run', 'inspect', '--scope', 's', '--id', 'dt-like', '--lang', lang, '--no-color'], { root: current.dir, env: current.options.env, stdout, inspectRun: inspectConfiguredRun })).toBe(0);
      expect(output).toContain(expected);
    }
  });
  const stdout = Array.from({ length: 22 }, (_, i) => `verify-failed-test: ${JSON.stringify({ file: `tests/f${i}.test.ts`, test: `suite > case ${i}`, state: 'failed' })}`).join('\n');
  it('run inspect names the native preflight refusal only for its matching exit and readable output', async () => {
    const exit = { schemaVersion: 1, kind: 'native-coding-exit', code: 78, signal: null, outputBytes: 0, failure: 'preflight' };
    for (const allowed of [true, false]) {
      const root = await mkdtemp(join(tmpdir(), 'deckent-preflight-')); roots.push(root);
      const current = await project(root, 'current', ['s'], ['s'], allowed ? ['output', 'runs'] : ['runs']);
      await finished(current, 'probe', { exitCode: 78, stdout: JSON.stringify(exit) });
      const show = async (id: string, lang: string) => {
        let output = '';
        const stdout = new Writable({ write(chunk, _encoding, done) { output += chunk.toString(); done(); } });
        expect(await main(['run', 'inspect', '--scope', 's', '--id', id, '--lang', lang, '--no-color'], { root: current.dir, env: current.options.env, stdout, inspectRun: inspectConfiguredRun })).toBe(0);
        return output;
      };
      if (!allowed) { expect(await show('probe', 'en')).not.toContain('coding template --docker'); continue; }
      expect(await show('probe', 'en')).toMatch(/preflight.*deckent coding template --docker/u);
      expect(await show('probe', 'tr')).not.toContain('etkileri uzlaştırmaz');
      expect(await show('probe', 'tr')).toMatch(/ön denetimi.*deckent coding template --docker/u);
      await finished(current, 'version', { exitCode: 78, stdout: JSON.stringify({ ...exit, versionMismatch: true }) });
      expect(await show('version', 'tr')).toContain('sürümü profildeki sürümle birebir eşleşmiyor');
      await finished(current, 'other', { exitCode: 1, stdout: JSON.stringify(exit) });
      expect(await show('other', 'en')).not.toContain('coding template --docker');
    }
  });
  it('a failed verification attempt shows the failed-test count and the first names in the monitor and run inspect; without read-output nothing is read or shown', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-monitor-m3-')); roots.push(root);
    const current = await project(root, 'current', ['s'], ['s'], ['output', 'runs']);
    await finished(current, 'verify-failed', { exitCode: 1, stdout, work: false });
    const failed = (await inspectMonitor(current.dir, current.options)).installs[0]!.runs.find(run => run.runId === 'verify-failed')!;
    expect(failed.tasks[0]!.lastAttempt!.failedTests).toEqual({ count: 22, names: [0, 1, 2, 3, 4].map(i => `tests/f${i}.test.ts > suite > case ${i}`), truncated: true });
    expect(failed.tasks[0]!.lastAttempt).toMatchObject({ closeReason: 'exit-error', exitCode: 1 });
    expect(await details(current, 'en')).toContain('failed tests: 22 (showing 5)'); expect(await details(current, 'tr')).toContain('başarısız test: 22 (5 tanesi gösteriliyor)');
    let output = ''; const sink = new Writable({ write(chunk, _encoding, done) { output += chunk.toString(); done(); } });
    expect(await main(['run', 'inspect', '--scope', 's', '--id', 'verify-failed', '--lang', 'en', '--no-color'], { root: current.dir, env: current.options.env, stdout: sink, inspectRun: inspectConfiguredRun })).toBe(0);
    expect(output).toContain('Failed tests: 22 (first 5): tests/f0.test.ts > suite > case 0'); expect(output).not.toContain('tests/f5.test.ts');
    // Negative: the same ledger, the same output, but this principal holds no read-output grant.
    const denied = await project(await mkdtemp(join(tmpdir(), 'deckent-monitor-m3d-')).then(dir => { roots.push(dir); return dir; }), 'current', ['s'], ['s'], ['runs']);
    await finished(denied, 'verify-failed', { exitCode: 1, stdout, work: false });
    const hidden = (await inspectMonitor(denied.dir, denied.options)).installs[0]!;
    expect(hidden.runs.find(run => run.runId === 'verify-failed')!.tasks[0]!.lastAttempt).not.toHaveProperty('failedTests');
    expect(JSON.stringify(hidden)).not.toContain('suite > case'); expect(await details(denied, 'en')).not.toContain('suite > case');
    const refused = await inspectConfiguredRun(denied.dir, { schemaVersion: 1, scopeId: 's', runId: 'verify-failed' }, denied.options);
    expect(JSON.stringify(refused)).not.toContain('suite > case'); expect(refused.run!.tasks[0]!.resultBrief?.failedTests).toBeUndefined();
  });
});
