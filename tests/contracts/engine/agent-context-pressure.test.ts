import { expect, it, vi } from 'vitest';
import type { AgentToolSpec, AgentTurnEvent, AgentTurnMessage } from '#domain/index.js';
import { createAgentCompactionGuard, runAgentTurn, type AgentRoundOutcome, type AgentTurnPorts } from '#engine/index.js';

const answer = (content = 'done'): AgentRoundOutcome => ({ status: 'responded', content, reasoning: '', toolCalls: [], finish: 'stop', usage: null });
const tool: AgentToolSpec = { name: 'read', version: 1, description: 'read', toolClass: 'read',
  inputSchema: { type: 'object', properties: { step: { type: 'integer' } }, required: ['step'] } };
const history = (): AgentTurnMessage[] => [{ role: 'user', content: 'Keep the original directive.' },
  ...Array.from({ length: 8 }, () => ({ role: 'assistant' as const, content: 'tail', toolCalls: [] }))];
function ports(overrides: Partial<AgentTurnPorts> = {}): AgentTurnPorts {
  return { invokeRound: async () => answer(), authorize: async () => 'allow', execute: async () => ({ status: 'ok', text: 'result' }),
    describe: () => null, now: () => 0, ...overrides };
}

it('does not bill another summary for a non-shrinking retained tail, but retries after that tail has moved on', async () => {
  let currentRound = 0;
  const summarizedAt: number[] = [], sent: string[] = [], events: AgentTurnEvent[] = [];
  const result = await runAgentTurn({ messages: history(), tools: [tool], signal: new AbortController().signal, emit: event => events.push(event) }, ports({
    measure: async ({ round }) => { currentRound = round; return { promptTokens: 800, windowTokens: 1_000, quality: 'provider-count' }; },
    summarize: async () => { summarizedAt.push(currentRound); return { objective: 's'.repeat(2_000), findings: [], decisions: [], unresolved: [], nextActions: [], inspectedAreas: [] }; },
    invokeRound: async ({ round, messages }) => {
      sent.push(JSON.stringify(messages));
      return round === 5 ? answer() : { ...answer(''), toolCalls: [{ id: `call-${round}`, name: tool.name, argumentsJson: JSON.stringify({ step: round }) }] };
    },
  }));
  expect(result).toMatchObject({ finish: 'stop', rounds: 5, toolCalls: 4 });
  expect(summarizedAt).toEqual([1, 5]);
  expect(events.filter(event => event.kind === 'compacted')).toHaveLength(2);
  expect(sent.every(request => request.includes('Keep the original directive.'))).toBe(true);

  // G04(b): even a shrinking summary can leave the prompt over the window. Also cover a growing first summary (328).
  for (const [joinAfter, pressure, upper] of [[null, 200_000], [2, 1_000_000], [null, 200_000, 80_000], [1, 200_000, 60_000], [2, 1_000_000, 80_000],
    [null, 'short'], [1, 'short'], [null, 'early'], [null, 'fit'], [2, 'fit'], [2, 'overflow'],
    [2, 'bytes'], [2, 'failure'], [2, 'tiny'], [0, 'tiny'], [1, 'steers'], [2, 'steers']] as const) {
    const short = pressure === 'short' || pressure === 'early';
    const large = typeof pressure === 'number';
    const steers = (pressure === 'steers' ? Array.from({ length: 8 }, (_, i) => `Check item ${i}.`) : ['Also name the last file.'])
      .map((content, i) => ({ steerId: `s${i}`, content }));
    const lines = ['FILE BODY', 'Read six files @brief', ...steers.map(line => line.content)];
    const batches: string[][] = [], requests: string[][] = [];
    const replacements: number[] = [], steps: number[] = [];
    let joined = false, completed = 0;
    const turn = await runAgentTurn({ messages: lines.slice(0, 2).map(content => ({ role: 'user', content })), tools: [tool],
      signal: new AbortController().signal, emit: event => { if (event.kind === 'compacted') replacements.push(event.replacedMessages); },
      admission: { outputReserveTokens: 16_384, safetyReserveTokens: 2_048,
        ...(large ? { compactionThresholdTokens: 100_000 } : pressure === 'bytes' ? { requestMaxBytes: 20_000 } : {}) } }, ports({
      steer: { pending: () => !joined && completed === joinAfter ? steers : [],
        join: () => { joined = true; return true; }, close: () => ({ joined: joined ? steers.map(line => line.steerId) : [], returned: [] }) },
      measure: async ({ messages }) => {
        const groups = messages.filter(m => m.role === 'tool').length;
        if (large && upper) return { promptTokens: 34_000 + groups * upper, windowTokens: pressure, quality: 'upper-bound' };
        if (large) return { promptTokens: 9_240 + groups * 20_000, windowTokens: pressure, quality: 'provider-count' };
        let promptTokens = 100;
        if (pressure === 'steers') promptTokens = completed === joinAfter ? 12_000 : 100;
        else if (pressure === 'tiny') promptTokens = groups >= 5 ? 21_572 : completed >= 4 ? 14_643 : 100;
        // R4: the second read overflows at 32k and crosses only the high-water mark at 37,960.
        else if (short) promptTokens = groups === 1 && completed >= 2 ? 12_973 : [9_240, 12_633, 16_025, 19_419][groups] ?? 22_812;
        else if (completed >= 4 && pressure !== 'bytes') {
          promptTokens = groups >= 4 ? 22_812 : groups === 3 ? 19_642 : pressure === 'overflow' ? 19_529 : 16_470;
        }
        return { promptTokens, windowTokens: pressure === 'short' ? 32_000 : pressure === 'tiny' ? 40_000 : 37_960, quality: 'provider-count' };
      },
      summarize: async ({ messages, sequence }) => {
        batches.push(messages.map(m => m.content));
        if (pressure === 'failure' && sequence === 2) return null;
        return pressure === 'tiny' ? 'unreadable' : { objective: 'checked', findings: [], decisions: [], unresolved: [], nextActions: [], inspectedAreas: [] };
      },
      execute: async () => {
        completed++;
        if (large) return { status: 'ok', text: 'data'.repeat((upper ?? 60_000) / 4) };
        if (pressure === 'bytes') return { status: 'ok', text: 'data'.repeat(completed === 4 ? 3_000 : 1_000) };
        return { status: 'ok', text: completed === 1 && pressure === 'tiny' ? 'tiny' : 'data'.repeat(2_000) };
      },
      invokeRound: async ({ round, messages }) => {
        if (joined || joinAfter === null) requests.push(messages.filter(m => m.role === 'user').map(m => m.content));
        // The R3 stand-in advances from the newest visible tool result, not the round number.
        const last = messages.filter(m => m.role === 'tool').at(-1);
        const step = last?.role === 'tool' ? Number(last.toolCallId) + 1 : 1;
        steps.push(step);
        return step === 7 || round >= 7 ? answer() : { ...answer(''), toolCalls: [{ id: String(step), name: tool.name, argumentsJson: JSON.stringify({ step }) }] };
      },
    }));
    if (pressure === 'tiny') expect.soft(batches[0]).toEqual(['', 'tiny']);
    if (upper) {
      // Defer a single eligible group only when two reads and the reserves fit.
      expect(replacements).toEqual(pressure === 200_000 && upper === 80_000 ? [2, 3, 3, 3, 3] : [2, 5, 5]);
      expect(batches).toHaveLength(replacements.length);
    } else if (large) {
      // Four retained reads would leave 89,240 tokens and trigger another summary on read six.
      expect(replacements).toEqual([8]);
      expect(batches).toHaveLength(1);
    } else if (short) {
      expect(replacements).toEqual([2, 3, 3, 3, 3]);
      expect(batches).toHaveLength(5);
    } else if (pressure === 'steers') {
      // Eight joined lines fill the usual tail. Only an earlier complete group may be replaced.
      expect(batches).toHaveLength(joinAfter - 1);
      expect(replacements).toEqual(joinAfter === 1 ? [] : [2]);
    } else expect(batches.length).toBeGreaterThanOrEqual(2);
    for (const batch of batches) for (const line of lines) expect(JSON.stringify(batch)).not.toContain(line);
    if (!large && !short && pressure !== 'tiny' && pressure !== 'steers') {
      expect(batches.slice(0, 2).map(batch => batch.length)).toEqual([2, 6]);
      expect(replacements[0]).toBe(pressure === 'failure' ? undefined : 6);
    }
    if (pressure === 'overflow' || pressure === 'failure') {
      expect(batches).toHaveLength(2);
      expect(turn).toMatchObject({ finish: 'error', rounds: 5, toolCalls: 4 });
      expect(turn.note).toMatch(pressure === 'failure' ? /history is unchanged/ : /AGENT_CONTEXT_WINDOW_EXCEEDED.*19529.*\/clear/);
      expect(requests).toHaveLength(2);
      continue;
    }
    expect(turn).toMatchObject({ finish: 'stop', rounds: 7, toolCalls: 6 });
    expect(steps).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(requests).toHaveLength(7 - (joinAfter ?? 0));
    const expected = joinAfter === null ? lines.slice(0, 2) : lines;
    for (const request of requests) {
      expect(request.slice(-expected.length)).toEqual(expected);
      for (const line of expected) expect(request.join('').split(line)).toHaveLength(2);
    }
  }
});

it('never summarizes only the summary again, including after a decoded wire replacement', () => {
  const guard = createAgentCompactionGuard(), before = history();
  const after: AgentTurnMessage[] = JSON.parse(JSON.stringify([{ role: 'user', content: 'summary'.repeat(300) }, ...before.slice(1)]));
  guard.applied(before, after);
  expect(guard.plan(after)).toBeNull();
  // Two new records do not displace the whole stalled tail, even though the older part now contains original data too.
  expect(guard.plan([...after, { role: 'assistant', content: 'new', toolCalls: [] }, { role: 'user', content: 'next' }])).toBeNull();

  // The terminal receives fresh objects. A later cut must still distinguish two steers from an engine note.
  const user = (content: string) => ({ role: 'user' as const, content });
  const initial = [user('file'), user('line')], first = user('also'), second = user('again'), note = user('also');
  const client = createAgentCompactionGuard(initial);
  client.steered(first); client.steered(second);
  const group = (id: string): AgentTurnMessage[] => [
    { role: 'assistant', content: '', toolCalls: [{ id, name: 'read', argumentsJson: '{}' }] },
    { role: 'tool', content: 'result', name: 'read', toolCallId: id },
  ];
  const suffix = [...group('2'), first, note, ...group('3'), second, ...group('4')];
  const decoded = structuredClone([user('summary'.repeat(300)), ...initial, ...suffix]);
  client.applied([...initial, ...group('1'), ...suffix], decoded);
  const next = [...decoded, ...group('5'), ...group('6'), ...group('7')];
  expect(client.plan(next)).toBeNull();
  const retry = client.plan(next, null, { requestMaxBytes: 1_000 });
  expect(retry?.request).toEqual([...initial, first, second]);
  expect(retry?.older).toEqual([decoded[0], ...group('2'), note, ...group('3')]);
  const widened = structuredClone([user('short'), ...initial, first, second, ...group('7')]);
  client.applied([...decoded, ...group('7')], widened);
  expect(client.plan([...widened, ...group('8'), ...group('9'), ...group('10')])?.request).toEqual([...initial, first, second]);
});

it.each(['🙂漢字İ', '\u0000"\\', 'long-ascii'] as const)('refuses an indivisible oversized request using JSON UTF-8 bytes: %j', async text => {
  const messages: AgentTurnMessage[] = [{ role: 'user', content: text.repeat(200) }];
  const before = JSON.stringify(messages), invokeRound = vi.fn(async () => answer()), summarize = vi.fn(async () => 'unreadable' as const);
  const result = await runAgentTurn({ messages, tools: [], signal: new AbortController().signal, emit: () => undefined,
    admission: { outputReserveTokens: 0, safetyReserveTokens: 0, requestMaxBytes: 1_000 } }, ports({ invokeRound, summarize }));
  expect(result).toMatchObject({ finish: 'error', appendedCount: 0 });
  expect(result.note).toContain('AGENT_CONTEXT_REQUEST_TOO_LARGE');
  expect(invokeRound).not.toHaveBeenCalled(); expect(summarize).not.toHaveBeenCalled();
  expect(JSON.stringify(messages)).toBe(before);
});

it('names actual answer overflow instead of relying on the completion-token byte estimate or silently cutting Unicode', async () => {
  const content = '🙂漢字'.repeat(300), events: AgentTurnEvent[] = [];
  const result = await runAgentTurn({ messages: [{ role: 'user', content: 'question' }], tools: [], signal: new AbortController().signal,
    emit: event => events.push(event), admission: { outputReserveTokens: 0, safetyReserveTokens: 0, requestMaxBytes: 1_000 } }, ports({
    invokeRound: async () => answer(content),
  }));
  expect(result).toMatchObject({ finish: 'error', answer: content, appendedCount: 1 });
  expect(result.note).toContain('AGENT_CONTEXT_REQUEST_TOO_LARGE');
  expect(events.filter(event => event.kind === 'message')).toEqual([{ kind: 'message', message: { role: 'assistant', content, toolCalls: [] } }]);
});

it('still refuses the context window after a skipped compaction instead of sending an overflowing round', async () => {
  const invokeRound = vi.fn(async () => ({ ...answer(''), toolCalls: [{ id: 'call', name: tool.name, argumentsJson: '{"step":1}' }] }));
  const summarize = vi.fn(async () => 'unreadable' as const);
  const result = await runAgentTurn({ messages: history(), tools: [tool], signal: new AbortController().signal, emit: () => undefined }, ports({
    summarize, invokeRound, measure: async ({ round }) => ({ promptTokens: round === 1 ? 800 : 1_001, windowTokens: 1_000, quality: 'provider-count' }),
  }));
  expect(result.finish).toBe('error'); expect(result.note).toContain('AGENT_CONTEXT_WINDOW_EXCEEDED');
  expect(invokeRound).toHaveBeenCalledTimes(1); expect(summarize).toHaveBeenCalledTimes(1);
});

it('keeps a large Unicode tool result but refuses the next round before it can overflow, without repeating the tool', async () => {
  const content = '🙂漢字'.repeat(500), events: AgentTurnEvent[] = [];
  const invokeRound = vi.fn(async () => ({ ...answer(''), toolCalls: [{ id: 'call', name: tool.name, argumentsJson: '{"step":1}' }] }));
  const execute = vi.fn(async () => ({ status: 'ok' as const, text: content }));
  const result = await runAgentTurn({ messages: [{ role: 'user', content: 'read' }], tools: [tool], signal: new AbortController().signal,
    emit: event => events.push(event), admission: { outputReserveTokens: 0, safetyReserveTokens: 0, requestMaxBytes: 1_000 } }, ports({ invokeRound, execute }));
  expect(result).toMatchObject({ finish: 'error', toolCalls: 1, rounds: 2 });
  expect(result.note).toContain('AGENT_CONTEXT_REQUEST_TOO_LARGE');
  expect(invokeRound).toHaveBeenCalledTimes(1); expect(execute).toHaveBeenCalledTimes(1);
  expect(events.filter(event => event.kind === 'message').at(-1)).toEqual({ kind: 'message', message: { role: 'tool', toolCallId: 'call', name: tool.name, content } });
});
