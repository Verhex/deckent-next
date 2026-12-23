import { largeResourceProposalFixture } from '../support/run-proposal.js';
import { RUNTIME_SERVICE_SCHEMA_VERSION, acceptRuntimeClientResponse, parseRuntimeServiceLifecycleResponse, type RuntimeServiceLifecycleVersion, type RuntimeServiceResponse } from '#engine/index.js';
import { authenticateSession } from '../../../src/engine/core/authentication/index.js';
import { SystemTrustedClock } from '../../../src/platform/core/clock/index.js';
import { chmod, lstat, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer, Socket } from 'node:net';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalRuntimeSocketError, acquireLocalRuntimeSocketGuard, createLocalPeerSession, observeRuntimeSocket, prepareRuntimeSocket, requestLocalRuntime, runtimeSocketLocation, startLocalRuntimeSocketServer, turnLocalRuntime,
  type LocalRuntimeSocketOptions } from '../../../src/adapters/core/local-runtime-socket/index.js';
import { resolveProductLayout } from '#platform/index.js';
import { encodeServiceFrame, ServiceFrameError } from '../../../src/adapters/core/local-runtime-socket/index.js';

const owned: string[] = [];
async function fixture(): Promise<{ root: string; options: LocalRuntimeSocketOptions }> {
  const root = await mkdtemp(join(tmpdir(), 'deckent-runtime-'));
  owned.push(root);
  const parent = join(root, 'private');
  await mkdir(parent, { mode: 0o700 });
  return { root, options: { endpoint: join(parent, 'runtime.sock'), maxConnections: 8, inputMaxBytes: 4096,
    responseMaxBytes: 4096, acceptRetryDelayMs: 25, acceptRetryLimit: 3, headerTimeoutMs: 1_000, responseTimeoutMs: 1_000 } };
}
afterEach(async () => { await Promise.all(owned.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

function expectCode(error: unknown, code: LocalRuntimeSocketError['code']): void {
  expect(error).toBeInstanceOf(LocalRuntimeSocketError);
  expect((error as LocalRuntimeSocketError).code).toBe(code);
}
function connect(endpoint: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = new Socket({ allowHalfOpen: true });
    socket.once('error', reject);
    socket.connect(endpoint, () => { socket.off('error', reject); resolve(socket); });
  });
}
async function terminate(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGKILL');
  await once(child, 'exit');
}

describe.skipIf(process.platform !== 'linux')('local runtime socket request admission', () => {
  it('rejects an oversized complete request before it connects to the owned endpoint', async () => {
    const { options } = await fixture(); let connections = 0;
    const raw = createServer(socket => { socket.on('error', () => undefined); connections++; });
    await new Promise<void>((resolve, reject) => {
      raw.once('error', reject); raw.listen(options.endpoint, () => { raw.off('error', reject); resolve(); });
    });
    await chmod(options.endpoint, 0o600);
    try {
      await expect(requestLocalRuntime({ ...options, inputMaxBytes: 64 }, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1',
        operation: 'inspectRun', input: { payload: 'x'.repeat(128) } })).rejects.toSatisfy(error => {
          expect(error).toBeInstanceOf(ServiceFrameError); expect((error as ServiceFrameError).code).toBe('SERVICE_FRAME_LIMIT'); return true;
        });
      expect(connections).toBe(0);
    } finally { await new Promise<void>(resolve => raw.close(() => resolve())); }
  });

  it('rejects a pre-aborted client signal without dispatching a handler', async () => {
    const { options } = await fixture(); let calls = 0; const signal = new AbortController(); signal.abort();
    const server = await startLocalRuntimeSocketServer(options, async request => {
      calls++; return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: null };
    });
    try {
      await expect(requestLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'inspectRun', input: {} }, signal.signal))
        .rejects.toSatisfy(error => { expectCode(error, 'LOCAL_RUNTIME_TRANSPORT'); return true; });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(calls).toBe(0);
    } finally { await server.dispose(); }
  });

  it('serves one correlated framed request per connection with strict endpoint permissions', async () => {
    const fixtureValue = await fixture(), options = { ...fixtureValue.options, inputMaxBytes: 1048576 }; let calls = 0;
    const server = await startLocalRuntimeSocketServer(options, async request => { calls++; return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION,
      requestId: request.requestId, ok: true, result: { operation: request.operation } }; });
    try {
      const raw = await connect(options.endpoint), closed = once(raw, 'close'); raw.on('error', () => undefined);
      raw.end(encodeServiceFrame({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'hostile', operation: 'inspectRun', input: { values: Array(4096).fill(0) } }, options.inputMaxBytes));
      await closed; expect(calls).toBe(0);
      const proposal = largeResourceProposalFixture();
      for (const operation of ['proposeRun', 'createRun'] as const) {
        await expect(requestLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'large-graph', operation,
          input: operation === 'proposeRun' ? proposal : { schemaVersion: 1, commandId: 'create', scopeId: 's', runId: 'r', graph: proposal.graph } }))
          .resolves.toMatchObject({ ok: true, result: { operation } });
      }
      expect(calls).toBe(2);
      expect((await lstat(options.endpoint)).mode & 0o777).toBe(0o600);
      await expect(requestLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1',
        operation: 'inspectRun', input: {} })).resolves.toMatchObject({ requestId: 'request-1', ok: true,
          result: { operation: 'inspectRun' } });
    } finally { await server.dispose(); }
    const narrowed = await (await acquireLocalRuntimeSocketGuard(options, undefined, { maxTasks: 1, maxEdges: 1024, maxDepth: 64 })).start(async request => {
      calls++; return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: null };
    });
    try {
      const before = calls;
      await expect(requestLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'narrowed-graph',
        operation: 'proposeRun', input: largeResourceProposalFixture() })).rejects.toThrow();
      expect(calls).toBe(before);
    } finally { await narrowed.dispose(); }
  });

  it('keeps describe and shutdown reachable in the previous protocol version and answers in that version; anything else gets a typed version refusal, never a dispatch', async () => {
    const { options } = await fixture(); const seen: string[] = [];
    const server = await startLocalRuntimeSocketServer(options, async request => {
      seen.push(`${request.schemaVersion}:${request.operation}`); return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: { operation: request.operation, startedAt: 1, limits: { responseMaxBytes: 1 } } };
    });
    try {
      // Both versions know the full descriptor.
      await expect(requestLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION - 1, requestId: 'request-1', operation: 'describeService', input: {} }))
        .resolves.toEqual({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', ok: true, result: { operation: 'describeService', startedAt: 1, limits: { responseMaxBytes: 1 } } });
      // Effectful or other operations stay current-version only (refused before dispatch, no client-side downgrade either).
      await expect(requestLocalRuntime(options, { schemaVersion: 24, requestId: 'request-2', operation: 'inspectRun', input: {} } as never)).rejects.toThrow();
      const reply = async (frame: Record<string, unknown>) => {
        const socket = await connect(options.endpoint), chunks: Buffer[] = []; socket.on('data', chunk => chunks.push(chunk));
        socket.end(encodeServiceFrame(frame, options.inputMaxBytes)); await once(socket, 'close');
        return JSON.parse(Buffer.concat(chunks).subarray(4).toString('utf8')) as RuntimeServiceResponse;
      };
      expect(await reply({ schemaVersion: 24, requestId: 'request-3', operation: 'inspectRun', input: {} }))
        .toMatchObject({ schemaVersion: 24, ok: false, error: { code: 'RUNTIME_SERVICE_VERSION_UNSUPPORTED', params: { client: 24 } } });
      expect(await reply({ schemaVersion: 34, requestId: 'shutdown', operation: 'shutdownService', input: {} }))
        .toMatchObject({ ok: true, schemaVersion: 34 });
      for (const operation of ['listProjects', 'listRuns', 'followSurfaceEvents', 'inspectOperation', 'steerChatTurn', 'requestRunCancellation', 'cancelChatTurn', 'invokeModel'])
        expect(await reply({ schemaVersion: 34, requestId: 'old', operation, channel: 'desktop', input: {},
          ...(operation === 'requestRunCancellation' ? {} : { delivery: { maxResultBytes: 4096 } }) }))
          .toMatchObject({ schemaVersion: 34, ok: false, error: { code: 'RUNTIME_SERVICE_VERSION_UNSUPPORTED' } });
      for (const schemaVersion of [32, 33, 34, 35]) {
        const socket = await connect(options.endpoint), chunks: Buffer[] = []; socket.on('data', chunk => chunks.push(chunk));
        socket.end(encodeServiceFrame({ schemaVersion, requestId: 'bad', operation: 'describeService', actor: 'injected', input: {} }, options.inputMaxBytes));
        await once(socket, 'close'); expect(chunks).toEqual([]);
      }
      for (const schemaVersion of [34, 35]) for (const fields of [
        { operation: 'describeService', input: {}, delivery: { maxResultBytes: 5 } }, { operation: 'inspectOperation', input: {} },
        { operation: 'describeService' }, { operation: 'shutdownService', input: {}, channel: 'owner' }]) {
        const socket = await connect(options.endpoint), chunks: Buffer[] = []; socket.on('data', chunk => chunks.push(chunk));
        socket.end(encodeServiceFrame({ schemaVersion, requestId: 'invalid', ...fields }, options.inputMaxBytes));
        await once(socket, 'close'); expect(chunks).toEqual([]);
      }
      // v33 added `startedAt` and `limits`; the strict v32 reader gets the descriptor it knows.
      expect(await reply({ schemaVersion: 33, requestId: 'old', operation: 'describeService', input: {} }))
        .toEqual({ schemaVersion: 33, requestId: 'old', ok: true, result: { operation: 'describeService', startedAt: 1, limits: { responseMaxBytes: 1 } } });
      expect(await reply({ schemaVersion: 32, requestId: 'old', operation: 'describeService', input: {} }))
        .toEqual({ schemaVersion: 32, requestId: 'old', ok: true, result: { operation: 'describeService' } });
      expect(await reply({ schemaVersion: 31, requestId: 'old', operation: 'describeService', input: {} }))
        .toMatchObject({ schemaVersion: 31, ok: false, error: { code: 'RUNTIME_SERVICE_VERSION_UNSUPPORTED' } });
      // The client's proof request: this service refuses it by name, the published v32 answers it, so an answer to a v32 describe alone names nobody.
      await expect(requestLocalRuntime(options, { schemaVersion: 31, requestId: 'proof', operation: 'describeService', input: {} }))
        .resolves.toMatchObject({ ok: false, error: { code: 'RUNTIME_SERVICE_VERSION_UNSUPPORTED', params: { service: 35, client: 31 } } });
      const runRead = await reply({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION - 1, requestId: 'request-v34-run', operation: 'inspectRun', input: { schemaVersion: 1, scopeId: 'scope', runId: 'run' } });
      expect(runRead).toMatchObject({ ok: false, error: { code: 'RUNTIME_SERVICE_VERSION_UNSUPPORTED' } }); expect(runRead).not.toHaveProperty('result');
      const oldQueue = await reply({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION - 1, requestId: 'request-old-queue', operation: 'enqueueTargetQueue', delivery: { maxResultBytes: 4096 },
        input: { schemaVersion: 1, commandId: 'q', identity: { scopeId: 'scope', runId: 'run', taskId: 'task', attemptId: 'attempt', layoutRevision: 'layout', generation: 1 },
          target: { kind: 'git-ref', id: 'refs/heads/main' } } });
      expect(oldQueue).toMatchObject({ ok: false, error: { code: 'RUNTIME_SERVICE_VERSION_UNSUPPORTED' } });
      expect(oldQueue).not.toHaveProperty('result');
      // A lifecycle envelope older than the window is outside it and never dispatched: it gets the same refusal.
      expect(await reply({ schemaVersion: 22, requestId: 'request-4', operation: 'describeService', input: {} }))
        .toMatchObject({ schemaVersion: 22, ok: false, error: { code: 'RUNTIME_SERVICE_VERSION_UNSUPPORTED', params: { client: 22 } } });
      // v35: an older terminal's chat turn (here a v34 one) is answered with the typed refusal in its own envelope, never dispatched.
      const wire = await reply({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION - 1, requestId: 'request-5', operation: 'chatTurn', delivery: { maxResultBytes: 4096 },
        input: { schemaVersion: 1, scopeId: 'scope', turnId: 'turn', messages: [{ role: 'user', content: 'hi' }] } });
      expect(wire).toEqual({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION - 1, requestId: 'request-5', ok: false,
        error: { code: 'RUNTIME_SERVICE_VERSION_UNSUPPORTED', category: 'error', params: { service: RUNTIME_SERVICE_SCHEMA_VERSION, client: RUNTIME_SERVICE_SCHEMA_VERSION - 1 } } });
      // Both read it through the strict envelope parse of their version. A v33+ client renders it with its next step; the unchanged v32 client does not
      // know the code and shows its generic transport text (no run state). The released v32 build's own output is recorded from a real run, not here.
      const refusal = parseRuntimeServiceLifecycleResponse('request-5', RUNTIME_SERVICE_SCHEMA_VERSION - 1 as RuntimeServiceLifecycleVersion, wire);
      expect(() => acceptRuntimeClientResponse(refusal)).toThrow(expect.objectContaining({ code: 'RUNTIME_SERVICE_VERSION_UNSUPPORTED',
        params: { service: RUNTIME_SERVICE_SCHEMA_VERSION, client: RUNTIME_SERVICE_SCHEMA_VERSION - 1 },
        message: `The runtime service is newer than this program (protocol ${RUNTIME_SERVICE_SCHEMA_VERSION} vs ${RUNTIME_SERVICE_SCHEMA_VERSION - 1}). Open the terminal or app built with the installed deckent, then retry.` }));
      expect(() => acceptRuntimeClientResponse({ ...refusal, error: { ...refusal.error, code: 'CODE_UNKNOWN_TO_THIS_BUILD' } } as RuntimeServiceResponse)).toThrow(expect.objectContaining({
        code: 'RUNTIME_SERVICE_TRANSPORT', message: 'The runtime response could not be delivered safely. Inspect recorded state before retrying.' }));
      // A turn closed unanswered is that typed error on the client (seen here from a v30 client at a service that does not speak v30).
      const older = createServer(socket => socket.once('data', () => socket.destroy())), olderEndpoint = join(dirname(options.endpoint), 'older.sock');
      await new Promise<void>(resolve => older.listen(olderEndpoint, resolve)); await chmod(olderEndpoint, 0o600);
      try {
        await expect(turnLocalRuntime({ ...options, endpoint: olderEndpoint }, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-6', operation: 'chatTurn',
          delivery: { maxResultBytes: 4096 }, input: { schemaVersion: 1, scopeId: 'scope', turnId: 'turn', messages: [{ role: 'user', content: 'hi' }] } }, () => undefined))
          .rejects.toSatisfy(error => { expectCode(error, 'LOCAL_RUNTIME_TRANSPORT'); return true; });
      } finally { older.close(); }
      expect(seen).toEqual([`35:describeService`, `35:shutdownService`, `35:describeService`, `35:describeService`]);
    } finally { await server.dispose(); }
  });

  it('carries bounded typed-error parameters in the current and the previous (v15) lifecycle envelope', async () => {
    const { options } = await fixture();
    const server = await startLocalRuntimeSocketServer(options, async request => ({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: false,
      error: { code: 'CONFIG_VALIDATION', category: 'config', params: { issues: 'terminal.scopeId: unrecognized key' } } }));
    try {
      await expect(requestLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'inspectRun', input: {} }))
        .resolves.toMatchObject({ ok: false, error: { code: 'CONFIG_VALIDATION', params: { issues: 'terminal.scopeId: unrecognized key' } } });
      const older = await requestLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION - 1, requestId: 'request-2', operation: 'describeService', input: {} });
      // The client normalizes the previous version's envelope to the current one; the parameters survive the round trip.
      expect(older).toEqual({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-2', ok: false,
        error: { code: 'CONFIG_VALIDATION', category: 'config', params: { issues: 'terminal.scopeId: unrecognized key' } } });
    } finally { await server.dispose(); }
  });

  it('rejects the retired v7 request envelope before dispatch', async () => {
    const { options } = await fixture(); let calls = 0;
    const server = await startLocalRuntimeSocketServer(options, async request => {
      calls++; return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: null };
    });
    try {
      const socket = await connect(options.endpoint), answered: Buffer[] = []; socket.on('data', chunk => answered.push(chunk));
      socket.end(encodeServiceFrame({ schemaVersion: 7, requestId: 'retired-v7', operation: 'inspectRun', input: {} }, 4096));
      await new Promise<void>(resolve => socket.once('close', () => resolve()));
      expect(calls).toBe(0);
      expect(JSON.parse(Buffer.concat(answered).subarray(4).toString('utf8'))).toMatchObject({ schemaVersion: 7, requestId: 'retired-v7', ok: false,
        error: { code: 'RUNTIME_SERVICE_VERSION_UNSUPPORTED', params: { service: RUNTIME_SERVICE_SCHEMA_VERSION, client: 7 } } });
    } finally { await server.dispose(); }
  });

  it('does not dispatch malformed or extra frames', async () => {
    const { options } = await fixture();
    let calls = 0;
    const server = await startLocalRuntimeSocketServer(options, async request => {
      calls += 1; return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: null };
    });
    try {
      const socket = await connect(options.endpoint);
      const frame = encodeServiceFrame({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'inspectRun', input: {} }, 4096);
      socket.end(Buffer.concat([frame, Buffer.from([0])]));
      await new Promise<void>(resolve => socket.once('close', () => resolve()));
      expect(calls).toBe(0);
    } finally { await server.dispose(); }
  });
});

describe.skipIf(process.platform !== 'linux')('local runtime socket peer identity and endpoint custody', () => {
  it('delivers immutable kernel peer identity instead of client supplied actor fields', async () => {
    const { options } = await fixture();
    const server = await startLocalRuntimeSocketServer(options, async (request, peer) => {
      expect(Object.isFrozen(peer)).toBe(true);
      return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: peer };
    });
    try {
      await expect(requestLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'peer-proof',
        operation: 'inspectRun', input: { actor: { uid: 0, pid: 1 } } })).resolves.toMatchObject({
        ok: true, result: { uid: process.getuid!(), gid: process.getgid!(), pid: process.pid, assurance: 'linux-so-peercred' },
      });
    } finally { await server.dispose(); }
  });

  it('authenticates a live native peer and revokes its session when that connection closes', async () => {
    const { options } = await fixture(); const clock = new SystemTrustedClock();
    let retained: Awaited<ReturnType<typeof createLocalPeerSession>> | undefined;
    let session: Awaited<ReturnType<typeof authenticateSession>>['session'] | undefined;
    const server = await startLocalRuntimeSocketServer(options, async (request, peer) => {
      retained = await createLocalPeerSession(peer, ['scope'], 10_000, clock);
      const authenticated = await authenticateSession(retained, retained, clock, undefined, 'scope');
      session = authenticated.session;
      return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: { active: true } };
    });
    try {
      await expect(requestLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'session-proof',
        operation: 'inspectRun', input: {} })).resolves.toMatchObject({ ok: true, result: { active: true } });
      await server.dispose();
      expect(await retained!.isSessionActive(session!)).toBe(false);
    } finally { await server.dispose(); }
  });

  it('rejects a fully disconnected live client before a privileged mutation while allowing request half-close', async () => {
    const { options } = await fixture(); const clock = new SystemTrustedClock();
    let ready!: () => void; const admitted = new Promise<void>(resolve => { ready = resolve; });
    let proceed!: () => void; const barrier = new Promise<void>(resolve => { proceed = resolve; });
    let finish!: (value: { active: boolean; eventAborted: boolean }) => void;
    const active = new Promise<{ active: boolean; eventAborted: boolean }>(resolve => { finish = resolve; });
    const server = await startLocalRuntimeSocketServer(options, async (request, peer) => {
      const authority = await createLocalPeerSession(peer, ['scope'], 10_000, clock);
      const verified = await authenticateSession(authority, authority, clock, undefined, 'scope');
      ready(); await barrier;
      finish({ active: await authority.isSessionActive(verified.session), eventAborted: peer.connection!.aborted });
      return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: null };
    });
    const client = await connect(options.endpoint); client.on('error', () => undefined);
    try {
      client.end(encodeServiceFrame({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'disconnect', operation: 'inspectRun', input: {} }, options.inputMaxBytes));
      await admitted;
      const closed = once(client, 'close'); client.destroy(); await closed; proceed();
      expect(await active).toEqual({ active: false, eventAborted: false }); // Kernel witness rejects before the delayed Node close event.
    } finally { proceed(); client.destroy(); await server.dispose(); }
  });

  it('releases the guard when endpoint cleanup is refused without deleting the replacement', async () => {
    const { options } = await fixture();
    const handler = async (request: { requestId: string }) => ({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION,
      requestId: request.requestId, ok: true as const, result: null });
    const server = await startLocalRuntimeSocketServer(options, handler);
    await rm(options.endpoint); await writeFile(options.endpoint, 'replacement', { mode: 0o600 });
    await expect(server.dispose()).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_ENDPOINT_UNSAFE' });
    expect(await readFile(options.endpoint, 'utf8')).toBe('replacement');
    await rm(options.endpoint);
    const next = await startLocalRuntimeSocketServer(options, handler);
    await next.dispose();
  });

  it('a clean stop or a released guard removes its own empty /tmp/dk-* directory; content and foreign parents stay (g4-temizlik)', async () => {
    const { root, options } = await fixture(), layout = resolveProductLayout({ projectRoot: root });
    const handler = async (request: { requestId: string }) => ({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION,
      requestId: request.requestId, ok: true as const, result: null });
    const endpoint = await prepareRuntimeSocket(layout), parent = dirname(endpoint); owned.push(parent);
    expect(parent).toMatch(/^\/tmp\/dk-\d+-[0-9a-f]{64}$/u);
    await (await startLocalRuntimeSocketServer({ ...options, endpoint }, handler)).dispose();
    await expect(lstat(parent)).rejects.toMatchObject({ code: 'ENOENT' });
    // A reader (client, doctor) sees a stopped service, not an unsafe endpoint.
    await expect(prepareRuntimeSocket(layout, false)).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_UNAVAILABLE' });
    const elsewhere = await mkdtemp(join(tmpdir(), 'dk-elsewhere-')); owned.push(elsewhere); await symlink(elsewhere, parent); expect(await observeRuntimeSocket(layout)).toBe('unknown'); // BeUser lifecycle (Astra 2842 R3): a linked parent is never a safe absence; no parent or an own empty one is.
    await rm(parent); expect(await observeRuntimeSocket(layout)).toBe('absent'); await prepareRuntimeSocket(layout); expect(await observeRuntimeSocket(layout)).toBe('absent');
    // J3 (full suite 1d30f87a): a client racing the stop after `prepareRuntimeSocket` also reads a stopped service, not an unsafe endpoint.
    await expect(requestLocalRuntime({ ...options, endpoint }, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'inspectRun', input: {} }))
      .rejects.toSatisfy(error => { expectCode(error, 'LOCAL_RUNTIME_UNAVAILABLE'); return true; });
    await prepareRuntimeSocket(layout); await (await acquireLocalRuntimeSocketGuard({ ...options, endpoint })).release();
    await expect(lstat(parent)).rejects.toMatchObject({ code: 'ENOENT' });
    await prepareRuntimeSocket(layout); await writeFile(join(parent, 'keep'), 'kept', { mode: 0o600 });
    await (await startLocalRuntimeSocketServer({ ...options, endpoint }, handler)).dispose();
    expect(await readFile(join(parent, 'keep'), 'utf8')).toBe('kept');
    await (await startLocalRuntimeSocketServer(options, handler)).dispose();
    expect((await lstat(dirname(options.endpoint))).isDirectory()).toBe(true);
  });

  it('holds exclusive ownership and releases it on ordered close', async () => {
    const { options } = await fixture();
    const first = await startLocalRuntimeSocketServer(options, async request => ({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION,
      requestId: request.requestId, ok: true, result: null }));
    try {
      await expect(startLocalRuntimeSocketServer(options, async request => ({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION,
        requestId: request.requestId, ok: true, result: null }))).rejects.toSatisfy(error => {
          expectCode(error, 'LOCAL_RUNTIME_ALREADY_RUNNING'); return true;
        });
      first.stopAccepting();
      await expect(startLocalRuntimeSocketServer(options, async request => ({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION,
        requestId: request.requestId, ok: true, result: null }))).rejects.toSatisfy(error => {
          expectCode(error, 'LOCAL_RUNTIME_ALREADY_RUNNING'); return true;
        });
    } finally { await first.dispose(); }
    const restarted = await startLocalRuntimeSocketServer(options, async request => ({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION,
      requestId: request.requestId, ok: true, result: null }));
    await restarted.dispose();
  });

  it('reclaims only the stale filesystem socket after a killed owner releases the kernel guard', async () => {
    const { options } = await fixture();
    const childSource = `
      const { createHash } = require('node:crypto');
      const { chmodSync } = require('node:fs');
      const { createServer } = require('node:net');
      const endpoint = process.argv[1];
      const guard = '\\0deckent-' + createHash('sha256').update(endpoint + '\\0' + process.getuid()).digest('hex');
      const held = createServer({ allowHalfOpen: true });
      held.listen(guard, () => {
        const service = createServer({ allowHalfOpen: true });
        service.listen(endpoint, () => { chmodSync(endpoint, 0o600); process.stdout.write('READY\\n'); });
      });`;
    const child = spawn(process.execPath, ['-e', childSource, options.endpoint], { stdio: ['ignore', 'pipe', 'pipe'] });
    try {
      const ready = await Promise.race([
        once(child.stdout!, 'data').then(([chunk]) => String(chunk)),
        new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error('child readiness timeout')), 2_000)),
      ]);
      expect(ready).toContain('READY');
      await terminate(child);
      expect((await lstat(options.endpoint)).isSocket()).toBe(true);
      const restarted = await startLocalRuntimeSocketServer(options, async request => ({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION,
        requestId: request.requestId, ok: true, result: null }));
      await restarted.dispose();
    } finally { await terminate(child); }
  });

  it('never deletes an unsafe endpoint file or symlink', async () => {
    const regular = await fixture();
    await writeFile(regular.options.endpoint, 'keep');
    await expect(startLocalRuntimeSocketServer(regular.options, async request => ({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION,
      requestId: request.requestId, ok: true, result: null }))).rejects.toSatisfy(error => {
        expectCode(error, 'LOCAL_RUNTIME_ENDPOINT_UNSAFE'); return true;
      });
    expect(await readFile(regular.options.endpoint, 'utf8')).toBe('keep');

    const linked = await fixture();
    const target = join(linked.root, 'target');
    await writeFile(target, 'keep');
    await symlink(target, linked.options.endpoint);
    await expect(startLocalRuntimeSocketServer(linked.options, async request => ({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION,
      requestId: request.requestId, ok: true, result: null }))).rejects.toSatisfy(error => {
        expectCode(error, 'LOCAL_RUNTIME_ENDPOINT_UNSAFE'); return true;
      });
    expect(await readFile(target, 'utf8')).toBe('keep');
  });


});

describe.skipIf(process.platform !== 'linux')('local runtime socket response delivery', () => {
  it('disconnects only the aborting client after admission while its held handler settles once', async () => {
    const { options } = await fixture(); const controller = new AbortController();
    let release!: () => void; let entered!: () => void; let calls = 0; let settled = 0;
    const gate = new Promise<void>(resolve => { release = resolve; }); const started = new Promise<void>(resolve => { entered = resolve; });
    const server = await startLocalRuntimeSocketServer(options, async request => {
      calls++; entered(); await gate; settled++;
      return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: null };
    });
    try {
      const pending = requestLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'inspectRun', input: {} }, controller.signal);
      await started; controller.abort();
      await expect(pending).rejects.toSatisfy(error => { expectCode(error, 'LOCAL_RUNTIME_TRANSPORT'); return true; });
      expect(calls).toBe(1); expect(settled).toBe(0);
      release();
      for (let i = 0; i < 20 && settled === 0; i++) await new Promise(resolve => setTimeout(resolve, 1));
      expect(settled).toBe(1); expect(calls).toBe(1);
    } finally { release(); await server.dispose(); }
  });

  it('continues an admitted handler after the client disconnects', async () => {
    const { options } = await fixture();
    let complete!: () => void;
    const completed = new Promise<void>(resolve => { complete = resolve; });
    const server = await startLocalRuntimeSocketServer(options, async request => {
      await new Promise(resolve => setTimeout(resolve, 20));
      complete();
      return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: null };
    });
    try {
      const socket = await connect(options.endpoint);
      socket.end(encodeServiceFrame({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'inspectRun', input: {} }, 4096));
      socket.destroy();
      await completed;
    } finally { await server.dispose(); }
  });

  it('hands a wrapped reply off once after its successful response flush', async () => {
    const { options } = await fixture(); let handoffs = 0;
    const server = await startLocalRuntimeSocketServer(options, async request => ({ response: { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION,
      requestId: request.requestId, ok: true, result: null }, afterResponseOrDisconnect() { handoffs++; } }));
    try {
      await expect(requestLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'inspectRun', input: {} }))
        .resolves.toMatchObject({ ok: true });
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(handoffs).toBe(1);
    } finally { await server.dispose(); }
  });

  it('hands a wrapped reply off after a client disconnects before its handler resolves', async () => {
    const { options } = await fixture(); let release!: () => void; let entered!: () => void; let handoffs = 0;
    const gate = new Promise<void>(resolve => { release = resolve; }); const started = new Promise<void>(resolve => { entered = resolve; });
    const server = await startLocalRuntimeSocketServer(options, async request => {
      entered(); await gate;
      return { response: { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: null }, afterResponseOrDisconnect() { handoffs++; } };
    });
    try {
      const socket = await connect(options.endpoint);
      socket.end(encodeServiceFrame({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'inspectRun', input: {} }, 4096));
      await started; socket.destroy(); release();
      for (let i = 0; i < 20 && handoffs === 0; i++) await new Promise(resolve => setTimeout(resolve, 1));
      expect(handoffs).toBe(1);
    } finally { await server.dispose(); }
  });

  it('does not provide a handoff when the handler throws a plain transport response', async () => {
    const { options } = await fixture(); let handlers = 0;
    const server = await startLocalRuntimeSocketServer(options, async () => { handlers++; throw new Error('private'); });
    try {
      await expect(requestLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'inspectRun', input: {} }))
        .resolves.toMatchObject({ ok: false });
      expect(handlers).toBe(1);
    } finally { await server.dispose(); }
  });

  it('delivers a typed response limit and hands the admitted effect off exactly once', async () => {
    const { options } = await fixture(); let handoffs = 0;
    const server = await startLocalRuntimeSocketServer(options, async request => ({ response: { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION,
      requestId: request.requestId, ok: true, result: 'x'.repeat(options.responseMaxBytes) }, afterResponseOrDisconnect() { handoffs++; } }));
    try {
      await expect(requestLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'inspectRun', input: {} }))
        .resolves.toEqual({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', ok: false, error: { code: 'RUNTIME_SERVICE_RESPONSE_LIMIT', category: 'error' } });
      for (let i = 0; i < 20 && handoffs === 0; i++) await new Promise(resolve => setTimeout(resolve, 1));
      expect(handoffs).toBe(1);
    } finally { await server.dispose(); }
  });

  it('checks the actual correlated error envelope before dispatch at the exact byte boundary', async () => {
    const { options } = await fixture(); const requestId = 'çağrı-"\\-界'; let effects = 0;
    const expected = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId, ok: false, error: { code: 'RUNTIME_SERVICE_RESPONSE_LIMIT', category: 'error' } };
    const errorBytes = Buffer.byteLength(JSON.stringify(expected), 'utf8');
    for (const responseMaxBytes of [errorBytes - 1, errorBytes]) {
      const bounded = { ...options, responseMaxBytes };
      const server = await startLocalRuntimeSocketServer(bounded, async request => {
        effects++;
        return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: 'x'.repeat(options.responseMaxBytes) };
      });
      try {
        const response = requestLocalRuntime(bounded, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId, operation: 'inspectRun', input: {} });
        if (responseMaxBytes < errorBytes) { await expect(response).rejects.toBeDefined(); expect(effects).toBe(0); }
        else { await expect(response).resolves.toEqual(expected); expect(effects).toBe(1); }
      } finally { await server.dispose(); }
    }
  });

  it('disconnects a client without cancelling an admitted handler', async () => {
    const { options } = await fixture();
    let release!: () => void; let entered!: () => void; let completed = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const server = await startLocalRuntimeSocketServer(options, async request => {
      entered(); await gate; completed = true;
      return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: null };
    });
    try {
      const socket = await connect(options.endpoint);
      socket.end(encodeServiceFrame({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'inspectRun', input: {} }, 4096));
      await started; server.stopAccepting(); const disposed = server.dispose(); server.disconnectClients();
      await disposed; expect(completed).toBe(false); release();
      for (let i = 0; i < 20 && !completed; i++) await new Promise(resolve => setTimeout(resolve, 1));
      expect(completed).toBe(true);
    } finally { server.disconnectClients(); await server.dispose(); }
  });

  it('rejects a handler response with the wrong correlation identity', async () => {
    const { options } = await fixture();
    const server = await startLocalRuntimeSocketServer(options, async () => ({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION,
      requestId: 'foreign-request', ok: true, result: 'private' }));
    try {
      await expect(requestLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'inspectRun', input: {} }))
        .resolves.toEqual({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', ok: false,
          error: { code: 'RUNTIME_SERVICE_TRANSPORT', category: 'error' } });
    } finally { await server.dispose(); }
  });
});

describe.skipIf(process.platform !== 'linux')('local runtime socket lifecycle edges', () => {
  it('sanitizes a synchronous handler failure and does not strand the server', async () => {
    const { options } = await fixture();
    const server = await startLocalRuntimeSocketServer(options, () => { throw new Error('private'); });
    try {
      await expect(requestLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'inspectRun', input: {} }))
        .resolves.toEqual({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', ok: false,
          error: { code: 'RUNTIME_SERVICE_TRANSPORT', category: 'error' } });
    } finally { await server.dispose(); }
  });

  it('disconnects a pre-admission half-open request while retaining the guard until disposal', async () => {
    const fixtureValue = await fixture();
    const options = { ...fixtureValue.options, headerTimeoutMs: 1_000 };
    const server = await startLocalRuntimeSocketServer(options, async request => ({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION,
      requestId: request.requestId, ok: true, result: null }));
    const socket = await connect(options.endpoint);
    socket.write(Buffer.from([0, 0]));
    server.stopAccepting();
    const guard = `\0deckent-${createHash('sha256').update(`${options.endpoint}\0${process.getuid!()}`).digest('hex')}`;
    const intruder = await connect(guard);
    let disposed = false;
    const disposing = server.dispose().then(() => { disposed = true; });
    await new Promise(resolve => setTimeout(resolve, 20)); expect(disposed).toBe(false);
    server.disconnectClients(); await expect(disposing).resolves.toBeUndefined();
    intruder.destroy();
    socket.destroy();
  });

  it('rejects a peer that closes without a response instead of hanging', async () => {
    const { options } = await fixture();
    const raw = createServer({ allowHalfOpen: true }, socket => socket.destroy());
    await new Promise<void>((resolve, reject) => {
      raw.once('error', reject); raw.listen(options.endpoint, () => { raw.off('error', reject); resolve(); });
    });
    await chmod(options.endpoint, 0o600);
    try {
      await expect(requestLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', operation: 'inspectRun', input: {} }))
        .rejects.toSatisfy(error => { expectCode(error, 'LOCAL_RUNTIME_TRANSPORT'); return true; });
    } finally { await new Promise<void>(resolve => raw.close(() => resolve())); }
  });
});

// Astra delta 3 R1 (alpha.56.1): a restrictive ambient umask masks mkdir/mkdtemp's 0700 (0177 gives 0600). An isolated child (umask is
// process-wide) runs the built adapter: the start's directory and the native staging directory are made 0700, the real native
// listener publishes, a client request reaches a stub handler (inspectRun, not the service), and dispose removes the endpoint. The real service
// start + describe under these umasks is in terminal-pty-process.test.ts. Needs `dist/` (`npm run build`).
const CHILD = String.raw`
const [dist, root, mask] = process.argv.slice(1);
const { prepareRuntimeSocket, startLocalRuntimeSocketServer, requestLocalRuntime } = await import(dist + '/adapters/index.js');
const { resolveProductLayout } = await import(dist + '/platform/index.js');
const { RUNTIME_SERVICE_SCHEMA_VERSION } = await import(dist + '/engine/index.js');
const { lstat } = await import('node:fs/promises'); const { dirname } = await import('node:path');
process.umask(Number.parseInt(mask, 8));
try {
  const endpoint = await prepareRuntimeSocket(resolveProductLayout({ projectRoot: root }));
  const options = { endpoint, maxConnections: 2, inputMaxBytes: 4096, responseMaxBytes: 4096, headerTimeoutMs: 2000, responseTimeoutMs: 2000, acceptRetryDelayMs: 25, acceptRetryLimit: 3 };
  const server = await startLocalRuntimeSocketServer(options, async request => ({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: { answered: true } }));
  const parentMode = (await lstat(dirname(endpoint))).mode & 0o777, socketMode = (await lstat(endpoint)).mode & 0o777;
  const reply = await requestLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'umask-1', operation: 'inspectRun', input: {} });
  await server.dispose();
  const gone = await lstat(endpoint).then(() => false, error => error.code === 'ENOENT');
  console.log(JSON.stringify({ parentMode, socketMode, reply, gone }));
} catch (error) { console.log(JSON.stringify({ code: error.code ?? String(error) })); }
`;
describe.skipIf(process.platform !== 'linux')('restrictive umask, native publication with a stub handler (Astra delta 3 R1)', () => {
  for (const mask of ['100', '177']) it(`umask ${mask}: the real native listener publishes, a stub inspectRun handler answers, dispose removes it`, async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-umask-')); owned.push(root);
    const dist = join(import.meta.dirname, '../../../dist');
    const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD, dist, root, mask], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = ''; child.stdout!.on('data', chunk => { out += String(chunk); }); await once(child, 'close');
    const result = JSON.parse(out.trim().split('\n').at(-1)!) as Record<string, unknown>;
    owned.push(dirname(runtimeSocketLocation(resolveProductLayout({ projectRoot: root }))));
    expect(result).toEqual({ parentMode: 0o700, socketMode: 0o600, reply: { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'umask-1', ok: true, result: { answered: true } }, gone: true });
  });
});
