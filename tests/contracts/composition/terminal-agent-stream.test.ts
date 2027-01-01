import { z } from 'zod';
import { agentTurnStreamEventSchema, chatTurnCommandSchema, interruptedCalls, interruptedReply } from '#domain/index.js';
import { agentToolArgumentsDigest, uncertainToolRepeat } from '#engine/index.js';
import { ErrorRegistry, snapshotKnownSecrets, terminalSafeText } from '#platform/index.js';
import { describe, expect, it } from 'vitest';
import type { AgentTurnStreamEvent, ChatTurnCancellation, ChatTurnCommand, ChatTurnResult } from '#domain/index.js';
import { streamTerminalAgentTurn, type TerminalAgentTurnPorts } from '#surfaces/core/terminal-turn/index.js';
import type { TurnDelta } from '#surfaces/index.js';
import { streamLineTurn } from '#surfaces/core/terminal-kit/index.js';
import { renderAssistantStream, startAssistantStream, type ToolUnit } from '#surfaces/core/terminal-render/index.js';
import { builtinAgentToolClass } from '#composition/core/agent-turn/index.js';

const input = { projectRoot: '/project', scopeId: 'scope', messages: [{ role: 'user' as const, content: 'what?' }], options: {} };
const result = (over: Partial<ChatTurnResult> = {}): ChatTurnResult => ({ schemaVersion: 1, turnId: 't', finish: 'stop', note: null, rounds: 2, toolCalls: 1,
  answer: 'It exports a.', answerBytes: 13, replayed: false, recorded: true, notices: [], steer: { joined: [], returned: [] }, ...over });
function ports(run: (command: ChatTurnCommand, onEvent: (event: AgentTurnStreamEvent) => void, signal?: AbortSignal) => Promise<ChatTurnResult>) {
  const commands: ChatTurnCommand[] = [], cancelled: ChatTurnCancellation[] = [];
  const value: TerminalAgentTurnPorts = {
    async chatTurn(_root, command, onEvent, _options, signal) { commands.push(command); return run(command, onEvent, signal); },
    async cancelChatTurn(_root, command) { cancelled.push(command); return { schemaVersion: 1, turnId: command.turnId, state: 'cancelling' }; },
  };
  return { value, commands, cancelled };
}
const collect = async (stream: AsyncIterable<TurnDelta>) => { const out: TurnDelta[] = []; for await (const delta of stream) out.push(delta); return out; };
/** What the terminal shows for each tool delta (TL-B D2 is derived by the renderer): the running call's target, then the printed line. */
function toolLines(deltas: readonly TurnDelta[]) {
  let state = startAssistantStream(0); const lines: { callId: string; target: string | null; unit?: ToolUnit }[] = [];
  for (const delta of deltas) {
    const step = renderAssistantStream(state, delta, 1); state = step.state;
    if (delta.kind !== 'tool') continue;
    const unit = step.staticUnits.find((candidate): candidate is ToolUnit => candidate.kind === 'tool');
    lines.push({ callId: delta.callId, target: delta.phase === 'started' ? step.activeTool!.target : unit!.target, ...(unit ? { unit } : {}) });
  }
  return lines;
}

describe('terminal agent turn stream', () => {
  it('sends cardWindows only to a known matching service and keeps the prior strict v36 chat working', async () => {
    const prior = z.strictObject(chatTurnCommandSchema.unwrap().shape).omit({ cardWindows: true });
    const cardWindows = { version: 1, deliveries: true } as const;
    for (const supported of [false, undefined, true]) {
      const p = ports(async command => result({ turnId: command.turnId }));
      await collect(streamTerminalAgentTurn({ ...input, personSteps: true, cardWindows }, supported === undefined ? p.value : { ...p.value, supportsCardWindows: async () => supported }));
      expect(p.commands[0]?.personSteps).toBe(true);
      if (supported) expect(p.commands[0]?.cardWindows).toEqual(cardWindows);
      else expect(prior.safeParse(p.commands[0]).success).toBe(true);
    }
  });

  // v30 (owner S5, tema L6): the bound turn hands its steer to the surface, a joined line keeps its steerId, and done carries the steer outcome
  // and each MCP notice with its rendered text and a key of kind, server and code (its free detail is no part of the key).
  it('maps service events to deltas, carries the tool target to its finished line, and ends with one done and the note', async () => {
    const steered: unknown[] = [], notFound = { kind: 'start-failed' as const, name: 'files', failure: { code: 'MCP_START_FAILED', phase: 'launch' as const, detail: 'pid 7' } };
    const p = ports(async (command, onEvent) => {
      onEvent({ kind: 'reasoning', text: 'think' });
      onEvent({ kind: 'message', message: { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'read_file', argumentsJson: '{}' }] } });
      onEvent({ kind: 'tool.started', callId: 'c1', name: 'read_file', target: 'src/a.ts' });
      onEvent({ kind: 'tool.finished', callId: 'c1', name: 'read_file', status: 'ok', ms: 4, bytes: 20 });
      onEvent({ kind: 'message', message: { role: 'user', content: 'also b' }, steerId: 's1' });
      onEvent({ kind: 'usage', round: 2, promptTokens: 30, completionTokens: 5 });
      onEvent({ kind: 'text', text: 'It exp' });
      return result({ turnId: command.turnId, note: 'NOTE', steer: { joined: ['s1'], returned: ['s2'] },
        notices: [notFound, { ...notFound, failure: { ...notFound.failure, detail: 'pid 8' } }, { kind: 'not-decided', name: 'files', code: 'MCP_TRUST_REQUIRED' }] });
    });
    let steer: ((id: string, content: string) => Promise<string>) | undefined;
    const deltas = await collect(streamTerminalAgentTurn({ ...input, onTurnBound: (_binding, given) => { steer = given; } }, { ...p.value,
      steerChatTurn: async (_root, line) => { steered.push(line); return { schemaVersion: 1, turnId: line.turnId, steerId: line.steerId, state: 'queued' }; },
      describeNotice: notice => `MCP ${notice.kind} ${notice.name}` }));
    await expect(steer!('s9', 'and c')).resolves.toBe('queued');
    expect(steered).toEqual([{ schemaVersion: 1, scopeId: 'scope', turnId: p.commands[0]!.turnId, steerId: 's9', content: 'and c' }]);
    const key = (kind: string, code: string) => JSON.stringify([kind, 'files', code]);
    expect(deltas).toEqual([{ kind: 'reasoning', text: 'think' },
      { kind: 'message', message: { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'read_file', argumentsJson: '{}' }] } },
      { kind: 'tool', phase: 'started', callId: 'c1', name: 'read_file', target: 'src/a.ts', status: null, ms: null },
      { kind: 'tool', phase: 'finished', callId: 'c1', name: 'read_file', target: 'src/a.ts', status: 'ok', ms: 4 },
      { kind: 'message', message: { role: 'user', content: 'also b' }, steerId: 's1' },
      { kind: 'usage', promptTokens: 30, completionTokens: 5, reasoningTokens: null },
      { kind: 'text', text: 'It exp' },
      // The tail the events did not carry is completed from the bounded result.
      { kind: 'text', text: 'orts a.' },
      { kind: 'done', finish: 'stop', note: 'NOTE', steer: { joined: ['s1'], returned: ['s2'] }, notices: [
        { key: key('start-failed', 'launch:MCP_START_FAILED'), text: 'MCP start-failed files' }, { key: key('start-failed', 'launch:MCP_START_FAILED'), text: 'MCP start-failed files' },
        { key: key('not-decided', 'MCP_TRUST_REQUIRED'), text: 'MCP not-decided files' }] }]);
    // A fresh turn id per turn; the history is sent as given.
    expect(p.commands[0]).toMatchObject({ schemaVersion: 1, scopeId: 'scope', messages: input.messages });
    expect(p.commands[0]!.turnId).toMatch(/^[0-9a-f-]{36}$/); expect(p.cancelled).toEqual([]);
  });

  // Astra 2124 durable marker (CLEANUP-MARK, protocol v15): the mapper carries `cleanup` onto the finished tool delta when the
  // service event has it, and leaves the key off entirely (never `undefined`) when the event has none.
  it("carries tool.finished's cleanup onto the delta when present, and omits the key entirely when absent", async () => {
    const p = ports(async (command, onEvent) => {
      onEvent({ kind: 'tool.started', callId: 'c1', name: 'run_shell', target: 'sleep 5 & echo' });
      onEvent({ kind: 'tool.finished', callId: 'c1', name: 'run_shell', status: 'ok', ms: 12, bytes: 3, cleanup: 'group-ended' });
      return result({ turnId: command.turnId, answer: null });
    });
    const deltas = await collect(streamTerminalAgentTurn(input, p.value));
    expect(deltas.find(delta => delta.kind === 'tool' && delta.phase === 'finished')).toEqual(
      { kind: 'tool', phase: 'finished', callId: 'c1', name: 'run_shell', target: 'sleep 5 & echo', status: 'ok', ms: 12, cleanup: 'group-ended' });
    // alpha.59 L6: the client's registered tool metadata names each call's declared class (both phases); a tool it does not know (MCP) carries none.
    const q = ports(async (command, onEvent) => {
      for (const [callId, name] of [['c1', 'read_file'], ['c2', 'run_shell'], ['c3', 'mcp__srv__lookup']] as const) {
        onEvent({ kind: 'tool.started', callId, name, target: null }); onEvent({ kind: 'tool.finished', callId, name, status: 'ok', ms: 1, bytes: 1 }); }
      return result({ turnId: command.turnId, answer: null });
    });
    const classed = await collect(streamTerminalAgentTurn(input, { ...q.value, toolClass: builtinAgentToolClass }));
    expect(classed.flatMap(delta => delta.kind === 'tool' ? [`${delta.callId}:${delta.phase}:${'toolClass' in delta ? delta.toolClass : '-'}`] : []))
      .toEqual(['c1:started:read', 'c1:finished:read', 'c2:started:shell', 'c2:finished:shell', 'c3:started:-', 'c3:finished:-']);
  });

  // D2 (TL-B, analysis §2/§4): the engine's `target` (path-first for grep/glob, `call-approvals.ts` displayTarget bug)
  // is what the C12 approval resource must stay bound to; the tool LINE shows the pattern instead, derived by the terminal
  // renderer from the assistant message's own recorded tool-call arguments (a `message` delta before `tool.started`), never
  // from a protocol addition. The stream itself carries the engine's target (composition loads no surface code at runtime).
  // Path-bearing tools (read_file/list_dir/shell) are unaffected: their engine target is shown as is.
  it('shows the pattern first for grep/glob tool lines, derived client-side from the call arguments, leaving read_file/shell targets as the engine sent them', async () => {
    const p = ports(async (command, onEvent) => {
      onEvent({ kind: 'message', message: { role: 'assistant', content: '', toolCalls: [
        { id: 'c1', name: 'grep', argumentsJson: '{"pattern":"needle","path":"src"}' },
        { id: 'c2', name: 'glob', argumentsJson: '{"pattern":"**/*.ts"}' },
        { id: 'c3', name: 'read_file', argumentsJson: '{"path":"src/a.ts"}' }] } });
      // The engine still computes the old (buggy) path-first target for grep; the client must not trust it for display.
      onEvent({ kind: 'tool.started', callId: 'c1', name: 'grep', target: 'src' });
      onEvent({ kind: 'tool.finished', callId: 'c1', name: 'grep', status: 'ok', ms: 5, bytes: 10 });
      onEvent({ kind: 'tool.started', callId: 'c2', name: 'glob', target: null });
      onEvent({ kind: 'tool.finished', callId: 'c2', name: 'glob', status: 'ok', ms: 3, bytes: 5 });
      onEvent({ kind: 'tool.started', callId: 'c3', name: 'read_file', target: 'src/a.ts' });
      onEvent({ kind: 'tool.finished', callId: 'c3', name: 'read_file', status: 'ok', ms: 2, bytes: 5 });
      return result({ turnId: command.turnId, answer: null });
    });
    const deltas = await collect(streamTerminalAgentTurn(input, p.value));
    expect(deltas.filter(delta => delta.kind === 'tool' && delta.callId === 'c1').map(delta => delta.kind === 'tool' && delta.target)).toEqual(['src', 'src']);
    const lines = toolLines(deltas);
    const targetsOf = (callId: string) => lines.filter(line => line.callId === callId).map(line => line.target);
    expect(targetsOf('c1')).toEqual(['"needle" src', '"needle" src']);
    expect(targetsOf('c2')).toEqual(['"**/*.ts"', '"**/*.ts"']);
    expect(targetsOf('c3')).toEqual(['src/a.ts', 'src/a.ts']);
  });

  // D2: the finished tool line carries a short result summary derived by the renderer from the call's own recorded result text
  // (the `message` delta of role 'tool' that always precedes `tool.finished` for the same call) — never a new wire field.
  it('derives a result summary for finished read-class tool calls from their own result text, and omits it when the text does not match a known shape', async () => {
    const run = async (name: string, content: string, status: 'ok' | 'error' = 'ok') => {
      const p = ports(async (command, onEvent) => {
        onEvent({ kind: 'tool.started', callId: 'c1', name, target: 't' });
        onEvent({ kind: 'message', message: { role: 'tool', toolCallId: 'c1', name, content } });
        onEvent({ kind: 'tool.finished', callId: 'c1', name, status, ms: 1, bytes: Buffer.byteLength(content, 'utf8') });
        return result({ turnId: command.turnId, answer: null });
      });
      const deltas = await collect(streamTerminalAgentTurn(input, p.value));
      expect(deltas.find(delta => delta.kind === 'tool' && delta.phase === 'finished')).not.toHaveProperty('summary');
      return toolLines(deltas).find(line => line.unit)!.unit;
    };
    expect(await run('read_file', '[deckent] read_file: mode=range totalLines=269 range=1-243 returned=243 hasMore=true nextStartLine=244'
      + ' maxBytesPerLine=2048 elidedLines=0\n001\tfirst line')).toMatchObject({ summary: { kind: 'lines', shown: 243, total: 269, more: true } });
    expect(await run('read_file', '[deckent] read_file: mode=range totalLines=3 range=1-3 returned=3 hasMore=false maxBytesPerLine=2048 elidedLines=0'
      + '\n001\ta\n002\tb\n003\tc')).toMatchObject({ summary: { kind: 'lines', shown: 3, total: 3, more: false } });
    expect(await run('read_file', '[deckent] read_file: mode=search pattern="x" totalLines=100 matches=12 shown=12 context=0 hasMore=false maxBytesPerLine=2048'))
      .toMatchObject({ summary: { kind: 'matches', count: 12, more: false } });
    expect(await run('read_file', '[deckent] read_file: mode=outline bytes=500 totalLines=50 longestLine=L3:80B linesOver=0(>2048B) headings=5 shown=1-5 hasMore=false'))
      .toMatchObject({ summary: { kind: 'headings', shown: 5, total: 5, more: false } });
    // Astra 2145 R2: the grep count is the producer's own `[deckent] grep: matches=N[+]` last line, never read from the hit rows.
    expect(await run('grep', 'src/a.ts:1:const needle = 1;\nsrc/b.ts:4:needle again\n[deckent] grep: matches=2')).toMatchObject({ summary: { kind: 'matches', count: 2, more: false } });
    expect(await run('grep', '[deckent] grep: no matches in 3 scanned file(s)')).toMatchObject({ summary: { kind: 'matches', count: 0, more: false } });
    expect(await run('grep', 'src/a.ts:1:needle\n[deckent] grep: truncated (200 hits cap); narrow with path or glob\n[deckent] grep: matches=1+'))
      .toMatchObject({ summary: { kind: 'matches', count: 1, more: true } });
    // Context rows (`path:line-text`), the `--` separator, timestamps and ':' in a path never change the stated count (Astra 2143/2145 R2).
    expect(await run('grep', 'a.txt:1-before\na.txt:2:MATCH one\na.txt:3-after\n[deckent] grep: matches=1')).toMatchObject({ summary: { kind: 'matches', count: 1, more: false } });
    expect(await run('grep', 'a.txt:2:hit one\n--\na.txt:9:hit two\n[deckent] grep: matches=2')).toMatchObject({ summary: { kind: 'matches', count: 2, more: false } });
    expect(await run('grep', 'log.txt:1-2026-09-28 12:34:56 boot\nlog.txt:2:ERROR x\nlog.txt:3-12:34:57 done\n[deckent] grep: matches=1'))
      .toMatchObject({ summary: { kind: 'matches', count: 1, more: false } });
    expect(await run('grep', 'report:2026.txt:1:MATCH\n[deckent] grep: matches=1')).toMatchObject({ summary: { kind: 'matches', count: 1, more: false } });
    // No exact count from the producer (an older recorded result): no summary rather than a guessed number.
    expect(await run('grep', 'src/a.ts:1:const needle = 1;')).not.toHaveProperty('summary');
    expect(await run('glob', 'src/one.ts\nsrc/two.ts')).toMatchObject({ summary: { kind: 'matches', count: 2, more: false } });
    expect(await run('list_dir', 'src/\nREADME.md')).toMatchObject({ summary: { kind: 'entries', count: 2 } });
    const errored = await run('read_file', '[deckent] read_file: error=not-found path="missing.ts"', 'error');
    expect(errored).toMatchObject({ status: 'error' });
    expect((errored as { summary?: unknown }).summary).toBeUndefined();
  });

  it('shows a replayed answer, and never merges an answer that differs from what was shown', async () => {
    expect(await collect(streamTerminalAgentTurn(input, ports(async command => result({ turnId: command.turnId, replayed: true })).value)))
      .toEqual([{ kind: 'text', text: 'It exports a.' }, { kind: 'done', finish: 'stop', note: null }]);
    const divergent = await collect(streamTerminalAgentTurn(input, ports(async (command, onEvent) => { onEvent({ kind: 'text', text: 'Hello' });
      return result({ turnId: command.turnId }); }).value));
    expect(divergent).toEqual([{ kind: 'text', text: 'Hello' }, { kind: 'done', finish: 'stop', note: null }]);
    // G3 (owner 2026-11-27): no chat next step for the cleanup or sign-in lock closure, even after a policy-record warning; line mode prints
    // the parent's bytes: the answer alone when one came, else the closing note alone.
    const warned = 'The turn’s policy audit record could not be saved (policy-turn). Decisions and completed effects are unchanged; inspect the service audit store with deckent doctor. The model round ended without an answer. Temporary files from the agent turn could not be cleared. No tool call ran.';
    const failed = (text?: string, replayed = false) => collect(streamTerminalAgentTurn(input, ports(async (command, onEvent) => { if (text) onEvent({ kind: 'text', text });
      return result({ turnId: command.turnId, finish: 'error', note: warned, answer: null, toolCalls: 0, replayed }); }).value));
    for (const language of ['en', 'tr'] as const) {
      const deltas = await collect(streamTerminalAgentTurn({ ...input, language }, ports(async command =>
        result({ turnId: command.turnId, finish: 'error', reason: 'login-required', answer: null, note: 'NOTE' })).value));
      expect(deltas).toMatchObject([{ kind: 'done', note: language === 'en' ? 'Sign-in required.\nNOTE' : 'Oturum açmanız gerekiyor.\nNOTE' }]);
    }
    for (const [language, reason, note, expected] of [
      ['en', 'unknown', 'Missing tool', 'Missing tool'], ['tr', 'unknown', 'Araç eksik', 'Araç eksik'],
      ['en', 'unknown', null, 'The cause is unknown.'], ['tr', 'unknown', '', 'Neden bilinmiyor.'],
      ['en', 'provider-quota', 'Provider limit reached. First check the recorded work.', 'Provider limit reached. First check the recorded work.'],
      ['en', 'offline', null, 'The provider reported a network error.'], ['tr', 'offline', null, 'Sağlayıcı ağ hatası bildirdi.'],
    ] as const) {
      const deltas = await collect(streamTerminalAgentTurn({ ...input, language }, ports(async command =>
        result({ turnId: command.turnId, finish: 'error', reason, answer: null, note })).value));
      expect.soft(deltas).toMatchObject([{ kind: 'done', note: expected }]);
    }
    const closing = await failed(), partial = await failed('Part');
    expect.soft(closing).toEqual([{ kind: 'done', finish: 'error', note: warned }]);
    expect.soft(await failed(undefined, true)).toEqual([{ kind: 'done', finish: 'error', note: warned }]);
    // A card line mode cannot answer still says exactly which call it refused.
    let refused = ''; await streamLineTurn((async function* () { yield { kind: 'approval', phase: 'requested', summary: 'run_shell · a\u001b[8mb\u0007 \\\r\nc' } as TurnDelta; })(), { out: { write: () => {} }, err: { write: text => { refused += text; } },
      cancel: () => {}, project: text => terminalSafeText(text), toolLine: () => '', approvalLine: summary => summary });
    expect(refused).toBe('run_shell · a<U+001B>[8mb<U+0007> \\<U+000D> c\n');
    let joined = ''; await streamLineTurn((async function* () { yield { kind: 'approval', phase: 'requested', summary: "run_shell · echo 'abc\u001b]'; touch x; echo '\u0007def'", preview: '' } as TurnDelta; })(), { out: { write: () => {} }, err: { write: text => { joined += text; } },
      knownSecrets: snapshotKnownSecrets([{ name: 'JOINED', value: 'abcdef' }]), cancel: () => {}, project: text => terminalSafeText(text), toolLine: () => '', approvalLine: (summary, _ran, unshown) => `${summary} ${String(unshown)}` });
    expect(joined).toBe('‹secret:JOINED› true\n');
    const lineOf = async (deltas: readonly TurnDelta[]) => { let drawn = ''; const line = await streamLineTurn((async function* () { yield* deltas; })(), { out: { write: text => { drawn += text; } },
      err: { write: () => {} }, cancel: () => {}, project: text => text, toolLine: () => '', approvalLine: () => '' }); return { drawn, line }; };
    expect(await Promise.all([lineOf(closing), lineOf(partial)])).toMatchObject([{ drawn: `${warned}\n`, line: { finish: 'error', answer: warned } },
      { drawn: 'Part\n', line: { finish: 'error', answer: 'Part' } }]);
  });

  it('owner 379: line mode writes a finished edit\'s change under its line on the error stream, projected; a refused edit and a shell write none', async () => {
    let out = '', err = '';
    const call = (callId: string, name: string, toolClass: 'edit' | 'shell', status: 'ok' | 'denied'): TurnDelta[] => [{ kind: 'tool', phase: 'started', callId, name, toolClass, target: 'a.md', status: null, ms: null },
      { kind: 'output', callId, stream: 'stdout', text: `-teh ${callId}\n+  the line-secret-1\n` }, { kind: 'tool', phase: 'finished', callId, name, toolClass, target: 'a.md', status, ms: 1 }];
    await streamLineTurn((async function* (): AsyncIterable<TurnDelta> { yield* [...call('c1', 'edit_file', 'edit', 'ok'), ...call('c2', 'edit_file', 'edit', 'denied'), ...call('c3', 'run_shell', 'shell', 'ok')]; yield { kind: 'text', text: 'Done.' }; yield { kind: 'done', finish: 'stop', note: null }; })(),
      { out: { write: text => { out += text; } }, err: { write: text => { err += text; } }, cancel: () => {}, project: text => text.replaceAll('line-secret-1', '[hidden]'), toolLine: tool => `${tool.name} ${tool.status}`, approvalLine: () => '' });
    expect(out).toBe('Done.\n'); expect(err).toBe('edit_file ok\n-teh c1\n+  the [hidden]\nedit_file denied\nrun_shell ok\n');
  });

  it('L338: a stopped call\'s unknown effect reaches the tool line from the service event', async () => {
    const p = ports(async (command, emit) => {
      emit({ kind: 'tool.started', callId: command.turnId, name: 'write_file', target: 'a.ts' });
      emit(agentTurnStreamEventSchema.parse({ kind: 'tool.finished', callId: command.turnId, name: 'write_file', status: 'cancelled', ms: 1, bytes: 0, effect: 'unknown' }));
      return result({ turnId: command.turnId, answer: 'x' });
    });
    let err = '';
    await streamLineTurn(streamTerminalAgentTurn(input, p.value), { out: { write: () => {} }, err: { write: text => { err += text; } }, cancel: () => {}, project: text => text,
      toolLine: call => `${call.name} ${call.status} ${call.effect}`, approvalLine: () => '' });
    expect(err).toBe('write_file cancelled unknown\n');
  });

  it('L338: a cancel that closes the stream before the call finished still warns the person about a running write, never about a read or a call that waits for its card', async () => {
    const cancelledDuring = async (name: string, card?: 'waiting' | 'allowed' | 'result') => {
      const abort = new AbortController(), p = ports(async (_command, emit) => {
        emit({ kind: 'message', message: { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name, argumentsJson: '{}' }] } });
        emit({ kind: 'tool.started', callId: 'c1', name, target: 'a.ts' });
        if (card) emit({ kind: 'approval.requested', callId: 'c1', approvalId: 'ap', revision: 1, summary: 's', preview: 'p', expiresAt: 9, ...(card === 'result' ? { purpose: 'show-result' } : {}) } as never);
        if (card === 'allowed') emit({ kind: 'approval.settled', callId: 'c1', approvalId: 'ap', outcome: 'allow' });
        abort.abort(); throw ErrorRegistry.createError('LOCAL_RUNTIME_TRANSPORT');
      });
      const deltas = await collect(streamTerminalAgentTurn({ ...input, signal: abort.signal }, { ...p.value, toolClass: builtinAgentToolClass }));
      expect(deltas.at(-1)).toEqual({ kind: 'done', finish: 'cancelled', note: null });
      return deltas.filter(delta => delta.kind === 'tool' && delta.phase === 'finished');
    };
    for (const name of ['write_file', 'edit_file', 'run_shell']) expect(await cancelledDuring(name)).toMatchObject([{ name, target: 'a.ts', status: 'cancelled', effect: 'unknown' }]);
    expect(await cancelledDuring('write_file', 'allowed')).toHaveLength(1);
    // The card for showing the result comes after the write ran, also when the policy allowed that write without a card.
    expect(await cancelledDuring('write_file', 'result')).toHaveLength(1);
    expect(await cancelledDuring('write_file', 'waiting')).toEqual([]); expect(await cancelledDuring('read_file')).toEqual([]);
  });

  it('L338: line mode is told whether the refused card came before the call or only for its result', async () => {
    const cards: unknown[] = [];
    for (const purpose of [undefined, 'show-result'] as const) {
      const p = ports(async (command, emit) => {
        emit({ kind: 'tool.started', callId: 'c1', name: 'write_file', target: 'a.ts' });
        emit({ kind: 'approval.requested', callId: 'c1', approvalId: 'ap', revision: 1, summary: 's', preview: 'p', expiresAt: 9, ...(purpose ? { purpose } : {}) });
        return result({ turnId: command.turnId, finish: 'cancelled', answer: null });
      });
      await streamLineTurn(streamTerminalAgentTurn(input, p.value), { out: { write: () => {} }, err: { write: () => {} }, cancel: () => {}, project: text => text,
        toolLine: () => '', approvalLine: (summary, ran) => { cards.push([summary, ran]); return summary; } });
    }
    expect(cards).toEqual([['s', false], ['s', true]]);
  });

  it('keeps the wait on stderr and out of the answer and recovery history, even on disconnect', async () => {
    for (const lost of [false, true]) {
      let out = '', err = '';
      const p = ports(async (command, emit) => {
        emit({ kind: 'tool.output', callId: command.turnId, stream: 'stderr', text: 'Waiting for a slot' });
        if (lost) throw ErrorRegistry.createError('LOCAL_RUNTIME_TRANSPORT');
        emit({ kind: 'text', text: 'Only once.' });
        emit({ kind: 'tool.started', callId: command.turnId, name: 'read_file', target: 'a.ts' });
        emit({ kind: 'tool.output', callId: command.turnId, stream: 'stderr', text: 'tool stderr' });
        emit({ kind: 'tool.finished', callId: command.turnId, name: 'read_file', status: 'ok', ms: 1, bytes: 0 });
        return result({ turnId: command.turnId, answer: 'Only once.' });
      });
      const line = await streamLineTurn(streamTerminalAgentTurn(input, p.value), { out: { write: text => { out += text; } },
        err: { write: text => { err += text; } }, cancel: () => {}, project: text => text, toolLine: () => 'read', approvalLine: () => '' });
      expect(err).toBe(lost ? 'Waiting for a slot\n' : 'Waiting for a slot\nread\n');
      expect(JSON.stringify([line, out])).not.toContain('Waiting for a slot');
      if (!lost) expect(out).toBe('Only once.\n');
    }
  });

  it('N1 2026-12-28: a turn whose whole text came before its last tool is not written again; a lost tail after a tool still is completed', async () => {
    const texts = async (answer: string, ...after: string[]) => (await collect(streamTerminalAgentTurn(input, ports(async (command, onEvent) => {
      onEvent({ kind: 'text', text: 'I will check.' });
      onEvent({ kind: 'tool.started', callId: 'c1', name: 'read_file', target: 'a.ts' });
      onEvent({ kind: 'tool.finished', callId: 'c1', name: 'read_file', status: 'ok', ms: 1 });
      for (const text of after) onEvent({ kind: 'text', text });
      return result({ turnId: command.turnId, answer });
    }).value))).flatMap(delta => delta.kind === 'text' ? [delta.text] : []);
    expect(await texts('I will check.')).toEqual(['I will check.']);
    expect(await texts('I will check.\n\nIt is readable.', '\n\nIt is ')).toEqual(['I will check.', '\n\nIt is ', 'readable.']);
    expect(await texts('It is readable.', 'It is ')).toEqual(['I will check.', 'It is ', 'readable.']);
  });

  it('cancels this exact turn at once on abort and when the consumer stops early; a service error surfaces as is', async () => {
    const held = () => ports((_command, onEvent, signal) => new Promise<ChatTurnResult>((_resolve, reject) => {
      onEvent({ kind: 'text', text: 'partial' }); signal?.addEventListener('abort', () => reject(new Error('disconnected')), { once: true });
    }));
    const controller = new AbortController(), aborted = held(), seen: TurnDelta[] = [];
    for await (const delta of streamTerminalAgentTurn({ ...input, signal: controller.signal }, aborted.value)) { seen.push(delta); if (delta.kind === 'text') controller.abort(); }
    expect(seen).toEqual([{ kind: 'text', text: 'partial' }, { kind: 'done', finish: 'cancelled', note: null }]);
    expect(aborted.cancelled).toEqual([{ schemaVersion: 1, scopeId: 'scope', turnId: aborted.commands[0]!.turnId }]);
    const early = held();
    for await (const delta of streamTerminalAgentTurn(input, early.value)) { expect(delta).toEqual({ kind: 'text', text: 'partial' }); break; }
    expect(early.cancelled).toEqual([expect.objectContaining({ turnId: early.commands[0]!.turnId })]);
    const failing = ports(async () => { throw Object.assign(new Error('AGENT_TURN_CONFLICT'), { code: 'AGENT_TURN_CONFLICT' }); });
    await expect(collect(streamTerminalAgentTurn(input, failing.value))).rejects.toMatchObject({ code: 'AGENT_TURN_CONFLICT' });
    expect(failing.cancelled).toEqual([]);
  });

  it('names a missing local configuration before contacting the service', async () => {
    const p = ports(async () => { throw new Error('must not be called'); });
    const preflight = async () => { throw Object.assign(new Error('TERMINAL_CHAT_NOT_CONFIGURED'), { code: 'TERMINAL_CHAT_NOT_CONFIGURED' }); };
    await expect(collect(streamTerminalAgentTurn(input, { ...p.value, preflight }))).rejects.toMatchObject({ code: 'TERMINAL_CHAT_NOT_CONFIGURED' });
    expect(p.commands).toEqual([]);
  });
});

describe('terminal generated command binding', () => {
  it('binds the exact command before dispatch, then cancels it once with the same closure', async () => {
    const abort = new AbortController(), order: string[] = [], bindings: unknown[] = [];
    const p = ports((command, onEvent, signal) => new Promise((_resolve, reject) => {
      order.push('dispatch'); expect(bindings).toEqual([{ scopeId: command.scopeId, sessionId: command.sessionId, turnId: command.turnId, phase: 'command-generated' }]);
      onEvent({ kind: 'text', text: 'held' }); signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }));
    const source = streamTerminalAgentTurn({ ...input, sessionId: 'session', signal: abort.signal, onTurnBound(binding) { order.push('binding'); bindings.push(binding); } }, p.value);
    for await (const delta of source) { if (delta.kind === 'text') abort.abort(); }
    expect(order).toEqual(['binding', 'dispatch']); expect(p.cancelled).toEqual([{ schemaVersion: 1, scopeId: input.scopeId, turnId: p.commands[0]!.turnId }]);
    abort.abort(); expect(p.cancelled).toHaveLength(1);
  });
  it('does not bind or dispatch after preflight fails or an abort wins preflight', async () => {
    const bindings: unknown[] = [], abort = new AbortController(), p = ports(async command => result({ turnId: command.turnId }));
    await expect(collect(streamTerminalAgentTurn({ ...input, onTurnBound: b => bindings.push(b) }, { ...p.value,
      preflight: async () => { throw new Error('preflight failed'); } }))).rejects.toThrow('preflight failed');
    await expect(collect(streamTerminalAgentTurn({ ...input, signal: abort.signal, onTurnBound: b => bindings.push(b) }, { ...p.value,
      preflight: async () => { abort.abort(); } }))).rejects.toThrow();
    expect(bindings).toEqual([]); expect(p.commands).toEqual([]); expect(p.cancelled).toEqual([]);
  });
  it('an abort inside the generated callback never dispatches the command', async () => {
    const abort = new AbortController(), bindings: unknown[] = [], p = ports(async command => result({ turnId: command.turnId }));
    await expect(collect(streamTerminalAgentTurn({ ...input, signal: abort.signal, onTurnBound: b => { bindings.push(b); abort.abort(); } }, p.value))).rejects.toThrow();
    expect(bindings).toHaveLength(1); expect(p.commands).toEqual([]); expect(p.cancelled).toEqual([]);
  });
  it('rejects a mismatched final turn id without emitting its result tail or a successful done', async () => {
    const seen: TurnDelta[] = [], p = ports(async () => result({ turnId: 'different-turn', answer: 'FOREIGN-TAIL' }));
    await expect((async () => { for await (const delta of streamTerminalAgentTurn(input, p.value)) seen.push(delta); })()).rejects.toMatchObject({ code: 'AGENT_TURN_INVALID' });
    expect(seen).toEqual([]); expect(p.cancelled).toEqual([]);
  });
});

describe('T4 MODEL-SWITCH: the session pin rides on the turn command (v23)', () => {
  it('forwards the pinned reference exactly, and sends none when the session pinned nothing', async () => {
    const reference = { providerId: 'local-openai', providerVersion: 1, modelId: 'chat', modelVersion: 2 };
    const p = ports(async command => result({ turnId: command.turnId }));
    await collect(streamTerminalAgentTurn({ ...input, reference }, p.value));
    await collect(streamTerminalAgentTurn(input, p.value));
    expect(p.commands[0]!.reference).toEqual(reference);
    expect(p.commands[0]!.reference).not.toBe(reference);
    expect(p.commands[1]).not.toHaveProperty('reference');
  });
  it('the local preflight checks the pinned model, not the configured one (no silent fallback before the service)', async () => {
    const reference = { providerId: 'local-openai', providerVersion: 1, modelId: 'chat', modelVersion: 2 };
    const asked: unknown[] = [], p = ports(async command => result({ turnId: command.turnId }));
    const value = { ...p.value, async preflight(_root: string, _options: unknown, pinned?: unknown) { asked.push(pinned ?? null); } };
    await collect(streamTerminalAgentTurn({ ...input, reference }, value));
    await collect(streamTerminalAgentTurn(input, value));
    expect(asked).toEqual([reference, null]);
  });
});

it.each(['settled', 'missing', 'mismatch'] as const)('projects cache usage only from a matching settled round (%s), with the wire unchanged', async scenario => {
  const p = ports(async (command, onEvent) => { onEvent({ kind: 'usage', round: 2, promptTokens: 100, completionTokens: 5 }); return result({ turnId: command.turnId, answer: null }); });
  const calls: unknown[] = [];
  p.value.settledUsage = async (_root, command, round) => { calls.push({ command, round });
    if (scenario === 'missing') throw new Error('POLICY_DENIED');
    return { readTokens: 60, writeTokens: 10, promptTokens: scenario === 'mismatch' ? 101 : 100 };
  };
  const deltas = await collect(streamTerminalAgentTurn(input, p.value));
  expect(calls).toEqual([{ command: p.commands[0], round: 2 }]);
  const usage = deltas.find(delta => delta.kind === 'usage');
  expect(usage).toEqual({ kind: 'usage', promptTokens: 100, completionTokens: 5, reasoningTokens: null,
    ...(scenario === 'settled' ? { cache: { readTokens: 60, writeTokens: 10, promptTokens: 100 } } : {}) });
});

it.each([false, true])('keeps a missing result scoped to its arguments (finish event received: %s)', async finished => {
  const p = ports(async (_, emit) => {
    emit({ kind: 'message', message: { role: 'assistant', content: '', toolCalls: [{ id: 'edit', name: 'write_file', argumentsJson: '{}' }] } });
    emit({ kind: 'tool.started', name: 'write_file', callId: 'edit', target: 'file' });
    if (finished) emit({ kind: 'tool.finished', name: 'write_file', callId: 'edit', status: 'cancelled', ms: 2, bytes: 0 });
    throw ErrorRegistry.createError('LOCAL_RUNTIME_TRANSPORT');
  });
  const deltas = await collect(streamTerminalAgentTurn(input, p.value));
  expect(deltas.at(-2)).toMatchObject({ kind: 'message', message: { role: 'user', content: expect.stringMatching(/Outcome unknown: write_file#[a-f0-9]{64}$/u) } });
  expect(deltas.at(-3)).toMatchObject({ kind: 'message', message: { role: 'tool', toolCallId: 'edit', content: expect.stringContaining('unknown') } });
  expect(deltas.at(-1)).toMatchObject({ kind: 'done', interruption: { cause: 'disconnected', uncertain: true } });
  expect(p.commands).toHaveLength(1);
});

it('distinguishes unfinished effects from calls left in the queue, unanswered cards and failed commands', async () => {
  const p = ports(async (_, emit) => {
    const name = 'run_shell';
    const calls = ['failed', 'unused', 'live', 'cleanup', 'card', 'queued'].map(id => ({ id, name, argumentsJson: JSON.stringify({ command: id }) }));
    emit({ kind: 'message', message: { role: 'assistant', content: '', toolCalls: calls } });
    for (const callId of ['failed', 'unused', 'live', 'cleanup', 'card']) {
      emit({ kind: 'tool.started', name, callId, target: callId === 'unused' ? null : callId });
      if (callId === 'card') {
        emit({ kind: 'approval.requested', callId, approvalId: 'open', revision: 0, expiresAt: 99, preview: '', summary: 'Allow?' });
        continue;
      }
      emit({ kind: 'message', message: { role: 'tool', name, toolCallId: callId, content: callId === 'unused' ? '[deckent] run_shell: error=cancelled' : 'exit 1' } });
      emit({ kind: 'tool.finished', name, callId, ms: 2, bytes: 6, status: callId === 'failed' || callId === 'cleanup' ? 'error' : 'cancelled',
        ...(callId === 'cleanup' ? { cleanup: 'unverified' as const } : {}) });
    }
    throw ErrorRegistry.createError('LOCAL_RUNTIME_TRANSPORT');
  });
  const deltas = await collect(streamTerminalAgentTurn(input, p.value)), note = deltas.at(-2);
  for (const id of ['card', 'queued']) expect(deltas).toContainEqual({ kind: 'message', message: { role: 'tool', toolCallId: id, name: 'run_shell',
    content: 'The call did not start before the interruption.' } });
  expect(note?.kind === 'message' && interruptedCalls(note.message)).toEqual(['live', 'cleanup'].map(command => 'run_shell#' + agentToolArgumentsDigest('run_shell', { command })));
});

it('retires only a matching call after the interruption, and a later interruption raises the floor again', () => {
  const name = 'write_file', digest = agentToolArgumentsDigest(name, { content: 'a', path: 'x' });
  const note = interruptedReply('stopped', new Set([name + '#' + digest]));
  const call = { role: 'assistant' as const, content: '', toolCalls: [{ id: 'again', name, argumentsJson: '{"path":"x","content":"a"}' }] };
  const result = { role: 'tool' as const, name, toolCallId: 'again', content: 'wrote x' };
  expect(uncertainToolRepeat([call, result, note, call, { ...result, toolCallId: 'other' }], agentToolArgumentsDigest)(name, digest)).toBe(true);
  expect(uncertainToolRepeat([note, call, { ...result, content: '[deckent] write_file: error=denied-by-owner' }], agentToolArgumentsDigest)(name, digest)).toBe(true);
  expect(uncertainToolRepeat([note, call, { ...result, content: 'The call did not start before the interruption.' }], agentToolArgumentsDigest)(name, digest)).toBe(true);
  expect(uncertainToolRepeat([note, call, result], agentToolArgumentsDigest)(name, digest)).toBe(false);
  expect(uncertainToolRepeat([note, call, result, note], agentToolArgumentsDigest)(name, digest)).toBe(true);
});
