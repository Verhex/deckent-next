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

  // 328: a small first result grows into a summary. The next complete group can save the turn before admission fails.
  for (const joinAfter of [2, 0]) {
    const lines = ['FILE BODY', 'Read six files @brief', 'Also name the last file.'];
    const batches: string[][] = [], requests: string[][] = [];
    let joined = false, completed = 0;
    const turn = await runAgentTurn({ messages: lines.slice(0, 2).map(content => ({ role: 'user', content })), tools: [tool],
      signal: new AbortController().signal, emit: () => undefined, admission: { outputReserveTokens: 16_384, safetyReserveTokens: 2_048 } }, ports({
      steer: { pending: () => !joined && completed === joinAfter ? [{ steerId: 's', content: lines[2]! }] : [],
        join: () => { joined = true; return true; }, close: () => ({ joined: ['s'], returned: [] }) },
      measure: async ({ messages }) => ({ promptTokens: messages.filter(m => m.role === 'tool').length >= 5 ? 21_572 : completed >= 4 ? 14_643 : 100,
        windowTokens: 40_000, quality: 'provider-count' }),
      summarize: async ({ messages }) => { batches.push(messages.map(m => m.content)); return 'unreadable'; },
      execute: async () => ({ status: 'ok', text: ++completed === 1 ? 'tiny' : 'data'.repeat(2_000) }),
      invokeRound: async ({ round, messages }) => {
        if (joined) requests.push(messages.filter(m => m.role === 'user').map(m => m.content));
        return round === 7 ? answer() : { ...answer(''), toolCalls: [{ id: String(round), name: tool.name, argumentsJson: JSON.stringify({ step: round }) }] };
      },
    }));
    expect.soft(batches[0]).toEqual(['', 'tiny']);
    expect.soft(batches.length).toBeGreaterThanOrEqual(2);
    for (const batch of batches) for (const line of lines) expect(JSON.stringify(batch)).not.toContain(line);
    expect(turn).toMatchObject({ finish: 'stop', rounds: 7, toolCalls: 6 });
    expect(requests).toHaveLength(7 - joinAfter);
    for (const request of requests) {
      expect(request.slice(-3)).toEqual(lines);
      for (const line of lines) expect(request.join('').split(line)).toHaveLength(2);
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
