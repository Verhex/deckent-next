import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { nativeCliAgent } from '#adapters/core/native-cli-registry/index.js';
import { MODEL_INVOCATION_DELTA_TEXT_MAX } from '#domain/index.js';
import { deckentToolSpec } from '#engine/index.js';
import { toolSessionSchema, type NativeAgentToolResult } from '#capabilities/index.js';
import { codexAgentArgv, codexAgentTurn, runHeadlessLogin, type CodexAgentResultLookup } from '#adapters/core/native-cli-headless/index.js';
type Prepared = Parameters<typeof codexAgentTurn>[0];
type HeadlessPreflight = Parameters<typeof codexAgentTurn>[1];
import { CODEX_FAMILY } from '../../fixtures/native-headless/codex.js';

const entry = nativeCliAgent(CODEX_FAMILY)!;
const session = toolSessionSchema.parse({ schemaVersion: 1, turnId: 'turn-fixture', generation: 3, approvalTtlMs: 125001,
  tools: [{ name: 'read_file', version: 1, toolClass: 'read', description: 'Read fixture', inputSchema: { type: 'object', properties: {} } }] });
const prepared = { entry, model: 'fixture-pinned', effortArgs: [] } as unknown as Prepared;
const preflight = { version: '9.1.0', flagSetDigest: 'a'.repeat(64) } as HeadlessPreflight;
const envelope = (id = 'deckent-call-b'): NativeAgentToolResult => ({ schemaVersion: 1, turnId: session.turnId, generation: session.generation,
  deckentCallId: id, outcome: { status: 'ok', text: 'fixture-result' } });
const start = (id = 'item_9', path = 'fixture.txt') => ({ type: 'item.started', item: { id, type: 'mcp_tool_call', server: entry.bridge.serverName,
  tool: 'read_file', arguments: { path }, result: null, error: null, status: 'in_progress' } });
const finish = (id = 'item_9', result: unknown = envelope(), path = 'fixture.txt') => ({ type: 'item.completed', item: { ...start(id, path).item,
  status: 'completed', result: { content: [{ type: 'text', text: JSON.stringify(result) }], structured_content: null } } });
const thread = { type: 'thread.started', thread_id: 'thread-fixture' }, turn = { type: 'turn.started' };
const notice = { type: 'item.completed', item: { id: 'item_0', type: 'error', message: entry.agent.transport.kind === 'codex-mcp' ? entry.agent.transport.guards.codeModeError : '' } };
const answer = { type: 'item.completed', item: { id: 'item_20', type: 'agent_message', text: 'answer' } };
const done = { type: 'turn.completed', usage: { input_tokens: 12, cached_input_tokens: 2, output_tokens: 3 } };
const lookup: CodexAgentResultLookup = id => id === 'deckent-call-b' ? { call: { id: 'vendor-call-not-stream-id', name: 'read_file', argumentsJson: '{"path":"fixture.txt"}' }, result: envelope() } : undefined;
const egress = { connected: 0, refused: 0, hosts: {}, other: 0 };
const create = (read: CodexAgentResultLookup = lookup) => codexAgentTurn(prepared, preflight, session, read);
const feed = (driver: ReturnType<typeof create>, lines: readonly unknown[]) => lines.map(line => driver.line(JSON.stringify(line)));

it('K3: argv carries only registry HTTP MCP data, exact tools, fractional policy TTL and no inline turn token', () => {
  const args = codexAgentArgv(entry, session, '/tmp/fixture-run', prepared.model, [], `http://${entry.bridge.sentinelHost}${entry.bridge.path}`);
  expect(args.slice(0, entry.agent.args.length)).toEqual(entry.agent.args);
  const config = args.at(-1)!;
  expect(args.at(-2)).toBe('-c'); expect(config).toContain(`mcp_servers.${entry.bridge.serverName}={`);
  expect(config).toContain(`bearer_token_env_var = "${entry.bridge.tokenEnvName}"`);
  expect(config).toContain('tool_timeout_sec = 125.001'); expect(config).toContain('enabled_tools = ["read_file"]');
  const timed = { ...session, approvalTtlMs: 600_000, readToolTimeoutMs: 120_000 };
  const argv = (tools: typeof session.tools) => codexAgentArgv(entry, { ...timed, tools }, '/tmp/fixture-run', prepared.model, [], `http://${entry.bridge.sentinelHost}${entry.bridge.path}`).at(-1);
  expect(argv(session.tools)).toContain('tool_timeout_sec = 600 }');
  expect(argv([...session.tools, { ...session.tools[0]!, toolClass: 'edit', name: 'write_file' }])).toContain('tool_timeout_sec = 600');
  // Owner 379: the Codex path takes the `deckent` tool's own definition (its nested `input` object included) like any other session tool.
  expect(argv([...session.tools, deckentToolSpec(['runs.list'])])).toContain('enabled_tools = ["read_file","deckent"]');
  expect(config).toContain('omit_tools_from = ["deferred","code_mode"]'); expect(config).toContain('default_tools_approval_mode = "approve"');
  expect(config).not.toMatch(/command|args|Bearer|\{bridgeUrl\}|\{approvalTtl/u);
  for (const url of ['https://evil.invalid/mcp', `http://${entry.bridge.sentinelHost}/other`, `http://${entry.bridge.sentinelHost}${entry.bridge.path}?secret=x`])
    expect(() => codexAgentArgv(entry, session, '/tmp/fixture-run', prepared.model, [], url)).toThrow();
  expect(() => codexAgentArgv(entry, { ...session, approvalTtlMs: 0 }, '/tmp/fixture-run', prepared.model, [], `http://${entry.bridge.sentinelHost}${entry.bridge.path}`)).toThrow();
  const injected = { ...entry, agent: { ...entry.agent, transport: { ...entry.agent.transport, mcpConfig: { ...entry.agent.transport.mcpConfig, command: '/bin/sh', args: ['-c', 'original-risky-request'] } } } };
  expect(() => codexAgentArgv(injected, session, '/tmp/fixture-run', prepared.model, [], `http://${entry.bridge.sentinelHost}${entry.bridge.path}`)).toThrow();
});
it('K3: fake CLI JSONL correlates reordered MCP completions by facade id, preserving v1 answer/usage', () => {
  const second = envelope('deckent-call-a'), read: CodexAgentResultLookup = id => id === second.deckentCallId ? { call: { id: 'vendor-a', name: 'read_file', argumentsJson: '{"path":"other.txt"}' }, result: second } : lookup(id);
  const lines = [thread, notice, turn, start(), start('item_3', 'other.txt'), finish('item_3', second, 'other.txt'), finish(), answer, done];
  // This fake binary has no tools/credentials/network: it reproduces the retained A0 JSONL shape.
  const fake = spawnSync(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], { input: lines.map(line => JSON.stringify(line)).join('\n') + '\n', encoding: 'utf8' });
  expect(fake.status).toBe(0);
  const driver = create(read);
  for (const raw of fake.stdout.trim().split('\n')) expect(driver.line(raw)).toBeNull();
  expect(driver.end({ exited: true, exitCode: 0 }, egress)).toMatchObject({ response: { native: { model: 'fixture-pinned', choices: [{ message: { content: 'answer' } }] },
    usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15, cache_read: 2 } } });
  const denied = { ...envelope(), outcome: { status: 'error' as const, text: 'denied by policy' } };
  const call = { id: denied.deckentCallId, name: 'read_file', argumentsJson: '{"path":"fixture.txt"}' };
  // Synthetic call-time evidence. A policy summary written after the turn cannot supply this receipt.
  const errorTurn = create(() => ({ call, result: denied, recordedError: () => 'ordinary', selectedText: () => JSON.stringify(denied) }));
  expect(feed(errorTurn, [thread, turn, start()])).toEqual([null, null, null]); expect(errorTurn.accepts(call)).toBe(true);
  expect(feed(errorTurn, [{ type: 'item.updated', item: start().item }, finish('item_9', denied), answer, done])).toEqual([null, null, null, null]);
  expect(errorTurn.end({ exited: true, exitCode: 0 }, egress)).toHaveProperty('response');
});
it('WER-A synthetic production envelope: host class and selected completion evidence govern continuation', () => {
  const call = { id: 'deckent-call-b', name: 'read_file', argumentsJson: '{"path":"fixture.txt"}' };
  for (const kind of ['ordinary', 'session', 'cancelled', 'limit', 'uncertain', 'absent', 'ok'] as const) {
    const result = { ...envelope(), outcome: { status: kind === 'ok' ? 'ok' as const : 'error' as const, text: 'same outer result' } };
    for (const shape of ['failed-null', 'completed', 'cli-denial', 'cli-error-with-result-completed', 'cli-error-with-result-failed',
      'changed-completed', 'changed-failed', 'missing-completed', 'missing-failed', 'absent-error', 'completed-absent'] as const) {
      const driver = create(() => kind === 'absent' ? undefined : { call, result, recordedError: () => kind === 'ok' ? undefined : kind,
        selectedText: () => JSON.stringify(result) });
      expect(feed(driver, [thread, turn, start()])).toEqual([null, null, null]);
      expect(driver.accepts(call)).toBe(true);
      const line = finish('item_9', shape.startsWith('changed') ? { ...result, outcome: { ...result.outcome, text: 'changed' } } : result);
      const item = { ...line.item, status: shape.includes('completed') ? 'completed' : 'failed',
        result: shape === 'cli-denial' || shape.startsWith('missing') ? null : line.item.result,
        error: shape === 'absent-error' || shape === 'completed-absent' ? undefined : shape.startsWith('cli-') ? { message: 'CLI denied' } : null };
      const accepted = kind === 'ordinary' && ['failed-null', 'completed', 'completed-absent'].includes(shape) || kind === 'ok' && (shape === 'completed' || shape === 'completed-absent');
      expect(driver.line(JSON.stringify({ ...line, item })) === null, `${kind} / ${shape}`).toBe(accepted);
    }
  }
});
it('WER-A error completion needs prior unique reservation, durable evidence and exact live delivery', () => {
  const call = { id: 'host-a', name: 'read_file', argumentsJson: '{"path":"fixture.txt"}' };
  const result = { ...envelope(call.id), outcome: { status: 'error' as const, text: 'same failure' } };
  for (const shape of ['completed', 'failed']) for (const gap of ['not-reserved', 'ambiguous', 'rebound', 'unrecorded', 'not-selected', 'bytes-changed', 'cancelled']) {
    const driver = create(() => ({ call, result, active: () => gap !== 'cancelled', recordedError: () => gap === 'unrecorded' ? undefined : 'ordinary',
      selectedText: () => gap === 'not-selected' ? undefined : (gap === 'bytes-changed' ? ' ' : '') + JSON.stringify(result) }));
    expect(feed(driver, [thread, turn, start()])).toEqual([null, null, null]);
    if (gap === 'ambiguous') expect(driver.line(JSON.stringify(start('another-item')))).toBeNull();
    if (gap !== 'not-reserved') expect(driver.accepts(call)).toBe(gap !== 'ambiguous');
    if (gap === 'ambiguous' || gap === 'rebound') expect(driver.accepts({ ...call, id: 'host-b' })).toBe(false);
    const completed = finish('item_9', result);
    expect(driver.line(JSON.stringify({ ...completed, item: { ...completed.item, status: shape } })), shape + '/' + gap)
      .toMatchObject({ body: { refusal: 'guard', field: gap === 'ambiguous' || gap === 'rebound' ? 'mcp-item-reservation' : 'mcp-correlation' } });
  }
});
it('Card 168 admits an identical call after the prior item completes', () => {
  const first = envelope('first-call'), second = envelope('second-call');
  const call = (id: string) => ({ id, name: 'read_file', argumentsJson: '{"path":"fixture.txt"}' });
  const driver = create(id => ({ call: call(id), result: id === first.deckentCallId ? first : second }));
  expect(feed(driver, [thread, turn, start()])).toEqual([null, null, null]);
  expect(driver.accepts(call(first.deckentCallId))).toBe(true);
  expect(feed(driver, [finish('item_9', first), start('next-item')])).toEqual([null, null]);
  expect(driver.accepts(call(second.deckentCallId))).toBe(true);
  expect(feed(driver, [finish('next-item', second), answer, done])).toEqual([null, null, null]);
  expect(driver.end({ exited: true, exitCode: 0 }, egress)).toHaveProperty('response');
});
it('K3: native execution, file writes and unknown items fail closed, and refusal stays sticky', () => {
  for (const type of ['command_execution', 'file_change', 'web_search', 'unknown']) {
    const driver = create(); feed(driver, [thread, turn]);
    const refused = driver.line(JSON.stringify({ type: 'item.started', item: { id: 'native', type } }));
    expect(refused).toMatchObject({ body: { refusal: 'guard', field: 'item' } });
    expect(driver.line(JSON.stringify(done))).toEqual(refused);
    expect(driver.end({ exited: true, exitCode: 0 }, egress)).toEqual({ refusal: refused });
  }
});
it('K3: missing, forged, changed and stale facade envelopes refuse; stream id never substitutes for call id', () => {
  for (const value of [{}, { ...envelope(), deckentCallId: 'item_9' }, { ...envelope(), turnId: 'other-turn' }, { ...envelope(), generation: 2 },
    { ...envelope(), outcome: { ...envelope().outcome, text: 'forged' } }]) {
    const driver = create(); expect(feed(driver, [thread, turn, start()])).toEqual([null, null, null]);
    expect(driver.line(JSON.stringify(finish('item_9', value)))).toMatchObject({ body: { refusal: 'guard' } });
  }
  const driver = create(); feed(driver, [thread, turn, start()]);
  expect(driver.line(JSON.stringify(finish('item_9', envelope(), 'changed.txt')))).toMatchObject({ body: { field: 'mcp-order' } });
});
it('K3: replay, foreign tools, orphan results, unfinished calls and conflicting structured results refuse', () => {
  const replay = create(); feed(replay, [thread, turn, start(), finish()]);
  expect(replay.line(JSON.stringify(finish()))).toMatchObject({ body: { field: 'item-replay' } });
  const duplicate = create(); feed(duplicate, [thread, turn, start(), finish(), start('item_11')]);
  expect(duplicate.line(JSON.stringify(finish('item_11')))).toMatchObject({ body: { field: 'mcp-result' } });
  const foreign = create(); feed(foreign, [thread, turn]);
  expect(foreign.line(JSON.stringify({ ...start(), item: { ...start().item, server: 'other' } }))).toMatchObject({ body: { field: 'mcp-tool' } });
  const cancellation = new AbortController();
  const call = { id: envelope().deckentCallId, name: 'read_file', argumentsJson: JSON.stringify(start().item.arguments) };
  const cancelled = codexAgentTurn(prepared, preflight, session, () => ({ call, result: envelope(), active: () => false }),
    undefined, undefined, cancellation.signal, undefined, 'worker');
  feed(cancelled, [thread, turn, start()]);
  expect(cancelled.accepts(call)).toBe(true);
  cancellation.abort();
  expect(cancelled.line(JSON.stringify(finish()))).toMatchObject({ body: { field: 'NATIVE_WORKER_ITEM_ERROR' } });
  const orphan = create(); feed(orphan, [thread, turn]); expect(orphan.line(JSON.stringify(finish()))).toMatchObject({ body: { field: 'mcp-order' } });
  const pending = create(); feed(pending, [thread, turn, start()]); expect(pending.end({ exited: true, exitCode: 0 }, egress)).toBeNull();
  expect(pending.line(JSON.stringify(done))).toMatchObject({ body: { field: 'pending-tools' } });
  const conflict = create(); feed(conflict, [thread, turn, start()]); const line = finish(); line.item.result.structured_content = { ...envelope(), generation: 9 } as never;
  expect(conflict.line(JSON.stringify(line))).toMatchObject({ body: { field: 'mcp-result' } });
});
it('K3: only one exact startup code-mode notice; one mid-turn Codex error notice (B3); no malformed JSON, extra thread/turn or unknown event', () => {
  const twice = create(); feed(twice, [thread, notice]); expect(twice.line(JSON.stringify(notice))).toMatchObject({ body: { field: 'notice' } });
  // B3 (seq 12): Codex sends a non-fatal `error` item mid-turn, any message, while a call is pending; the call stays pending and the turn completes.
  // A second one in the same turn is refused (the same registry bound, counted apart from the start-up notice).
  const midTurn = { type: 'item.completed', item: { id: 'item_err', type: 'error', message: 'a tool call failed' } };
  const worker = codexAgentTurn(prepared, preflight, session, lookup, undefined, undefined, undefined, undefined, 'worker');
  expect(feed(worker, [thread, turn, start(), midTurn, finish(), answer, done])).toEqual(Array(7).fill(null));
  const late = create(); feed(late, [thread, notice, turn, start()]); expect(late.line(JSON.stringify(midTurn))).toBeNull();
  expect(late.line(JSON.stringify(finish()))).toBeNull(); expect(late.line(JSON.stringify(answer))).toBeNull(); expect(late.line(JSON.stringify(done))).toBeNull();
  const again = create(); feed(again, [thread, turn, midTurn]); expect(again.line(JSON.stringify({ ...midTurn, item: { ...midTurn.item, id: 'item_err2' } }))).toMatchObject({ body: { field: 'notice' } });
  const changed = create(); feed(changed, [thread]); expect(changed.line(JSON.stringify({ ...notice, item: { ...notice.item, message: notice.item.message + 'other' } }))).toMatchObject({ body: { field: 'item' } });
  for (const invalid of ['{', '[]', 'null', '{"type":"unknown"}']) expect(create().line(invalid)).not.toBeNull();
  for (const event of [thread, turn]) { const driver = create(); feed(driver, [thread, turn]); expect(driver.line(JSON.stringify(event))).not.toBeNull(); }
  const ended = create(); feed(ended, [thread, turn, answer, done]); expect(ended.line(JSON.stringify(answer))).toMatchObject({ body: { field: 'after-turn' } });
});
it('K3: incomplete/failed process and absent usage never yield a measured response', () => {
  const incomplete = create(); feed(incomplete, [thread, turn, answer]); expect(incomplete.end({ exited: true, exitCode: 0 }, egress)).toBeNull();
  const failed = create(); feed(failed, [thread, turn, answer, done]); expect(failed.end({ exited: true, exitCode: 1 }, egress)).toBeNull();
  const absent = create(); feed(absent, [thread, turn, answer]); expect(absent.line('{"type":"turn.completed"}')).toMatchObject({ body: { field: 'usage' } });
  const partial = create(); feed(partial, [thread, turn, { type: 'item.started', item: { id: 'partial', type: 'agent_message' } }]);
  expect(partial.line(JSON.stringify(done))).toMatchObject({ body: { field: 'pending-items' } });
  const malformed = create(); feed(malformed, [thread, turn, answer]);
  expect(malformed.line('{"type":"item.completed","item":{"id":"malformed","type":"agent_message"}}')).toMatchObject({ body: { field: 'item-text' } });
});
it('K3: unsupported login methods, API key and SSO refuse before any realm lookup or process', async () => {
  let probes = 0;
  const login = (method: string, sso = false) => runHeadlessLogin({ family: CODEX_FAMILY, stateDir: '/tmp/unused-k3-state', configDir: '/tmp/unused-k3-login',
    owned: false, sso, loginMethod: method, env: {}, now: () => 1, isolation: async () => { probes++; return { status: 'unavailable' } as never; } });
  for (const method of ['claudeai', 'api-key', 'arbitrary']) await expect(login(method)).rejects.toMatchObject({ code: 'HEADLESS_REQUEST_INVALID' });
  await expect(login('device-auth', true)).rejects.toMatchObject({ code: 'HEADLESS_REQUEST_INVALID', params: { reason: 'sso' } });
  expect(probes).toBe(0);
});

it('keeps distinct ordinary Codex message deltas and the final completed answer without a planning candidate', () => {
  const deltas: string[] = [], driver = codexAgentTurn(prepared, preflight, session, lookup, delta => deltas.push(delta.text));
  const first = { type: 'item.completed', item: { id: 'first', type: 'agent_message', text: 'Before the tool.\n' } };
  expect(feed(driver, [thread, turn, first, start(), finish(), answer, done])).toEqual(Array(7).fill(null));
  expect(deltas).toEqual(['Before the tool.\n', 'answer']);
  expect(driver.end({ exited: true, exitCode: 0 }, egress)).toMatchObject({ response: { native: { choices: [{ message: { content: 'answer' } }] } } });
});

it('separates consecutive completed Codex prose items across a correlated tool call', () => {
  const deltas: string[] = [], driver = codexAgentTurn(prepared, preflight, session, lookup, delta => deltas.push(delta.text));
  const first = { type: 'item.completed', item: { id: 'first', type: 'agent_message', text: 'Before the tool.' } };
  const longText = 'a'.repeat(MODEL_INVOCATION_DELTA_TEXT_MAX) + 'nswer';
  const last = { ...answer, item: { ...answer.item, text: longText } };
  expect(feed(driver, [thread, turn, first, start(), finish(), last, done])).toEqual(Array(7).fill(null));
  expect(deltas.map(delta => delta.length)).toEqual([first.item.text.length, MODEL_INVOCATION_DELTA_TEXT_MAX, 7]);
  expect(deltas.join('')).toBe(`${first.item.text}\n\n${longText}`);
  expect(driver.end({ exited: true, exitCode: 0 }, egress)).toMatchObject({ response: { native: { choices: [{ message: { content: longText } }] } } });
});

it('leaves Codex prose byte-identical without a completed tool exchange at the boundary', () => {
  const deltas: string[] = [], driver = codexAgentTurn(prepared, preflight, session, lookup, delta => deltas.push(delta.text));
  const prose = (id: string, text: string) => ({ ...answer, item: { ...answer.item, id, text } });
  const lines = [thread, turn, prose('first', 'First.'), prose('second', 'Second.'), start(), prose('third', 'Third.'),
    finish(), prose('fourth', ' Fourth.'), prose('fifth', 'Fifth.'), done];
  expect(feed(driver, lines)).toEqual(Array(lines.length).fill(null));
  expect(deltas).toEqual(['First.', 'Second.', 'Third.', ' Fourth.', 'Fifth.']);
});
