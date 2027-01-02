import { acquireLedgerLock, prepareRuntimeSocket, runtimeSocketLocation } from '#adapters/core/local-runtime-socket/index.js';
import { prepareProductCompanionPath, resolveProductLayout } from '#platform/index.js';
import { chmod, lstat, mkdtemp, mkdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { ensureConfiguredRuntimeService, openConfiguredTerminalHistory, restartConfiguredRuntimeService, stopConfiguredRuntimeService, withConfiguredRuntimeService } from '../../../src/composition/core/cli/index.js';
import { encodeServiceFrame, ServiceFrameDecoder } from '#adapters/index.js';
import { clearConfigCache, ErrorRegistry, resolveGlobalConfigPaths } from '#platform/index.js';
import { awaitRuntimeServiceRestart, describeRuntimeServiceWithin, runtimeMonotonicDeadline, RUNTIME_SERVICE_AUTOSTART_ENV, type RuntimeServiceDescriptor } from '#engine/index.js';
import { prepareProviderSecret } from '#composition/core/model-connect/index.js';
import { createConfiguredRuntimeClient } from '#composition/core/runtime-service/index.js';
import { startConfiguredRuntimeService } from '../../../src/index.js';

const roots: string[] = [], peers: Server[] = [], sockets: Socket[] = [], services: Awaited<ReturnType<typeof startConfiguredRuntimeService>>[] = [];
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(peers.splice(0).map(peer => new Promise<void>(resolve => peer.close(() => resolve()))));
  for (const service of services.splice(0)) { await service.stop().catch(() => undefined); await service.done.catch(() => undefined); }
  clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

async function fixture(terminal: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dn-autostart-')); roots.push(root);
  const project = join(root, 'project'), data = join(root, 'data'), home = join(root, 'home');
  await Promise.all([mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 }), mkdir(data, { mode: 0o700 }), mkdir(home, { mode: 0o700 })]);
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ layout: { root: data }, terminal, ...extra }), { mode: 0o600 });
  return { project, data, options: { env: { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, '.config'), DECKENT_GLOBAL_HOME: join(home, 'global') } } };
}

it.skipIf(process.platform !== 'linux')('diagnoses an old project-root target on restart before launching the service', async () => {
  const f = await fixture();
  const execution = { git: { gitExecutable: 'git' }, workTargets: { schemaVersion: 1, targets: [{ id: 'work', kind: 'git', path: f.project, baseRef: 'refs/heads/work' }] } };
  await writeFile(join(f.project, '.deckent/config.json'), JSON.stringify({ layout: { root: f.data }, execution }));
  let launched = false;
  const error = await restartConfiguredRuntimeService(f.project, f.options, async () => { launched = true; throw new Error(); }, fileURLToPath(import.meta.url)).catch(value => value);
  expect(error).toMatchObject({ code: 'WORK_TARGET_IS_PROJECT' });
  for (const locale of ['en', 'tr'] as const) expect(error.localize(locale).message).toContain('deckent config unset execution.workTargets');
  expect(launched).toBe(false);
});

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] treats a fresh project without a state directory as no service, launches once and fails typed with the private log path when none becomes ready in time', async () => {
  const f = await fixture({ serviceStartTimeoutMs: 1_000 });
  const launches: Array<{ entry: string; cwd: string; logPath: string }> = [];
  const started = Date.now();
  const error = await ensureConfiguredRuntimeService(f.project, f.options, async input => { launches.push(input); return { pid: 1 }; },
    fileURLToPath(import.meta.url)).catch(value => value);
  expect(error).toMatchObject({ code: 'RUNTIME_AUTOSTART_FAILED', params: { log: join(f.data, 'state/runtime-service.log') } });
  expect(Date.now() - started).toBeLessThan(5_000);
  expect(launches).toHaveLength(1);
  expect(launches[0]).toMatchObject({ cwd: f.project, logPath: join(f.data, 'state/runtime-service.log') });
  expect((await stat(launches[0]!.logPath)).mode & 0o777).toBe(0o600);
  // A CLI call (run create): the service is made sure of before the call is sent, and the call is sent once. A LOCAL_RUNTIME_UNAVAILABLE
  // it receives (from a service's own response or a socket that went away) is passed through, never re-sent; `autostartService: false` starts nothing.
  const order: string[] = [], start = async () => { order.push('start'); };
  expect(await withConfiguredRuntimeService(f.project, f.options, async () => { order.push('call'); return 'created'; }, start)).toBe('created');
  await expect(withConfiguredRuntimeService(f.project, f.options, async () => { order.push('call'); throw ErrorRegistry.createError('LOCAL_RUNTIME_UNAVAILABLE'); }, start))
    .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_UNAVAILABLE' });
  const off = await fixture({ autostartService: false });
  expect(await withConfiguredRuntimeService(off.project, off.options, async () => { order.push('call'); return 'created'; }, start)).toBe('created');
  expect(order).toEqual(['start', 'call', 'start', 'call', 'call']);
  // Acceptance walk A3: a start that fails while the cancellation settings are missing names the setup step, never the foreground start that
  // fails the same way: the first-run policy command for the call's scope where it writes them (no config, no policy), otherwise `deckent init`.
  const failing = async () => { throw ErrorRegistry.createError('RUNTIME_AUTOSTART_FAILED', { params: { log: '/state/runtime-service.log' } }); };
  const bare = join(dirname(f.project), 'proje-r2'); await mkdir(bare, { mode: 0o700 });
  for (const [root, init] of [[bare, 'deckent init policy --scope proje-r2 --apply'], [f.project, 'deckent init']] as const) {
    const error = await withConfiguredRuntimeService(root, f.options, async () => 'never', failing, 'proje-r2').then(() => null, (thrown: unknown) => thrown as Error);
    expect(error).toMatchObject({ code: 'RUNTIME_AUTOSTART_FAILED', params: { log: '/state/runtime-service.log', init } });
    expect(error!.message).toContain(`\`${init}\``); expect(error!.message).not.toMatch(/<id>|\{init\}|\{next\}/u);
  }
  expect(ErrorRegistry.createError('RUNTIME_AUTOSTART_FAILED', { params: { log: '-' } }).message).toContain('in the foreground, run `deckent runtime serve`');
});

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] never starts a service over an endpoint that fails ownership checks', async () => {
  const f = await fixture();
  await mkdir(join(f.data, 'state'), { recursive: true, mode: 0o700 });
  const endpoint = await prepareRuntimeSocket(resolveProductLayout({ projectRoot: f.project, root: f.data })); roots.push(join(endpoint, '..'));
  await writeFile(endpoint, 'not a socket', { mode: 0o600 });
  let launched = 0;
  await expect(ensureConfiguredRuntimeService(f.project, f.options, async () => { launched++; return { pid: 1 }; })).rejects.toMatchObject({ code: expect.stringMatching(/UNSAFE/) });
  expect(launched).toBe(0);
});

it.skipIf(process.platform === 'win32')('requires POSIX managed storage; MANAGED_FILE_UNSUPPORTED — keeps composer history per project unless disabled, and never stores an entry that carried pasted content', async () => {
  const f = await fixture();
  const history = await openConfiguredTerminalHistory(f.project, f.options);
  await history!.append({ text: 'visible line', pastes: [] });
  await history!.append({ text: 'see [Pasted 40 lines]', pastes: [{ chip: '[Pasted 40 lines]' }] });
  expect((await (await openConfiguredTerminalHistory(f.project, f.options))!.load()).map(entry => entry.text)).toEqual(['visible line']);
  const off = await fixture({ persistHistory: false });
  expect(await openConfiguredTerminalHistory(off.project, off.options)).toBeNull();
});

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] treats an accepting but silent endpoint as a present service: bounded by the start deadline, reported, never replaced (Astra 2054 R2)', async () => {
  const f = await fixture({ serviceStartTimeoutMs: 1_000 });
  await mkdir(join(f.data, 'state'), { recursive: true, mode: 0o700 });
  const endpoint = await prepareRuntimeSocket(resolveProductLayout({ projectRoot: f.project, root: f.data })); roots.push(join(endpoint, '..'));
  const peer = createServer(socket => { socket.on('error', () => undefined); sockets.push(socket); }); peers.push(peer);
  await new Promise<void>(resolve => peer.listen(endpoint, () => resolve())); await chmod(endpoint, 0o600);
  let launched = 0; const started = performance.now();
  await expect(ensureConfiguredRuntimeService(f.project, f.options, async () => { launched++; return { pid: 1 }; }))
    .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_TRANSPORT' });
  expect(performance.now() - started).toBeLessThan(3_000);
  expect(launched).toBe(0);
});

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] BeUser M-09: restart of a service that is not running starts it (one launch, marked automatic), never LOCAL_RUNTIME_UNAVAILABLE', async () => {
  const f = await fixture({ serviceStartTimeoutMs: 1_000 });
  const launches: Array<{ env: Record<string, string> }> = [];
  await expect(restartConfiguredRuntimeService(f.project, f.options, async input => { launches.push(input); return { pid: 1 }; }, fileURLToPath(import.meta.url)))
    .rejects.toMatchObject({ code: 'RUNTIME_AUTOSTART_FAILED' });
  expect(launches).toHaveLength(1); expect(launches[0]!.env[RUNTIME_SERVICE_AUTOSTART_ENV]).toBe('1');
});

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] treats a crashed host\'s stale socket (nothing listening) as no service and launches once', async () => {
  const f = await fixture({ serviceStartTimeoutMs: 1_000 });
  await mkdir(join(f.data, 'state'), { recursive: true, mode: 0o700 });
  const endpoint = await prepareRuntimeSocket(resolveProductLayout({ projectRoot: f.project, root: f.data })); roots.push(join(endpoint, '..'));
  // A killed host leaves its socket file behind; nothing accepts on it any more.
  try { execFileSync(process.execPath, ['-e', `const p=${JSON.stringify(endpoint)};require('net').createServer().listen(p,()=>{require('fs').chmodSync(p,0o600);process.kill(process.pid,'SIGKILL')})`], { stdio: 'ignore' }); }
  catch (error) { expect(error).toMatchObject({ signal: 'SIGKILL' }); }
  expect((await stat(endpoint)).isSocket()).toBe(true);
  let launched = 0;
  await expect(ensureConfiguredRuntimeService(f.project, f.options, async () => { launched++; return { pid: 1 }; }, fileURLToPath(import.meta.url)))
    .rejects.toMatchObject({ code: 'RUNTIME_AUTOSTART_FAILED' });
  expect(launched).toBe(1);
});

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] reports a launch as its own only when the answering service runs in the launched process', async () => {
  const service = { cancellation: { maxConcurrentDeliveries: 1, recoveryPageSize: 1, maxAttempts: 1, retryDelayMs: 1, claimTtlMs: 10 },
    cancellationRuntime: { scopeIds: ['scope'], pollIntervalMs: 1000, failureBackoffMs: 1000 },
    service: { inputMaxBytes: 4096, responseMaxBytes: 4096, maxConnections: 2, maxConcurrentRequests: 2, maxConcurrentExecutions: 1, headerTimeoutMs: 100, shutdownGraceMs: 100 } };
  for (const [launchedPid, mode] of [[process.pid + 1_000_000, 'connected'], [process.pid, 'started']] as const) {
    const f = await fixture({ serviceStartTimeoutMs: 5_000 }, service);
    // The launch "wins" in-process; the reported pid decides whether the answering service is the launched one.
    const ready = await ensureConfiguredRuntimeService(f.project, f.options, async () => {
      services.push(await startConfiguredRuntimeService(f.project, { async onPage() {}, async onError() {} }, f.options)); return { pid: launchedPid };
    }, fileURLToPath(import.meta.url));
    expect(ready).toMatchObject({ mode, pid: mode === 'started' ? process.pid : null });
    for (const running of services.splice(0)) { await running.stop(); await running.done; }
  }
});

/** A peer on the endpoint that answers describe with a stoppable descriptor, or nothing, and never answers shutdown. */
async function stubbornPeer(data: string, answerDescribe: boolean, answers?: (frame: { schemaVersion: number; operation: string }, describes: number) => object | null) {
  await mkdir(join(data, 'state'), { recursive: true, mode: 0o700 });
  const endpoint = await prepareRuntimeSocket(resolveProductLayout({ projectRoot: data, root: data }));
  roots.push(join(endpoint, '..'));
  const seen: string[] = [];
  // A request is one frame followed by half-close; the answer (if any) is one frame, like the real host.
  const peer = createServer({ allowHalfOpen: true }, socket => {
    socket.on('error', () => undefined); // the client may give up (deadline) before the answer is written: EPIPE/ECONNRESET is not a test failure
    sockets.push(socket);
    const decoder = new ServiceFrameDecoder(65_536);
    socket.on('data', chunk => decoder.push(chunk));
    socket.on('end', () => {
      let frame: { schemaVersion: number; requestId: string; operation: string };
      // A client whose limit ended can hang up before its whole request is out: not a request, and not a test failure either.
      try { frame = decoder.finish() as typeof frame; } catch (error) { if ((error as { code?: unknown }).code !== 'SERVICE_FRAME_TRUNCATED') throw error; socket.destroy(); return; }
      seen.push(frame.operation);
      const answer = answers?.(frame, seen.filter(name => name === 'describeService').length);
      if (answer === null) { socket.end(); return; } // like a published older host: a version it does not know is closed unanswered
      if (answer) { socket.end(encodeServiceFrame({ schemaVersion: frame.schemaVersion, requestId: frame.requestId, ...answer }, 65_536)); return; }
      if (frame.operation === 'describeService' && answerDescribe) socket.end(encodeServiceFrame({ schemaVersion: frame.schemaVersion, requestId: frame.requestId, ok: true,
        result: { schemaVersion: 1, instanceId: 'instance-1', shutdownAvailable: true, identity: { scopeId: 'scope', serviceId: 'runtime' } } }, 65_536));
    });
  });
  peers.push(peer);
  await new Promise<void>(resolve => peer.listen(endpoint, () => resolve())); await chmod(endpoint, 0o600);
  return seen;
}

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] bounds /service-restart and flagless stop by one budget when describe or the shutdown answer never comes, and launches nothing (Astra 2054 R2)', async () => {
  for (const answerDescribe of [false, true]) {
    const f = await fixture({ serviceStartTimeoutMs: 1_000 });
    const seen = await stubbornPeer(f.data, answerDescribe);
    let launched = 0; const started = performance.now();
    await expect(restartConfiguredRuntimeService(f.project, f.options, async () => { launched++; return { pid: 1 }; }, fileURLToPath(import.meta.url)))
      .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_TRANSPORT' });
    expect(performance.now() - started).toBeLessThan(3_000);
    expect(launched).toBe(0);
    await expect(stopConfiguredRuntimeService(f.project, f.options)).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_TRANSPORT' });
    expect(performance.now() - started).toBeLessThan(6_000);
    // With a stoppable descriptor the governed shutdown was sent; its unanswered outcome stays unknown, never a restart.
    expect(seen.includes('shutdownService')).toBe(answerDescribe);
  }
});

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] no question before a card and no stop waits for a silent peer, with no signal from the surface (#274 r11, r12)', async () => {
  const f = await fixture({ serviceStartTimeoutMs: 1_000 }); const seen = await stubbornPeer(f.data, false), client = createConfiguredRuntimeClient(f.project, f.options), started = performance.now();
  const stop = { schemaVersion: 1 as const, commandId: 'c', serviceId: 'runtime', instanceId: 'instance-1', reason: 'r' };
  const answers = await Promise.all([client.describeService(), client.checkGlobalFolder(), client.shutdownService(stop)].map(answer => answer.catch((error: unknown) => error)));
  for (const answer of answers) expect(answer).toMatchObject({ code: 'LOCAL_RUNTIME_TRANSPORT' });
  // `/provider`: the folder question goes unanswered, so the panel gets its refusal back and no store is selected.
  expect(await prepareProviderSecret(f.project, 'scope', f.options, { attest: async () => true })).toMatchObject({ state: 'refused', code: 'LOCAL_RUNTIME_TRANSPORT' });
  expect(performance.now() - started).toBeLessThan(5_000); expect(seen).toEqual(expect.arrayContaining(['describeService', 'checkGlobalFolder', 'shutdownService']));
});

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] another instance that answers after the check is never stopped, by a stop or by a restart (#274 r9)', async () => {
  for (const call of ['stop', 'restart', 'restart-inspected', 'restart-absent'] as const) { // absent: no service ran when the card was skipped
    const f = await fixture({ serviceStartTimeoutMs: 1_000 }); let launched = 0;
    const seen = await stubbornPeer(f.data, false, (frame, describes) => frame.operation !== 'describeService' ? null : { ok: true, result: { schemaVersion: 1,
      instanceId: call === 'restart' && describes === 1 ? 'instance-a' : 'instance-b', shutdownAvailable: true, identity: { scopeId: 'scope', serviceId: 'runtime' } } });
    const launch = async () => { launched++; return { pid: 1 }; }, entry = fileURLToPath(import.meta.url), unmanaged = async () => null;
    await expect(call === 'stop' ? stopConfiguredRuntimeService(f.project, f.options, 'stop', undefined, 'instance-a')
      : restartConfiguredRuntimeService(f.project, f.options, launch, entry, unmanaged, ...(call === 'restart' ? [] : [call === 'restart-absent' ? null : 'instance-a']))).rejects.toMatchObject({ code: 'SERVICE_SHUTDOWN_INSTANCE' });
    expect(seen).not.toContain('shutdownService'); expect(launched).toBe(0);
  }
});

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] an older service another terminal started meanwhile is refused by its version, never reported as the restart (#274 r9)', async () => {
  const f = await fixture({ serviceStartTimeoutMs: 3_000 }); let seen: string[] = [];
  const result = await restartConfiguredRuntimeService(f.project, f.options, async () => {
    // The published v32 service: an unknown version closes unanswered, its own is answered.
    seen = await stubbornPeer(f.data, false, frame => frame.schemaVersion !== 32 ? null : { ok: true, result: { schemaVersion: 1, instanceId: 'instance-old', processId: 1, shutdownAvailable: true, identity: { scopeId: 'scope', serviceId: 'runtime' } } });
    return { pid: 1 };
  }, fileURLToPath(import.meta.url)).catch((error: unknown) => error);
  expect(result).toMatchObject({ code: 'RUNTIME_AUTOSTART_FAILED' }); expect(seen).toContain('describeService');
});

// RESTART-HUNT option B (LAW-AUDIT-2 K1–K6, Jev ed1f54d8): describe keeps refusing an own empty directory whose only fault is the mode, but the
// terminal autostart launches the ordinary start for exactly that state once (the start re-creates it 0700); any other unsafe state launches nothing.
const SERVICE = { cancellation: { maxConcurrentDeliveries: 1, recoveryPageSize: 1, maxAttempts: 1, retryDelayMs: 1, claimTtlMs: 10 },
  cancellationRuntime: { scopeIds: ['scope'], pollIntervalMs: 1000, failureBackoffMs: 1000 },
  service: { inputMaxBytes: 4096, responseMaxBytes: 4096, maxConnections: 2, maxConcurrentRequests: 2, maxConcurrentExecutions: 1, headerTimeoutMs: 100, shutdownGraceMs: 100 } };
async function modeOnlyParent(terminal: Record<string, unknown> = {}) {
  const f = await fixture({ serviceStartTimeoutMs: 5_000, ...terminal }, SERVICE);
  const parent = dirname(runtimeSocketLocation(resolveProductLayout({ projectRoot: f.project, root: f.data }))); roots.push(parent);
  await mkdir(parent, { mode: 0o700 }); await chmod(parent, 0o755); // what an open-view bwrap mask leaves on the host
  return { ...f, parent };
}
it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] RESTART-HUNT: the autostart launches the start once for its own empty mode-only directory; the start heals it and only then connects', async () => {
  const f = await modeOnlyParent();
  await expect(prepareRuntimeSocket(resolveProductLayout({ projectRoot: f.project, root: f.data }), false)).rejects.toMatchObject({ reason: 'parent-mode' }); // K1
  let launched = 0;
  const ready = await ensureConfiguredRuntimeService(f.project, f.options, async () => {
    launched++; services.push(await startConfiguredRuntimeService(f.project, { async onPage() {}, async onError() {} }, f.options)); return { pid: process.pid };
  }, fileURLToPath(import.meta.url));
  expect(ready).toMatchObject({ mode: 'started' }); expect(launched).toBe(1);
  expect((await lstat(f.parent)).mode & 0o777).toBe(0o700);
});
it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] RESTART-HUNT: a non-empty, linked or non-directory parent stays UNSAFE and launches nothing', async () => {
  for (const spoil of [async (parent: string) => { await chmod(parent, 0o700); await writeFile(join(parent, 'keep'), 'x', { mode: 0o600 }); await chmod(parent, 0o755); },
    async (parent: string) => { const other = `${parent}-target`; roots.push(other); await mkdir(other, { mode: 0o755 }); await rm(parent, { recursive: true }); await symlink(other, parent); },
    async (parent: string) => { await rm(parent, { recursive: true }); await writeFile(parent, 'x', { mode: 0o600 }); }]) {
    const f = await modeOnlyParent(); await spoil(f.parent);
    let launched = 0;
    await expect(ensureConfiguredRuntimeService(f.project, f.options, async () => { launched++; return { pid: 1 }; }, fileURLToPath(import.meta.url)))
      .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_ENDPOINT_UNSAFE' });
    expect(launched).toBe(0);
  }
});
it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] RESTART-HUNT TOCTOU: a state that changes after the decision ends typed (UNSAFE or RUNTIME_AUTOSTART_FAILED), never a connection', async () => {
  const changed = await modeOnlyParent();
  let launched = 0;
  await expect(ensureConfiguredRuntimeService(changed.project, changed.options, async () => {
    launched++; await chmod(changed.parent, 0o700); await writeFile(join(changed.parent, 'planted'), 'x', { mode: 0o600 }); await chmod(changed.parent, 0o755); return { pid: 1 };
  }, fileURLToPath(import.meta.url))).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_ENDPOINT_UNSAFE', params: { reason: 'parent-mode' } });
  expect(launched).toBe(1);
  // The launched start never heals it (it died): one launch, bounded by the deadline, typed.
  const silent = await modeOnlyParent({ serviceStartTimeoutMs: 1_000 });
  launched = 0;
  await expect(ensureConfiguredRuntimeService(silent.project, silent.options, async () => { launched++; return { pid: 1 }; }, fileURLToPath(import.meta.url)))
    .rejects.toMatchObject({ code: 'RUNTIME_AUTOSTART_FAILED' });
  expect(launched).toBe(1);
});
it('a restart wait that runs out while the custody is tried launches nothing, even when the custody was free', async () => {
  let starts = 0; const pending = ErrorRegistry.createError('RUNTIME_RESTART_STILL_STOPPING', { params: { log: '-' } });
  await expect(awaitRuntimeServiceRestart(runtimeMonotonicDeadline(50), 'old', { describe: async () => { throw ErrorRegistry.createError('LOCAL_RUNTIME_UNAVAILABLE'); },
    released: async () => { await new Promise(resolve => setTimeout(resolve, 80)); return true; }, start: async () => { starts++; throw new Error('LATE_START'); }, pending: () => pending, wait: async () => undefined, pollMs: 1 })).rejects.toBe(pending);
  expect(starts).toBe(0);
});
it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] a peer that accepts and stays silent late in the restart wait gets only the time left, and nothing is launched', async () => {
  const f = await fixture({ serviceStartTimeoutMs: 3_000 }, SERVICE), layout = resolveProductLayout({ projectRoot: f.project, root: f.data }), endpoint = await prepareRuntimeSocket(layout); roots.push(dirname(endpoint));
  const custody = acquireLedgerLock(await prepareProductCompanionPath(layout, 'ledger', '-lock')); // the old service still holds it
  try {
    const peer = createServer(socket => { socket.on('error', () => undefined); sockets.push(socket); }); peers.push(peer);
    await new Promise<void>(resolve => peer.listen(`${endpoint}.new`, () => resolve())); await chmod(`${endpoint}.new`, 0o600);
    let launched = 0; const started = performance.now(); setTimeout(() => { void rename(`${endpoint}.new`, endpoint); }, 1_500);
    await expect(restartConfiguredRuntimeService(f.project, f.options, async () => { launched++; return { pid: 1 }; }, fileURLToPath(import.meta.url))).rejects.toMatchObject({ code: 'RUNTIME_RESTART_STILL_STOPPING' });
    // 3 s + 100 ms grace; a full lifecycle budget for the silent answer would end after 4.5 s.
    expect(performance.now() - started).toBeLessThan(4_200); expect(sockets.length).toBeGreaterThan(0); expect(launched).toBe(0);
  } finally { custody.release(); }
});
it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] a restart waits as long as the service it stopped was given, not the shorter time configured since', async () => {
  const f = await fixture({ serviceStartTimeoutMs: 1_000 }, SERVICE), layout = resolveProductLayout({ projectRoot: f.project, root: f.data });
  await mkdir(join(f.data, 'state'), { recursive: true, mode: 0o700 });
  const custody = acquireLedgerLock(await prepareProductCompanionPath(layout, 'ledger', '-lock'));
  const old = { schemaVersion: 1, instanceId: 'instance-a', processId: 1, shutdownAvailable: true, identity: { scopeId: 'scope', serviceId: 'runtime' } };
  await stubbornPeer(f.data, false, frame => {
    if (frame.operation === 'describeService') return { ok: true, result: old };
    peers.at(-1)!.close(); setTimeout(() => custody.release(), 2_500); // configured now: 100 ms grace + 1 s; it started with 3 s and still runs work (no chat turn)
    return { ok: true, result: { replayed: false, waiting: { count: 0, graceMs: 3_000 }, admission: { schemaVersion: 1, scopeId: 'scope', command: (frame as unknown as { input: object }).input, authorization: { revision: 'p', ruleId: 'r' }, admittedAtMs: 1,
      actor: { principal: { id: 'os:1000', issuer: 'host', subject: '1000', assurance: 'os-user', scopeIds: ['scope'] }, evidence: { method: 'os-peer', pid: 1, uid: 1000, gid: 1000 } } } } };
  });
  let launched = 0;
  const error = await restartConfiguredRuntimeService(f.project, f.options, async () => { launched++; return { pid: 1 }; }, fileURLToPath(import.meta.url), async () => null).catch((thrown: unknown) => thrown);
  expect(launched, JSON.stringify(error)).toBe(1); expect(error).not.toMatchObject({ code: 'RUNTIME_RESTART_STILL_STOPPING' });
});
it('RESTART-HUNT: the restart loop launches once only for the startable refusal; any other unsafe refusal throws without a launch; a refusal the predicate no longer confirms is judged by one fresh describe', async () => {
  const unsafe = ErrorRegistry.createError('LOCAL_RUNTIME_ENDPOINT_UNSAFE', { params: { reason: 'parent-mode' } });
  const ready = { mode: 'started', instanceId: 'i', pid: 1, logPath: null, shutdownAvailable: true, build: null, configDigest: undefined, idleStopMs: null } as const;
  for (const healable of [true, false]) {
    let starts = 0;
    const result = awaitRuntimeServiceRestart(runtimeMonotonicDeadline(1_000), 'old', { describe: async () => { throw unsafe; }, released: async () => true, pending: () => unsafe, start: async () => { starts++; return ready; },
      startable: async error => error === unsafe && healable, wait: async () => undefined, pollMs: 1 });
    if (healable) await expect(result).resolves.toBe(ready); else await expect(result).rejects.toBe(unsafe);
    expect(starts).toBe(healable ? 1 : 0);
  }
  // A refusal the predicate no longer confirms (the launched start healed in between) is judged by one fresh describe, never thrown stale.
  const refusal = (reason = 'parent-mode') => ErrorRegistry.createError('LOCAL_RUNTIME_ENDPOINT_UNSAFE', { params: { reason } });
  const descriptor = { processId: 7 } as RuntimeServiceDescriptor;
  const judge = async (answers: Array<Error | RuntimeServiceDescriptor>, startable?: () => Promise<boolean>) => {
    let calls = 0;
    const result = await describeRuntimeServiceWithin(async () => { const next = answers[calls++]!; if (next instanceof Error) throw next; return next; },
      runtimeMonotonicDeadline(1_000), startable).catch((error: unknown) => error);
    return { result, calls };
  };
  const stale = async () => false; // the predicate's own look already sees the healed 0700 (or absent) directory
  expect(await judge([refusal(), ErrorRegistry.createError('LOCAL_RUNTIME_UNAVAILABLE')], stale)).toEqual({ result: { descriptor: null, code: 'LOCAL_RUNTIME_UNAVAILABLE' }, calls: 2 });
  expect(await judge([refusal(), descriptor], stale)).toEqual({ result: { descriptor, code: null }, calls: 2 });
  // A state that really stays refused (content planted after the launch) or a different fresh refusal throws the fresh error after one re-look.
  for (const fresh of [refusal(), refusal('parent-owner')]) { const seen = await judge([refusal(), fresh], stale); expect(seen.result).toBe(fresh); expect(seen.calls).toBe(2); }
  const transport = ErrorRegistry.createError('LOCAL_RUNTIME_TRANSPORT');
  const healing = await judge([refusal(), transport], stale); expect(healing.result).toBe(transport); expect(healing.calls).toBe(2); // the start poll tolerates it as not-ready
  // Without a predicate (uninstall) or for another code, the first refusal is final.
  const first = refusal();
  for (const [answers, startable] of [[[first, descriptor], undefined], [[transport, descriptor], stale]] as const) {
    const seen = await judge([...answers], startable); expect(seen.result).toBe(answers[0]); expect(seen.calls).toBe(1);
  }
});

it.skipIf(process.platform !== 'linux')('[requires Linux local runtime socket] A6-3: the service starts with an explicit environment: referenced secret names, DECKENT_ names and agent markers pass, an unrelated token does not', async () => {
  const f = await fixture({ serviceStartTimeoutMs: 1_000 });
  const globalPath = resolveGlobalConfigPaths(f.options.env).platformPath; await mkdir(dirname(globalPath), { recursive: true, mode: 0o700 });
  await writeFile(globalPath, JSON.stringify({ projectName: '$DECK:SERVICE_FIXTURE_KEY' }), { mode: 0o600 });
  // A personal MCP server's `${VAR}` is read by the service (KG8 OQ1): its name passes; a project file's would not.
  await mkdir(f.options.env.DECKENT_GLOBAL_HOME, { recursive: true, mode: 0o700 });
  await writeFile(join(f.options.env.DECKENT_GLOBAL_HOME, 'mcp.json'), JSON.stringify({ mcpServers: { fixture: { command: 'node', args: ['-e', ''], env: { TOKEN: '${MCP_FIXTURE_TOKEN}' } } } }), { mode: 0o600 });
  const env = { ...f.options.env, PATH: '/usr/bin:/bin', SERVICE_FIXTURE_KEY: 'referenced', MCP_FIXTURE_TOKEN: 'mcp', UNRELATED_TOKEN: 'leak', DECKENT_OPENAI_KEY: 'product', CLAUDECODE: '1', [RUNTIME_SERVICE_AUTOSTART_ENV]: 'stale' };
  const launches: Array<{ env: Record<string, string> }> = [];
  await ensureConfiguredRuntimeService(f.project, { env }, async input => { launches.push(input); return { pid: 1 }; }, fileURLToPath(import.meta.url)).catch((error: unknown) => { if (!launches.length) throw error; });
  expect(launches[0]?.env).toMatchObject({ PATH: '/usr/bin:/bin', SERVICE_FIXTURE_KEY: 'referenced', MCP_FIXTURE_TOKEN: 'mcp', DECKENT_OPENAI_KEY: 'product', CLAUDECODE: '1', [RUNTIME_SERVICE_AUTOSTART_ENV]: '1' });
  expect(launches[0]?.env).not.toHaveProperty('UNRELATED_TOKEN');
});
