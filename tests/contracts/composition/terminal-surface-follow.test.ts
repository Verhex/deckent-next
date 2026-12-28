import { openLedgerDatabase, openLedgerSurfaceTail } from '#adapters/core/sqlite-ledger/index.js';
import { performance } from 'node:perf_hooks';
import { readFile, writeFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { arch, cpus, hostname, platform, release, tmpdir, totalmem, userInfo } from 'node:os';
import { readdirSync, readlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createConfiguredRuntimeClient } from '../../../src/index.js';
import { followLedgerSurface } from '../../../src/composition/core/monitor/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { ensureConfiguredTerminalIdentity } from '#composition/core/scoped-request/index.js';
import { createWorklineLedgerPorts } from '../support/cli-ledger-ports.js';
import { acceptSurfaceEvent, openSurfacePush, releaseSurfacePush, type SurfacePushEvent } from '#surfaces/core/terminal-kit/index.js';
import { clearConfigCache, productResourcePath, t } from '#platform/index.js';
import { mountWorkline, settle, until, WORKLINE_TEST_LABELS } from '../support/workline-harness.js';
import { fixtureDockerRegistry } from '../support/execution-registry.js';
import { startTestRuntimeService, stopTestRuntimeService, stopTestRuntimeServices } from '../support/runtime-service.js';
import { latencySample, readLatencyClock, summarizeLatency } from '../support/latency-metrics.js';
import { isRuntimeServiceBoundedResultOperation, sealApproval, RUNTIME_SERVICE_SCHEMA_VERSION, SURFACE_SUBSCRIPTION_KINDS, SurfaceJournal, followSurfaceSubscription, type SurfaceSubscriberPorts, type SurfaceSubscriptionEvent } from '#engine/index.js';
import { openLocalIntegrityAuthority, followLocalRuntime, prepareRuntimeSocket, requestLocalRuntime, type LocalRuntimeSocketOptions } from '#adapters/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';

beforeEach(context => { if (process.platform === 'win32') context.skip('Local OS identity requires POSIX UID'); });
const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); await stopTestRuntimeServices(); clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

const graph = { schemaVersion: 2 as const, revision: 1, tasks: [{ id: 't', kind: 'selected', dependencies: [], acceptanceCriteria: ['exit'] }],
  criterionDefinitions: [{ id: 'exit', version: 1, description: 'Accept zero exit', evaluator: { id: 'process-exit', version: 1 }, parameters: { acceptedExitCodes: [0] } }] };

async function project(initializeIdentity = true) {
  const root = await mkdtemp(join(tmpdir(), 'dk-s18b-')); roots.push(root);
  const folder = join(root, 'project'); const data = join(root, 'data');
  await mkdir(join(folder, '.deckent'), { recursive: true });
  const env = { HOME: join(root, 'home'), USERPROFILE: join(root, 'home') };
  const principals = [{ issuer: hostname(), subject: String(userInfo().uid) }];
  await writeFile(join(folder, '.deckent/config.json'), JSON.stringify({ layout: { root: data }, inspection: { workers: { heartbeatMs: 100 } }, admission: {
    poolId: 'p', executionSlots: 1, inFlightSlots: 1, ordering: 'input-order', registry: fixtureDockerRegistry(['selected']),
  }, cancellation: { maxConcurrentDeliveries: 1, recoveryPageSize: 1, maxAttempts: 1, retryDelayMs: 1, claimTtlMs: 10 },
  cancellationRuntime: { scopeIds: ['s'], pollIntervalMs: 1000, failureBackoffMs: 1000 }, service: {
    inputMaxBytes: 65536, responseMaxBytes: 65536, maxConnections: 4, maxConcurrentRequests: 2, maxConcurrentExecutions: 1, headerTimeoutMs: 1000, shutdownGraceMs: 1000,
  } }));
  const opened = await openConfiguredAttemptStore(folder, { env });
  await opened.store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 1 } });
  await writeFile(productResourcePath(opened.layout, 'policy'), JSON.stringify({ schemaVersion: 1, revision: 'allow', restrictions: [], grants: [
    { id: 'run', effect: 'allow', actions: ['create', 'inspect', 'reserve'], scopes: ['s'], principals, resource: { kind: 'run', ids: 'all' } },
    { id: 'pool', effect: 'allow', actions: ['use'], scopes: ['s'], principals, resource: { kind: 'pool', ids: ['p'] } },
    { id: 'output', effect: 'allow', actions: ['read-output'], scopes: ['s'], principals, resource: { kind: 'attempt', ids: 'all' } },
    { id: 'approval', effect: 'allow', actions: ['inspect'], scopes: ['s'], principals, resource: { kind: 'approval', ids: ['s'] } },
    { id: 'scope', effect: 'allow', actions: ['inspect'], scopes: ['s'], principals, resource: { kind: 'scope', ids: ['s'] } },
  ] }), { mode: 0o600 });
  const ledger = opened.path;
  opened.store.close();
  if (initializeIdentity) await ensureConfiguredTerminalIdentity(folder, 's', { env });
  return { folder, env, ledger, policy: productResourcePath(opened.layout, 'policy') };
}

async function openedFollow(folder: string, env: NodeJS.ProcessEnv) {
  const controller = new AbortController();
  let ready!: () => void;
  const opened = new Promise<void>(resolve => { ready = resolve; });
  const iterator = followLedgerSurface(folder, 's', { env }, controller.signal, ready)[Symbol.asyncIterator]();
  const start = await iterator.next();
  expect(start.value).toEqual({ control: 'start', scopeId: 's', cursors: { approval: 0, run: 0, worker: 0 } });
  await opened;
  const first = iterator.next();
  return { controller, iterator, first };
}

it('a quiet follow does not read the ledger rows or the authorization again at every beat, and still meets a commit within one', async () => {
  const f = await project(), live = await openedFollow(f.folder, f.env), db = openLedgerDatabase(f.ledger);
  try {
    await settle(500); const all = vi.spyOn(StatementSync.prototype, 'all'); await settle(2500); const reads = all.mock.calls.length; all.mockRestore();
    expect(reads).toBeLessThanOrEqual(12); // 25 beats of three tables before
    const at = performance.now(); db.prepare('INSERT INTO approval_outbox(scope_id,approval_id,revision,snapshot) VALUES(?,?,?,?)').run('s', 'a1', 0, '{}');
    expect((await live.first).value).toMatchObject({ kind: 'approval', id: 'a1' }); expect(performance.now() - at).toBeLessThan(1000);
    // What changed after the access was taken back is never published, however long the reader had been quiet.
    const next = live.iterator.next(); await settle(500); const policy = JSON.parse(await readFile(f.policy, 'utf8')); policy.grants = []; await writeFile(f.policy, JSON.stringify(policy), { mode: 0o600 });
    db.prepare('INSERT INTO approval_outbox(scope_id,approval_id,revision,snapshot) VALUES(?,?,?,?)').run('s', 'a2', 0, '{}');
    expect((await next).value).toMatchObject({ access: 'denied', stopped: true });
  } finally { live.controller.abort(); db.close(); await live.iterator.return?.(); }
});

it('binds the production follow to the ledger publications and skips another scope', async () => {
  const f = await project();
  const followEvents = (signal: AbortSignal) => followLedgerSurface(f.folder, 's', { env: f.env }, signal);
  const ports = createWorklineLedgerPorts({ root: f.folder, scopeId: 's', options: { env: f.env },
    async inspectWorkers() { throw new Error('unused'); }, async inspectRun() { return null; }, followEvents });
  expect(typeof ports?.followEvents).toBe('function');
  const live = await openedFollow(f.folder, f.env);
  const db = openLedgerDatabase(f.ledger);
  try {
    db.prepare('INSERT INTO approval_outbox(scope_id,approval_id,revision,snapshot) VALUES(?,?,?,?)').run('other', 'foreign', 0, '{}');
    db.prepare('INSERT INTO approval_outbox(scope_id,approval_id,revision,snapshot) VALUES(?,?,?,?)').run('s', 'a1', 0, '{}');
    const approval = await live.first;
    expect(approval.value).toMatchObject({ kind: 'approval', scopeId: 's', sequence: 1, id: 'a1', text: 'approval:a1' });
    db.prepare('INSERT INTO worker_event_logs(scope_id,attempt_id,record) VALUES(?,?,?)').run('s', 'attempt-1', '{}');
    db.prepare('INSERT INTO runs(scope_id,run_id,revision,snapshot,policy) VALUES(?,?,?,?,?)').run('s', 'run-1', 1, '{}', '{}');
    const worker = await live.iterator.next();
    const run = await live.iterator.next();
    expect(worker.value).toMatchObject({ kind: 'worker', scopeId: 's', sequence: 1, id: 'attempt-1' });
    expect(run.value).toMatchObject({ kind: 'run', scopeId: 's', sequence: 1, id: 'run-1' });
    db.prepare('UPDATE runs SET list_v1=NULL,revision=? WHERE scope_id=? AND run_id=?').run(4, 's', 'run-1');
    const jumped = await live.iterator.next();
    expect(jumped.value).toMatchObject({ kind: 'run', sequence: 4, id: 'run-1' });
    // D8 F8: a dispatch (the worker's slot) and its launch grant are worker changes although the run revision stays.
    db.prepare('INSERT INTO dispatches(scope_id,attempt_id,record) VALUES(?,?,?)').run('other', 'foreign-dispatch', '{"launch":"pending","terminal":null}');
    db.prepare('INSERT INTO dispatches(scope_id,attempt_id,record) VALUES(?,?,?)').run('s', 'attempt-2', '{"launch":"pending","terminal":null}');
    expect((await live.iterator.next()).value).toMatchObject({ kind: 'worker', scopeId: 's', sequence: 2, id: 'attempt-2' });
    db.prepare('UPDATE dispatches SET record=? WHERE scope_id=? AND attempt_id=?').run('{"launch":"granted","terminal":null}', 's', 'attempt-2');
    expect((await live.iterator.next()).value).toMatchObject({ kind: 'worker', scopeId: 's', sequence: 3, id: 'attempt-2' });
    // REVIEW-11 #3: a recorded end is published once and leaves the open set; D8-R 1.6: a delivery's claim and finish are run changes.
    db.prepare('UPDATE dispatches SET record=? WHERE scope_id=? AND attempt_id=?').run('{"launch":"granted","terminal":{}}', 's', 'attempt-2');
    expect((await live.iterator.next()).value).toMatchObject({ kind: 'worker', sequence: 4, id: 'attempt-2' });
    const intent = JSON.stringify({ command: { identity: { runId: 'run-1' } } });
    db.prepare('INSERT INTO workspace_deliveries(scope_id,command_id,intent,delivered) VALUES(?,?,?,0)').run('s', 'deliver-1', intent);
    expect((await live.iterator.next()).value).toMatchObject({ kind: 'run', sequence: 5, id: 'run-1' });
    db.prepare('UPDATE workspace_deliveries SET delivered=1 WHERE scope_id=? AND command_id=?').run('s', 'deliver-1');
    expect((await live.iterator.next()).value).toMatchObject({ kind: 'run', sequence: 6, id: 'run-1' });
    // REVIEW-12 #3: a quiet scope's reader is bounded by the table's tip and moves past another scope's new rows (never walks them again).
    const quiet = openLedgerSurfaceTail(f.ledger, (await loadComposedConfig(f.folder, { env: f.env, heal: false })).storage.sqlite, 'quiet', ['worker']), all = vi.spyOn(StatementSync.prototype, 'all');
    quiet.read(); db.prepare('INSERT INTO dispatches(scope_id,attempt_id,record) VALUES(?,?,?)').run('other', 'busy-1', '{"launch":"pending","terminal":null}'); quiet.read(); quiet.read(); quiet.close();
    const ranges = all.mock.calls.filter(call => call[0] === 'quiet' && call.length === 3).map(call => [Number(call[1]), Number(call[2])]); all.mockRestore();
    expect(ranges).toHaveLength(3); expect(ranges[1]![1]).toBeGreaterThan(ranges[0]![1]); expect(ranges[2]).toEqual([ranges[1]![1], ranges[1]![1]]);
  } finally { db.close(); live.controller.abort(); await live.iterator.return(); }
});

async function openDesktopReader(socket: LocalRuntimeSocketOptions, folder: string) {
  const read = (operation: 'describeService' | 'listProjects' | 'inspectWorkers' | 'listRuns' | 'inspectRun', input: unknown) =>
    requestLocalRuntime(socket, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: operation, operation, channel: 'desktop', input,
      ...(isRuntimeServiceBoundedResultOperation(operation) ? { delivery: { maxResultBytes: 4096 } } : {}) });
  await expect(read('describeService', {})).resolves.toMatchObject({ ok: true, result: { limits: { responseMaxBytes: socket.responseMaxBytes,
    headerTimeoutMs: socket.headerTimeoutMs, responseTimeoutMs: socket.responseTimeoutMs } } });
  await expect(read('listProjects', {})).resolves.toMatchObject({ ok: true, result: { schemaVersion: 1, hidden: 0,
    projects: [{ current: true, root: folder, name: 'project', scopeId: null }] } });
  await expect(read('inspectWorkers', { schemaVersion: 1, scopeId: 's' })).resolves.toMatchObject({ ok: true,
    result: { scopeId: 's', control: 'observe-only', sources: [{ id: 'current', scopeId: 's', status: 'available', workers: [] }] } });
  return read;
}

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] the production follow sees a run the runtime service committed, in process and over the v33 Desktop subscription', async () => {
  const f = await project();
  await ensureConfiguredTerminalIdentity(f.folder, 's', { env: f.env });
  let service: Awaited<ReturnType<typeof startTestRuntimeService>> | undefined = await startTestRuntimeService(f.folder, f.env);
  const client = createConfiguredRuntimeClient(f.folder, { env: f.env }), socket = await serviceSocket(f.folder, f.env);
  const live = await openedFollow(f.folder, f.env), opened: AbortController[] = [];
  const subscribe = (requestId: string, position: string | null) => {
    const controller = new AbortController(), events: SurfaceSubscriptionEvent[] = []; opened.push(controller);
    const done = followLocalRuntime(socket, followRequest(requestId, position), batch => events.push(...batch), controller.signal); done.catch(() => undefined);
    return { controller, events, done };
  };
  try {
    const desktopRead = await openDesktopReader(socket, f.folder);
    const query = { schemaVersion: 1, scopeId: 's', filter: 'attention', after: null, limit: 1 } as const;
    await expect(desktopRead('listRuns', query)).resolves.toMatchObject({ ok: true, result: { total: 0, runs: [], nextAfter: null, truncated: false } });
    await expect(desktopRead('listRuns', { ...query, scopeId: 'foreign' })).resolves.toMatchObject({ ok: false });
    await expect(desktopRead('listRuns', { ...query, limit: 65 })).resolves.toMatchObject({ ok: false, error: { code: 'RUN_LIST_LIMIT' } });
    // The configured share is maxConnections 4 - maxConcurrentRequests 2 = 2 subscriptions; a third is refused by name.
    const first = subscribe('follow-1', null), second = subscribe('follow-2', null);
    await vi.waitFor(() => { expect(first.events[0]).toMatchObject({ type: 'snapshot', reason: 'start', items: { run: [] } }); expect(second.events).toHaveLength(1); });
    await expect(subscribe('follow-3', null).done).resolves.toMatchObject({ ok: false, error: { code: 'RUNTIME_SERVICE_SUBSCRIPTIONS_FULL', params: { limit: 2 } } });
    // The desktop label may not create a run (closed allow list); the terminal's short request still completes while both subscriptions are held.
    await expect(requestLocalRuntime(socket, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'desktop-create', operation: 'createRun', channel: 'desktop',
      input: { schemaVersion: 1, commandId: 'desktop-create', scopeId: 's', runId: 'desktop-run', graph } })).resolves
      .toMatchObject({ ok: false, error: { code: 'RUNTIME_SERVICE_CHANNEL_REFUSED', params: { operation: 'createRun', channel: 'desktop' } } });
    await client.createRun({ schemaVersion: 1, commandId: 'create', scopeId: 's', runId: 'r', graph });
    const event = await live.first;
    expect(event.value).toMatchObject({ kind: 'run', scopeId: 's', id: 'r', sequence: 1, text: 'run:r' });
    await vi.waitFor(() => expect(first.events.find(item => item.type === 'change')).toMatchObject({ type: 'change', kind: 'run', id: 'r' }));
    const position = (first.events.find(item => item.type === 'change') as { position: string }).position;
    // A reconnect from the last position resumes there; a stale one (another instance) is an explicit gap with a fresh snapshot. A closed
    // subscription frees its slot at its next heartbeat write, so a reconnect is retried while the share is still full.
    first.controller.abort();
    const firstOf = (requestId: string, from: string) => new Promise<unknown>(resolve => {
      const controller = new AbortController(); opened.push(controller);
      followLocalRuntime(socket, followRequest(requestId, from), batch => { resolve(batch[0]); controller.abort(); }, controller.signal).then(resolve, () => undefined);
    });
    const reopened = (requestId: string, from: string) => vi.waitFor(async () => { const value = await firstOf(requestId, from); expect(value).toHaveProperty('type'); return value; }, { timeout: 5000 });
    expect(await reopened('follow-4', position)).toEqual({ type: 'resumed', position });
    expect(await reopened('follow-5', `${'0'.repeat(32)}${position.slice(32)}`)).toMatchObject({ type: 'snapshot', reason: 'gap', items: { run: ['r'] } });
    const db = openLedgerDatabase(f.ledger);
    try {
      const config = await loadComposedConfig(f.folder, { env: f.env, heal: false });
      const integrity = await openLocalIntegrityAuthority(config.productLayout, config.approvals.keyFile, true);
      const record = sealApproval({ request: { schemaVersion: 1, approvalId: 'card', scopeId: 's', runId: 'r', taskId: 't',
        requester: { id: 'operator', issuer: 'test', subject: 'operator' }, actionDigest: 'a'.repeat(64), policyRevision: 'allow',
        summary: 'Check task', createdAt: Date.now(), expiresAt: Date.now() + 60000 }, status: 'pending', revision: 0, decision: null }, integrity);
      db.prepare("INSERT INTO approvals VALUES('s','card','task','r','t',?,0,?,1)").run(record.request.actionDigest, JSON.stringify(record));
      await expect(desktopRead('listRuns', query)).resolves.toMatchObject({ ok: true, result: {
        total: 1, runs: [{ runId: 'r', blocker: 'awaiting-approval' }], unreadable: { approvals: 0 } } });
      const mac = (record.mac[0] === 'a' ? 'b' : 'a') + record.mac.slice(1);
      db.prepare("UPDATE approvals SET snapshot=? WHERE approval_id='card'").run(JSON.stringify({ ...record, mac }));
      await expect(desktopRead('listRuns', query)).resolves.toMatchObject({ ok: true, result: {
        total: 0, runs: [], unreadable: { approvals: 1 } } });
      db.exec("DELETE FROM approvals WHERE approval_id='card'");
      const base = db.prepare("SELECT snapshot,policy FROM runs WHERE scope_id='s' AND run_id='r'").get()!;
      const add = (runId: string, kind: string, scopeId = 's') => {
        const snapshot = JSON.parse(String(base.snapshot));
        Object.assign(snapshot.identity, { scopeId, runId });
        if (kind === 'parked') snapshot.state = { kind, reason: 'operator-hold', note: 'private-note', since: 1, deadline: 2 };
        if (kind === 'uncertain') { snapshot.cancelRequested = true; snapshot.progress[0].unresolvedEffects = true; }
        if (kind === 'cancelled' || kind === 'failed') {
          snapshot.state = { kind: 'terminal', outcome: kind, reason: 'operator-close' };
          snapshot.progress[0].phase = kind;
        }
        db.prepare('INSERT INTO runs(scope_id,run_id,revision,snapshot,policy) VALUES(?,?,?,?,?)').run(scopeId, runId, snapshot.revision, JSON.stringify(snapshot), base.policy);
      };
      add('old', 'blocked'); add('failed', 'failed'); add('held', 'parked'); add('uncertain', 'uncertain'); add('hidden', 'blocked', 'foreign');
      for (let index = 0; index < 65; index++) add('new-' + index, 'cancelled');
      const cursor = (await client.listRuns(query)).nextAfter!;
      expect(cursor).toMatchObject({ scopeId: 's', filter: 'attention', section: 'open', runId: 'uncertain', openSet: expect.stringMatching(/^[a-f0-9]{64}$/) });
      const row = { runId: 'uncertain', revision: 0, state: 'waiting', blocker: 'cancellation-pending', unresolvedEffects: true };
      const page = await desktopRead('listRuns', query);
      expect(page).toMatchObject({ ok: true, result: { total: 4, runs: [row], truncated: true, nextAfter: cursor } });
      const rest = await desktopRead('listRuns', { ...query, after: cursor, limit: 3 });
      expect(rest).toMatchObject({ ok: true, result: { total: 4, runs: [{ runId: 'held', state: 'parked' },
        { runId: 'old', state: 'blocked', blocker: 'not-admitted' }, { runId: 'failed', state: 'failed' }], truncated: false, nextAfter: null } });
      expect(JSON.stringify([page, rest])).not.toMatch(/private-note|hidden|graph|profile|acceptanceCriteria/);
      await expect(desktopRead('listRuns', { ...query, filter: 'all', limit: 5 })).resolves.toMatchObject({ ok: true, result: { total: 70,
        runs: [{ runId: 'uncertain' }, { runId: 'held' }, { runId: 'old' }, { runId: 'r' }, { runId: 'new-64' }] } });
      const terminal = (await client.listRuns({ ...query, filter: 'all', limit: 5 })).nextAfter!;
      await expect(client.listRuns({ ...query, filter: 'all', limit: 64, after: terminal })).resolves
        .toMatchObject({ total: 70, nextAfter: expect.objectContaining({ section: 'terminal' }), truncated: true });
      for (const edit of [{ section: 'terminal', runId: 'failed' }, { runId: 'missing' }, { runId: 'held' }, { openSet: '0'.repeat(64) }])
        await expect(desktopRead('listRuns', { ...query, after: { ...cursor, ...edit } })).resolves.toMatchObject({ ok: false, error: { code: 'RUN_LIST_CURSOR_INVALID' } });
      await expect(requestLocalRuntime(socket, { schemaVersion: 35, requestId: 'short', operation: 'listRuns', channel: 'desktop', input: query,
        delivery: { maxResultBytes: 1 } })).resolves.toMatchObject({ ok: false, error: { code: 'RUNTIME_SERVICE_RESPONSE_LIMIT' } });
      const saved = await readFile(f.policy);
      await changePolicy(f, policy => { policy.grants = policy.grants.filter(grant => grant.id !== 'scope'); });
      await expect(desktopRead('listRuns', query)).resolves.toMatchObject({ ok: false, error: { code: 'POLICY_DENIED' } });
      await writeFile(f.policy, saved);
      await changePolicy(f, policy => { policy.grants.find(grant => grant.id === 'run')!.resource.ids = ['old']; });
      await expect(desktopRead('listRuns', query)).resolves.toMatchObject({ ok: true, result: { total: 1, runs: [{ runId: 'old' }], nextAfter: null } });
      await expect(desktopRead('listRuns', { ...query, after: cursor })).resolves.toMatchObject({ ok: false });
      await writeFile(f.policy, saved);
      for (const effect of ['deny', 'require-approval']) {
        await changePolicy(f, policy => {
          policy.grants.push({ ...policy.grants.find(grant => grant.id === 'run')!, id: 'exception', effect,
            actions: ['inspect'], resource: { kind: 'run', ids: ['uncertain', 'failed', '0'] } });
        });
        await expect(desktopRead('inspectRun', { schemaVersion: 1, scopeId: 's', runId: 'uncertain' })).resolves.toMatchObject({
          ok: false, error: { code: effect === 'deny' ? 'POLICY_DENIED' : 'POLICY_APPROVAL_UNSUPPORTED' },
        });
        await expect(desktopRead('listRuns', { ...query, limit: 5 })).resolves.toMatchObject({ ok: true,
          result: { total: 2, runs: [{ runId: 'held' }, { runId: 'old' }], truncated: false } });
        await writeFile(f.policy, saved);
      }
      const second = (await client.listRuns({ ...query, limit: 2 })).nextAfter!;
      db.exec(`UPDATE runs SET list_v1=NULL,snapshot=json_set((SELECT snapshot FROM runs WHERE run_id='failed'),'$.identity.runId','uncertain') WHERE run_id='uncertain'`);
      // Closing a shown Run (including the anchor) cannot repeat it in history or hide an unseen close.
      for (const after of [cursor, second]) {
        const rest = await client.listRuns({ ...query, after, limit: 5 });
        expect(rest.runs.map(row => row.runId)).toEqual(after === cursor ? ['held', 'old', 'failed'] : ['old', 'failed']);
        expect(rest.nextAfter).toBeNull();
      }
      await changePolicy(f, policy => { policy.grants.find(grant => grant.id === 'run')!.resource.ids = ['held', 'old']; });
      await expect(desktopRead('listRuns', { ...query, after: second })).resolves.toMatchObject({ ok: false, error: { code: 'RUN_LIST_CURSOR_STALE' } });
      await writeFile(f.policy, saved);
      db.exec("DROP INDEX runs_terminal; DROP INDEX runs_terminal_attention");
      await expect(client.listRuns({ ...query, limit: 5 })).resolves.toMatchObject({ total: 4, workers: 'complete',
        runs: [{ runId: 'held' }, { runId: 'old' }, { runId: 'uncertain' }, { runId: 'failed' }] });
      // A cursor fixes insertion order, not the membership or rank of earlier rows.
      const beforeDamage = await client.listRuns({ ...query, limit: 3 });
      expect(beforeDamage.nextAfter).not.toBeNull();
      db.exec("UPDATE runs SET list_v1=NULL,snapshot='{}' WHERE run_id IN ('held','old','uncertain')");
      for (const after of [beforeDamage.nextAfter, null]) {
        await expect(client.listRuns({ ...query, after })).resolves.toMatchObject({
          total: 1, runs: [{ runId: 'failed' }], nextAfter: null, unreadable: { runs: 3 },
        });
      }
    } finally { db.close(); }
    // The opened source is the company and ledger as resolved now, never the scope name alone: pointed at another ledger, the same scope
    // gets that ledger's snapshot (no id of the old one) and the old position is a gap. With no subscriber left, that source is closed and
    // dropped: no handle on its ledger stays open, and its last position is an explicit gap on reconnect.
    const other = await project(), data = join(dirname(other.folder), 'data'), configPath = join(f.folder, '.deckent/config.json');
    const moved = JSON.parse(await readFile(configPath, 'utf8')); moved.layout.root = data; await writeFile(configPath, JSON.stringify(moved));
    await ensureConfiguredTerminalIdentity(f.folder, 's', { env: f.env });
    const switched = await reopened('follow-6', position) as { position: string };
    expect(switched).toMatchObject({ type: 'snapshot', reason: 'gap', items: { run: [] } });
    const handles = () => readdirSync('/proc/self/fd').flatMap(fd => { try { return [readlinkSync(`/proc/self/fd/${fd}`)]; } catch { return []; } }).filter(link => link.startsWith(data));
    await vi.waitFor(() => expect(handles()).toEqual([]), { timeout: 5000 });
    expect(await reopened('follow-7', switched.position)).toMatchObject({ type: 'snapshot', reason: 'gap', items: { run: [] } });
    // The subscription still held on the earlier source is refused at its next heartbeat rather than reading the new ledger as the old.
    await expect(second.done).resolves.toMatchObject({ ok: true, result: { end: 'denied', position: null } });
    // Shutdown does not wait for a subscription: a held one ends with `stopping` and its position.
    const held = subscribe('follow-8', null);
    await vi.waitFor(() => expect(held.events[0]).toMatchObject({ type: 'snapshot', reason: 'start' }));
    expect(handles().length).toBeGreaterThan(0);
    await stopTestRuntimeService(service); service = undefined;
    await expect(held.done).resolves.toMatchObject({ ok: true, result: { end: 'stopping' } });
    // A configured response size too small for even an empty snapshot ends the subscription with the typed capacity failure, never `stopping`.
    const small = JSON.parse(await readFile(configPath, 'utf8')); small.service.responseMaxBytes = 256; await writeFile(configPath, JSON.stringify(small));
    service = await startTestRuntimeService(f.folder, f.env);
    await expect(followLocalRuntime(await serviceSocket(f.folder, f.env), followRequest('small', null), () => undefined)).resolves
      .toMatchObject({ ok: false, error: { code: 'RUNTIME_SERVICE_RESPONSE_LIMIT' } });
  } finally { for (const controller of opened) controller.abort(); live.controller.abort(); await live.iterator.return(); await stopTestRuntimeService(service); }
});

it.skipIf(process.platform !== 'linux' || !process.env['S18B_LATENCY_OUTPUT'])('measures event production to surface on an isolated runtime', async () => {
  const output = process.env['S18B_LATENCY_OUTPUT'];
  if (!output) return;
  const f = await project();
  await ensureConfiguredTerminalIdentity(f.folder, 's', { env: f.env });
  const service = await startTestRuntimeService(f.folder, f.env);
  const client = createConfiguredRuntimeClient(f.folder, { env: f.env });
  const live = await openedFollow(f.folder, f.env);
  const warmup = 5;
  const expected = 50;
  const samples = [];
  let state = openSurfacePush();
  let pending = live.first;
  try {
    for (let n = 1; n <= warmup + expected; n += 1) {
      const now = () => performance.now();
      const start = readLatencyClock(now);
      await client.createRun({ schemaVersion: 1, commandId: `c${n}`, scopeId: 's', runId: `r${n}`, graph });
      const got = await pending;
      if (n < warmup + expected) pending = live.iterator.next();
      const event = got.value as SurfacePushEvent;
      const step = acceptSurfaceEvent(state, event, 's', 5);
      if (step.status === 'applied') state = releaseSurfacePush(step.state);
      else throw new Error(`S18B_MEASURE_STEP_${step.status}`);
      const sample = latencySample(start, readLatencyClock(now));
      if (n > warmup) samples.push(sample);
    }
  } finally { live.controller.abort(); await live.iterator.return(); await stopTestRuntimeService(service); }
  const summary = summarizeLatency(samples, expected);
  const report = {
    schemaVersion: 1, metric: 'eventToSurface', status: summary.status, samples: summary.samples, invalid: summary.invalid,
    missing: summary.missing, p50Ms: summary.p50Ms, p95Ms: summary.p95Ms,
    environment: { node: process.version, platform: platform(), arch: arch(), osRelease: release(), cpu: cpus()[0]?.model ?? 'unknown',
      logicalCpus: cpus().length, memoryBytes: totalmem(), runtime: 'isolated local runtime service (temp project, not the live install)',
      model: 'not called; the event is a run row committed by the service', tty: 'none (acceptSurfaceEvent, no screen)',
      maxWorkers: process.env['VITEST_MAX_FORKS'] ?? 'unknown', CI: process.env['CI'] ?? null },
    workload: { id: 'S18B-runtime-run-create-v1', samples: expected, warmup, scopeId: 's' },
    clock: 'node:perf_hooks performance.now; from createRun call to acceptSurfaceEvent',
    percentile: 'S00 nearest rank via summarizeLatency; warmup excluded',
    target: { eventToHumanSurfaceP95Ms: 500, status: 'target; not acceptance',
      p95WithinTarget: summary.p95Ms !== null && summary.p95Ms < 500 },
    limits: ['isolated local service and a temp ledger; not the live install and not a provider call',
      'surface step is acceptSurfaceEvent, not a physical terminal paint',
      '500 ms p95 remains the owner target and is not a pass condition'],
  };
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  expect(summary.status).toBe('measured');
  expect(summary.samples).toBe(expected);
});

// A SELECT spy observes the actual native connection, including the opening baseline. Filtering after read cannot pass.
const publications = (calls: readonly (readonly unknown[])[]) => calls.map(args => String(args[0])).filter(sql => /SELECT/i.test(sql)
  && /\b(approval_outbox|worker_event_logs|dispatches|workspace_deliveries|runs|approvals|attempts|target_queue|target_queue_events|effect_intents)\b/.test(sql));
/** A v33 subscriber whose consumer reads only when the test releases it (a paused consumer holds the producer at `drained`). */
function subscriber(journal: SurfaceJournal, grant: { current: Awaited<ReturnType<SurfaceSubscriberPorts['authorize']>> }) {
  const events: SurfaceSubscriptionEvent[] = [], controller = new AbortController(); let credit = 0, wake: (() => void) | undefined;
  const ports: SurfaceSubscriberPorts = { journal, signal: controller.signal, frameEvents: 64, eventBytes: 65536, heartbeatMs: 2147483647,
    authorize: async () => grant.current, emit: event => { events.push(event); },
    snapshot: async () => ({ items: { approval: [], run: ['r-snapshot'], worker: [], delivery: [], operation: [] }, truncated: false }),
    drained: () => new Promise<boolean>(resolve => { if (credit > 0) { credit--; resolve(true); } else wake = () => resolve(true); }) };
  return { ports, events, controller, release: () => { if (wake) { const go = wake; wake = undefined; go(); } else credit++; } };
}
const everyKind = (binding: string) => ({ binding, kinds: [...SURFACE_SUBSCRIPTION_KINDS] });
async function serviceSocket(folder: string, env: NodeJS.ProcessEnv): Promise<LocalRuntimeSocketOptions> {
  const config = await loadComposedConfig(folder, { env, heal: false }), service = config.service;
  return { endpoint: await prepareRuntimeSocket(config.productLayout, false), maxConnections: service.maxConnections, inputMaxBytes: service.inputMaxBytes,
    responseMaxBytes: service.responseMaxBytes, headerTimeoutMs: service.headerTimeoutMs, responseTimeoutMs: service.responseTimeoutMs,
    acceptRetryDelayMs: service.acceptRetryDelayMs, acceptRetryLimit: service.acceptRetryLimit };
}
const followRequest = (requestId: string, position: string | null) => ({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId, operation: 'followSurfaceEvents' as const,
  channel: 'desktop' as const, delivery: { maxResultBytes: 4096 }, input: { schemaVersion: 1, scopeId: 's', position } });

async function changePolicy(f: Awaited<ReturnType<typeof project>>, change: (policy: { grants: { id: string; effect: string; actions: string[]; scopes: string[]; principals: { issuer: string; subject: string }[]; resource: { kind: string; ids: string | string[] } }[] }) => void) {
  const policy = JSON.parse(await readFile(f.policy, 'utf8'));
  change(policy);
  await writeFile(f.policy, JSON.stringify(policy), { mode: 0o600 });
}

it('refuses a different principal before any publication SQL or ready notification', async () => {
  const f = await project();
  await changePolicy(f, policy => { for (const grant of policy.grants) grant.principals = [{ issuer: 'foreign', subject: 'not-this-user' }]; });
  const sql = vi.spyOn(DatabaseSync.prototype, 'prepare'), ready = vi.fn();
  const iterator = followLedgerSurface(f.folder, 's', { env: f.env }, new AbortController().signal, ready);
  expect((await iterator.next()).value).toEqual({ access: 'denied', scopeId: 's', kinds: ['approval', 'run', 'worker'], stopped: true });
  expect(await iterator.next()).toMatchObject({ done: true });
  expect(ready).not.toHaveBeenCalled();
  expect(publications(sql.mock.calls)).toEqual([]);
  // The v33 service subscription refuses that principal the same way: no event, and no ledger handle or publication read for it.
  if (process.platform === 'linux') {
    const service = await startTestRuntimeService(f.folder, f.env), socket = await serviceSocket(f.folder, f.env), events: unknown[] = [];
    try {
      sql.mockClear();
      await expect(followLocalRuntime(socket, followRequest('denied', null), batch => events.push(...batch))).resolves
        .toMatchObject({ ok: true, result: { schemaVersion: 1, end: 'denied', position: null } });
      expect(events).toEqual([]);
      // The service runs its own maintenance reads meanwhile; none of the subscription's tail or snapshot statements ran.
      expect(publications(sql.mock.calls).filter(text => /coalesce\(max\(rowid\),0\) AS n FROM|SELECT run_id, revision FROM runs|AS done FROM (dispatches|workspace_deliveries)|AS id(, state)? FROM \w+ WHERE scope_id=\?/.test(text))).toEqual([]);
    } finally { await stopTestRuntimeService(service); }
  }
  // Every reconnect is authorized afresh: a position issued to another principal never resumes (a gap and a fresh snapshot), and a refused
  // reconnect ends before any snapshot.
  const journal = new SurfaceJournal(4); journal.append([{ kind: 'run', id: 'r' }]);
  const other = subscriber(journal, { current: everyKind('this-principal') }), resumed = followSurfaceSubscription(other.ports, journal.mark(1, 'other-principal'));
  await vi.waitFor(() => expect(other.events).toEqual([expect.objectContaining({ type: 'snapshot', reason: 'gap' })]));
  other.controller.abort(); other.release();
  await expect(resumed).resolves.toMatchObject({ end: 'stopping' });
  const refused = subscriber(journal, { current: null });
  await expect(followSurfaceSubscription(refused.ports, journal.mark(1, 'this-principal'))).resolves.toEqual({ schemaVersion: 1, end: 'denied', position: null });
  expect(refused.events).toEqual([]);
});

it.each(['other', '../s', ''])('refuses an untrusted scope %j without publication SQL', async scopeId => {
  const f = await project();
  const sql = vi.spyOn(DatabaseSync.prototype, 'prepare');
  const events = [];
  for await (const event of followLedgerSurface(f.folder, scopeId, { env: f.env }, new AbortController().signal)) events.push(event);
  expect(events).toEqual([{ access: 'denied', scopeId, kinds: ['approval', 'run', 'worker'], stopped: true }]);
  expect(publications(sql.mock.calls)).toEqual([]);
});

it.each(['run-only', 'approval-only'] as const)('reads only the granted kinds including the baseline: %s', async mode => {
  const f = await project();
  await changePolicy(f, policy => { policy.grants = policy.grants.filter((grant: { id: string }) => grant.id !== (mode === 'run-only' ? 'approval' : 'output')); });
  const controller = new AbortController(), db = openLedgerDatabase(f.ledger);
  const sql = vi.spyOn(DatabaseSync.prototype, 'prepare');
  let ready!: () => void;
  const opened = new Promise<void>(resolve => { ready = resolve; });
  const iterator = followLedgerSurface(f.folder, 's', { env: f.env }, controller.signal, ready);
  try {
    expect((await iterator.next()).value).toEqual({ access: 'denied', scopeId: 's', kinds: mode === 'run-only' ? ['approval'] : ['run', 'worker'], stopped: false });
    expect((await iterator.next()).value).toEqual({ control: 'start', scopeId: 's', cursors: { approval: 0, run: 0, worker: 0 } });
    const next = iterator.next(); await opened;
    for (const scope of ['other', 's']) {
      db.prepare('INSERT INTO approval_outbox(scope_id,approval_id,revision,snapshot) VALUES(?,?,?,?)').run(scope, 'a', 0, '{}');
      db.prepare('INSERT INTO runs(scope_id,run_id,revision,snapshot,policy) VALUES(?,?,?,?,?)').run(scope, 'r', 1, '{}', '{}');
      db.prepare('INSERT INTO worker_event_logs(scope_id,attempt_id,record) VALUES(?,?,?)').run(scope, 'w', '{}');
    }
    expect((await next).value).toMatchObject({ kind: mode === 'run-only' ? 'worker' : 'approval', scopeId: 's', sequence: 1 });
    if (mode === 'run-only') expect((await iterator.next()).value).toMatchObject({ kind: 'run', scopeId: 's', sequence: 1 });
    const selected = publications(sql.mock.calls).join(' ');
    expect(selected).not.toContain(mode === 'run-only' ? 'approval_outbox' : 'worker_event_logs');
    if (mode === 'approval-only') expect(selected).not.toMatch(/\bruns\b/);
  } finally { controller.abort(); await iterator.return(); db.close(); }
});

it.each(['revoke-output', 'revoke-approval', 'revoke-scope', 'unreadable-policy', 'change-company'] as const)('stops on the next heartbeat without a ledger write: %s', async change => {
  const f = await project();
  const live = await openedFollow(f.folder, f.env);
  try {
    if (change === 'unreadable-policy') await writeFile(f.policy, '{');
    else if (change === 'change-company') {
      const path = join(f.folder, '.deckent/config.json');
      const config = JSON.parse(await readFile(path, 'utf8')); config.company = { id: 'different-company' };
      await writeFile(path, JSON.stringify(config));
    } else await changePolicy(f, policy => { policy.grants = policy.grants.filter((grant: { id: string }) => change !== 'revoke-scope' && grant.id !== (change === 'revoke-output' ? 'output' : 'approval')); });
    expect((await live.first).value).toMatchObject({ access: 'denied', scopeId: 's', stopped: true });
    expect(await live.iterator.next()).toMatchObject({ done: true });
  } finally { live.controller.abort(); await live.iterator.return(); }
});

it('rechecks between buffered publications so a paused consumer cannot receive revoked rows', async () => {
  const f = await project(); const live = await openedFollow(f.folder, f.env); const db = openLedgerDatabase(f.ledger);
  try {
    db.prepare('INSERT INTO runs(scope_id,run_id,revision,snapshot,policy) VALUES(?,?,?,?,?)').run('s', 'r1', 1, '{}', '{}');
    db.prepare('INSERT INTO runs(scope_id,run_id,revision,snapshot,policy) VALUES(?,?,?,?,?)').run('s', 'r2', 1, '{}', '{}');
    expect((await live.first).value).toMatchObject({ kind: 'run', id: 'r1' });
    await changePolicy(f, policy => { policy.grants = []; });
    expect((await live.iterator.next()).value).toMatchObject({ access: 'denied', stopped: true });
    expect(await live.iterator.next()).toMatchObject({ done: true });
  } finally { live.controller.abort(); await live.iterator.return(); db.close(); }
  // v33 subscription: a paused consumer that falls behind the bounded journal gets a bounded overflow snapshot and its position, never the
  // lost rows; and each batch is authorized again, so a revocation while paused delivers nothing further.
  const journal = new SurfaceJournal(2), grant = { current: everyKind('b') as ReturnType<typeof everyKind> | null };
  const paused = subscriber(journal, grant), done = followSurfaceSubscription(paused.ports, null);
  await vi.waitFor(() => expect(paused.events).toEqual([expect.objectContaining({ type: 'snapshot', reason: 'start' })]));
  journal.append([1, 2, 3, 4, 5].map(i => ({ kind: 'run' as const, id: `r${i}` })));
  paused.release();
  await vi.waitFor(() => expect(paused.events).toHaveLength(2));
  expect(paused.events[1]).toEqual({ type: 'snapshot', reason: 'overflow', position: journal.mark(5, 'b'), truncated: false,
    items: { approval: [], run: ['r-snapshot'], worker: [], delivery: [], operation: [] } });
  // A publication that skipped revisions ends the batch before it and is then a gap: a bounded snapshot at its position, never a change.
  journal.append([{ kind: 'run', id: 'r6' }, { kind: 'run', id: 'r7', missed: 2 }]); paused.release();
  await vi.waitFor(() => expect(paused.events).toHaveLength(3));
  expect(paused.events[2]).toEqual({ type: 'change', kind: 'run', id: 'r6', position: journal.mark(6, 'b') });
  paused.release();
  await vi.waitFor(() => expect(paused.events).toHaveLength(4));
  expect(paused.events[3]).toMatchObject({ type: 'snapshot', reason: 'gap', position: journal.mark(7, 'b') });
  grant.current = null; journal.append([{ kind: 'run', id: 'revoked' }]); paused.release();
  await expect(done).resolves.toEqual({ schemaVersion: 1, end: 'denied', position: null });
  expect(paused.events).toHaveLength(4);
});

it.each(['deny', 'require-approval', 'single-id'] as const)('does not promote a partial resource grant into collection access: %s', async effect => {
  const f = await project();
  await changePolicy(f, policy => {
    policy.grants = policy.grants.filter((grant: { id: string }) => grant.id !== 'approval');
    const output = policy.grants.find((grant: { id: string }) => grant.id === 'output')!;
    if (effect === 'single-id') output.resource.ids = ['only-one-attempt'];
    else policy.grants.push({ ...output, id: 'restriction', effect, resource: { kind: 'attempt', ids: ['secret-attempt'] } });
  });
  const sql = vi.spyOn(DatabaseSync.prototype, 'prepare');
  const iterator = followLedgerSurface(f.folder, 's', { env: f.env }, new AbortController().signal);
  expect((await iterator.next()).value).toMatchObject({ access: 'denied', stopped: true });
  expect(await iterator.next()).toMatchObject({ done: true });
  expect(publications(sql.mock.calls)).toEqual([]);
});

it.each(['en', 'tr'] as const)('renders a real producer denial in %s without reconnect or fallback reads', async locale => {
  const f = await project(); await changePolicy(f, policy => { policy.grants = []; });
  let calls = 0, polls = 0;
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS,
    watchAccessDenied: t('terminal.workline.watchAccessDenied', {}, locale), watchAccessStopped: t('terminal.workline.watchAccessStopped', {}, locale),
    watchDelivery: t('terminal.workline.watchDelivery', {}, locale) }, pollMs: 5, ledger: { scopeId: 's',
    followEvents: signal => { calls++; return followLedgerSurface(f.folder, 's', { env: f.env }, signal); },
    async listWorkers() { polls++; return { schemaVersion: 1, scopeId: 's', sources: [], observedAt: 0, control: 'observe-only' }; },
    async listRunIds() { polls++; return []; }, async listApprovalPage() { polls++; return []; }, async inspectRun() { polls++; return null; },
  } });
  try {
    const denied = t('terminal.workline.watchAccessStopped', { kinds: 'approval, run, worker' }, locale);
    await until(() => view.stdout.text.includes(denied), 'localized access refusal');
    for (const char of '/tasks\r') { view.stdin.write(char); await settle(2); }
    await settle(50);
    expect(calls).toBe(1); expect(polls).toBe(0);
    // SLASH-WINDOWS (SW-2): the delivery mode is the watch window's status, never a chat line; a refused feed names no live or polling delivery.
    expect(view.stdout.text).not.toContain(t('terminal.jobs.push', {}, locale)); expect(view.stdout.text).not.toContain(t('terminal.jobs.poll', {}, locale));
    expect(view.stdout.text).not.toContain('poll-scope');
    expect(view.stdout.text).not.toMatch(/\{(?:kinds|mode|status)\}/);
  } finally { view.instance.unmount(); }
});

it('honors v2 role bindings and revocation without a policy revision change', async () => {
  const f = await project();
  const parsed = JSON.parse(await readFile(f.policy, 'utf8'));
  const principals = [{ issuer: hostname(), subject: String(userInfo().uid) }];
  await writeFile(f.policy, JSON.stringify({ schemaVersion: 2, revision: 'roles', grants: [parsed.grants.find((g: { id: string }) => g.id === 'scope')], restrictions: [], separationOfDuties: [],
    roles: [{ id: 'reader', permissions: [
      { id: 'output', effect: 'allow', actions: ['read-output'], resource: { kind: 'attempt', ids: 'all' } },
      { id: 'approval', effect: 'allow', actions: ['inspect'], resource: { kind: 'approval', ids: 'all' } },
    ] }] }), { mode: 0o600 });
  const bindings = join(f.policy, '..', 'bindings.json');
  await writeFile(bindings, JSON.stringify({ schemaVersion: 1, revision: 'roles', bindings: [{ id: 'self', principals, scopes: ['s'], roles: ['reader'] }] }), { mode: 0o600 });
  const live = await openedFollow(f.folder, f.env);
  try {
    await writeFile(bindings, JSON.stringify({ schemaVersion: 1, revision: 'roles', bindings: [] }), { mode: 0o600 });
    expect((await live.first).value).toMatchObject({ access: 'denied', stopped: true });
    expect(await live.iterator.next()).toMatchObject({ done: true });
  } finally { live.controller.abort(); await live.iterator.return(); }
});

it('refuses a scope pinned to another company before publication SQL', async () => {
  const f = await project(); const db = new DatabaseSync(f.ledger);
  db.prepare('INSERT INTO companies(company_id) VALUES(?)').run('foreign-company');
  db.prepare('UPDATE scope_registry SET company_id=? WHERE scope_id=?').run('foreign-company', 's');
  db.close();
  const sql = vi.spyOn(DatabaseSync.prototype, 'prepare');
  const iterator = followLedgerSurface(f.folder, 's', { env: f.env }, new AbortController().signal);
  expect((await iterator.next()).value).toEqual({ access: 'denied', scopeId: 's', kinds: ['approval', 'run', 'worker'], stopped: true });
  expect(await iterator.next()).toMatchObject({ done: true });
  expect(publications(sql.mock.calls)).toEqual([]);
});

it('cancels an idle follow without a denial and closes its tail', async () => {
  const f = await project(); const live = await openedFollow(f.folder, f.env);
  const closes = vi.spyOn(DatabaseSync.prototype, 'close');
  live.controller.abort();
  expect(await live.first).toMatchObject({ done: true });
  expect(closes).toHaveBeenCalled();
});

it('closes the publication connection before reporting a revoked follow', async () => {
  const f = await project(); const live = await openedFollow(f.folder, f.env); const db = openLedgerDatabase(f.ledger);
  try {
    db.prepare('INSERT INTO runs(scope_id,run_id,revision,snapshot,policy) VALUES(?,?,?,?,?)').run('s', 'r', 1, '{}', '{}');
    expect((await live.first).value).toMatchObject({ kind: 'run', id: 'r' });
    await changePolicy(f, policy => { policy.grants = []; });
    // No grant means even the scope registry is unopened. The only close is the existing publication tail.
    const closes = vi.spyOn(DatabaseSync.prototype, 'close');
    expect((await live.iterator.next()).value).toMatchObject({ access: 'denied', stopped: true });
    expect(closes).toHaveBeenCalledTimes(1);
  } finally { live.controller.abort(); await live.iterator.return(); db.close(); }
});


it.each(['en', 'tr'] as const)('renders missing identity in %s and stops without reconnect, snapshot or polling', async locale => {
  const f = await project(false);
  const follow = vi.fn((signal: AbortSignal) => followLedgerSurface(f.folder, 's', { env: f.env }, signal));
  const read = vi.fn(async () => ({ scopeId: 's', denied: [] }));
  const poll = vi.fn(async () => []);
  const view = mountWorkline({ labels: { ...WORKLINE_TEST_LABELS,
    watchNotInitialized: t('terminal.workline.watchNotInitialized', {}, locale),
    watchAccessStopped: t('terminal.workline.watchAccessStopped', {}, locale),
    watchDelivery: t('terminal.workline.watchDelivery', {}, locale) }, pollMs: 5, ledger: { scopeId: 's',
    followEvents: follow, readSurfaceSnapshot: read, listRunIds: poll, listApprovalPage: poll,
  } });
  try {
    await until(() => view.stdout.text.includes(t('terminal.workline.watchNotInitialized', {}, locale)), 'missing identity notice');
    expect(view.stdout.text).toContain(t('terminal.workline.watchNotInitialized', {}, locale));
    // Open, close (Esc) and reopen the tasks window: no reconnect, snapshot or poll follows.
    for (const command of ['/tasks\r', '\u001b', '/tasks\r']) {
      for (const char of command === '\u001b' ? [command] : command) { view.stdin.write(char); await settle(command === '\u001b' ? 40 : 2); }
    }
    await settle(50);
    expect(follow).toHaveBeenCalledOnce(); expect(read).not.toHaveBeenCalled(); expect(poll).not.toHaveBeenCalled();
    // SLASH-WINDOWS (SW-2): the delivery mode is the watch window's status, never a chat line; a refused feed names no live or polling delivery.
    expect(view.stdout.text).not.toContain(t('terminal.jobs.push', {}, locale)); expect(view.stdout.text).not.toContain(t('terminal.jobs.poll', {}, locale));
    expect(view.stdout.text).not.toContain('poll-scope');
    expect(view.stdout.text).not.toContain(t('terminal.workline.watchAccessStopped', { kinds: 'approval, run, worker' }, locale));
  } finally { view.instance.unmount(); }
});
