import { ErrorRegistry } from '#platform/index.js';
import { createRuntimeServiceClient, RUNTIME_SERVICE_SCHEMA_VERSION, SurfaceJournal, followSurfaceSubscription, type SurfaceSubscriberPorts } from '#engine/index.js';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { followLocalRuntime, startLocalRuntimeSocketServer, turnLocalRuntime, type LocalRuntimeSocketOptions,
  type RuntimeServiceTurnChannel } from '../../../src/adapters/core/local-runtime-socket/index.js';
import type { AgentTurnStreamEvent } from '../../../src/domain/index.js';

const owned: string[] = [];
async function fixture(responseMaxBytes = 4096): Promise<LocalRuntimeSocketOptions> {
  const root = await mkdtemp(join(tmpdir(), 'deckent-runtime-turn-')); owned.push(root);
  const parent = join(root, 'private'); await mkdir(parent, { mode: 0o700 });
  return { endpoint: join(parent, 'runtime.sock'), maxConnections: 8, inputMaxBytes: 4096, responseMaxBytes,
    acceptRetryDelayMs: 25, acceptRetryLimit: 3, headerTimeoutMs: 1_000, responseTimeoutMs: 1_000 };
}
afterEach(async () => { await Promise.all(owned.splice(0).map(path => rm(path, { recursive: true, force: true }))); });
const turnRequest = (requestId = 'request-1') => ({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId, operation: 'chatTurn' as const, delivery: { maxResultBytes: 2048 },
  input: { schemaVersion: 1, scopeId: 'scope-1', turnId: 'turn-1', messages: [{ role: 'user', content: 'hi' }] } });
const toolMessage = (i: number): AgentTurnStreamEvent => ({ kind: 'message', message: { role: 'tool', toolCallId: `c${i}`, name: 'read_file', content: `${i}:${'r'.repeat(900)}` } });

describe.skipIf(process.platform !== 'linux')('local runtime socket turn stream', () => {
  it('delivers every event in order, far past any per-response total, before exactly one final response', async () => {
    const options = await fixture();
    const mark = (seq: number) => `${'a'.repeat(32)}.${seq}.${'b'.repeat(16)}`, change = (seq: number) => ({ type: 'change' as const, kind: 'run' as const, id: `run-${seq}`, position: mark(seq) });
    const server = await startLocalRuntimeSocketServer(options, async (request, _peer, stream, turn, surface) => {
      expect(stream).toBeUndefined();
      // v33 subscription frames ride the same bounded channel as `surface` frames: ordered, pulled, then one final response.
      if (request.operation === 'followSurfaceEvents') {
        expect(turn).toBeUndefined();
        for (let i = 1; i <= 120; i++) { surface!.emit(change(i)); if (i % 10 === 0) await surface!.drained(); }
        return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: { schemaVersion: 1, end: 'stopping', position: mark(120) } };
      }
      expect(surface).toBeUndefined();
      // 200 tool messages of ~1 KiB each: ~50 × responseMaxBytes, with the producer waiting for the peer between steps.
      for (let i = 0; i < 200; i++) { turn!.emit(toolMessage(i)); if (i % 10 === 9) await turn!.drained(); }
      turn!.emit({ kind: 'text', text: 'It ' }); turn!.emit({ kind: 'text', text: 'exports a.' });
      return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: { done: true } };
    });
    try {
      const events: AgentTurnStreamEvent[] = [];
      const response = await turnLocalRuntime(options, turnRequest(), batch => events.push(...batch));
      expect(response).toEqual({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'request-1', ok: true, result: { done: true } });
      const messages = events.filter(event => event.kind === 'message');
      expect(messages).toEqual(Array.from({ length: 200 }, (_, i) => toolMessage(i)));
      // Adjacent text is coalesced, never reordered.
      expect(events.filter(event => event.kind === 'text')).toEqual([{ kind: 'text', text: 'It exports a.' }]);
      expect(events.at(-1)).toEqual({ kind: 'text', text: 'It exports a.' });
      const followed: unknown[] = [];
      await expect(followLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'follow-1', operation: 'followSurfaceEvents', delivery: { maxResultBytes: 2048 },
        input: { schemaVersion: 1, scopeId: 'scope-1', position: null } }, batch => followed.push(...batch)))
        .resolves.toMatchObject({ ok: true, result: { end: 'stopping', position: mark(120) } });
      expect(followed).toEqual(Array.from({ length: 120 }, (_, i) => change(i + 1)));
    } finally { await server.dispose(); }
  });

  it('aborts the turn signal after the first write that follows a peer disconnect, without any further write', async () => {
    const options = await fixture(); let channel: RuntimeServiceTurnChannel | undefined;
    let resolveSeen!: () => void; const seen = new Promise<void>(resolve => { resolveSeen = resolve; });
    let resolveGone!: () => void; const gone = new Promise<void>(resolve => { resolveGone = resolve; });
    let resolveAborted!: (value: boolean) => void; const aborted = new Promise<boolean>(resolve => { resolveAborted = resolve; });
    const server = await startLocalRuntimeSocketServer(options, async (request, _peer, _stream, turn) => {
      channel = turn; turn!.emit({ kind: 'text', text: 'working' });
      await gone;
      // A peer that closed after sending its request is seen at the next write (EPIPE); exactly one write happens here.
      turn!.emit({ kind: 'reasoning', text: 'still thinking' }); await turn!.drained();
      const until = performance.now() + 2_000;
      while (!turn!.signal.aborted && performance.now() < until) await new Promise(wake => setTimeout(wake, 10));
      resolveAborted(turn!.signal.aborted);
      return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: null };
    });
    try {
      const controller = new AbortController();
      const pending = turnLocalRuntime(options, turnRequest(), () => { resolveSeen(); }, controller.signal);
      await seen; controller.abort();
      await expect(pending).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_TRANSPORT' });
      await new Promise(wake => setTimeout(wake, 50)); resolveGone();
      expect(await aborted).toBe(true);
      // A cancelled channel never blocks its producer.
      await expect(channel!.drained()).resolves.toBe(false);
    } finally { await server.dispose(); }
  });

  it('retains admitted work, not the declined card, when a required frame overflows', async () => {
    const options = await fixture(2048);
    const server = await startLocalRuntimeSocketServer(options, async (request, _peer, _stream, turn) => {
      turn!.emit({ kind: 'work', callId: 'call_1', phase: 'admitted', runId: 'purchase' });
      turn!.emit({ kind: 'work', callId: 'call_2', phase: 'planning', attempt: 1 });
      turn!.emit({ kind: 'approval.settled', callId: 'call_2', approvalId: 'b', outcome: 'deny' });
      turn!.emit({ kind: 'message', message: { role: 'tool', toolCallId: 'c', name: 'read_file', content: 'x'.repeat(4096) } });
      return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: null };
    });
    try {
      const client = createRuntimeServiceClient({ attempt: async (_op, input, _delivery, signal, _delta, _version, emit) => {
        const response = await turnLocalRuntime(options, { ...turnRequest(), input }, batch => batch.forEach(emit!), signal);
        if (!response.ok) throw ErrorRegistry.createError(response.error.code);
        return response.result;
      }, readPolicy: async () => null, wait: async () => undefined, mapFailure: error => error });
      for (const language of ['en', 'tr']) {
        const failure = await client.chatTurn({ schemaVersion: 1, scopeId: 'scope', turnId: 'turn-1', language,
          messages: [{ role: 'user', content: 'go' }] }, () => {}).catch(error => error);
        expect(failure.code).toBe('RUNTIME_CHAT_EVENT_TOO_LARGE');
        const message = ErrorRegistry.get(failure.code, language, failure.params)?.message;
        expect(message).toContain('propose-work-7cd1ed40e5972b85d0c683f2a030b10f12fd53ee');
        expect(message?.match(/propose-work-/gu)).toHaveLength(1);
        expect(message).not.toMatch(/\/clear|\/do|retry|yeniden/iu);
      }
    } finally { await server.dispose(); }
  });

  it('fails closed instead of dropping a structured event that cannot fit one frame', async () => {
    const options = await fixture(2048); let signal: AbortSignal | undefined;
    const server = await startLocalRuntimeSocketServer(options, async (request, _peer, _stream, turn, surface) => {
      // A subscription frame that cannot fit is the same typed capacity failure, never `ok` with a clean stop.
      if (surface) {
        surface.emit({ type: 'change', kind: 'run', id: 'x'.repeat(4096), position: `${'a'.repeat(32)}.1.${'b'.repeat(16)}` }); await surface.drained();
        return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: { schemaVersion: 1, end: 'stopping', position: null } };
      }
      signal = turn!.signal;
      turn!.emit({ kind: 'message', message: { role: 'tool', toolCallId: 'c1', name: 'read_file', content: 'x'.repeat(4096) } });
      await turn!.drained();
      return { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: request.requestId, ok: true, result: { aborted: turn!.signal.aborted } };
    });
    try {
      const events: AgentTurnStreamEvent[] = [];
      const response = await turnLocalRuntime(options, turnRequest(), batch => events.push(...batch));
      expect(events).toEqual([]);
      expect(response).toMatchObject({ ok: false, error: { code: 'RUNTIME_CHAT_EVENT_TOO_LARGE' } }); expect(signal?.aborted).toBe(true);
      await expect(followLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'follow-1', operation: 'followSurfaceEvents', delivery: { maxResultBytes: 2048 },
        input: { schemaVersion: 1, scopeId: 'scope-1', position: null } }, () => undefined)).resolves.toMatchObject({ ok: false, error: { code: 'RUNTIME_SERVICE_RESPONSE_LIMIT' } });
      // The producer refuses before emitting (its typed failure is the request's answer): an empty snapshot larger than one frame, or a first
      // change larger than one frame.
      const journal = new SurfaceJournal(4), producer = (eventBytes: number): SurfaceSubscriberPorts => ({ journal, signal: new AbortController().signal, frameEvents: 64,
        eventBytes, heartbeatMs: 60_000, authorize: async () => ({ binding: 'b', kinds: ['run'] }), emit: () => { throw new Error('emitted past capacity'); },
        snapshot: async () => ({ items: { approval: [], run: [], worker: [], delivery: [], operation: [] }, truncated: false }), drained: async () => true });
      await expect(followSurfaceSubscription(producer(16), null)).rejects.toMatchObject({ code: 'RUNTIME_SERVICE_RESPONSE_LIMIT' });
      const emitted: unknown[] = [], roomy = { ...producer(512), emit: (event: unknown) => { emitted.push(event); } };
      const following = followSurfaceSubscription(roomy, null);
      await expect.poll(() => emitted.length).toBe(1);
      journal.append([{ kind: 'run', id: 'x'.repeat(600) }]);
      await expect(following).rejects.toMatchObject({ code: 'RUNTIME_SERVICE_RESPONSE_LIMIT' });
      expect(emitted).toEqual([expect.objectContaining({ type: 'snapshot', reason: 'start' })]);
    } finally { await server.dispose(); }
  });

  it('refuses a turn stream for a non-turn operation before connecting', async () => {
    const options = await fixture();
    await expect(turnLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'r', operation: 'inspectRun', input: {} }, () => undefined))
      .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_TRANSPORT' });
    // The same for a subscription follow of anything but `followSurfaceEvents` (nothing is listening on the fixture endpoint).
    await expect(followLocalRuntime(options, { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'r', operation: 'inspectRun', input: {} }, () => undefined))
      .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_TRANSPORT' });
  });
});
