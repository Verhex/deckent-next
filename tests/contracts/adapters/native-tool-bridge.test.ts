import { request as httpRequest, ServerResponse, type IncomingHttpHeaders } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createNativeToolBridge } from '#adapters/core/native-tool-bridge/index.js';
import { nativeCliAgent } from '#adapters/core/native-cli-registry/index.js';
import { createCodexState, createNormalizerState, normalizeCodexLine, nativeEgressLimits, openNativeEgressGateway } from '#adapters/core/native-connection/index.js';
import { EMPTY_RECORD_STREAM, feedRecordStream, finishRecordStream, snapshotKnownSecrets } from '#platform/index.js';
import { agentToolArgumentsDigest, runAgentTurn } from '#engine/core/agent-turn/index.js';
import type { NativeAgentToolResult, SameTurnPlanningPort, ToolSessionPort } from '#capabilities/index.js';

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => { await Promise.all(cleanup.splice(0).reverse().map(close => close())); });
const registry = nativeCliAgent('claude-code-stream-json')!;
const tool = { name: 'read_file', version: 1, toolClass: 'read' as const, description: 'Read a scoped file', inputSchema: { type: 'object' as const, properties: {} } };
const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } } };
const rpc = (id: number, name = tool.name, args: Record<string, unknown> = {}, meta: Record<string, unknown> = { 'claudecode/toolUseId': `tool-${id}` }) => ({
  jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args, _meta: meta } });
type Answer = { status: number; headers: IncomingHttpHeaders; body: string };
const jsonMessages = (answer: Answer) => answer.body.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
const resultEnvelope = (answer: Answer) => JSON.parse(jsonMessages(answer).find(message => message.result)?.result.content[0].text) as NativeAgentToolResult;
async function fixture(over: Partial<Parameters<typeof createNativeToolBridge>[0]> = {}, propose?: ToolSessionPort['propose']) {
  const directory = await mkdtemp(join(tmpdir(), 'native-bridge-')); cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const session = { schemaVersion: 1 as const, turnId: 'fixture-turn', generation: 1, tools: [tool], approvalTtlMs: 5000 };
  const submit = vi.fn<ToolSessionPort['propose']>(propose ?? (async (call) => ({ schemaVersion: 1, turnId: session.turnId, generation: session.generation,
    deckentCallId: call.id, outcome: { status: 'ok', text: 'scoped-result' } })));
  const closure = { turnId: session.turnId, generation: session.generation, pendingCallIds: [], termination: 'confirmed' as const, effects: 'unknown' as const };
  const port: ToolSessionPort = { session, selected: vi.fn(), propose: submit, cancel: vi.fn(async () => ({ ...closure, kind: 'cancelled' as const })), revoke: vi.fn(async () => ({ ...closure, kind: 'revoked' as const })) };
  const bridge = await createNativeToolBridge({ port, bridge: registry.bridge, correlationKind: 'claude-tool-use',
    limits: { idleMs: 300, maxConnections: 3, replayMaxEntries: 8, replayMaxBytes: registry.bridge.frameMaxBytes * 8 }, ...over });
  const gateway = await openNativeEgressGateway({ provider: registry.id, directory, mcp: bridge }); cleanup.push(() => gateway.close());
  const send = (body: unknown, options: { method?: string; headers?: Record<string, string>; path?: string; raw?: string; signal?: AbortSignal; onData?: () => void } = {}) => new Promise<Answer>((resolve, reject) => {
    const req = httpRequest({ socketPath: gateway.socketPath, path: options.path ?? bridge.url, method: options.method ?? 'POST', agent: false, signal: options.signal,
      headers: { host: bridge.sentinelHost, accept: 'application/json, text/event-stream', 'content-type': 'application/json',
        [registry.bridge.tokenHeaderName]: bridge.tokenHeader, ...options.headers } }, response => {
      let text = ''; response.on('data', chunk => { text += String(chunk); }); response.on('error', reject);
      if (options.onData) response.once('data', options.onData);
      response.on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body: text }));
    });
    req.on('error', reject); req.end(options.raw ?? (body === undefined ? undefined : JSON.stringify(body)));
  });
  const initialize = async () => { const answer = await send(init); expect(answer.status).toBe(200); return { 'mcp-session-id': String(answer.headers['mcp-session-id']) }; };
  return { bridge, gateway, submit, port, send, initialize };
}

it('keeps only the redacted Deckent error line from the bridge JSON in a failed Codex item', async () => {
  const f = await fixture({ correlationKind: 'codex-mcp' }, async call => ({ schemaVersion: 1, turnId: 'fixture-turn', generation: 1,
    deckentCallId: call.id, outcome: { status: 'error', text: '[deckent] read_file: error=denied private-value\nraw output' } }));
  const answer = await f.send(rpc(2, tool.name, {}, { callId: 'call', itemId: 'item' }), { headers: await f.initialize() });
  const result = jsonMessages(answer)[0].result;
  expect(result.isError).toBe(true);
  // Recorded codex-revoke/stdout.jsonl: failed MCP result with text content and null error.
  const state = createNormalizerState(['private-value'], 0, undefined, new Map([['mcp__deckent__read_file', 'read']]));
  const failed = (content: unknown, server = 'deckent') => normalizeCodexLine(JSON.stringify({ type: 'item.completed', item: {
    id: 'item_6', type: 'mcp_tool_call', server, tool: tool.name, arguments: {}, result: { content, structured_content: null }, error: null, status: 'failed' },
  }), state, createCodexState(), 1).at(-1);
  expect(failed(result.content)).toMatchObject({ kind: 'tool.result', schemaVersion: 5, status: 'error', reason: '[deckent] read_file: error=denied [REDACTED]' });
  expect(failed(result.content, 'other')).not.toHaveProperty('reason');
  expect(failed([{ type: 'text', text: '{broken' }])).toMatchObject({ kind: 'tool.result', schemaVersion: 1, status: 'error' });
});

it('routes only the exact sentinel; exposes only session tools and sends correlated proposals through K1', async () => {
  const trace = vi.fn(), f = await fixture({ trace }), headers = await f.initialize();
  const list = await f.send({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { headers });
  expect(jsonMessages(list)[0].result.tools.map((entry: { name: string }) => entry.name)).toEqual(['read_file']);
  const answer = await f.send(rpc(3), { headers }); expect(resultEnvelope(answer)).toMatchObject({ generation: 1, outcome: { text: 'scoped-result' } });
  expect(f.submit).toHaveBeenCalledOnce(); expect(f.submit.mock.calls[0]![1]).toMatchObject({ kind: 'claude-tool-use', toolUseId: 'tool-3' });
  const id = resultEnvelope(answer).deckentCallId;
  expect(trace.mock.calls.map(([event]) => event)).toEqual(['received', 'started', 'settled'].map(phase => ({
    phase, callId: id, name: 'read_file', atMs: expect.any(Number), ...(phase === 'settled' ? { durationMs: expect.any(Number), outcome: 'ok' } : {}) })));
  const forbidden = await f.send(rpc(4, 'decide_approval'), { headers }); expect(resultEnvelope(forbidden).outcome.text).toBe('NATIVE_BRIDGE_TOOL_UNKNOWN');
  expect(jsonMessages(forbidden)[0].result.isError).toBe(true);
  expect(resultEnvelope(forbidden).outcome.status).toBe('error');
  expect(f.submit).toHaveBeenCalledOnce();
  expect((await f.send(init, { path: '/mcp' })).status).toBe(403);
  expect((await f.send(init, { path: `${f.bridge.url}?redirect=1` })).status).toBe(403);
  expect((await f.send(init, { path: 'http://foreign.invalid/mcp' })).status).toBe(403);
  expect(f.gateway.egress()).toMatchObject({ refused: 3, other: 3 });
});

it('authenticates before parsing, rejects second initialize/foreign sessions and invalid Origin', async () => {
  const f = await fixture();
  const unauth = await f.send(undefined, { raw: 'not-json', headers: { Authorization: '' } });
  expect(unauth.status).toBe(403); expect(unauth.body).toContain('NATIVE_BRIDGE_TOKEN_INVALID');
  const headers = await f.initialize();
  expect((await f.send(init)).body).toContain('NATIVE_BRIDGE_SESSION_INVALID');
  expect((await f.send(rpc(2), { headers: { 'mcp-session-id': 'foreign' } })).body).toContain('NATIVE_BRIDGE_SESSION_INVALID');
  expect((await f.send(rpc(2), { headers: { ...headers, Origin: 'https://foreign.invalid' } })).body).toContain('NATIVE_BRIDGE_ORIGIN_INVALID');
  expect(f.submit).not.toHaveBeenCalled(); expect(f.gateway.mcpStatistics().refused).toBe(4);
  expect(f.bridge.mcpStatistics()).toEqual(f.gateway.mcpStatistics());
  expect((await f.send({ ...rpc(2), id: 'x'.repeat(registry.bridge.frameMaxBytes / 2) }, { headers })).status).toBe(400);
});

it('refuses a batched POST before any tool execution or plan finalization', async () => {
  let preparation = false, reply: Answer | undefined;
  const tools = [{ ...tool, name: 'propose_work' }], finishPlanning = vi.fn(async () => 'proposed');
  const planning: SameTurnPlanningPort = {
    get active() { return preparation; }, pin: null, normalClosed: true, beforeTool: vi.fn(),
    privateResult: () => null, bindNativeSession: vi.fn(), bindDeliveryProjection: vi.fn(), preparationSettled: vi.fn(),
    preparationDelivered: vi.fn(), terminalEnvelope: vi.fn(), nativeClosed: vi.fn(), responseBody: vi.fn(), abandon: vi.fn(),
  };
  const execute = vi.fn(async () => {
    preparation = true;
    return { status: 'ok' as const, text: 'prepared' };
  });
  const result = await runAgentTurn({ nativeSession: { schemaVersion: 1, turnId: 'fixture-turn', generation: 1, approvalTtlMs: 5000, tools },
    messages: [{ role: 'user', content: 'fixture' }], tools, emit: vi.fn(), signal: new AbortController().signal, language: 'en' }, {
    planning, finishPlanning, execute, now: Date.now, authorize: async () => 'allow', describe: () => null,
    invokeRound: async () => { throw new Error('unexpected model round'); },
    invokeAgent: async ({ session }) => {
      const f = await fixture({ port: session }), headers = await f.initialize();
      reply = await f.send([rpc(2, 'propose_work'), rpc(3, 'propose_work')], { headers });
      return { status: 'responded', content: 'done', reasoning: '', finish: 'stop', toolCalls: [], usage: null };
    },
  });
  expect({ status: reply?.status, executions: execute.mock.calls.length, finalizations: finishPlanning.mock.calls.length })
    .toEqual({ status: 400, executions: 0, finalizations: 0 });
  expect(JSON.parse(reply!.body)).toMatchObject({ id: null, error: { data: { reason: 'NATIVE_BRIDGE_REQUEST_INVALID' } } });
  expect(result).toMatchObject({ finish: 'stop', answer: 'done' });
});

it.each(['claude-tool-use', 'codex-mcp'] as const)('replays pending and completed %s calls once, refuses changed arguments and never evicts to re-execute', async correlationKind => {
  let release!: () => void; const wait = new Promise<void>(resolve => { release = resolve; });
  const call = (id: number, args = {}) => correlationKind === 'claude-tool-use' ? rpc(id, tool.name, args)
    : rpc(id, tool.name, args, { callId: `call-${id}`, itemId: `item-${id}` });
  const entryLimited = correlationKind === 'claude-tool-use';
  const f = await fixture({ correlationKind, limits: { idleMs: 300, maxConnections: 3, replayMaxEntries: entryLimited ? 1 : 2,
    replayMaxBytes: registry.bridge.frameMaxBytes * (entryLimited ? 2 : 1) } }, async (call) => {
    await wait; return { schemaVersion: 1, turnId: 'fixture-turn', generation: 1, deckentCallId: call.id, outcome: { status: 'ok', text: 'once' } };
  });
  const headers = await f.initialize(), first = f.send(call(2), { headers });
  await vi.waitFor(() => expect(f.submit).toHaveBeenCalledOnce());
  expect((await f.send(call(2), { headers })).status).toBe(409);
  const acceptedReplay = vi.fn();
  const duplicate = f.send({ ...call(2), id: 3 }, { headers, onData: acceptedReplay });
  try { await vi.waitFor(() => expect(acceptedReplay).toHaveBeenCalledOnce()); } finally { release(); }
  const [a, b] = await Promise.all([first, duplicate]); expect(resultEnvelope(a)).toEqual(resultEnvelope(b));
  expect(resultEnvelope(await f.send(call(2), { headers }))).toEqual(resultEnvelope(a));
  expect(resultEnvelope(await f.send(call(2, { changed: true }), { headers })).outcome.text).toBe('NATIVE_BRIDGE_REPLAY_CONFLICT');
  expect.soft(f.bridge.replayLimitReached).toBe(false);
  expect(resultEnvelope(await f.send(call(5), { headers })).outcome.text).toBe('NATIVE_BRIDGE_REPLAY_LIMIT'); expect(f.submit).toHaveBeenCalledOnce();
  expect.soft(f.bridge.replayLimitReached).toBe(true);
  expect(resultEnvelope(await f.send(call(2), { headers }))).toEqual(resultEnvelope(a));
  expect(f.submit).toHaveBeenCalledOnce();
  await f.bridge.close();
  expect.soft(f.bridge.replayLimitReached).toBe(true);
});

it.each([
  { exit: 'guard', finish: 'error', note: 'This turn reached its tool-call limit. The remaining calls did not run. The answer is incomplete.' },
  { exit: 'cancel', finish: 'cancelled', note: /^Cancelled\./u },
  { exit: 'service', finish: 'error', note: /^The runtime service stopped during this turn/u },
  { exit: 'revoke', finish: 'cancelled', note: /^Cancelled\./u },
  { exit: 'uncertain', finish: 'error', note: /\(unknown\)/u },
])('keeps the $exit outcome truthful when the native bridge refuses a call at capacity', async ({ exit, finish, note }) => {
  const edit = { ...tool, name: 'write_file', toolClass: 'edit' as const }, tools = [edit];
  const parent = new AbortController(), execute = vi.fn(async () => exit === 'uncertain'
    ? { status: 'error' as const, text: 'fixture effect unresolved' } : { status: 'ok' as const, text: 'written' });
  const settled = vi.fn(async () => {});
  const result = await runAgentTurn({ nativeSession: { schemaVersion: 1, turnId: 'fixture-turn', generation: 1, approvalTtlMs: 5000, tools },
    messages: [{ role: 'user', content: 'fixture' }], tools, emit: vi.fn(), signal: parent.signal, language: 'en' }, {
    now: Date.now, describe: () => null, authorize: async () => 'allow', execute, settled, serviceStopping: () => exit === 'service',
    invokeRound: async () => { throw new Error('unexpected model round'); },
    invokeAgent: async ({ session, markToolLimitReached }) => {
      const f = await fixture({ port: session, limits: { idleMs: 300, maxConnections: 3, replayMaxEntries: 1, replayMaxBytes: registry.bridge.frameMaxBytes } });
      try {
        const headers = await f.initialize();
        const admitted = resultEnvelope(await f.send(rpc(2, edit.name), { headers }));
        expect(admitted.outcome.status).toBe(exit === 'uncertain' ? 'error' : 'ok');
        expect(resultEnvelope(await f.send(rpc(3, edit.name), { headers })).outcome.text).toBe('NATIVE_BRIDGE_REPLAY_LIMIT');
        if (f.bridge.replayLimitReached) markToolLimitReached();
        if (exit === 'cancel' || exit === 'service') parent.abort();
        if (exit === 'revoke') await session.revoke();
        // A CLI guard can stop the model round without the person cancelling.
        return { status: 'failed', state: 'cancelled' };
      } finally { await f.bridge.close(); }
    },
  });
  expect(execute).toHaveBeenCalledOnce();
  expect(settled).toHaveBeenCalledOnce();
  expect(result).toMatchObject({ finish, note: typeof note === 'string' ? note : expect.stringMatching(note), toolCalls: 1 });
});

it('selects pending results against the live K1 session and preserves ordinary chat replay', async () => {
  for (const prepare of [false, true]) {
    const waiting = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), duplicateStream = Promise.withResolvers<void>();
    const executions: string[] = [], deliveries: string[] = [];
    let candidate: string | undefined;
    const planning: SameTurnPlanningPort = {
      get active() { return candidate !== undefined; }, pin: null, normalClosed: true,
      beforeTool(id) { if (candidate && candidate !== id) throw new Error('stale call'); },
      privateResult: () => null, bindNativeSession: vi.fn(), bindDeliveryProjection: vi.fn(),
      preparationSettled: vi.fn(), preparationDelivered: vi.fn(), terminalEnvelope: vi.fn(), nativeClosed: vi.fn(), responseBody: vi.fn(), abandon: vi.fn(),
    };
    const tools = [tool, { ...tool, name: 'propose_work' }], finishPlanning = vi.fn(async () => 'proposed');
    const result = await runAgentTurn({ nativeSession: { schemaVersion: 1, turnId: 'fixture-turn', generation: 1, approvalTtlMs: 5000, tools },
      messages: [{ role: 'user', content: 'fixture' }], tools, emit: vi.fn(), signal: new AbortController().signal, language: 'en' }, {
      planning, finishPlanning, now: Date.now, authorize: async () => 'allow', describe: () => null,
      invokeRound: async () => { throw new Error('unexpected model round'); },
      execute: async (spec, _args, _signal, id) => {
        executions.push(spec.name);
        if (spec.name === 'propose_work') candidate = id;
        return { status: 'ok', text: spec.name };
      },
      invokeAgent: async ({ session }) => {
        const f = await fixture({ port: { ...session, async propose(call, correlation, signal) {
          const result = await session.propose(call, correlation, signal);
          if (call.name === tool.name) { waiting.resolve(); await release.promise; }
          return result;
        } } });
        const headers = await f.initialize();
        const first = f.send(rpc(2), { headers });
        await waiting.promise;
        const repeat = f.send({ ...rpc(2), id: 3 }, { headers, onData: duplicateStream.resolve });
        // The pending duplicate's own SSE emits a keepalive before preparation can begin.
        try {
          await duplicateStream.promise;
          if (prepare) {
            const prepared = resultEnvelope(await f.send(rpc(4, 'propose_work'), { headers }));
            expect(prepared.outcome).toEqual({ status: 'ok', text: 'propose_work' });
            deliveries.push(prepared.outcome.text);
          }
        } finally { release.resolve(); }
        for (const answer of await Promise.all([first, repeat])) {
          const outcome = resultEnvelope(answer).outcome;
          if (outcome.status === 'ok') deliveries.push(outcome.text);
          expect.soft(outcome).toEqual(prepare ? { status: 'error', text: 'BRAIN_SAME_TURN_REFUSED' } : { status: 'ok', text: tool.name });
        }
        return { status: 'responded', content: 'done', reasoning: '', finish: 'stop', toolCalls: [], usage: null };
      },
    });
    expect.soft(deliveries).toEqual(prepare ? ['propose_work'] : [tool.name, tool.name]);
    expect.soft(executions).toEqual(prepare ? [tool.name, 'propose_work'] : [tool.name]);
    expect.soft(result.finish).toBe(prepare ? 'error' : 'stop');
    expect.soft(finishPlanning).not.toHaveBeenCalled();
  }
});

it('checks both first and replay delivery behind HTTP backpressure and closes preparation during an uncertain earlier write', async () => {
  for (const mode of ['first', 'replay', 'ordinary', 'uncertain'] as const) {
    const blocked = Promise.withResolvers<() => void>(), selected = Promise.withResolvers<void>(), releaseResult = Promise.withResolvers<void>();
    const executions: string[] = [], written: string[] = [];
    let candidate: string | undefined, selections = 0, armed = true;
    const finishPlanning = vi.fn(async () => 'proposed'), beforeTool = vi.fn((id: string) => {
      if (candidate && candidate !== id) throw new Error('stale-terminal');
    });
    const planning: SameTurnPlanningPort = {
      get active() { return candidate !== undefined; }, pin: null, normalClosed: true, beforeTool,
      privateResult: () => null, bindNativeSession: vi.fn(), bindDeliveryProjection: vi.fn(), preparationSettled: vi.fn(),
      preparationDelivered: vi.fn(), terminalEnvelope: vi.fn(), nativeClosed: vi.fn(), responseBody: vi.fn(), abandon: vi.fn(),
    };
    const tools = [tool, { ...tool, name: 'propose_work' }];
    const write = ServerResponse.prototype.write;
    const spy = vi.spyOn(ServerResponse.prototype, 'write').mockImplementation(function (this: ServerResponse, ...args: Parameters<typeof write>) {
      const chunk = String(args[0]), early = chunk.includes('read_file');
      if (armed && this.req.headers['x-fixture-block-write'] === 'yes' && (mode === 'uncertain' ? early : chunk.startsWith(':'))) {
        armed = false;
        blocked.resolve(() => {
          Reflect.apply(write, this, args);
          this.emit('drain');
        });
        if (early) written.push(chunk);
        return false;
      }
      written.push(chunk);
      return Reflect.apply(write, this, args) as boolean;
    });
    let unexpected: unknown;
    try {
      const result = await runAgentTurn({ nativeSession: { schemaVersion: 1, turnId: 'fixture-turn', generation: 1, approvalTtlMs: 5000, tools },
        messages: [{ role: 'user', content: 'fixture' }], tools, emit: vi.fn(), signal: new AbortController().signal, language: 'en' }, {
        planning, finishPlanning, now: Date.now, authorize: async () => 'allow', describe: () => null,
        invokeRound: async () => { throw new Error('unexpected model round'); },
        execute: async (spec, _args, _signal, id) => {
          executions.push(spec.name);
          if (spec.name === 'propose_work') candidate = id;
          return { status: 'ok', text: spec.name };
        },
        invokeAgent: async ({ session }) => {
          const f = await fixture({ port: { ...session, checkResultDelivery(call) {
            if (call.name === tool.name && ++selections === (mode === 'replay' ? 2 : 1)) selected.resolve();
            return session.checkResultDelivery!(call);
          }, async propose(call, correlation, signal) {
            const answer = await session.propose(call, correlation, signal);
            if (call.name === tool.name && mode !== 'uncertain') await releaseResult.promise;
            return answer;
          } } });
          const headers = await f.initialize();
          const blockedHeaders = { ...headers, 'x-fixture-block-write': 'yes' };
          const first = f.send(rpc(2), { headers: mode === 'replay' ? headers : blockedHeaders }).catch(() => null);
          if (mode === 'replay') await vi.waitFor(() => expect(executions).toEqual([tool.name]));
          const repeat = mode === 'replay' ? f.send({ ...rpc(2), id: 3 }, { headers: blockedHeaders }).catch(() => null) : first;
          const resume = await blocked.promise;
          releaseResult.resolve();
          try {
            await selected.promise;
            if (mode === 'replay') expect(resultEnvelope((await first)!)).toMatchObject({ outcome: { status: 'ok', text: tool.name } });
            if (mode !== 'ordinary') await f.send(rpc(4, 'propose_work'), { headers }).catch(() => null);
          } catch (error) { unexpected = error; }
          finally { resume(); }
          await repeat;
          return { status: 'responded', content: 'done', reasoning: '', finish: 'stop', toolCalls: [], usage: null };
        },
      });
      if (unexpected) throw unexpected;
      const writtenEarlier = written.filter(frame => frame.includes('read_file'));
      expect.soft(writtenEarlier, mode).toHaveLength(mode === 'first' ? 0 : 1);
      expect.soft(written.filter(frame => frame.includes('propose_work')), mode).toHaveLength(mode === 'first' || mode === 'replay' ? 1 : 0);
      expect.soft(executions, mode).toEqual(mode === 'ordinary' ? [tool.name] : [tool.name, 'propose_work']);
      expect.soft(result.finish, mode).toBe(mode === 'ordinary' ? 'stop' : 'error');
      expect.soft(finishPlanning, mode).not.toHaveBeenCalled();
      if (candidate) expect.soft(beforeTool.mock.results.some(result => result.type === 'throw' && result.value.message === 'stale-terminal'), mode).toBe(true);
    } finally { spy.mockRestore(); releaseResult.resolve(); }
  }
});

it('closes a bound preparation on changed replay arguments without executing again', async () => {
  let candidate: { id: string; digest: string } | undefined, executions = 0;
  const finishPlanning = vi.fn(async () => 'proposed');
  const beforeTool = vi.fn((id: string, digest: string) => {
    if (candidate && (candidate.id !== id || candidate.digest !== digest)) throw new Error('stale-terminal');
  });
  const planning: SameTurnPlanningPort = {
    get active() { return candidate !== undefined; }, pin: null, normalClosed: true, beforeTool,
    privateResult: () => null, bindNativeSession: vi.fn(), bindDeliveryProjection: vi.fn(),
    preparationSettled: vi.fn(), preparationDelivered: vi.fn(), terminalEnvelope: vi.fn(), nativeClosed: vi.fn(), responseBody: vi.fn(), abandon: vi.fn(),
  };
  const tools = [{ ...tool, name: 'propose_work' }];
  let identical: NativeAgentToolResult | undefined, first: NativeAgentToolResult | undefined, conflict: NativeAgentToolResult | undefined;
  let sessionStopped = false;
  const turn = await runAgentTurn({ nativeSession: { schemaVersion: 1, turnId: 'fixture-turn', generation: 1, approvalTtlMs: 5000, tools },
    messages: [{ role: 'user', content: 'fixture' }], tools, emit: vi.fn(), signal: new AbortController().signal, language: 'en' }, {
    planning, finishPlanning, now: Date.now, authorize: async () => 'allow', describe: () => null,
    invokeRound: async () => { throw new Error('unexpected model round'); },
    execute: async (spec, args, _signal, id) => {
      executions++;
      candidate = { id, digest: agentToolArgumentsDigest(spec.name, args) };
      return { status: 'ok', text: 'prepared' };
    },
    invokeAgent: async ({ session }, _delta, signal) => {
      const f = await fixture({ port: session }), headers = await f.initialize(), original = rpc(2, 'propose_work');
      first = resultEnvelope(await f.send(original, { headers }));
      identical = resultEnvelope(await f.send({ ...original, id: 3 }, { headers }));
      conflict = resultEnvelope(await f.send({ ...original, id: 4, params: { ...original.params, arguments: { changed: true } } }, { headers }));
      sessionStopped = signal.aborted;
      return { status: 'responded', content: 'done', reasoning: '', finish: 'stop', toolCalls: [], usage: null };
    },
  });
  expect(first?.outcome).toEqual({ status: 'ok', text: 'prepared' });
  expect(identical).toEqual(first);
  expect(conflict?.outcome).toEqual({ status: 'error', text: 'NATIVE_BRIDGE_REPLAY_CONFLICT' });
  expect(executions).toBe(1);
  expect.soft(beforeTool).toHaveBeenCalledWith(first!.deckentCallId, agentToolArgumentsDigest('propose_work', { changed: true }));
  expect.soft(sessionStopped).toBe(true);
  expect.soft(turn.finish).toBe('error');
  expect.soft(finishPlanning).not.toHaveBeenCalled();
});

it('serves the ninth call through the registry budget of 128 calls and refuses the next call without an effect', async () => {
  const { maxConnections, replayMaxEntries, replayMaxBytes } = registry.bridge;
  const f = await fixture({ limits: { idleMs: 300, maxConnections: maxConnections!, replayMaxEntries: replayMaxEntries!, replayMaxBytes: replayMaxBytes! } });
  const headers = await f.initialize();
  for (let call = 1; call <= 128; call++) {
    expect(resultEnvelope(await f.send(rpc(call + 1), { headers })).outcome).toEqual({ status: 'ok', text: 'scoped-result' });
  }
  expect(resultEnvelope(await f.send(rpc(130), { headers })).outcome.text).toBe('NATIVE_BRIDGE_REPLAY_LIMIT');
  expect(f.submit).toHaveBeenCalledTimes(128);
});

it('returns after waiting longer than the configured idle bound with SSE keepalive', async () => {
  const f = await fixture({}, async call => { await new Promise(resolve => setTimeout(resolve, 750)); return {
    schemaVersion: 1, turnId: 'fixture-turn', generation: 1, deckentCallId: call.id, outcome: { status: 'ok', text: 'approved-later' } }; });
  const headers = await f.initialize(), answer = await f.send(rpc(2), { headers });
  expect(answer.body).toMatch(/:/u); expect(resultEnvelope(answer).outcome.text).toBe('approved-later');
  const guarded = await fixture({ port: { ...f.port, observeReadDecision: (_id, notify) => { notify('require-approval'); return () => {}; }, session: { ...f.port.session, readToolTimeoutMs: 30 } } });
  expect(resultEnvelope(await guarded.send(rpc(3), { headers: await guarded.initialize() })).outcome.text).toBe('approved-later');
});

it('cancels waiting K1 calls and closes persistent GET at turn end; stale tokens cannot enter the new generation', async () => {
  let signal: AbortSignal | undefined;
  const trace = vi.fn(), f = await fixture({ trace }, async (_call, _correlation, abort) => { signal = abort; return new Promise(() => undefined); });
  const headers = await f.initialize();
  const stream = httpRequest({ socketPath: f.gateway.socketPath, path: f.bridge.url, method: 'GET', agent: false,
    headers: { host: f.bridge.sentinelHost, accept: 'text/event-stream', Authorization: f.bridge.tokenHeader, ...headers } });
  const streamClosed = new Promise<void>(resolve => { stream.on('response', response => { response.on('data', () => undefined); response.on('close', resolve); response.on('error', () => undefined); }); stream.on('error', () => resolve()); }); stream.end();
  const call = f.send(rpc(2), { headers }).catch(() => null);
  await vi.waitFor(() => expect(f.submit).toHaveBeenCalledOnce());
  expect(trace.mock.calls.map(([event]) => event.phase)).toEqual(['received', 'started']);
  const timed = await fixture({ trace, port: { ...f.port, propose: () => new Promise(() => undefined), session: { ...f.port.session, readToolTimeoutMs: 50 } } });
  const timeout = await timed.send(rpc(3, tool.name, { path: 'private-value' }), { headers: await timed.initialize() });
  expect(resultEnvelope(timeout).outcome.text).toBe('NATIVE_BRIDGE_READ_TIMEOUT');
  const selectedReadTimeout = vi.fn();
  const codex = await fixture({ correlationKind: 'codex-mcp', port: { ...timed.port, selectedReadTimeout,
    propose: () => new Promise(() => undefined), session: { ...f.port.session, readToolTimeoutMs: 50 } } });
  const reply = await codex.send(rpc(4, tool.name, {}, { callId: 'wire', itemId: 'fc' }), { headers: await codex.initialize() });
  expect(resultEnvelope(reply).outcome.text).toBe('NATIVE_BRIDGE_READ_TIMEOUT');
  expect(selectedReadTimeout).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: resultEnvelope(reply).deckentCallId }),
    resultEnvelope(reply), JSON.stringify(resultEnvelope(reply)), expect.any(Function));
  expect(selectedReadTimeout.mock.calls[0]![3]()).toBe(true);
  expect(JSON.stringify(trace.mock.calls)).not.toContain('private-value');
  expect(trace.mock.calls.at(-1)![0]).toMatchObject({ phase: 'settled', outcome: 'timeout' });
  expect(await f.bridge.cancel()).toMatchObject({ kind: 'cancelled', effects: 'unknown' });
  expect(signal?.aborted).toBe(true); await call; await streamClosed;
  expect((await f.send(rpc(2), { headers })).status).toBe(403);
  const next = await fixture({ port: { ...f.port, session: { ...f.port.session, generation: 2 } } });
  expect((await next.send(init, { headers: { Authorization: f.bridge.tokenHeader } })).status).toBe(403);
});

it('handles MCP cancellation without re-executing the cancelled proposal', async () => {
  let aborted: AbortSignal | undefined;
  const f = await fixture({}, async (_call, _correlation, signal) => { aborted = signal; return new Promise(() => undefined); });
  const headers = await f.initialize(), call = f.send(rpc(2), { headers });
  await vi.waitFor(() => expect(f.submit).toHaveBeenCalledOnce());
  expect((await f.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } }, { headers })).status).toBe(202);
  await call; expect(aborted?.aborted).toBe(true);
  await f.send(rpc(2), { headers }); expect(f.submit).toHaveBeenCalledOnce();
});

it('bounds declared/chunked bodies and output frames, without invoking unknown effects or leaking secret values', async () => {
  const canary = 'LOGIN-CANARY-facade-fixture', f = await fixture({ bridge: { ...registry.bridge, bodyMaxBytes: 4096, frameMaxBytes: 2048 },
    knownSecrets: snapshotKnownSecrets([{ name: null, value: canary }]) }, async call => ({ schemaVersion: 1, turnId: 'fixture-turn', generation: 1,
    deckentCallId: call.id, outcome: { status: 'ok', text: canary + 'x'.repeat(3000) } }));
  const headers = await f.initialize();
  expect(resultEnvelope(await f.send(rpc(2), { headers })).outcome.text).toBe('NATIVE_BRIDGE_FRAME_LIMIT');
  const tooLarge = await f.send(undefined, { raw: 'x'.repeat(4097), headers: { ...headers, 'Content-Length': '4097' } });
  expect(tooLarge.status).toBe(413); expect(f.submit).toHaveBeenCalledOnce();
  expect((await f.send(undefined, { raw: 'x'.repeat(4097), headers: { ...headers, 'Transfer-Encoding': 'chunked' } })).status).toBe(413);
  expect(JSON.stringify(f.gateway.statistics())).not.toContain(canary);
});

it('WER-A publishes the selected redacted text only after the actual request id fits and invalidates it on closure', async () => {
  const canary = 'synthetic-selected-secret', selected = vi.fn<NonNullable<ToolSessionPort['selected']>>();
  let release!: () => void;
  const late = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture({ correlationKind: 'codex-mcp', bridge: { ...registry.bridge, frameMaxBytes: 2048 },
    knownSecrets: snapshotKnownSecrets([{ name: null, value: canary }]) }, async (call, correlation) => {
    if (correlation.kind === 'codex-mcp' && correlation.callId === 'late') await late;
    return { schemaVersion: 1, turnId: 'fixture-turn', generation: 1, deckentCallId: call.id, outcome: { status: 'error', text: canary + 'x'.repeat(900) } };
  });
  f.port.selected = selected;
  const headers = await f.initialize(), request = rpc(2, tool.name, {}, { callId: 'a', itemId: 'b' });
  const tooLarge = await f.send({ ...request, id: 'r'.repeat(1000) }, { headers });
  expect(resultEnvelope(tooLarge).outcome.text).toBe('NATIVE_BRIDGE_FRAME_LIMIT'); expect(selected).not.toHaveBeenCalled();
  const sent = await f.send(rpc(3, tool.name, {}, { callId: 'c', itemId: 'd' }), { headers });
  const [[host, text, live]] = selected.mock.calls as [Parameters<NonNullable<ToolSessionPort['selected']>>];
  expect(host.outcome.text).toContain(canary); expect(text).not.toContain(canary);
  expect(jsonMessages(sent)[0].result.content[0].text).toBe(text); expect(live()).toBe(true);
  const lateRequest = rpc(4, tool.name, {}, { callId: 'late', itemId: 'other' });
  const waiting = f.send(lateRequest, { headers });
  await vi.waitFor(() => expect(f.submit).toHaveBeenCalledTimes(3));
  await f.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 4 } }, { headers });
  await waiting; release();
  const replay = await f.send({ ...lateRequest, id: 5 }, { headers });
  expect(resultEnvelope(replay).outcome.text).toBe('NATIVE_BRIDGE_CANCELLED');
  expect(selected).toHaveBeenCalledOnce();
  await f.bridge.close(); expect(live()).toBe(false);
});
it('WER-A only the original SSE stream can establish ordinary error delivery', async () => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture({ correlationKind: 'codex-mcp',
    limits: { idleMs: 300, maxConnections: 1, replayMaxEntries: 8, replayMaxBytes: registry.bridge.frameMaxBytes * 8 } }, async (call, correlation) => {
    if (correlation.kind === 'codex-mcp' && correlation.callId === 'pending') await pending;
    return { schemaVersion: 1, turnId: 'fixture-turn', generation: 1, deckentCallId: call.id, outcome: { status: 'error', text: 'fixture-error' } };
  });
  const headers = await f.initialize(), abort = new AbortController();
  const call = rpc(2, tool.name, {}, { callId: 'pending', itemId: 'first' });
  const first = f.send(call, { headers, signal: abort.signal }).catch(() => null);
  await vi.waitFor(() => expect(f.submit).toHaveBeenCalledOnce());
  abort.abort();
  expect(await first).toBeNull();
  // The gateway has one MCP slot. Listing can complete only once the first stream releases it.
  await vi.waitFor(async () => expect((await f.send({ jsonrpc: '2.0', id: 6, method: 'tools/list' }, { headers })).status).toBe(200));
  release();
  expect(resultEnvelope(await f.send({ ...call, id: 3 }, { headers })).outcome.text).toBe('fixture-error');
  expect(f.port.selected).not.toHaveBeenCalled();
  expect(f.submit).toHaveBeenCalledOnce();
  const delivered = rpc(4, tool.name, {}, { callId: 'delivered', itemId: 'second' });
  const original = resultEnvelope(await f.send(delivered, { headers }));
  expect(resultEnvelope(await f.send({ ...delivered, id: 5 }, { headers }))).toEqual(original);
  expect(f.port.selected).toHaveBeenCalledOnce();
  expect(f.submit).toHaveBeenCalledTimes(2);
});

it('keeps nested JSON and incomplete text usable across both MCP encoding layers', async () => {
  const f = await fixture({}, async call => ({ schemaVersion: 1, turnId: 'fixture-turn', generation: 1, deckentCallId: call.id,
    outcome: { status: 'ok', text: JSON.stringify({ password: ['de', 'ger'].join(''), prompt: 'Enter password: ', cut: "password: '" + ['a', 'bc'].join('') }) } }));
  const headers = await f.initialize(), answer = await f.send(rpc(2), { headers });
  expect(JSON.parse(resultEnvelope(answer).outcome.text)).toEqual({ password: '[REDACTED]', prompt: 'Enter password: ', cut: "password: '[REDACTED]" });
  expect(f.submit).toHaveBeenCalledOnce();
});

it('preserves unknown outcomes, validates result identity, and redacts the Deckent token from tool output', async () => {
  let text = '', kind = 'ok';
  const f = await fixture({}, async call => { if (kind === 'throw') throw new Error('private-canary'); return {
    schemaVersion: 1, turnId: 'fixture-turn', generation: kind === 'wrong' ? 2 : 1, deckentCallId: call.id, outcome: { status: 'ok', text } }; });
  const headers = await f.initialize(); text = f.bridge.turnToken;
  expect(JSON.stringify(f.bridge)).not.toContain(text);
  expect((await f.send(rpc(2), { headers })).body).not.toContain(text);
  kind = 'wrong'; expect(resultEnvelope(await f.send(rpc(3), { headers })).outcome.text).toBe('NATIVE_BRIDGE_RESULT_INVALID');
  kind = 'throw'; const unknown = await f.send(rpc(4), { headers }); expect(resultEnvelope(unknown).outcome.text).toBe('NATIVE_BRIDGE_RESULT_UNKNOWN');
  expect(unknown.body).not.toContain('private-canary'); await f.send(rpc(4), { headers }); expect(f.submit).toHaveBeenCalledTimes(3);
  expect(await f.bridge.revoke()).toMatchObject({ kind: 'revoked', effects: 'unknown' });
  // A chat answer ending in an ordinary character is never masked as a turn-token fragment; a real fragment still is.
  const token = f.bridge.turnToken, known = snapshotKnownSecrets([{ name: f.bridge.tokenEnvName, value: token }]);
  const finish = (answer: string) => { const fed = feedRecordStream(EMPTY_RECORD_STREAM, answer, known); return fed.text + finishRecordStream(fed.state, known); };
  // Before the fixed head, an answer ending in the random token's first character showed "complete[REDACTED]" (~1/64).
  const ordinary = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!?)`';
  for (const end of ordinary) expect(finish(`agent complete${end}`)).toBe(`agent complete${end}`);
  for (const fragment of [token.slice(0, 1), token.slice(0, 12), token.slice(0, -1)]) {
    const shown = finish(`agent completed ${fragment}`);
    expect(shown).toMatch(/^agent completed \[REDACTED\]$/u); expect(shown).not.toContain(token.slice(0, 2));
  }
});

it('uses Codex metadata correlation and refuses absent correlation without invoking K1', async () => {
  const f = await fixture({ correlationKind: 'codex-mcp' }), headers = await f.initialize();
  expect(resultEnvelope(await f.send(rpc(2), { headers })).outcome.text).toBe('NATIVE_BRIDGE_CORRELATION_INVALID');
  await f.send(rpc(3, tool.name, {}, { callId: 'call_3', itemId: 'fc_3' }), { headers });
  expect(f.submit.mock.calls[0]![1]).toMatchObject({ kind: 'codex-mcp', callId: 'call_3', itemId: 'fc_3' });
});

it('reserves MCP connections within the existing gateway cap and keeps provider refusals separate', async () => {
  const f = await fixture();
  await expect(openNativeEgressGateway({ provider: registry.id, directory: '.', mcp: { ...f.bridge, maxConnections: nativeEgressLimits().connections } })).rejects.toMatchObject({ code: 'NATIVE_CONNECTION_UNAVAILABLE' });
  const headers = await f.initialize();
  const requests = Array.from({ length: 3 }, (_, index) => f.send(rpc(index + 2), { headers })); await Promise.all(requests);
  expect(f.gateway.mcpStatistics().requests).toBe(4); expect(f.gateway.egress().refused).toBe(0);
  expect(f.gateway.statistics().bytes).toBeGreaterThan(0);
});

it('refuses excess live MCP streams and fences new proposals on external turn abort', async () => {
  const controller = new AbortController();
  const f = await fixture({ signal: controller.signal, limits: { idleMs: 300, maxConnections: 1, replayMaxEntries: 2, replayMaxBytes: registry.bridge.frameMaxBytes * 2 } }, async () => new Promise(() => undefined));
  const headers = await f.initialize(), waiting = f.send(rpc(2), { headers }).catch(() => null);
  await vi.waitFor(() => expect(f.submit).toHaveBeenCalledOnce());
  expect((await f.send(rpc(3), { headers })).status).toBe(429);
  controller.abort(); await waiting;
  expect((await f.send(rpc(3), { headers })).status).toBe(403); expect(f.submit).toHaveBeenCalledOnce();
});
