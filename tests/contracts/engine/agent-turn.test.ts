import { createHash } from 'node:crypto';
import { readFileSync as readFixture } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { agentToolResult, AGENT_TURN_NO_PROGRESS_NOTE, agentTurnNoProgressNote, AGENT_TURN_REPLY_LANGUAGES, AGENT_TURN_SYSTEM_PROMPT_VERSION, agentCompactionInstruction, agentCompactionSummarySchema, agentCompactionTranscript, parseAgentCompactionSummary, planAgentCompaction, renderAgentCompaction, runAgentTurn,
  renderAgentTurnSystemPrompt, AI_PROPOSAL_TOOL_SPECS, aiProposalToolSpecs, type AgentRoundOutcome, type AgentTurnPorts } from '#engine/index.js';
import { PACKAGE_VERSION, resolveProductLayout } from '#platform/index.js';
import { agentCompactionTail, messageWithoutFileTokens, type AgentToolSpec, type AgentTurnEvent, type AgentTurnMessage } from '#domain/index.js';

const readFile: AgentToolSpec = { name: 'read_file', version: 1, toolClass: 'read', description: 'Read a file.',
  inputSchema: { type: 'object', required: ['path'], properties: { path: { type: 'string' }, startLine: { type: 'integer' } } } };
const grep: AgentToolSpec = { name: 'grep', version: 1, toolClass: 'read', description: 'Search.', inputSchema: { type: 'object', required: ['pattern'], properties: { pattern: { type: 'string' } } } };
const tools = [readFile, grep];
const user: AgentTurnMessage[] = [{ role: 'user', content: 'what does src/a.ts export?' }];
const call = (id: string, name: string, args: unknown) => ({ id, name, argumentsJson: typeof args === 'string' ? args : JSON.stringify(args) });
const answer = (content: string, toolCalls: ReturnType<typeof call>[] = [], finish = toolCalls.length ? 'tool_calls' : 'stop'): AgentRoundOutcome =>
  ({ status: 'responded', content, reasoning: '', toolCalls, finish, usage: { promptTokens: 10, completionTokens: 5 } });

function ports(rounds: (AgentRoundOutcome | ((messages: readonly AgentTurnMessage[]) => AgentRoundOutcome))[], options: { decision?: AgentTurnPorts['authorize']; controller?: AbortController } = {}) {
  const invoked: number[] = [], executed: string[] = [], authorized: string[] = [];
  let clock = 0;
  const value: AgentTurnPorts = {
    async invokeRound(input, onDelta) {
      invoked.push(input.round);
      const next = rounds[input.round - 1];
      if (!next) throw new Error(`unexpected round ${input.round}`);
      const outcome = typeof next === 'function' ? next(input.messages) : next;
      if (outcome.status === 'responded' && outcome.content) onDelta({ kind: 'text', text: outcome.content });
      return outcome;
    },
    async authorize(tool) { authorized.push(tool.name); return options.decision ? options.decision(tool) : 'allow'; },
    describe(_tool, args) { return typeof args['path'] === 'string' ? args['path'] : typeof args['pattern'] === 'string' ? args['pattern'] : null; },
    async execute(tool, args, signal) { executed.push(`${tool.name}:${JSON.stringify(args)}`); if (options.controller) options.controller.abort(); return { status: signal.aborted ? 'error' : 'ok', text: `[deckent] ${tool.name}: result for ${JSON.stringify(args)}` }; },
    now() { clock += 7; return clock; },
  };
  return { value, invoked, executed, authorized };
}
/** v30 steer: the person's waiting lines, taken by the loop exactly once (as the composition's running-turn record does). */
const steering = (pending: { steerId: string; content: string }[], joined: string[] = []): NonNullable<AgentTurnPorts['steer']> => ({ pending: () => [...pending],
  join: steerId => { const at = pending.findIndex(line => line.steerId === steerId); if (at < 0) return false; pending.splice(at, 1); joined.push(steerId); return true; },
  close: () => ({ joined: [...joined], returned: pending.map(line => line.steerId) }) });
async function run(p: ReturnType<typeof ports>, signal = new AbortController().signal) {
  const events: AgentTurnEvent[] = [];
  const result = await runAgentTurn({ messages: user, tools, signal, emit: event => events.push(event) }, p.value);
  return { result, events };
}

it('answers without tools in one round and ends with exactly one done', async () => {
  const p = ports([answer('It exports a.')]);
  const { result, events } = await run(p);
  expect(result).toMatchObject({ finish: 'stop', rounds: 1, toolCalls: 0, note: null });
  expect(events.map(event => event.kind)).toEqual(['text', 'usage', 'message', 'done']);
  expect(events[2]).toEqual({ kind: 'message', message: { role: 'assistant', content: 'It exports a.', toolCalls: [] } });
});

it('runs declared tool calls visibly, feeds results back, and always shows the answer that follows the tools', async () => {
  const p = ports([answer('', [call('c1', 'read_file', { path: 'src/a.ts' }), call('c2', 'grep', { pattern: 'export' })]),
    messages => { expect(messages.filter(message => message.role === 'tool').map(message => message.role === 'tool' && message.toolCallId)).toEqual(['c1', 'c2']); return answer('It exports a.'); }]);
  const { result, events } = await run(p);
  expect(result).toMatchObject({ finish: 'stop', rounds: 2, toolCalls: 2 });
  expect(events.filter(event => event.kind.startsWith('tool.'))).toEqual([
    { kind: 'tool.started', callId: 'c1', name: 'read_file', target: 'src/a.ts' }, expect.objectContaining({ kind: 'tool.finished', callId: 'c1', status: 'ok' }),
    { kind: 'tool.started', callId: 'c2', name: 'grep', target: 'export' }, expect.objectContaining({ kind: 'tool.finished', callId: 'c2', status: 'ok' })]);
  // Legacy defect: the answer after a short tool round was stored but never rendered. Here it is always emitted.
  expect(events.at(-3)).toMatchObject({ kind: 'usage', round: 2 }); expect(events.filter(event => event.kind === 'text')).toEqual([{ kind: 'text', text: 'It exports a.' }]);
  // The client's history is exactly the message events, in order; the result keeps only their count, digest and the final answer.
  const appended = events.flatMap(event => event.kind === 'message' ? [event.message] : []);
  expect(appended.map(message => message.role)).toEqual(['assistant', 'tool', 'tool', 'assistant']);
  expect(result).toMatchObject({ answer: 'It exports a.', appendedCount: 4,
    appendedDigest: createHash('sha256').update(`agent-turn-appended:1\0${JSON.stringify(appended)}`).digest('hex') });
});

it('answers malformed arguments, unknown tools, denied and approval-gated calls with typed results and never runs them', async () => {
  const decision: AgentTurnPorts['authorize'] = async tool => tool.name === 'grep' ? 'require-approval' : 'deny';
  const p = ports([answer('', [call('c1', 'read_file', '{not json'), call('c2', 'read_file', { path: 7 }), call('c3', 'read_file', { path: 'a', extra: 1 }),
    call('c4', 'write_file', { path: 'a' }), call('c5', 'read_file', { path: 'a' }), call('c6', 'grep', { pattern: 'x' })]), answer('done')], { decision });
  const { events } = await run(p);
  expect(p.executed).toEqual([]);
  expect(events.filter(event => event.kind === 'tool.finished').map(event => event.kind === 'tool.finished' && event.status))
    .toEqual(['invalid-arguments', 'invalid-arguments', 'invalid-arguments', 'error', 'denied', 'approval-required']);
});

it('does not re-run an identical read in the same turn, and still runs a read with different arguments', async () => {
  const p = ports([answer('', [call('c1', 'read_file', { path: 'a', startLine: 1 })]), answer('', [call('c2', 'read_file', { startLine: 1, path: 'a' }), call('c3', 'read_file', { path: 'b' })]), answer('ok')]);
  const { events } = await run(p);
  expect(p.executed).toEqual(['read_file:{"path":"a","startLine":1}', 'read_file:{"path":"b"}']);
  expect(events.find(event => event.kind === 'tool.finished' && event.callId === 'c2')).toMatchObject({ status: 'duplicate' });
});

it('an identical read is refused once policy denies it: the earlier result is not pointed to again', async () => {
  let asked = 0;
  const p = ports([answer('', [call('c1', 'read_file', { path: 'a' })]), answer('', [call('c2', 'read_file', { path: 'a' })]), answer('ok')], { decision: async () => asked++ ? 'deny' : 'allow' });
  const { events } = await run(p);
  expect(p.executed).toHaveLength(1);
  expect(events.find(event => event.kind === 'tool.finished' && event.callId === 'c2')).toMatchObject({ status: 'denied' });
});

it('closes deterministically when reasoning spent the output budget or a round has no answer, with no extra billed round (legacy RC1)', async () => {
  const spent = ports([{ status: 'responded', content: '', reasoning: 'long thought', toolCalls: [], finish: 'length', usage: { promptTokens: 1, completionTokens: 4096 } }]);
  const first = await run(spent);
  expect(first.result).toMatchObject({ finish: 'length', rounds: 1 }); expect(first.result.note).toMatch(/output limit before answering/);
  expect(spent.invoked).toEqual([1]);
  const lost = ports([answer('', [call('c1', 'read_file', { path: 'a' })]), { status: 'failed', state: 'unknown' }]);
  const second = await run(lost);
  expect(second.result).toMatchObject({ finish: 'error', rounds: 2, toolCalls: 1 }); expect(second.result.note).toMatch(/without an answer \(unknown\).*1 tool call/);
  expect(second.events.at(-1)).toMatchObject({ kind: 'done', finish: 'error' });
});

it('stops on cancel with a closure and never starts another round; a steered line waiting at the cancel never joins (v30 race)', async () => {
  const controller = new AbortController(), waiting: { steerId: string; content: string }[] = [], joined: string[] = [];
  const p = ports([answer('', [call('c1', 'read_file', { path: 'a' }), call('c2', 'read_file', { path: 'b' })]), answer('never')], { controller });
  // The line arrives while c1 runs; the cancel lands in the same call, so the boundary after the round sees an aborted turn.
  const execute = p.value.execute.bind(p.value); p.value.execute = async (...args) => { waiting.push({ steerId: 'late', content: 'also b' }); return execute(...args); };
  const events: AgentTurnEvent[] = [];
  const result = await runAgentTurn({ messages: user, tools, signal: controller.signal, emit: event => events.push(event) }, { ...p.value, steer: steering(waiting, joined) });
  expect(result).toMatchObject({ finish: 'cancelled' }); expect(p.invoked).toEqual([1]); expect(p.executed).toEqual(['read_file:{"path":"a"}']);
  expect(joined).toEqual([]); expect(waiting.map(line => line.steerId)).toEqual(['late']);
  expect(events.some(event => event.kind === 'message' && (event.steerId !== undefined || event.message.content === 'also b'))).toBe(false);
});

it('L338: a call that finished before the cancel is told as done; one the cancel stopped stays cancelled and says its target may have changed', async () => {
  const write: AgentToolSpec = { name: 'write_file', version: 1, toolClass: 'write', description: 'Write a file.', inputSchema: { type: 'object', required: ['path'], properties: { path: { type: 'string' } } } };
  const cancelledDuring = async (outcome: Awaited<ReturnType<AgentTurnPorts['execute']>>) => {
    const controller = new AbortController(), events: AgentTurnEvent[] = [], settled: unknown[] = [], p = ports([answer('', [call('c1', 'write_file', { path: 'a' }), call('c2', 'write_file', { path: 'b' })])]);
    let executions = 0;
    p.value.execute = async () => { executions++; controller.abort(); return outcome; }; p.value.settled = async record => { settled.push(record.status); };
    const result = await runAgentTurn({ messages: user, tools: [write], signal: controller.signal, emit: event => events.push(event) }, p.value);
    expect(result.finish).toBe('cancelled'); expect(executions).toBe(1);
    return { settled, effects: events.flatMap(event => event.kind === 'tool.finished' ? [event.effect] : []), shown: events.flatMap(event => event.kind === 'tool.finished' ? [event.status] : []), texts: events.flatMap(event => event.kind === 'message' && event.message.role === 'tool' ? [event.message.content] : []) };
  };
  const done = await cancelledDuring({ status: 'ok', text: 'wrote a' });
  expect(done).toMatchObject({ settled: ['ok', 'cancelled'], shown: ['ok', 'cancelled'], effects: [undefined, undefined], texts: ['wrote a', '[deckent] write_file: error=cancelled'] });
  const stopped = await cancelledDuring({ status: 'error', text: 'wrote 1 of 2' });
  expect(stopped).toMatchObject({ settled: ['cancelled', 'cancelled'], shown: ['cancelled', 'cancelled'], effects: ['unknown', undefined] });
  expect(stopped.texts[0]).toMatch(/^wrote 1 of 2\n\[deckent\] write_file: .*may already have changed/u);
  expect((await cancelledDuring(agentToolResult({ status: 'error', text: 'refused before the write' }, 'ordinary', true))).texts[0]).toBe('refused before the write');
});

it('runs 25 policy-allowed reads without a single approval prompt (legacy owner case: 25 approvals)', async () => {
  const calls = Array.from({ length: 25 }, (_, i) => call(`c${i}`, 'read_file', { path: `f${i}.ts` }));
  const p = ports([answer('', calls), answer('read them all')]);
  const { result, events } = await run(p);
  expect(result).toMatchObject({ finish: 'stop', toolCalls: 25 }); expect(p.authorized).toHaveLength(25);
  expect(events.filter(event => event.kind === 'tool.finished' && event.status === 'ok')).toHaveLength(25);
});

it('measures every round before sending it, reports the context, and never sends a round that cannot fit the window (T-L5)', async () => {
  const p = ports([answer('', [call('c1', 'read_file', { path: 'a' })]), answer('fits')]);
  const measured: number[] = [];
  const measure: AgentTurnPorts['measure'] = async input => { measured.push(input.round);
    return { promptTokens: input.round === 1 ? 1000 : 1500, windowTokens: 8000, quality: 'provider-count' }; };
  const events: AgentTurnEvent[] = [];
  const ok = await runAgentTurn({ messages: user, tools, signal: new AbortController().signal, emit: event => events.push(event),
    admission: { outputReserveTokens: 4096, safetyReserveTokens: 2048 } }, { ...p.value, measure });
  expect(ok).toMatchObject({ finish: 'stop', rounds: 2 }); expect(measured).toEqual([1, 2]);
  expect(events.filter(event => event.kind === 'context')).toEqual([
    { kind: 'context', round: 1, promptTokens: 1000, windowTokens: 8000, quality: 'provider-count' },
    { kind: 'context', round: 2, promptTokens: 1500, windowTokens: 8000, quality: 'provider-count' }]);
  // 1900 + 4096 + 2048 > 8000: the second round is refused before any send, with a note naming the numbers.
  const full = ports([answer('', [call('c1', 'read_file', { path: 'a' })]), answer('never')]);
  const refused = await runAgentTurn({ messages: user, tools, signal: new AbortController().signal, emit: () => undefined,
    admission: { outputReserveTokens: 4096, safetyReserveTokens: 2048 } },
  { ...full.value, measure: async input => ({ promptTokens: input.round === 1 ? 1000 : 1900, windowTokens: 8000, quality: 'upper-bound' }) });
  expect(refused).toMatchObject({ finish: 'error', rounds: 2, toolCalls: 1 }); expect(full.invoked).toEqual([1]);
  expect(refused.note).toMatch(/1900 prompt tokens \(upper-bound\) \+ 6144 reserved > 8000.*Nothing was sent/);
  // An unknown window or a failed measurement never blocks a round: the provider stays the arbiter.
  const unknown = ports([answer('ok')]);
  expect(await runAgentTurn({ messages: user, tools, signal: new AbortController().signal, emit: () => undefined },
    { ...unknown.value, measure: async () => ({ promptTokens: 10 ** 9, windowTokens: null, quality: 'upper-bound' }) })).toMatchObject({ finish: 'stop' });
  const failing = ports([answer('ok')]);
  expect(await runAgentTurn({ messages: user, tools, signal: new AbortController().signal, emit: () => undefined },
    { ...failing.value, measure: async () => { throw new Error('counter down'); } })).toMatchObject({ finish: 'stop' });
});

it.each([{ window: 10_000, prompt: 7000, absolute: undefined }, { window: 1_000_000, prompt: 100_000, absolute: 100_000 }, { window: null, prompt: 100_000, absolute: 100_000 }])('compacts at the window or absolute trigger ($window): retains user messages and tool calls, then runs (T-L5b/W2)', async threshold => {
  const older = [{ role: 'system' as const, content: 'S' }, { role: 'user' as const, content: 'find the bug in a.ts' },
    { role: 'assistant' as const, content: '', toolCalls: [{ id: 'o1', name: 'read_file', argumentsJson: '{"path":"a.ts"}' }] },
    { role: 'tool' as const, toolCallId: 'o1', name: 'read_file', content: 'x'.repeat(5000) },
    { role: 'assistant' as const, content: 'It is on line 3.', toolCalls: [] },
    ...Array.from({ length: 8 }, (_, i) => ({ role: i % 2 ? 'assistant' as const : 'user' as const, content: `m${i}`, ...(i % 2 ? { toolCalls: [] } : {}) })),
    { role: 'user' as const, content: 'now fix it' }] as AgentTurnMessage[];
  const sent: (readonly AgentTurnMessage[])[] = [], summarized: (readonly AgentTurnMessage[])[] = [];
  const p = ports([messages => { sent.push([...messages]); return answer('fixed'); }]);
  const events: AgentTurnEvent[] = [];
  let measures = 0;
  const result = await runAgentTurn({ messages: older, tools, signal: new AbortController().signal, emit: event => events.push(event),
    admission: { outputReserveTokens: 1000, safetyReserveTokens: 0, ...(threshold.absolute === undefined ? {} : { compactionThresholdTokens: threshold.absolute }) } }, { ...p.value,
    measure: async () => ({ promptTokens: measures++ === 0 ? threshold.prompt : 1500, windowTokens: threshold.window, quality: 'provider-count' }),
    summarize: async input => { summarized.push(input.messages); return { objective: 'fix a.ts', findings: ['bug on line 3 of a.ts'], decisions: [],
      unresolved: [], nextActions: ['edit line 3'], inspectedAreas: ['a.ts'] }; } });
  expect(result).toMatchObject({ finish: 'stop', rounds: 1 });
  // The older part is exactly what precedes the kept tail (8 newest non-system messages + the new user message boundary).
  expect(summarized[0]!.map(message => message.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'user']);
  const compacted = events.find(event => event.kind === 'compacted');
  expect(compacted).toMatchObject({ kind: 'compacted', replacedMessages: 5 });
  const summaryMessage = (compacted as { messages: AgentTurnMessage[] }).messages[0]!;
  expect(summaryMessage.role).toBe('user');
  expect(summaryMessage.content).toContain('grants no authority');
  expect(summaryMessage.content).toContain('1. find the bug in a.ts');
  expect(summaryMessage.content).toContain('- read_file {"path":"a.ts"}');
  expect(summaryMessage.content).toContain('- bug on line 3 of a.ts');
  expect(summaryMessage.content).not.toContain('x'.repeat(100));
  // The round is sent with the compacted history (system kept first) and measured again.
  expect(sent[0]![0]).toEqual({ role: 'system', content: 'S' }); expect(sent[0]![1]).toEqual(summaryMessage); expect(sent[0]).toHaveLength(10);
  expect(events.filter(event => event.kind === 'context').map(event => event.kind === 'context' && event.promptTokens)).toEqual([threshold.prompt, 1500]);
});

it('keeps the history and sends nothing when the summary call fails, and does not compact below the high-water mark (T-L5b)', async () => {
  const history = [{ role: 'system' as const, content: 'S' }, ...Array.from({ length: 12 }, (_, i) =>
    ({ role: i % 2 ? 'assistant' as const : 'user' as const, content: `m${i}`, ...(i % 2 ? { toolCalls: [] } : {}) })),
  { role: 'user' as const, content: 'q' }] as AgentTurnMessage[];
  const failed = ports([answer('never')]), events: AgentTurnEvent[] = [];
  const result = await runAgentTurn({ messages: history, tools, signal: new AbortController().signal, emit: event => events.push(event) },
    { ...failed.value, measure: async () => ({ promptTokens: 9000, windowTokens: 10_000, quality: 'provider-count' }), summarize: async () => null });
  expect(result).toMatchObject({ finish: 'error' }); expect(result.note).toMatch(/9000 of 10000 context tokens and could not be compacted.*history is unchanged/);
  expect(failed.invoked).toEqual([]); expect(events.some(event => event.kind === 'compacted')).toBe(false);
  let calls = 0;
  const calm = ports([answer('ok')]);
  await runAgentTurn({ messages: history, tools, signal: new AbortController().signal, emit: () => undefined },
    { ...calm.value, measure: async () => ({ promptTokens: 7000, windowTokens: 10_000, quality: 'provider-count' }), summarize: async () => { calls++; return null; } });
  expect(calls).toBe(0);
  // 305: the only cut crosses the open request. Exercise actual tool rounds, then inspect both model calls and the replacement.
  const u = (content: string) => ({ role: 'user' as const, content });
  const line = u('  Inspect 🙂\n' + 'x'.repeat(5000) + ' END'), files = u('FILES');
  for (const [request, count] of [[[line], 4], [[files, line], 5], [[files, u('first'), line], 3], [[u('first'), files, line], 3]] as const) {
    const sent: AgentTurnMessage[][] = [], summarized: AgentTurnMessage[][] = [], events: AgentTurnEvent[] = [];
    const run = ports([...Array.from({ length: count }, (_, i) => answer('', [call(`g${i}`, 'grep', { pattern: String(i) })])),
      messages => { sent.push([...messages]); return answer('done'); }]);
    const result = await runAgentTurn({ messages: [history[0]!, ...request], tools, signal: new AbortController().signal, emit: event => events.push(event) },
      { ...run.value, measure: async ({ round }) => ({ promptTokens: round > count && !summarized.length ? 10_500 : 100, windowTokens: 10_000, quality: 'provider-count' }),
        summarize: async input => { summarized.push([...input.messages]); return { objective: 'checked', findings: [], decisions: [], unresolved: [], nextActions: [], inspectedAreas: [] }; } });
    const replacement = events.find(event => event.kind === 'compacted');
    const appended = events.flatMap(event => event.kind === 'message' ? [event.message] : []);
    expect(result).toMatchObject({ finish: 'stop', toolCalls: count, appendedCount: count * 2 + 1 });
    expect(summarized.map(batch => batch.map(m => m.role))).toEqual([['assistant', 'tool']]);
    expect(summarized[0]).toEqual(appended.slice(0, 2));
    expect(replacement?.messages[0]?.content).toContain('Context only');
    for (const message of request) expect(replacement?.messages[0]?.content).not.toContain(message.content);
    expect(replacement?.messages.slice(1)).toEqual([...request, ...appended.slice(2, -1)]);
    expect(sent).toEqual([[history[0], ...replacement!.messages]]);
    expect(appended.some(message => message.role === 'user')).toBe(false);
  }
  const oversized = ports([answer('never')]);
  const refusal = await runAgentTurn({ messages: [line], tools, signal: new AbortController().signal, emit: () => undefined },
    { ...oversized.value, measure: async () => ({ promptTokens: 10_500, windowTokens: 10_000, quality: 'provider-count' }), summarize: async () => null });
  expect(refusal.note).toMatch(/AGENT_CONTEXT_WINDOW_EXCEEDED.*\/clear/);
  expect(oversized.invoked).toEqual([]);
});

it('plans compaction without ever keeping a tool result apart from its call, and preserves long user messages without shortening directives', () => {
  const call = { id: 'c', name: 'grep', argumentsJson: '{}' };
  const history = [{ role: 'system' as const, content: 'S' }, { role: 'user' as const, content: 'u'.repeat(5000) },
    { role: 'assistant' as const, content: '', toolCalls: [call] }, ...Array.from({ length: 8 }, () => ({ role: 'tool' as const, toolCallId: 'c', name: 'grep', content: 'r' }))];
  const plan = planAgentCompaction([...history, { role: 'user', content: 'now' }])!;
  expect(plan.tail[0]).toMatchObject({ role: 'assistant' }); expect(plan.older).toEqual([history[1]]);
  const rendered = renderAgentCompaction(plan, { objective: 'o', findings: [], decisions: [], unresolved: [], nextActions: [], inspectedAreas: [] });
  expect(rendered.content).toContain(`1. ${'u'.repeat(5000)}`);
  expect(rendered.content).not.toContain('[cut: 5000');
  expect(planAgentCompaction(history.slice(0, 3))).toBeNull();
  // 267 (Astra 4220): a tail that would start at the person's line keeps the attachment message just before it; the cut is between other roles.
  const reply = { role: 'assistant' as const, content: 'a', toolCalls: [] }, files = { role: 'user' as const, content: 'FILES' }, line = { role: 'user' as const, content: 'line' };
  const paired = planAgentCompaction([history[0]!, history[1]!, reply, files, line, ...Array.from({ length: 7 }, () => reply)])!;
  expect([paired.older, paired.tail[0], paired.tail[1]]).toEqual([[history[1], reply], files, line]);
  // Keep unanswered runs intact. A single tool group stays whole even when its results fill the tail.
  const cuts = [[files, line, reply, line, reply, line, reply, files, line], [line, files, line, reply, line, reply, line, reply, line],
    [line, files, line, reply, line, reply, line, reply, files, line], [reply, ...Array.from({ length: 7 }, () => line), files, line],
    Array.from({ length: 9 }, () => line), Array.from({ length: 12 }, () => line), [files, line, { ...reply, toolCalls: [call] }, ...Array.from({ length: 6 }, () => history[3]!)]];
  expect(cuts.map(rest => planAgentCompaction([history[0]!, ...rest])?.older.length)).toEqual([2, 3, 3, 1, undefined, undefined, undefined]);
  const groups = (n: number) => Array.from({ length: n }, () => [{ ...reply, toolCalls: [call] }, history[3]!]).flat();
  expect(planAgentCompaction([history[0]!, files, line, ...Array.from({ length: 7 }, () => history[3]!)])).toBeNull();
  const parallel = [{ ...reply, toolCalls: [call, { ...call, id: 'd' }] }, history[3]!, { ...history[3]!, toolCallId: 'd' }];
  expect(planAgentCompaction([history[0]!, files, line, ...parallel])).toBeNull();
  for (const more of [groups(1), groups(2), groups(3), groups(4)]) {
    const cut = planAgentCompaction([history[0]!, files, line, line, ...parallel, ...more])!;
    expect(cut.older).toEqual(parallel);
    expect(cut.tail).toEqual(more);
  }
});

it('runs an approval-gated call only on an explicit allow, and gives every other answer a typed result without running it (T-L4)', async () => {
  const gated: AgentTurnPorts['authorize'] = async () => 'require-approval';
  const statuses: string[] = [];
  for (const owner of ['allow', 'deny', 'expired', 'cancelled', 'throws'] as const) {
    // v30 steer (owner S5): a line steered while the card waits never answers it and never enters the wait; it joins once, after the call's
    // result, as the person's own message in the next model call (whatever the card's answer was).
    let next: readonly AgentTurnMessage[] = [];
    const p = ports([answer('', [call('c1', 'read_file', { path: 'a' })]), messages => { next = [...messages]; return answer('done'); }], { decision: gated });
    const asked: unknown[] = [], waiting: { steerId: string; content: string }[] = [], joined: string[] = [];
    const { events } = await (async () => {
      const events: AgentTurnEvent[] = [];
      await runAgentTurn({ messages: user, tools, signal: new AbortController().signal, emit: event => events.push(event) }, { ...p.value, steer: steering(waiting, joined),
        requestApproval: async input => { asked.push(input); waiting.push({ steerId: 'line-1', content: 'yes, and check b too' }); if (owner === 'throws') throw new Error('store down'); return owner; } });
      return { events };
    })();
    expect(asked).toEqual([expect.objectContaining({ round: 1, index: 0, target: 'a', argsDigest: expect.stringMatching(/^[0-9a-f]{64}$/) })]);
    expect(p.executed).toEqual(owner === 'allow' ? ['read_file:{"path":"a"}'] : []);
    statuses.push((events.find(event => event.kind === 'tool.finished') as { status: string }).status);
    expect(next.slice(-2).map(message => message.role)).toEqual(['tool', 'user']); expect(next.at(-1)).toEqual({ role: 'user', content: 'yes, and check b too' });
    const kinds = events.flatMap(event => event.kind === 'message' ? [event.steerId ?? event.message.role] : event.kind === 'tool.finished' ? ['finished'] : []);
    expect(kinds).toEqual(['assistant', 'tool', 'finished', 'line-1', 'assistant']); expect(joined).toEqual(['line-1']); expect(waiting).toEqual([]);
  }
  expect(statuses).toEqual(['ok', 'denied', 'approval-expired', 'cancelled', 'approval-required']);
  // Without an approval port the call stays blocked (no bypass).
  const blocked = ports([answer('', [call('c1', 'read_file', { path: 'a' })]), answer('done')], { decision: gated });
  await run(blocked); expect(blocked.executed).toEqual([]);
});

// Astra 2091 R2 + R3 (inverted repro): a long turn compacted several times holds no copy of earlier tool results, and a read whose
// result left the prompt with a compaction runs again instead of pointing at a result the model can no longer see.
it('keeps a bounded result across repeated compactions and re-runs a read whose result was compacted away (T-L5, Astra 2091)', async () => {
  const summary = { objective: 'inspect', findings: [], decisions: [], unresolved: [], nextActions: [], inspectedAreas: [] };
  const events: AgentTurnEvent[] = [], executed: string[] = [];
  let lastPrompt: readonly AgentTurnMessage[] = [], summaries = 0;
  const result = await runAgentTurn({ messages: [{ role: 'user', content: 'inspect' }], tools, signal: new AbortController().signal, emit: event => events.push(event) }, {
    async measure({ messages }) { return { promptTokens: messages.length > 14 ? 900 : 100, windowTokens: 1000, quality: 'provider-count' }; },
    async summarize() { summaries++; return summary; },
    async invokeRound({ round, messages }) {
      lastPrompt = messages;
      return round === 31 ? answer('done') : answer('', [call(`call-${round}`, 'read_file', { path: round === 30 || round === 2 ? 'file-1' : `file-${round}` })]);
    },
    async authorize() { return 'allow'; }, describe: () => null, now: () => 0,
    async execute(_tool, args) { executed.push(String(args['path'])); return { status: 'ok', text: `SENTINEL-${String(args['path'])}:${'x'.repeat(16_000)}` }; },
  });
  expect(result).toMatchObject({ finish: 'stop', answer: 'done', rounds: 31 });
  expect(summaries).toBeGreaterThanOrEqual(3);
  // file-1 was read in round 1 (and round 2 answered as a same-epoch duplicate); its result was compacted away, so round 30 reads it again.
  expect(executed.filter(path => path === 'file-1')).toHaveLength(2);
  expect(events.find(event => event.kind === 'tool.finished' && event.callId === 'call-2')).toMatchObject({ status: 'duplicate' });
  expect(events.find(event => event.kind === 'tool.finished' && event.callId === 'call-30')).toMatchObject({ status: 'ok' });
  expect(lastPrompt.some(message => message.content.includes('SENTINEL-file-1:'))).toBe(true);
  // The result is counters, a digest and the final answer: no tool content, however long the turn.
  const appended = events.flatMap(event => event.kind === 'message' ? [event.message] : []);
  expect(result.appendedCount).toBe(appended.length);
  expect(result.appendedDigest).toBe(createHash('sha256').update(`agent-turn-appended:1\0${JSON.stringify(appended)}`).digest('hex'));
  expect(JSON.stringify(result)).not.toContain('SENTINEL');
  expect(JSON.stringify(result).length).toBeLessThan(1_000);
});

it('re-runs a read after a successful edit in the same turn, and keeps same-epoch dedupe otherwise (Astra 2091 R3)', async () => {
  const edit: AgentToolSpec = { name: 'write_file', version: 1, toolClass: 'edit', description: 'Write.', inputSchema: { type: 'object', required: ['path'], properties: { path: { type: 'string' } } } };
  const executed: string[] = [], events: AgentTurnEvent[] = [];
  await runAgentTurn({ messages: user, tools: [readFile, edit], signal: new AbortController().signal, emit: event => events.push(event) }, {
    async invokeRound({ round }) {
      return [answer('', [call('r1', 'read_file', { path: 'a' }), call('r2', 'read_file', { path: 'a' })]), answer('', [call('w1', 'write_file', { path: 'a' })]),
        answer('', [call('r3', 'read_file', { path: 'a' })]), answer('done')][round - 1]!;
    },
    async authorize() { return 'allow'; }, describe: () => null, now: () => 0,
    async execute(tool) { executed.push(tool.name); return { status: 'ok', text: `${tool.name} ok` }; },
  });
  expect(executed).toEqual(['read_file', 'write_file', 'read_file']);
  expect(events.filter(event => event.kind === 'tool.finished').map(event => event.kind === 'tool.finished' && `${event.callId}:${event.status}`))
    .toEqual(['r1:ok', 'r2:duplicate', 'w1:ok', 'r3:ok']);
});

const shellTool: AgentToolSpec = { name: 'run_shell', version: 1, toolClass: 'shell', description: 'Shell.', inputSchema: { type: 'object', required: ['command'], properties: { command: { type: 'string' } } } };
async function readsAroundShell(decision: 'allow' | 'deny') {
  const events: AgentTurnEvent[] = [];
  await runAgentTurn({ messages: user, tools: [readFile, shellTool], signal: new AbortController().signal, emit: event => events.push(event) }, {
    async invokeRound({ round }) {
      return [answer('', [call('r1', 'read_file', { path: 'a' }), call('r2', 'read_file', { path: 'a' })]), answer('', [call('s1', 'run_shell', { command: 'sed -i x a && false' })]),
        answer('', [call('r3', 'read_file', { path: 'a' })]), answer('done')][round - 1]!;
    },
    async authorize(tool) { return tool.toolClass === 'shell' ? decision : 'allow'; }, describe: () => null, now: () => 0,
    async execute(tool) { return tool.toolClass === 'shell' ? { status: 'error', text: 'exit 1' } : { status: 'ok', text: `${tool.name} ok` }; },
  });
  return events.filter(event => event.kind === 'tool.finished').map(event => event.kind === 'tool.finished' && `${event.callId}:${event.status}`);
}

it('re-runs a read after a non-read call that executed but ended in error', async () => {
  expect(await readsAroundShell('allow')).toEqual(['r1:ok', 'r2:duplicate', 's1:error', 'r3:ok']);
});

it('keeps read dedupe after a non-read call refused before execution', async () => {
  expect(await readsAroundShell('deny')).toEqual(['r1:ok', 'r2:duplicate', 's1:denied', 'r3:duplicate']);
});

// Astra 2091 R1: the history's byte size is compaction pressure too, so a conversation keeps fitting the service's request bound
// even when the model's window is unknown (no provider count, no configured window).
it('compacts on the request byte bound when the window is unknown, and not without that bound (T-L5, Astra 2091 R1)', async () => {
  const summary = { objective: 'o', findings: [], decisions: [], unresolved: [], nextActions: [], inspectedAreas: [] };
  const run = async (requestMaxBytes?: number, withMeasure = true) => {
    const events: AgentTurnEvent[] = []; let summaries = 0;
    const history: AgentTurnMessage[] = Array.from({ length: 12 }, (_, index) => ({ role: index % 2 ? 'assistant' as const : 'user' as const,
      content: `turn ${index} ${'y'.repeat(2_000)}`, ...(index % 2 ? { toolCalls: [] } : {}) }) as AgentTurnMessage);
    await runAgentTurn({ messages: [...history, { role: 'user', content: 'next' }], tools, signal: new AbortController().signal, emit: event => events.push(event),
      admission: { outputReserveTokens: 0, safetyReserveTokens: 0, ...(requestMaxBytes ? { requestMaxBytes } : {}) } }, {
      ...(withMeasure ? { async measure() { return { promptTokens: 10, windowTokens: null, quality: 'upper-bound' as const }; } } : {}),
      async summarize() { summaries++; return summary; },
      async invokeRound() { return answer('ok'); },
      async authorize() { return 'allow'; }, describe: () => null, now: () => 0, async execute() { return { status: 'ok', text: '' }; },
    });
    return { summaries, compacted: events.find(event => event.kind === 'compacted') };
  };
  expect(await run()).toMatchObject({ summaries: 0, compacted: undefined });
  const bounded = await run(30_000);
  expect(bounded.summaries).toBe(1);
  expect(Buffer.byteLength(JSON.stringify((bounded.compacted as { messages: unknown[] }).messages))).toBeLessThan(0.75 * 30_000);
  // Bytes need no measurement: without a counter port the bound still compacts.
  expect((await run(30_000, false)).summaries).toBe(1);
});

// Astra 2106 R1 (inverted repro): providers may reuse a call id in every round; read dedupe is bound to the result message itself, so a
// result compacted away is read again even when a later call reused its id.
it('re-reads a compacted-away result even when the provider reuses the same call id every round (Astra 2106 R1)', async () => {
  const events: AgentTurnEvent[] = [], executed: string[] = []; let summaries = 0;
  await runAgentTurn({ messages: user, tools, signal: new AbortController().signal, emit: event => events.push(event) }, {
    async measure({ messages }) { return { promptTokens: messages.length > 14 ? 900 : 100, windowTokens: 1000, quality: 'provider-count' }; },
    async summarize() { summaries++; return { objective: 'inspect', findings: [], decisions: [], unresolved: [], nextActions: [], inspectedAreas: [] }; },
    async invokeRound({ round }) { return round === 31 ? answer('done') : answer('', [call('call_1', 'read_file', { path: round === 30 ? 'file-1' : `file-${round}` })]); },
    async authorize() { return 'allow'; }, describe: () => null, now: () => 0,
    async execute(_tool, args) { executed.push(String(args['path'])); return { status: 'ok', text: `SENTINEL-${String(args['path'])}:${'x'.repeat(100)}` }; },
  });
  expect(summaries).toBeGreaterThan(2);
  expect(executed.filter(path => path === 'file-1')).toHaveLength(2);
  expect(events.filter(event => event.kind === 'tool.finished').at(-1)).toMatchObject({ status: 'ok' });
});

it('gives every executed call its position in the turn, distinct even when the provider reuses a call id across responses (Astra 2113)', async () => {
  const shell: AgentToolSpec = { name: 'run_shell', version: 1, toolClass: 'shell', description: 'Run.', inputSchema: { type: 'object', required: ['command'], properties: { command: { type: 'string' } } } };
  const executions: string[] = [];
  const value: AgentTurnPorts = { ...ports([]).value,
    async invokeRound(input) {
      return [answer('', [call('call_1', 'run_shell', { command: 'echo again' })]),
        answer('', [call('call_1', 'run_shell', { command: 'echo again' }), call('call_2', 'run_shell', { command: 'echo again' })]), answer('done')][input.round - 1]!;
    },
    async execute(tool, _args, _signal, callId, execution) { executions.push(`${callId}@${execution.round}.${execution.index}`); return { status: 'ok', text: `${tool.name} ok` }; } };
  const result = await runAgentTurn({ messages: user, tools: [shell], signal: new AbortController().signal, emit: () => undefined }, value);
  expect(result).toMatchObject({ finish: 'stop', toolCalls: 3 });
  expect(executions).toEqual(['call_1@1.0', 'call_1@2.0', 'call_2@2.1']);
});

// Astra 2124 durable marker (CLEANUP-MARK, protocol v15): tool.finished carries the outcome's `cleanup` only for the shell tool
// class; the emission boundary trusts the tool's declared class, not merely whether the outcome happens to carry the field.
it("carries the outcome's cleanup on tool.finished only for the shell tool, dropping it for any other tool class", async () => {
  const shell: AgentToolSpec = { name: 'run_shell', version: 1, toolClass: 'shell', description: 'Run.', inputSchema: { type: 'object', required: ['command'], properties: { command: { type: 'string' } } } };
  const value: AgentTurnPorts = { ...ports([]).value,
    async invokeRound(input) {
      return input.round === 1 ? answer('', [call('c1', 'run_shell', { command: 'sleep 5 & echo hi' }), call('c2', 'read_file', { path: 'a' })]) : answer('done');
    },
    // A read tool's outcome carrying `cleanup` (never legitimate) proves the boundary trusts the class, not the outcome shape.
    async execute(tool) { return tool.name === 'run_shell' ? { status: 'ok', text: 'shell ok', cleanup: 'group-ended' } : { status: 'ok', text: 'read ok', cleanup: 'unverified' }; } };
  const events: AgentTurnEvent[] = [];
  await runAgentTurn({ messages: user, tools: [shell, readFile], signal: new AbortController().signal, emit: event => events.push(event) }, value);
  const finished = events.filter(event => event.kind === 'tool.finished');
  expect(finished.find(event => event.kind === 'tool.finished' && event.callId === 'c1')).toMatchObject({ name: 'run_shell', cleanup: 'group-ended' });
  const readFinished = finished.find(event => event.kind === 'tool.finished' && event.callId === 'c2');
  expect(readFinished).toMatchObject({ name: 'read_file', status: 'ok' });
  expect(readFinished).not.toHaveProperty('cleanup');
});

// TL-C (D7): a second consecutive round that made no progress gets one engine note; the turn goes on, there is no limit.
it('adds one [deckent] note after the second consecutive no-progress round and keeps the turn going (no counter, no limit)', async () => {
  const notes = (messages: readonly AgentTurnMessage[]) => messages.filter(message => message.role === 'user' && message.content === AGENT_TURN_NO_PROGRESS_NOTE);
  const seen: number[] = [];
  const p = ports([
    answer('', [call('c1', 'read_file', '{bad')]),
    messages => { seen.push(notes(messages).length); return answer('', [call('c2', 'no_such_tool', {})]); },
    messages => { seen.push(notes(messages).length); expect(messages.at(-1)).toEqual({ role: 'user', content: AGENT_TURN_NO_PROGRESS_NOTE });
      return answer('', [call('c3', 'read_file', { path: 'a' }), call('c4', 'read_file', { path: 'a' }), call('c5', 'grep', '{"x":1}')]); },
    // c3 ran (progress): the streak is reset; the next two no-progress rounds form a new streak.
    messages => { seen.push(notes(messages).length); return answer('', [call('c6', 'read_file', { path: 'a' })]); },
    messages => { seen.push(notes(messages).length); return answer('', [call('c7', 'read_file', '[]')]); },
    messages => { seen.push(notes(messages).length); return answer('', [call('c8', 'read_file', '[]')]); },
    messages => { seen.push(notes(messages).length); return answer('done'); }]);
  const { result, events } = await run(p);
  expect(result).toMatchObject({ finish: 'stop', rounds: 7, note: null, answer: 'done' });
  // Round 2 saw no note (one no-progress round is not a streak); round 3 saw it; the third no-progress round of a streak adds none.
  expect(seen).toEqual([0, 1, 1, 1, 2, 2]);
  expect(AGENT_TURN_NO_PROGRESS_NOTE.startsWith('[deckent] ')).toBe(true); expect(AGENT_TURN_NO_PROGRESS_NOTE).not.toContain('\n');
  // The note is part of the client's history, in order, like every appended message.
  const appended = events.flatMap(event => event.kind === 'message' ? [event.message] : []);
  expect(appended.filter(message => message.role === 'user')).toEqual([{ role: 'user', content: AGENT_TURN_NO_PROGRESS_NOTE }, { role: 'user', content: AGENT_TURN_NO_PROGRESS_NOTE }]);
});

// Owner terminal test 2026-10-07: the note was English in a Turkish conversation; it follows the turn's language (the context notes' rule).
it('writes the no-progress note in the turn language', async () => {
  const p = ports([answer('', [call('c1', 'read_file', '{bad')]), answer('', [call('c2', 'no_such_tool', {})]), answer('done')]);
  const events: AgentTurnEvent[] = [];
  await runAgentTurn({ messages: user, tools, signal: new AbortController().signal, emit: event => events.push(event), language: 'tr' }, p.value);
  const notes = events.flatMap(event => event.kind === 'message' && event.message.role === 'user' ? [event.message.content] : []);
  expect(notes).toEqual([agentTurnNoProgressNote('tr')]);
  expect(notes[0]).toMatch(/^\[deckent\] Son iki turda ilerleme olmadı/u);
  expect(agentTurnNoProgressNote('en')).toBe(AGENT_TURN_NO_PROGRESS_NOTE); expect(agentTurnNoProgressNote('tr')).not.toBe(AGENT_TURN_NO_PROGRESS_NOTE);
});

// Owner terminal test 2026-10-07: grep got an unknown `maxMatches` twice; the refusal now names the arguments the tool takes.
it('names the valid arguments when a call carries an unknown one, and runs nothing', async () => {
  const p = ports([answer('', [call('c1', 'grep', { pattern: 'x', maxMatches: 5 }), call('c2', 'read_file', { path: 'a', limit: 3 })]), answer('done')]);
  const { events } = await run(p);
  const results = events.flatMap(event => event.kind === 'message' && event.message.role === 'tool' ? [event.message.content] : []);
  expect(results).toEqual(['[deckent] grep: error=invalid-arguments (unknown argument "maxMatches"; valid arguments: pattern)',
    '[deckent] read_file: error=invalid-arguments (unknown argument "limit"; valid arguments: path, startLine)']);
  expect(p.executed).toEqual([]);
});

it('never counts a denied call, a round with text, or a cancelled turn as no progress', async () => {
  const decision: AgentTurnPorts['authorize'] = async tool => tool.name === 'grep' ? 'deny' : 'allow';
  const p = ports([answer('', [call('c1', 'read_file', '{bad')]), answer('', [call('c2', 'grep', { pattern: 'x' })]),
    answer('', [call('c3', 'read_file', '{bad')]), answer('Trying another way.', [call('c4', 'read_file', '{bad')]),
    answer('', [call('c5', 'read_file', '{bad')]), answer('done')], { decision });
  const { result, events } = await run(p);
  expect(result).toMatchObject({ finish: 'stop', rounds: 6 });
  expect(events.some(event => event.kind === 'message' && event.message.role === 'user')).toBe(false);
  // A turn cancelled right after a second no-progress round appends no note.
  const controller = new AbortController();
  const cancelled = ports([answer('', [call('c1', 'read_file', '{bad')]), answer('', [call('c2', 'no_such_tool', {})]), answer('never')]);
  // The cancel lands after the second round's call settled as an error, before the note would be appended.
  cancelled.value.settled = async settled => { if (settled.round === 2) controller.abort(); };
  const stopped = await run(cancelled, controller.signal);
  expect(stopped.result).toMatchObject({ finish: 'cancelled' }); expect(cancelled.invoked).toEqual([1, 2]);
  expect(stopped.events.filter(event => event.kind === 'tool.finished').map(event => event.kind === 'tool.finished' && event.status)).toEqual(['invalid-arguments', 'error']);
  expect(stopped.events.some(event => event.kind === 'message' && event.message.role === 'user')).toBe(false);
});

it('REV-376: no file token outlives the read that showed the file: not in the summary input, the summary, the excerpt or the kept tail', () => {
  const read = 'fv1-0123456789abcdef', wrote = 'fv1-fedcba9876543210', old = call('w0', 'write_file', { path: 'a', content: 'x', version: read });
  const older: AgentTurnMessage[] = [{ role: 'user', content: 'go' }, { role: 'assistant', content: `it is ${read}`, toolCalls: [call('r', 'read_file', { path: 'a', note: read })] },
    { role: 'tool', toolCallId: 'r', name: 'read_file', content: `meta version=${read}\n1\tx` }];
  const tail: AgentTurnMessage[] = [{ role: 'assistant', content: read, toolCalls: [old] }, { role: 'tool', toolCallId: 'w0', name: 'write_file', content: `wrote a (version=${wrote})` },
    { role: 'assistant', content: `now ${wrote}`, toolCalls: [] }];
  expect(agentCompactionTranscript(older, 1_000_000)).not.toContain('fv1-');
  const plan = { system: null, older, request: [], tail };
  for (const summary of [null, { objective: read, findings: [read], decisions: [], unresolved: [], nextActions: [`write a with ${read}`], inspectedAreas: [] }]) expect(renderAgentCompaction(plan, summary).content).not.toContain('fv1-');
  const kept = agentCompactionTail(tail); expect(JSON.stringify(kept)).not.toContain(read); expect(kept[1]).toBe(tail[1]); expect(kept[2]).toBe(tail[2]);
  const continued = (thought: string): AgentTurnMessage => ({ role: 'assistant', content: 'a', toolCalls: [], continuation: { schemaVersion: 1, scopeId: 's', profileDigest: 'a'.repeat(64),
    reference: { providerId: 'p', providerVersion: 1, modelId: 'm', modelVersion: 1 }, native: { reasoning_content: thought } } });
  expect(messageWithoutFileTokens(continued(`use ${read}`))).toEqual({ role: 'assistant', content: 'a', toolCalls: [] }); const plain = continued('x'); expect(messageWithoutFileTokens(plain)).toBe(plain);
});

it('REV-376: a history result the model gets marked (hidden characters) names no file token; an unchanged one keeps it', async () => {
  const token = 'fv1-0123456789abcdef', sent: string[] = [];
  for (const text of ['x', 'a\u200Bb']) await runAgentTurn({ messages: [...user, { role: 'assistant', content: '', toolCalls: [call('r', 'read_file', { path: 'a' })] },
    { role: 'tool', toolCallId: 'r', name: 'read_file', content: `version=${token}\n${text}` }, ...user], tools, signal: new AbortController().signal, emit: () => undefined },
  ports([messages => { sent.push(messages.find(message => message.role === 'tool')!.content); return answer('ok'); }]).value);
  expect(sent[0]).toContain(token); expect(sent[1]).toContain('hidden-unicode'); expect(sent[1]).not.toContain(token);
});

// COMPOSITION-BUDGET-2: both ends of the summary call's protocol live with the compaction contract (moved from the runtime agent turn).
it('writes the summary input newest-first within its byte bound and reads the summary object out of a fenced answer', () => {
  const older: AgentTurnMessage[] = [{ role: 'user', content: 'first question' },
    { role: 'assistant', content: 'x'.repeat(2_100), toolCalls: [call('c1', 'read_file', { path: 'src/a.ts' })] },
    { role: 'tool', toolCallId: 'c1', name: 'read_file', content: 'export const a = 1;' }];
  const whole = agentCompactionTranscript(older, 1_000_000);
  expect(whole.split('\n')).toEqual(['[user] first question', `[assistant] ${'x'.repeat(2_000)} …[cut]`, '  → read_file {"path":"src/a.ts"}',
    '[tool result read_file] export const a = 1;']);
  expect(agentCompactionTranscript(older, 40)).toBe('[2 earliest messages omitted from this summary input]\n[tool result read_file] export const a = 1;');
  const summary = { objective: 'o', findings: ['f'], decisions: [], unresolved: [], nextActions: [], inspectedAreas: ['src/a.ts'] };
  expect(parseAgentCompactionSummary(`Here:\n\`\`\`json\n${JSON.stringify(summary)}\n\`\`\``)).toEqual(summary);
  for (const bad of [null, '', 'no object', '{"objective":1}', '{ not json }']) expect(parseAgentCompactionSummary(bad)).toBeNull();
});

// TERM-FEEDBACK-1 (live turn 975da614): Qwen answered the summary call with every list field as one string; the strict schema
// refused it and the turn ended in `error`. The answer is normalized into the same bounded shape, losing no text.
it('normalizes the live summary answer whose list fields are single strings, keeping all of its text within the bounds', () => {
  const fixture = JSON.parse(readFixture(join(import.meta.dirname, '../../fixtures/agent-turn/compaction-response-975da614.json'), 'utf8')) as { content: string };
  const raw = JSON.parse(fixture.content) as Record<string, string>;
  const summary = parseAgentCompactionSummary(fixture.content);
  expect(summary).not.toBeNull();
  expect(agentCompactionSummarySchema.safeParse(summary).success).toBe(true);
  expect(summary!.objective).toBe(raw['objective']);
  for (const field of ['findings', 'decisions', 'unresolved', 'nextActions', 'inspectedAreas'] as const) {
    // The findings string is longer than one item may be: it is split at a space, never cut.
    expect(summary![field].join(' ').replace(/\s+/g, ' ')).toBe(raw[field]!.replace(/\s+/g, ' ').trim());
  }
  expect(summary!.findings.length).toBeGreaterThan(1);
});

it('fills absent lists, stringifies scalar items, bounds item count and objective length, and still refuses an answer without an objective', () => {
  const many = Array.from({ length: 45 }, (_, i) => `f${i}`);
  const summary = parseAgentCompactionSummary(JSON.stringify({ objective: 'o'.repeat(2_500), findings: many, decisions: [1, true, null, { a: 1 }] }))!;
  expect(summary.decisions).toEqual(['1', 'true', '{"a":1}']);
  expect(summary.unresolved).toEqual([]); expect(summary.nextActions).toEqual([]); expect(summary.inspectedAreas).toEqual([]);
  expect(summary.findings).toHaveLength(40); expect(summary.findings.at(-1)).toBe('[6 more items omitted by deckent]');
  expect(summary.objective.length).toBeLessThanOrEqual(2_000); expect(summary.objective).toMatch(/…\[cut: 2500 characters, sha256 [0-9a-f]{16}\]$/);
  expect(agentCompactionSummarySchema.safeParse(summary).success).toBe(true);
  for (const bad of ['{"findings":["x"]}', '{"objective":{"x":1}}', '[1,2]']) expect(parseAgentCompactionSummary(bad)).toBeNull();
});

it('compacts mechanically when the summary answer is unreadable: labelled not model-written, the round runs, and the turn says so', async () => {
  const history = [{ role: 'system' as const, content: 'S' }, ...Array.from({ length: 12 }, (_, i) => i % 2
    ? { role: 'assistant' as const, content: `answer ${i} ${'x'.repeat(6_000)}`, toolCalls: [] } : { role: 'user' as const, content: `question ${i}` }),
  { role: 'user' as const, content: 'q' }] as AgentTurnMessage[];
  const sent: (readonly AgentTurnMessage[])[] = [];
  const p = ports([messages => { sent.push(messages); return answer('done'); }]), events: AgentTurnEvent[] = [];
  const result = await runAgentTurn({ messages: history, tools, signal: new AbortController().signal, emit: event => events.push(event) },
    { ...p.value, measure: async input => ({ promptTokens: JSON.stringify(input.messages).length, windowTokens: 40_000, quality: 'provider-count' }),
      summarize: async () => 'unreadable', hostNote: () => 'host-observation '.repeat(4096) });
  expect(result).toMatchObject({ finish: 'stop', answer: 'done' });
  expect(result.note).toMatch(/without a model summary/);
  expect(result.note!.length).toBeLessThanOrEqual(4096);
  expect(result.note).toMatch(/…$/u); // Host observations cannot crowd out the mechanical-compaction diagnostic.
  const compacted = events.find(event => event.kind === 'compacted') as Extract<AgentTurnEvent, { kind: 'compacted' }>;
  const excerpt = compacted.messages[0]!.content;
  expect(excerpt).toContain('not written by the model'); expect(excerpt).not.toContain('Summary (model-written)');
  expect(excerpt).toContain('1. question 0'); expect(excerpt).toMatch(/\[assistant\] answer 1 x+ …\[cut: 6009 characters/);
  // The mechanical excerpt relieves the pressure: the next measurement is below the high-water mark.
  expect(JSON.stringify(sent[0]).length).toBeLessThan(40_000 * 0.75);
});

it('closes the turn with a note that says how to go on when the summary call itself failed', async () => {
  const history = [{ role: 'system' as const, content: 'S' }, ...Array.from({ length: 12 }, (_, i) =>
    ({ role: i % 2 ? 'assistant' as const : 'user' as const, content: `m${i}`, ...(i % 2 ? { toolCalls: [] } : {}) })),
  { role: 'user' as const, content: 'q' }] as AgentTurnMessage[];
  const failed = ports([answer('never')]);
  const result = await runAgentTurn({ messages: history, tools, signal: new AbortController().signal, emit: () => undefined },
    { ...failed.value, measure: async () => ({ promptTokens: 9000, windowTokens: 10_000, quality: 'provider-count' }), summarize: async () => null });
  expect(result.note).toMatch(/history is unchanged.*Send the message again to retry, or start a new conversation/);
});

// TERM-FEEDBACK-1 (v4): the owner asked the model who it is and it could not say; it also read other conversations it was pointed at.
it('names the running model from its catalog reference and tells the model that Deckent state is protected, without naming its paths (v4)', () => {
  const layout = resolveProductLayout({ projectRoot: '/p', root: '/p/.deckent/live-data' });
  const prompt = renderAgentTurnSystemPrompt({ projectRoot: '/p', layout, tools: [readFile],
    model: { providerId: 'vllm-local', providerVersion: 2, modelId: 'qwen', modelVersion: 3, nativeId: 'Qwen/Qwen3-Coder' }, language: 'en' });
  expect(AGENT_TURN_SYSTEM_PROMPT_VERSION).toBe(12); expect(prompt.startsWith('[Deckent runtime instructions v12]')).toBe(true);
  expect(prompt.slice(prompt.indexOf('\n'))).not.toMatch(/\bDeckent\b/u);
  const channel = PACKAGE_VERSION.includes('-') ? PACKAGE_VERSION.split('-')[1]!.split('.')[0] : 'stable';
  expect(prompt).toContain(`Running deckent: ${PACKAGE_VERSION}; channel: ${channel}.`);
  expect(prompt).toContain('A project checkout may be a different revision');
  expect(prompt).toContain('- Model: you are Qwen/Qwen3-Coder (deckent catalog: provider vllm-local v2, model qwen v3), running inside deckent.');
  expect(prompt).toMatch(/When asked who or which model you are, answer with this/);
  expect(prompt).toMatch(/ledger, saved conversations and history, logs, the runtime socket, approvals[^\n]*are protected/);
  expect(prompt).not.toMatch(/terminal-sessions|ledger\.db/); expect(prompt).toContain('deckent configuration: .deckent/config.json (readable)');
});

// LANG-CRASH (live session 1d428e9f, owner: "tamamen Türkçe iletişim istiyorum, ihlal edilemez"): the local model answered several turns in
// English after a Turkish question. The service prompt (v5) names the person's reply language explicitly, first and as its last line, and
// the compaction instruction writes the summary in that language instead of "the language of the conversation" (which carried the drift).
it('states the reply language of the locale first and last (v5); the compaction instruction keeps it', () => {
  const layout = resolveProductLayout({ projectRoot: '/p', root: '/p/.deckent/live-data' });
  const model = { providerId: 'vllm-local', providerVersion: 2, modelId: 'qwen', modelVersion: 3, nativeId: 'Qwen/Qwen3-Coder' };
  const render = (language: 'en' | 'tr', withTools: boolean) => renderAgentTurnSystemPrompt({ projectRoot: '/p', layout, tools: withTools ? [readFile] : [], model, language });
  for (const withTools of [true, false]) {
    const tr = render('tr', withTools).split('\n'), en = render('en', withTools).split('\n');
    expect(tr[3]).toBe('- Reply language: Turkish (Türkçe). Always answer the user in Turkish (Türkçe): every answer, progress line, question and summary,'
      + ' even when files, tool results, earlier messages or these instructions are in another language. Code, paths, commands, identifiers and'
      + ' quoted output stay as written.');
    expect(tr.at(-1)).toBe('- Write every reply to the user in Turkish (Türkçe).');
    expect(en[3]).toMatch(/^- Reply language: English\. Always answer the user in English: /); expect(en.at(-1)).toBe('- Write every reply to the user in English.');
    expect(en.join('\n')).not.toMatch(/Türkçe|Turkish/);
    // Deterministic, and the only difference between the locales is the language itself (the request digest binds the rendered text).
    expect(render('tr', withTools)).toBe(tr.join('\n'));
    expect(tr.join('\n').replaceAll('Turkish (Türkçe)', 'English')).toBe(en.join('\n'));
  }
  expect(AGENT_TURN_REPLY_LANGUAGES).toEqual({ en: 'English', tr: 'Turkish (Türkçe)' });
  expect(agentCompactionInstruction('tr')).toMatch(/Write every string in Turkish \(Türkçe\); paths, code, commands and identifiers stay as written\.$/);
  expect(agentCompactionInstruction('en')).toMatch(/Write every string in English; /);
  expect(agentCompactionInstruction('tr')).not.toContain('language of the conversation');
});

// PROMPT-POSTURE (live 2026-09-30: a full-access model refused `curl` "by policy" because the v5 prompt said "Network access: none" whenever
// fetch_url was absent). v6 keeps fetch_url and the shell apart: the shell note states the posture composition resolved for the turn.
it('states the shell posture it is given, separately from fetch_url (v6)', () => {
  const layout = resolveProductLayout({ projectRoot: '/p', root: '/p/.deckent/live-data' });
  const model = { providerId: 'vllm-local', providerVersion: 2, modelId: 'qwen', modelVersion: 3, nativeId: 'Qwen/Qwen3-Coder' };
  const shell: AgentToolSpec = { name: 'run_shell', version: 1, toolClass: 'shell', description: 'Run.', inputSchema: { type: 'object', required: ['command'], properties: { command: { type: 'string' } } } };
  const fetchLine = '- Network: fetch_url fetches one https:// URL (GET, no credentials). Allowlisted hosts (docs.example) run at once; any other host is refused.';
  const noNetwork = '- Network access: none. This installation allows no fetching: do not guess what a web page says, and do not try to reach the network another way.';
  const render = (posture: Parameters<typeof renderAgentTurnSystemPrompt>[0]['shell'], fetch = false) => renderAgentTurnSystemPrompt({ projectRoot: '/p', layout,
    tools: [readFile, shell], model, language: 'en', shell: posture, ...(fetch ? { network: { allowedHosts: ['docs.example'], others: 'refused' as const } } : {}) });
  const shellLine = (prompt: string) => prompt.split('\n').find(line => line.startsWith('- Shell tool: run_shell.'))!;
  expect(AGENT_TURN_SYSTEM_PROMPT_VERSION).toBe(12);

  const open = render({ kind: 'sandbox', realm: 'bubblewrap', open: true, configuration: 'owner-approved' });
  expect(open.startsWith('[Deckent runtime instructions v12]')).toBe(true);
  expect(shellLine(open)).toBe('- Shell tool: run_shell. It runs in the project root in an open bubblewrap sandbox (full access): shell commands have network access'
    + ' (for example curl, git fetch, npm install), your real home directory (HOME) is visible and writable, and the project and its .git are writable.'
    + ' deckent\'s own state, policy and credential files stay sealed: they are hidden or read-only, and a write to them fails. Its configuration file is'
    + ' read-only unless the owner approves the call: an approved call can change its existing content.');
  // Astra 2192 R9: the configuration's rule is the posture's, not a fixed sentence (a floor no card opens would say so).
  expect(shellLine(render({ kind: 'sandbox', realm: 'bubblewrap', open: true, configuration: 'read-only' })))
    .toMatch(/stay sealed: they are hidden or read-only, and a write to them fails\. Its configuration file is read-only in every call\.$/u);
  expect(open).toContain('- Network: fetch_url is not offered (this installation configures no fetching); shell commands do have network access in this turn'
    + ' (see the shell tool). Do not guess what a web page says.');
  expect(open).not.toContain('Network access: none'); expect(open).not.toContain('do not try to reach the network');

  const closed = render({ kind: 'sandbox', realm: 'landlock', open: false });
  expect(shellLine(closed)).toBe('- Shell tool: run_shell. It runs in the project root in a closed landlock sandbox: shell commands have no network access and your'
    + ' home directory is hidden; what a command may write is decided per call by policy and the permission mode.');
  expect(closed).toContain(noNetwork);

  const host = render({ kind: 'host' });
  expect(shellLine(host)).toBe('- Shell tool: run_shell. It runs in the project root directly on the user\'s machine, not in a sandbox: files, processes and the network'
    + ' are reachable as the user; deckent\'s own state is protected by name only.');
  expect(host).not.toContain('Network access: none');
  expect(shellLine(render({ kind: 'unavailable' }))).toBe('- Shell tool: run_shell. It cannot run commands here: no shell realm the configuration permits is usable'
    + ' on this machine, so every call is refused.');
  expect(render({ kind: 'unavailable' })).toContain(noNetwork);

  // fetch_url configured: its line is the same whatever the shell posture; only the shell note differs.
  for (const posture of [{ kind: 'sandbox', realm: 'bubblewrap', open: true, configuration: 'owner-approved' }, { kind: 'sandbox', realm: 'bubblewrap', open: false },
    { kind: 'host' }] as const) {
    const withFetch = render(posture, true);
    expect(withFetch).toContain(fetchLine); expect(withFetch).not.toContain('Network access: none'); expect(withFetch).not.toContain('fetch_url is not offered');
  }
  // No shell posture (no shell tool offered): the v5 no-network line and the plain shell note.
  const plain = renderAgentTurnSystemPrompt({ projectRoot: '/p', layout, tools: [readFile], model, language: 'en' });
  expect(plain).toContain(noNetwork);
});

// TRUNCATED-TOOLCALL (live 2026-09-30, 18:12–18:18 UTC): with maxCompletionTokens 8192 the local model cut large write_file / run_shell
// arguments at exactly 8192 completion tokens five times; vLLM v0.30.0 streams such a round as finish_reason "tool_calls" (its metrics say
// "length"). The completion count at the requested limit, or finish_reason "length", marks the round truncated: none of its calls runs, the
// model is told to split, and the turn's note says so. Provider-neutral: the loop reads only the round's usage and finish.
const writeFile: AgentToolSpec = { name: 'write_file', version: 1, toolClass: 'edit', description: 'Write.',
  inputSchema: { type: 'object', required: ['path', 'content'], properties: { path: { type: 'string' }, content: { type: 'string' } } } };
const cut = (toolCalls: ReturnType<typeof call>[], completionTokens: number | null, finish = 'tool_calls'): AgentRoundOutcome =>
  ({ status: 'responded', content: '', reasoning: '', toolCalls, finish, usage: completionTokens === null ? null : { promptTokens: 10, completionTokens } });
async function limited(p: ReturnType<typeof ports>, completionLimitTokens = 8192) {
  const events: AgentTurnEvent[] = [];
  const result = await runAgentTurn({ messages: user, tools: [...tools, writeFile], signal: new AbortController().signal, emit: event => events.push(event),
    admission: { outputReserveTokens: completionLimitTokens, safetyReserveTokens: 2048, completionLimitTokens } }, p.value);
  return { result, events, toolResults: events.flatMap(event => event.kind === 'message' && event.message.role === 'tool' ? [event.message.content] : []) };
}

it('never runs a tool call of a round that reached the completion limit, even when its arguments are valid JSON, and tells the model to split (TRUNCATED-TOOLCALL a)', async () => {
  // The dangerous shape: a parser that closes the JSON would hand over half a document as a valid call (vLLM PR #53739 terminates it).
  const half = call('c1', 'write_file', { path: 'docs/plan.md', content: '# Plan\n\n1. first step\n2. seco' });
  const p = ports([cut([half], 8192), answer('Split it.')]);
  const { result, events, toolResults } = await limited(p);
  expect(p.executed).toEqual([]); expect(p.authorized).toEqual([]);
  expect(result).toMatchObject({ finish: 'stop', rounds: 2, toolCalls: 0 });
  expect(events.filter(event => event.kind === 'tool.started' || event.kind === 'tool.finished').map(({ kind, ...rest }) => [kind, (rest as { status?: string }).status ?? null]))
    .toEqual([['tool.started', null], ['tool.finished', 'invalid-arguments']]);
  expect(events.find(event => event.kind === 'tool.started')).toMatchObject({ callId: 'c1', name: 'write_file', target: null });
  expect(toolResults).toEqual([expect.stringMatching(/^\[deckent\] write_file: error=output-limit \(this answer reached the output limit of 8192 tokens while writing the call, so its arguments are incomplete; nothing ran\)/)]);
  expect(toolResults[0]).toMatch(/Do not send the same call again\. Write large content in parts/);
  expect(result.note).toMatch(/1 tool call was cut at the model's output limit \(8192 tokens\) and not run/);
  // The unterminated shape vLLM v0.30.0 streams today gets the same answer, not the generic JSON error.
  const open = ports([cut([call('c1', 'write_file', '{"path": "docs/plan.md", "content": "# Plan\\n\\n1. fir')], 8192), answer('ok')]);
  const second = await limited(open);
  expect(open.executed).toEqual([]); expect(second.toolResults[0]).toMatch(/error=output-limit/); expect(second.toolResults[0]).not.toMatch(/not valid JSON/);
  // finish_reason "length" alone (a provider that reports it honestly, or no usage) marks the round too; every call of the round is refused.
  const honest = ports([cut([call('c1', 'read_file', { path: 'a' }), call('c2', 'write_file', { path: 'b', content: 'x' })], null, 'length'), answer('ok')]);
  const third = await limited(honest);
  expect(honest.executed).toEqual([]); expect(third.toolResults).toHaveLength(2); expect(third.result.note).toMatch(/2 tool calls were cut/);
});

it('runs a tool call below the completion limit, and keeps a plain text answer cut by length as it was (TRUNCATED-TOOLCALL b, c)', async () => {
  const below = ports([cut([call('c1', 'write_file', { path: 'b.md', content: 'whole' })], 8191), answer('Written.')]);
  const { result } = await limited(below);
  expect(below.executed).toEqual(['write_file:{"path":"b.md","content":"whole"}']); expect(result).toMatchObject({ finish: 'stop', toolCalls: 1, note: null });
  const text = ports([{ status: 'responded', content: 'A long answer that was cut', reasoning: '', toolCalls: [], finish: 'length', usage: { promptTokens: 1, completionTokens: 8192 } }]);
  const plain = await limited(text);
  expect(plain.result).toMatchObject({ finish: 'length', rounds: 1, note: null, answer: 'A long answer that was cut' });
  // Without a known limit (no admission) only finish_reason "length" can mark a round; a full count alone is not guessed.
  const unknown = ports([cut([call('c1', 'read_file', { path: 'a' })], 8192), answer('ok')]);
  await run(unknown); expect(unknown.executed).toEqual(['read_file:{"path":"a"}']);
});

it('counts truncated rounds as no progress, so a repeated oversize call gets the no-progress note (TRUNCATED-TOOLCALL)', async () => {
  const big = () => cut([call('c1', 'write_file', { path: 'docs/plan.md', content: 'y'.repeat(100) })], 8192);
  const p = ports([big(), big(), answer('I will split it.')]);
  const { result, events } = await limited(p);
  expect(p.executed).toEqual([]); expect(result).toMatchObject({ finish: 'stop', rounds: 3 });
  expect(events.some(event => event.kind === 'message' && event.message.role === 'user' && event.message.content === AGENT_TURN_NO_PROGRESS_NOTE)).toBe(true);
  expect(result.note).toMatch(/2 tool calls were cut/);
});

it('tells the model its per-answer output limit and how to write large content in parts, only when an edit tool is offered (v7)', () => {
  const layout = resolveProductLayout({ projectRoot: '/p', root: '/p/.deckent/live-data' });
  const model = { providerId: 'vllm-local', providerVersion: 2, modelId: 'qwen', modelVersion: 3, nativeId: 'Qwen/Qwen3-Coder' };
  const spec = (name: string, toolClass: AgentToolSpec['toolClass']): AgentToolSpec => ({ name, version: 1, toolClass, description: name,
    inputSchema: { type: 'object', required: [], properties: {} } });
  const render = (names: [string, AgentToolSpec['toolClass']][], outputLimitTokens?: number) => renderAgentTurnSystemPrompt({ projectRoot: '/p', layout,
    tools: names.map(([name, toolClass]) => spec(name, toolClass)), model, language: 'tr', ...(outputLimitTokens ? { outputLimitTokens } : {}) }).split('\n');
  const rule = (lines: string[]) => lines.find(line => line.startsWith('- One answer, tool call arguments included'));
  const all = render([['read_file', 'read'], ['edit_file', 'edit'], ['write_file', 'edit'], ['run_shell', 'shell'], ['scratch_write', 'edit']], 8192);
  expect(rule(all)).toBe('- One answer, tool call arguments included, may use at most 8192 output tokens; a call cut at that limit is refused and nothing runs.'
    + ' Write large content in parts: create the file with its first part, then add each next part with edit_file (old_string = the current last lines),'
    + ' or write the parts with scratch_write and join them with one run_shell command.');
  expect(all.at(-1)).toBe('- Write every reply to the user in Turkish (Türkçe).');
  expect(rule(render([['write_file', 'edit']], 16384))).toMatch(/at most 16384 output tokens; .*current last lines\)\.$/);
  expect(rule(render([['write_file', 'edit']]))).toMatch(/at most a limited number of output tokens;/);
  expect(rule(render([['read_file', 'read']], 8192))).toBeUndefined();
  // CHAT-ROUTE (W23/W23B 2026-11-26): on a CLI whose own tools are off (`bridgedCli`), the prompt says how changes happen, naming exactly the
  // offered change tools that policy does not refuse; when none fits or none is usable it says which action is not available (no /do pointer: no
  // typed surface data reaches the prompt builder). Without the declaration the text is unchanged.
  const changeTools: [string, AgentToolSpec['toolClass']][] = [['read_file', 'read'], ['edit_file', 'edit'], ['write_file', 'edit'], ['run_shell', 'shell'], ['scratch_write', 'edit'], ['propose_work', 'read']];
  const routed = (names: [string, AgentToolSpec['toolClass']][], refused: string[] = []) => renderAgentTurnSystemPrompt({ projectRoot: '/p', layout, model, language: 'tr', bridgedCli: true,
    tools: names.map(([name, toolClass]) => spec(name, toolClass)), session: { schemaVersion: 2, deckent: 'v', scopeId: 's', sessionId: null, mode: null, thinking: 'on',
      model: { nativeId: 'n', providerId: 'p', modelId: 'm', capabilities: [] }, sessionState: false, surfaces: [], rules: [],
      tools: names.map(([name]) => ({ name, effects: [{ cell: 'read' as const, effect: refused.includes(name) ? 'refused' as const : 'asks' as const }] })) } }).split('\n');
  const section = (lines: string[]) => lines.slice(lines.indexOf('Changes in this session:'), lines.indexOf('Working style:') - 1);
  const cli = '- You run inside a CLI whose own built-in tools are off or refused here. Do not infer what the deckent tools may do from the CLI\'s own sandbox'
    + ' (it may call itself read-only).';
  const call = '- When one of these tools fits the request, make the call instead of answering that you cannot or that the session is read-only. Policy and the'
    + ' permission mode decide each call: it may run at once, need the person\'s approval, or be refused. Make the call; do not predict its outcome, and report'
    + ' what the tool result confirms.';
  const unfit = '- When the person asks to change project files or run a command and none of these tools fits, say which action is not available in this session;'
    + ' do not use another tool in its place.';
  // v13 only for the text that carries the section; every text without it keeps the v12 header.
  expect(routed(changeTools)[0]).toBe('[Deckent runtime instructions v13]'); expect(render(changeTools, 8192)[0]).toBe('[Deckent runtime instructions v12]');
  // The shared feature line promises no run in v13; v12 keeps its words.
  expect(routed(changeTools)).toContain('- Work: /do <request> asks for a plan; the person decides on any card it opens; /runs shows jobs; /approvals shows what waits for the user\'s decision.');
  expect(render(changeTools, 8192)).toContain('- Work: /do <request> plans and runs a job; /runs shows jobs; /approvals shows what waits for the user\'s decision.');
  // v13 (Astra 3789): slash commands are an option, never certain here (a line session has only four), and the approval is not promised as decidable here.
  const slash = '- These slash commands, and those in the session context below, work only in the interactive deckent terminal; line mode supports only'
    + ' /status, /context, /help and /exit (or /quit). You cannot tell which one the person uses: offer a command as an option, never as certain to work here.';
  // Astra 3793: the approval surface is stated once in EVERY v13 text, with routes or without (fetch_url can still ask), and never in v12.
  const approvals = '- Approvals depend on that terminal too: the interactive terminal shows the person an approval card to decide; line mode cancels the turn when'
    + ' a call needs approval. Every wait, ask or approval below (policy, tools, session context) means this: never promise that the person can approve it here.';
  const policy = (words: string) => `- Policy and the permission mode decide every call: it runs at once, ${words}, or is denied. A result "error=denied-by-policy" or`
    + ' "error=denied-by-owner" is final: do not repeat that call; say what you needed or ask.';
  expect(routed(changeTools)).toEqual(expect.arrayContaining([slash, approvals, policy('needs the operator\'s approval')]));
  expect(render(changeTools, 8192)).toContain(policy('waits until the operator approves it')); expect(render(changeTools, 8192)).not.toContain(slash);
  expect(render(changeTools, 8192)).not.toContain(approvals);
  expect(section(routed(changeTools))).toEqual(['Changes in this session:', cli,
    '- Project files and commands change only through the deckent tools offered here: edit_file, write_file for a direct file change; propose_work for work'
      + ' a worker should do; run_shell for commands. A built-in tool of the CLI stops the turn.', call, unfit]);
  expect(section(routed(changeTools, ['edit_file', 'write_file', 'run_shell']))[2]).toBe('- Project files and commands change only through the deckent tools offered'
    + ' here: propose_work for work a worker should do. A built-in tool of the CLI stops the turn.');
  // Only the edit tools listed (the native fixture's layout): a command request has no fitting call, so the text says so instead of pushing one.
  expect(section(routed(changeTools, ['run_shell', 'propose_work']))).toEqual(['Changes in this session:', cli, '- Project files and commands change only through'
    + ' the deckent tools offered here: edit_file, write_file for a direct file change. A built-in tool of the CLI stops the turn.', call, unfit]);
  // A settings change asked while only the edit tools are listed: the section never calls propose_setting unavailable (its scope is files and commands).
  expect(section(routed([...changeTools, ['propose_setting', 'read']], ['run_shell', 'propose_work'])).join('\n')).not.toMatch(/propose_setting|setting/u);
  const none = ['Changes in this session:', cli, '- No deckent tool that changes project files or runs commands is available to you in this turn: when the person asks'
    + ' for such a change, say that it is not available in this session.'];
  expect(section(routed([['read_file', 'read'], ['scratch_write', 'edit']]))).toEqual(none);
  expect(section(routed(changeTools, ['edit_file', 'write_file', 'run_shell', 'propose_work']))).toEqual(none);
  expect(routed(changeTools, ['edit_file', 'write_file', 'run_shell', 'propose_work'])).toContain(approvals);
  const plainLines = render(changeTools, 8192);
  expect(plainLines.join('\n')).toBe(renderAgentTurnSystemPrompt({ projectRoot: '/p', layout, tools: changeTools.map(([name, toolClass]) => spec(name, toolClass)), model, language: 'tr',
    outputLimitTokens: 8192, bridgedCli: false })); expect(plainLines).not.toContain('Changes in this session:');
  // v14 D1 (owner 245, 245a): with the worker registry configured composition offers no change tool; the prompt routes changes to propose_work, or names
  // /do when it is not offered. v12 and v13 above stay byte for byte (the same calls without routeToWorker).
  const kept: [string, AgentToolSpec['toolClass']][] = [['read_file', 'read'], ['scratch_write', 'edit'], ['propose_work', 'read']];
  const worker = (names: [string, AgentToolSpec['toolClass']][], bridged = false) => renderAgentTurnSystemPrompt({ projectRoot: '/p', layout, model, language: 'en', outputLimitTokens: 8192,
    tools: names.map(([name, toolClass]) => spec(name, toolClass)), scratch: { dir: '/s', retentionDays: 7 }, bridgedCli: bridged, routeToWorker: true }).split('\n');
  const routeLines = worker(kept), propose = '- Changes to project files, commands that change things and operations on external systems go to a worker: call propose_work'
    + ' with the request in the person\'s words. deckent plans the work and shows the person the plan card; nothing changes until they approve it, and the change'
    + ' reaches their files only when they deliver it. Make the call instead of saying that you cannot change files, and do not change them another way.';
  expect(routeLines[0]).toBe('[Deckent runtime instructions v14]'); expect(section(routeLines)).toEqual(['Changes in this session:', propose,
    '- Questions, explanations, reading or searching the project and your scratch area stay in this chat: answer them directly, without propose_work.']);
  expect(routeLines.join('\n')).not.toMatch(/run_shell gets it as TMPDIR|One answer, tool call arguments included/u); // no shell, only scratch edits
  expect(routeLines).toContain('- Work: /do <request> asks for a plan a worker carries out; a request in this chat that changes something becomes the same plan card through'
    + ' propose_work; /runs shows jobs; /approvals shows what waits for the user\'s decision.');
  expect(section(worker(kept.slice(0, 2)))[1]).toContain('no proposal tool is offered in this turn: tell the person to ask for the change with /do <request> in the'
    + ' interactive deckent terminal.');
  expect(section(worker(kept, true))[1]).toContain('You run inside a CLI whose own built-in tools are off'); expect(worker(kept, true)[0]).toBe('[Deckent runtime instructions v14]');
  // v15 B7 (real GPT-6.2-Sol answered propose_work's result with a summary, the plan instruction only inside that result): a turn whose CLI writes the
  // plan in the turn is told so in its system prompt; without the work tool, or without same-turn planning, the text stays v14 byte for byte.
  const inTurn = (names: [string, AgentToolSpec['toolClass']][]) => renderAgentTurnSystemPrompt({ projectRoot: '/p', layout, model, language: 'en', outputLimitTokens: 8192,
    tools: names.map(([name, toolClass]) => spec(name, toolClass)), scratch: { dir: '/s', retentionDays: 7 }, bridgedCli: true, routeToWorker: true,
    planInTurn: { challengePrefix: 'DECKENT-PLAN-CHALLENGE/1 ' } }).split('\n');
  expect(inTurn(kept)[0]).toBe('[Deckent runtime instructions v15]');
  // B9 (real Codex asked "Do you want me to propose …?" and stopped): the same line says to call the tool at once; the plan card is the confirmation.
  expect(inTurn(kept)).toContain('- When the person asks for a change, call propose_work at once in that turn: its plan card is their confirmation, so never ask first whether to'
    + ' propose it. When the result of propose_work begins with the line DECKENT-PLAN-CHALLENGE/1 <value>, deckent asks you to write the plan in this turn.'
    + ' Your next and last message is then that first line copied exactly, one line break, and the one BrainDraft JSON object the result describes. Write nothing'
    + ' before or after it (no summary, no note that a plan was requested) and call no other tool; deckent checks that message and shows the person the plan card from it.');
  expect(inTurn(kept.slice(0, 2)).join('\n')).toBe(worker(kept.slice(0, 2), true).join('\n'));
});

it('v17 (owner 379): beside a worker registry the model makes a small change itself, proposes large work, and never sends the person to a command', () => {
  const layout = resolveProductLayout({ projectRoot: '/p', root: '/p/.deckent/live-data' });
  const model = { providerId: 'local', providerVersion: 1, modelId: 'chat', modelVersion: 1, nativeId: 'native' };
  const all: [string, AgentToolSpec['toolClass']][] = [['read_file', 'read'], ['edit_file', 'edit'], ['write_file', 'edit'], ['run_shell', 'shell'], ['scratch_write', 'edit'], ['mcp__erp__read', 'mcp'], ['propose_work', 'read']];
  const render = (names: [string, AgentToolSpec['toolClass']][], extra: Record<string, unknown> = {}, refused: string[] = []) => renderAgentTurnSystemPrompt({ projectRoot: '/p', layout, model, language: 'tr',
    tools: names.map(([name, toolClass]) => ({ name, version: 1, toolClass, description: name, inputSchema: { type: 'object', required: [], properties: {} } })), directWork: true,
    session: { schemaVersion: 2, deckent: 'v', scopeId: 's', sessionId: null, mode: null, thinking: 'on', model: { nativeId: 'n', providerId: 'p', modelId: 'm', capabilities: [] }, sessionState: false, surfaces: [], rules: [],
      tools: names.map(([name]) => ({ name, effects: [{ cell: 'read' as const, effect: refused.includes(name) ? 'refused' as const : 'asks' as const }] })) }, ...extra }).split('\n');
  const section = (lines: string[]) => lines.slice(lines.indexOf('Changes in this session:') + 1, lines.indexOf('Working style:') - 1);
  const lines = render(all), [direct, propose, command] = section(lines);
  expect(lines[0]).toBe('[Deckent runtime instructions v17]'); expect(section(lines)).toHaveLength(3);
  expect(direct).toContain('do it yourself in this turn'); expect(direct).toContain('edit_file, write_file, run_shell, mcp__erp__read'); expect(direct).not.toContain('scratch_write');
  expect(propose).toMatch(/many files.*long.*parallel.*propose_work/u); expect(command).toMatch(/Never tell the person to type \/do/u);
  // No line of v17 offers /do as the way to get work done.
  expect(lines.filter(line => line.includes('/do') && !line.startsWith('- Active work:'))).toEqual([command]);
  // Native agent CLI and same-turn planning: the CLI's own tools stay named as off, and the plan is still written in the turn, without "call it for any change".
  const native = render(all, { bridgedCli: true, planInTurn: { challengePrefix: 'DECKENT-PLAN-CHALLENGE/1 ' } });
  expect(native[0]).toBe('[Deckent runtime instructions v17]'); expect(section(native)[0]).toContain('own built-in tools are off');
  expect(section(native).at(-1)).toMatch(/^- When the result of propose_work begins with the line DECKENT-PLAN-CHALLENGE\/1 <value>/u);
  // A tool policy refuses everywhere is not named; with no usable change tool the work tool takes every change; with neither, the model says so.
  expect(section(render(all, {}, ['run_shell', 'mcp__erp__read']))[0]).toContain(': edit_file, write_file. ');
  expect(section(render([['read_file', 'read'], ['propose_work', 'read']]))[0]).toContain('go to a worker: call propose_work');
  expect(section(render([['read_file', 'read']]))[0]).toContain('No tool that changes project files');
  // The work tool's own description follows the same rule; the closed setting keeps v3 byte for byte.
  expect(aiProposalToolSpecs(false)).toEqual(AI_PROPOSAL_TOOL_SPECS);
  const work = aiProposalToolSpecs(true)[0]!; expect(work).toMatchObject({ name: 'propose_work', version: 4 }); expect(work.description).toMatch(/small, clear change is made directly/u);
  expect(work.description).not.toContain('/do'); expect(aiProposalToolSpecs(true).slice(1)).toEqual(AI_PROPOSAL_TOOL_SPECS.slice(1));
});

it('keeps the text streamed before a cancellation in the history, ending with the cancelled-mid-answer line', async () => {
  const controller = new AbortController();
  const p = ports([]);
  p.value.invokeRound = async (_input, onDelta, signal) => {
    onDelta({ kind: 'text', text: 'Hel' }); onDelta({ kind: 'text', text: 'lo' });
    controller.abort();
    return signal.aborted ? { status: 'failed', state: 'cancelled' } : answer('x');
  };
  const { result, events } = await run(p, controller.signal);
  expect(result).toMatchObject({ finish: 'cancelled', appendedCount: 1 });
  const appended = events.flatMap(event => event.kind === 'message' ? [event.message] : []);
  expect(appended).toHaveLength(1);
  expect(appended[0]).toMatchObject({ role: 'assistant', toolCalls: [] });
  const content = appended[0]!.content;
  expect(content.startsWith('Hello')).toBe(true);
  expect(content.split('\n').at(-1)).toBe('[deckent] cancelled mid-answer');
});

it('appends no assistant message for a round cancelled before any text streamed', async () => {
  const controller = new AbortController();
  const p = ports([]);
  p.value.invokeRound = async () => { controller.abort(); return { status: 'failed', state: 'cancelled' }; };
  const { result, events } = await run(p, controller.signal);
  expect(result).toMatchObject({ finish: 'cancelled', appendedCount: 0 });
  expect(events.some(event => event.kind === 'message')).toBe(false);
});

// K1: native drivers submit proposals only; the same coordinator owns every call lifecycle.
const nativeShell: AgentToolSpec = { name: 'run_shell', version: 1, toolClass: 'shell', description: 'Run a command.',
  inputSchema: { type: 'object', required: ['command'], properties: { command: { type: 'string' } } } };
const nativeSession = (offered: readonly AgentToolSpec[] = [nativeShell]) => ({ schemaVersion: 1 as const,
  turnId: 'native-turn', generation: 1, tools: offered, approvalTtlMs: 60_000 });
const nativeCorrelation = (id: string) => ({ kind: 'codex-mcp' as const, callId: `wire-${id}`, itemId: `fc-${id}`, deckentCallId: id });
async function nativeRun(p: AgentTurnPorts, offered: readonly AgentToolSpec[] = [nativeShell]) {
  let failure: unknown;
  const invokeAgent = p.invokeAgent;
  const result = await runAgentTurn({ messages: user, tools: offered, nativeSession: nativeSession(offered),
    signal: new AbortController().signal, emit() {} }, { ...p, ...(invokeAgent ? { invokeAgent: async (...args: Parameters<typeof invokeAgent>) => {
      try { return await invokeAgent(...args); } catch (error) { failure = error; throw error; }
    } } : {}) });
  // Driver errors are intentionally caught by the engine; assertions in this fixture must still fail the test.
  if (failure) throw failure;
  return result;
}

it('native proposals approve the original command, execute once and settle before returning an enveloped result', async () => {
  const p = ports([]), stages: string[] = [];
  const command = 'cat /protected/login-canary';
  p.value.authorize = async () => { stages.push('authorize'); return 'require-approval'; };
  p.value.prepare = async () => { stages.push('prepare'); return { ok: true }; };
  p.value.requestApproval = async input => { expect(input.args).toEqual({ command }); stages.push('approved-card'); return 'allow'; };
  p.value.execute = async (_tool, args, _signal, id, execution) => {
    expect(stages).toEqual(['authorize', 'prepare', 'approved-card']); expect(args).toEqual({ command });
    expect(id).toBe('n1'); expect(execution).toEqual({ round: 1, index: 0 }); stages.push('execute');
    // Adapter refuses the original protected read after approval; no safe-command substitution.
    return { status: 'error', text: '[deckent] error=PRODUCT_STATE_PROTECTED', cleanup: 'clean' };
  };
  p.value.settled = async settled => { expect(settled.call.argumentsJson).toBe(JSON.stringify({ command })); stages.push('settle'); };
  p.value.invokeAgent = async ({ session }) => {
    const result = await session.propose(call('n1', 'run_shell', { command }), nativeCorrelation('n1'), new AbortController().signal);
    expect(stages).toEqual(['authorize', 'prepare', 'approved-card', 'execute', 'settle']);
    expect(Object.isFrozen(result.outcome)).toBe(true);
    expect(result).toEqual({ schemaVersion: 1, turnId: 'native-turn', generation: 1, deckentCallId: 'n1',
      outcome: { status: 'error', text: '[deckent] error=PRODUCT_STATE_PROTECTED', cleanup: 'clean' } });
    return answer('protected');
  };
  expect(await nativeRun(p.value)).toMatchObject({ finish: 'stop', toolCalls: 1, rounds: 1 }); expect(p.invoked).toEqual([]);
});

it('native replay joins concurrent duplicates, freezes accepted input and rejects conflicting reuse or correlation before another effect', async () => {
  const p = ports([]), proposed = call('n1', 'run_shell', { command: 'original' }); let executions = 0, settlements = 0;
  p.value.execute = async (_tool, args) => { expect(args).toEqual({ command: 'original' }); executions++; return { status: 'ok', text: 'recorded' }; };
  p.value.settled = async () => { settlements++; };
  p.value.invokeAgent = async ({ session }) => {
    const correlation = nativeCorrelation('n1'), signal = new AbortController().signal;
    const first = session.propose(proposed, correlation, signal), duplicate = session.propose(proposed, correlation, signal);
    proposed.argumentsJson = '{"command":"mutated"}';
    const [one, two] = await Promise.all([first, duplicate]); expect(two).toBe(one);
    expect(await session.propose(call('n1', 'run_shell', { command: 'original' }), correlation, signal)).toBe(one);
    expect((await session.propose(proposed, correlation, signal)).outcome.text).toContain('tool-call-conflict');
    expect((await session.propose(call('n2', 'run_shell', { command: 'x' }), correlation, signal)).outcome.text).toContain('tool-correlation-invalid');
    return answer('done');
  };
  await nativeRun(p.value); expect(executions).toBe(1); expect(settlements).toBe(1);
});

it('native calls retain denial, preparation and ingress gates without exposing the target or invoking an effect', async () => {
  const p = ports([]), prepared: string[] = [], authorized: string[] = [];
  p.value.authorize = async (_tool, args) => { authorized.push(String(args?.['command'])); return args?.['command'] === 'denied' ? 'deny' : 'allow'; };
  p.value.prepare = async (_tool, args) => { prepared.push(String(args['command'])); return { ok: false, text: 'prepare-refused' }; };
  p.value.invokeAgent = async ({ session }) => {
    const signal = new AbortController().signal;
    const invoke = (id: string, command: string) => session.propose(call(id, 'run_shell', { command }), nativeCorrelation(id), signal);
    expect((await invoke('deny', 'denied')).outcome.text).toContain('denied-by-policy');
    expect((await invoke('prepare', 'bad-plan')).outcome.text).toBe('prepare-refused');
    const hidden = await invoke('hidden', 'private\u202epayload');
    expect(hidden.outcome.text).toContain('ingress-refused:arguments'); expect(hidden.outcome.text).not.toContain('private');
    return answer('done');
  };
  await nativeRun(p.value); expect(authorized).toEqual(['denied', 'bad-plan']); expect(prepared).toEqual(['bad-plan']); expect(p.executed).toEqual([]);
});

it('native cancel during authorization fences queued proposals and an eventual allow never executes', async () => {
  const p = ports([]); let checked = false, entered!: () => void, allow!: (value: 'allow') => void;
  const entering = new Promise<void>(resolve => { entered = resolve; });
  p.value.authorize = async () => { entered(); return new Promise(resolve => { allow = resolve; }); };
  p.value.invokeAgent = async ({ session }, _delta, signal) => {
    const first = session.propose(call('n1', 'run_shell', { command: 'first' }), nativeCorrelation('n1'), signal);
    const queued = session.propose(call('n2', 'run_shell', { command: 'queued' }), nativeCorrelation('n2'), signal);
    await entering;
    expect(await session.cancel()).toMatchObject({ kind: 'cancelled', pendingCallIds: ['n1', 'n2'], effects: 'unknown', termination: 'unverified' });
    expect(signal.aborted).toBe(true); allow('allow');
    expect((await first).outcome.status).toBe('error'); expect((await queued).outcome.status).toBe('error');
    expect((await session.propose(call('late', 'run_shell', { command: 'late' }), nativeCorrelation('late'), signal)).outcome.text).toContain('tool-session-closed');
    expect(await session.cancel()).toMatchObject({ pendingCallIds: [], effects: 'settled', termination: 'unverified' });
    checked = true; throw new Error('native driver rejects on abort');
  };
  expect(await runAgentTurn({ messages: user, tools: [nativeShell], nativeSession: nativeSession(),
    signal: new AbortController().signal, emit() {} }, p.value)).toMatchObject({ finish: 'cancelled', toolCalls: 0 });
  expect(checked).toBe(true); expect(p.executed).toEqual([]);
});

it('native revoke preserves unknown effects after a partial execution and never replays by executing again', async () => {
  const p = ports([]); let started!: () => void, finish!: () => void;
  const running = new Promise<void>(resolve => { started = resolve; }); let executions = 0;
  p.value.execute = async () => { executions++; started(); await new Promise<void>(resolve => { finish = resolve; }); return { status: 'error', text: 'effect=unknown', cleanup: 'unverified' }; };
  p.value.invokeAgent = async ({ session }, _delta, signal) => {
    const result = session.propose(call('n1', 'run_shell', { command: 'partial' }), nativeCorrelation('n1'), signal);
    await running;
    expect(await session.revoke()).toMatchObject({ kind: 'revoked', effects: 'unknown', pendingCallIds: ['n1'], termination: 'unverified' });
    finish(); expect((await result).outcome).toMatchObject({ status: 'error', text: 'effect=unknown' });
    expect(await session.revoke()).toMatchObject({ effects: 'unknown', pendingCallIds: [] });
    expect((await session.propose(call('n1', 'run_shell', { command: 'partial' }), nativeCorrelation('n1'), signal)).outcome.text).toContain('tool-session-closed');
    return answer('done');
  };
  expect(await nativeRun(p.value)).toMatchObject({ finish: 'cancelled', toolCalls: 1 }); expect(executions).toBe(1);
});

it('a failed native call closes settled only with the producer\'s proof; an ordinary failure alone stays unknown', async () => {
  for (const [settled, cleanup, effects] of [[true, 'clean', 'settled'], [false, 'clean', 'unknown'], [true, 'unverified', 'unknown']] as const) {
    const p = ports([]); let closure: unknown;
    p.value.execute = async () => agentToolResult({ status: 'error', text: 'exit 128', cleanup }, 'ordinary', settled);
    p.value.invokeAgent = async ({ session }, _delta, signal) => {
      await session.propose(call('n1', 'run_shell', { command: 'failing' }), nativeCorrelation('n1'), signal);
      closure = await session.cancel(); return answer('done');
    };
    await nativeRun(p.value); expect(closure, `${settled}/${cleanup}`).toMatchObject({ effects, pendingCallIds: [] });
  }
});

it('native cancellation keeps a completed effect successful and process termination unverified', async () => {
  const p = ports([]); let stop: (() => Promise<unknown>) | undefined;
  p.value.execute = async () => { await stop!(); return { status: 'ok', text: 'committed', cleanup: 'clean' }; };
  p.value.invokeAgent = async ({ session }, _delta, signal) => {
    stop = () => session.cancel();
    const result = await session.propose(call('n1', 'run_shell', { command: 'effect' }), nativeCorrelation('n1'), signal);
    expect(result.outcome).toEqual({ status: 'ok', text: 'committed', cleanup: 'clean' });
    expect(await session.cancel()).toMatchObject({ effects: 'settled', termination: 'unverified' });
    return answer('done');
  };
  expect(await nativeRun(p.value)).toMatchObject({ finish: 'cancelled', toolCalls: 1 });
});

it('native settlement failure is retained as unknown, fences new effects and cannot produce a successful turn', async () => {
  const p = ports([]); let checked = false, executions = 0;
  p.value.execute = async () => { executions++; return { status: 'ok', text: 'effect happened' }; };
  p.value.settled = async () => { throw new Error('store unavailable'); };
  p.value.invokeAgent = async ({ session }, _delta, signal) => {
    expect((await session.propose(call('n1', 'run_shell', { command: 'effect' }), nativeCorrelation('n1'), signal)).outcome.text).toContain('tool-settlement-unknown');
    expect((await session.propose(call('n2', 'run_shell', { command: 'later' }), nativeCorrelation('n2'), signal)).outcome.text).toContain('tool-session-closed');
    expect(await session.cancel()).toMatchObject({ effects: 'unknown', pendingCallIds: [] });
    checked = true; throw new Error('native driver rejects after the settlement fence');
  };
  const result = await runAgentTurn({ messages: user, tools: [nativeShell], nativeSession: nativeSession(),
    signal: new AbortController().signal, emit() {} }, p.value);
  expect(result).toMatchObject({ finish: 'error' }); expect(result.note).toContain('unknown'); expect(checked).toBe(true); expect(executions).toBe(1);
});

it('retains a native guard reason when tool settlement also becomes unknown', async () => {
  // Also when the round reached the tool-call limit: the unknown settlement keeps its diagnosis.
  for (const limit of [false, true]) {
    const p = ports([]);
    p.value.execute = async () => ({ status: 'ok', text: 'effect happened' });
    p.value.settled = async () => { throw new Error('store unavailable'); };
    p.value.invokeAgent = async ({ session, markToolLimitReached }, _delta, signal) => {
      await session.propose(call('n1', 'run_shell', { command: 'effect' }), nativeCorrelation('n1'), signal);
      if (limit) markToolLimitReached?.();
      return { status: 'failed', state: 'The native CLI reported a tool surface that differs from the one offered.' };
    };
    const result = await nativeRun(p.value);
    expect(result).toMatchObject({ finish: 'error', toolCalls: 1 });
    expect(result.note).toContain('unknown');
    expect(result.note).toContain('The native CLI reported a tool surface that differs from the one offered.');
  }
});

it('retains an observed native guard when an outer signal, service stop or delivery failure ends the turn', async () => {
  const guard = 'The native CLI reported a tool surface that differs from the one offered.';
  for (const [ending, finish, closure] of [
    ['signal', 'cancelled', 'Cancelled. No tool call ran.'],
    ['service', 'error', 'The runtime service stopped during this turn'],
    ['delivery', 'error', 'RUNTIME_CHAT_EVENT_TOO_LARGE'],
  ] as const) {
    const p = ports([]), outer = new AbortController();
    let ended = false;
    p.value.serviceStopping = () => ended && ending === 'service';
    p.value.contextFailure = () => ended && ending === 'delivery' ? 'RUNTIME_CHAT_EVENT_TOO_LARGE' : null;
    p.value.invokeAgent = async () => {
      ended = true;
      if (ending !== 'delivery') outer.abort();
      return { status: 'failed', state: guard };
    };
    const result = await runAgentTurn({ messages: user, tools: [nativeShell], nativeSession: nativeSession(), signal: outer.signal, emit() {} }, p.value);
    expect(result).toMatchObject({ finish, toolCalls: 0 });
    expect.soft(result.note, ending).toContain(closure);
    expect.soft(result.note, ending).toContain(guard);
  }
});

it('native dispatch never falls back to pull and refuses returned tool calls as a second execution path', async () => {
  const missing = ports([]); expect(await nativeRun(missing.value)).toMatchObject({ finish: 'error', toolCalls: 0 }); expect(missing.invoked).toEqual([]);
  const extra = ports([]);
  extra.value.invokeAgent = async () => answer('', [call('n1', 'run_shell', { command: 'not a proposal' })]);
  expect(await nativeRun(extra.value)).toMatchObject({ finish: 'error', toolCalls: 0 }); expect(extra.executed).toEqual([]);
});

it('native session pins the admitted tool set and publishes only ingress-projected descriptions', async () => {
  const p = ports([]), marked = { ...readFile, description: 'private\u202epayload' };
  let offered: unknown;
  p.value.invokeAgent = async ({ session }) => { expect(Object.isFrozen(session.session)).toBe(true); offered = session.session.tools; return answer('done'); };
  expect(await nativeRun(p.value, [marked])).toMatchObject({ finish: 'stop' });
  expect(JSON.stringify(offered)).toContain('private[hidden-unicode:'); expect(JSON.stringify(offered)).not.toContain('\u202e');
  await expect(runAgentTurn({ messages: user, tools: [nativeShell], nativeSession: nativeSession([readFile]),
    signal: new AbortController().signal, emit() {} }, p.value)).rejects.toThrow('TOOL_SESSION_TOOLS_CONFLICT');
});

it('native admission refuses oversized proposals before authorization and closes retained ports at driver end', async () => {
  const p = ports([]); let late: (() => Promise<unknown>) | undefined, rejection: unknown;
  p.value.invokeAgent = async ({ session }, _delta, signal) => {
    const huge = call('huge', 'run_shell', { command: 'x'.repeat(2_000) });
    rejection = await session.propose(huge, nativeCorrelation('huge'), signal);
    late = () => session.propose(call('late', 'run_shell', { command: 'late' }), nativeCorrelation('late'), signal);
    return answer('done');
  };
  expect(await runAgentTurn({ messages: user, tools: [nativeShell], nativeSession: nativeSession(),
    admission: { outputReserveTokens: 0, safetyReserveTokens: 0, requestMaxBytes: 1_000 }, signal: new AbortController().signal, emit() {} }, p.value))
    .toMatchObject({ finish: 'stop', toolCalls: 0 });
  expect(rejection).toMatchObject({ deckentCallId: 'huge', outcome: { status: 'error', text: '[deckent] error=AGENT_CONTEXT_REQUEST_TOO_LARGE' } });
  expect(await late!()).toMatchObject({ outcome: { status: 'error', text: '[deckent] error=tool-session-closed' } });
  expect(p.authorized).toEqual([]); expect(p.executed).toEqual([]);
});

it('closes an interrupted successful answer exactly once and retains its content', async () => {
  const controller = new AbortController();
  const { result, events } = await run(ports([() => { controller.abort(); return answer('Purchase admitted'); }]), controller.signal);
  expect(result).toMatchObject({ finish: 'cancelled', answer: 'Purchase admitted' });
  expect(events.filter(event => event.kind === 'done')).toEqual([{ kind: 'done', finish: result.finish, note: result.note }]);
});
