import { panelFixture } from '../support/workline-panel-fixture.js';
import { PassThrough, Writable } from 'node:stream';
import { createElement } from 'react';
import { render } from 'ink';
import { afterEach, describe, expect, it } from 'vitest';
import { appendLedger, boundAgentHistory, boundChatHistory, compactLedger, EMPTY_LEDGER, WorklineApp, WorklinePaletteProvider, resolveWorklinePalette,
  type WorklineLabels, type WorklineProps, type WorkLedgerEntry } from '#surfaces/core/terminal/index.js';
import { WORKLINE_SLASH_COMMANDS, type AgentChatMessage } from '#surfaces/core/terminal-kit/index.js';
import { freshContextHistory, resumedHistoryEntries } from '#surfaces/core/terminal-conversation/index.js';
import type { WorkerObservationReport } from '#engine/index.js';
import { workSurfaceLabels } from '#surfaces/core/work-labels/index.js';

const labels: WorklineLabels = { work: workSurfaceLabels('en'), banner: 'BANNER', prompt: '> ', statusReady: 'READY', statusBusy: 'BUSY', statusCancelling: 'CANCELLING',
  hint: 'HINT', roleUser: 'you', roleAssistant: 'bot', runCard: 'Run', workerCard: 'Worker', watchFailed: 'WATCH-FAILED', commandUnavailable: 'NO-PORT {part}',
  ledgerUnavailable: 'NO-LEDGER', runNotFound: 'NO-RUN', workersEmpty: 'NO-WORKERS', runsEmpty: 'NO-RUNS', serviceRestartUnavailable: 'NO-RESTART', queued: 'QUEUED', runUsage: 'USAGE',
  statusLine: 'STATUS-LINE', unknownCommand: 'UNKNOWN',
  render: { assistant: 'bot', thinking: 'THINKING {tokens} tok {seconds}s', thought: 'THOUGHT {seconds}s {tokens} tok', elapsed: '{seconds}s',
    tokens: '{prompt} in {completion} out', reasoningTokens: '{count} reasoning', truncated: 'TRUNCATED', cancelled: 'CANCELLED', failed: 'FAILED',
    code: 'code', moreAbove: '{count} more above', queued: '{count} queued', tool: 'TOOL {name} {target}', toolRunning: 'RUNNING {tool} {seconds}s',
    toolStatus: { error: 'TOOL-FAILED', denied: 'TOOL-DENIED', 'approval-required': 'TOOL-APPROVAL', 'invalid-arguments': 'TOOL-INVALID',
      duplicate: 'TOOL-DUPLICATE', cancelled: 'TOOL-CANCELLED' }, context: 'CTX {approx}{percent}% of {window}', compacted: 'COMPACTED {count}' },
  sessions: { entry: 'SESSION {index} {session} {count} {preview}', none: 'NO-SESSIONS', notFound: 'SESSION-NOT-FOUND', unavailable: 'NO-SESSION-PORT',
    saveFailed: 'SAVE-FAILED', resumed: 'RESUMED {count} {session}', started: 'NEW-SESSION', context: 'CTX {approx}{prompt}/{window} {percent}% {count}',
    contextNone: 'CTX-NONE {count}' },
  composer: { pasteChip: '[PASTE {lines}]', search: 'SEARCH', exitArmed: 'EXIT-ARMED', shortcuts: 'KEYS\nENTER-SENDS', slash: { 'terminal.slash.run': 'RUN-DESC', 'terminal.slash.runArgument': '<RUN-ID>' } } };
/** The watch commands open live windows, whose words come from the real EN catalog (the probe tokens stay for the notices). */
const liveLabels: WorklineLabels = { ...labels, work: workSurfaceLabels('en') };
const ESC = '\u001B';
// The palette's rows have selection/alignment prefixes; this unprefixed pair only matches the /help notice.
const HELP_NOTICE = 'info\n  /status';

class Screen extends Writable {
  text = '';
  frame = '';
  readonly isTTY = true; readonly columns = 200; readonly rows = 60;
  override _write(chunk: Buffer, _encoding: string, done: () => void) { const text = chunk.toString('utf8'); this.text += text;
    if (text !== '\u001b[?2004h' && text !== '\u001b[?2004l') this.frame = text; done(); }
}
function keyboard() {
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
  return stdin;
}
const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
async function until(check: () => boolean, label: string) {
  for (let attempt = 0; attempt < 200; attempt++) { if (check()) return; await settle(10); }
  throw new Error(`timed out waiting for ${label}`);
}
const mounted: Array<{ unmount(): void }> = [];
afterEach(() => { for (const instance of mounted.splice(0)) instance.unmount(); });

function mount(props: Partial<WorklineProps> & Pick<WorklineProps, 'completeTurn'>, tier: 'none' = 'none') {
  const stdout = new Screen(), stdin = keyboard();
  const instance = render(createElement(WorklinePaletteProvider, { palette: resolveWorklinePalette(tier), children: createElement(WorklineApp, {
    labels, target: 'scope-a · model', systemPrompt: 'SYSTEM', historyMessages: 4, errorText: (error: unknown) => `ERR:${(error as Error).message}`, ...props, ...panelFixture(props),
  }) }), { stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, debug: true, exitOnCtrlC: false, patchConsole: false });
  mounted.push(instance);
  const type = async (text: string) => { for (const char of text) { stdin.write(char); await settle(2); } };
  return { stdout, stdin, instance, type };
}

function workers(count: number, offset: number): WorkerObservationReport {
  return { schemaVersion: 1, scopeId: 'scope-a', sources: [{ workers: Array.from({ length: count }, (_, index) => ({
    taskId: `task-${offset + index}`, process: 'running', provider: 'docker', authority: 'next-ledger' })) }] } as unknown as WorkerObservationReport;
}

async function checkCompactedHistory(scenario: 'early steer' | 'mid-turn steer' | 'engine note') {
  const early = scenario === 'early steer', steered = scenario !== 'engine note';
  const user = (content: string) => ({ role: 'user' as const, content }), answer = { role: 'assistant' as const, content: 'answer', toolCalls: [] };
  const system = { role: 'system' as const, content: 'SYSTEM' }, summary = user('[Deckent context summary: earlier messages]');
  const groups = ['c1', 'c2', 'c3'].flatMap(id => [
    { role: 'assistant' as const, content: '', toolCalls: [{ id, name: 'grep', argumentsJson: '{}' }] },
    { role: 'tool' as const, content: id, toolCallId: id, name: 'grep' },
  ]);
  const seen: (readonly AgentChatMessage[])[] = [], saved: (readonly AgentChatMessage[])[] = [];
  const lines = steered ? ['first question @a.txt', 'also check b'] : ['first question @a.txt'];
  const tail = steered ? groups.slice(early ? 2 : 4) : [], replacedMessages = steered ? groups.length - tail.length : 3;
  const streamTurn = async function* (messages: readonly AgentChatMessage[]) {
    if (seen.push(messages) > 1) { yield { kind: 'done' as const, finish: 'stop' as const }; return; }
    if (steered) {
      if (!early) for (const message of groups.slice(0, 2)) yield { kind: 'message' as const, message };
      yield { kind: 'message' as const, steerId: 's1', message: user('also check b') };
      for (const message of groups.slice(early ? 0 : 2)) yield { kind: 'message' as const, message };
    } else yield { kind: 'message' as const, message: user('engine note') };
    yield { kind: 'compacted' as const, replacedMessages, messages: [summary, user('FILES'), ...lines.map(user), ...tail] };
    yield { kind: 'message' as const, message: answer }; yield { kind: 'text' as const, text: 'answer' };
    yield { kind: 'done' as const, finish: 'stop' as const };
  };
  const sessions: WorklineProps['sessions'] = { async save(input) { saved.push(input.messages); }, async list() { return []; }, async load() { return null; } };
  const view = mount({ completeTurn: async () => 'unused', streamTurn, historyMessages: 10, attachMentions: async () => ({ attachments: 'FILES', notes: [] }), sessions });
  await settle(20); view.stdin.write('first question @a.txt\r'); await until(() => view.stdout.text.includes('answer'), 'answer');
  expect(view.stdout.text).toContain(`COMPACTED ${replacedMessages}`); await until(() => saved.length === 1, 'saved');
  expect.soft(saved[0]).toEqual([summary, { ...user('FILES'), attachment: true }, ...lines.map(user), ...tail, answer]);
  expect.soft(resumedHistoryEntries(saved[0]!).flatMap(row => row.kind === 'chat' && row.role === 'user' ? [row.text] : [])).toEqual(lines);
  expect.soft(freshContextHistory([system, ...saved[0]!])).toEqual([system, summary, ...lines.map(user)]);
  view.stdin.write('next\r'); await until(() => seen.length === 2, 'second turn');
  expect(seen[1]).toEqual([system, summary, user('FILES'), ...lines.map(user), ...tail, answer, user('next')]);
}

describe('ledger buffer (Ink Static contract)', () => {
  it('submits when Enter arrives in the same input chunk as the text and keeps pasted newlines inside the message', async () => {
    const sent: string[] = [], windows: string[][] = [], view = mount({ historyMessages: 2, attachMentions: async () => ({ attachments: 'FILES', notes: [] }),
      completeTurn: async messages => { sent.push(messages.at(-1)!.content); windows.push(messages.slice(1).map(message => `${Object.keys(message).join()}=${message.content}`)); return 'ok'; } });
    await settle(20);
    view.stdin.write('hello there, one chunk\r');
    await until(() => sent.length === 1, 'chunked enter submits');
    expect(sent[0]).toBe('hello there, one chunk');
    view.stdin.write('first line\nsecond line');
    await settle(20);
    view.stdin.write('\r');
    await until(() => sent.length === 2, 'pasted lines submit on enter');
    expect(sent[1]).toBe('first line\nsecond line'); view.stdin.write('see @a.txt\r'); await until(() => sent.length === 3, 'attached line'); expect(windows[2]).toEqual(['role,content=FILES', 'role,content=see @a.txt']); // 267: at the smallest window the attachment message stays; both go once, with only their wire fields
  });

  it('streams a turn: reasoning is narrated live, finished markdown goes to scrollback, and only the answer becomes history', async () => {
    const seen: string[][] = []; let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const streamTurn = async function* (messages: readonly { role: string; content: string }[]) {
      seen.push(messages.map(message => `${message.role}:${message.content}`));
      yield { kind: 'reasoning' as const, text: 'SECRET-REASONING ' };
      await gate;
      yield { kind: 'text' as const, text: '## Title\nFirst **line**\n' };
      yield { kind: 'text' as const, text: 'tail' };
      yield { kind: 'usage' as const, promptTokens: 3, completionTokens: 4, reasoningTokens: 2 };
      yield { kind: 'done' as const, finish: 'stop' as const };
    };
    const view = mount({ completeTurn: async () => 'unused', streamTurn });
    await settle(20);
    view.stdin.write('hello\r');
    await until(() => view.stdout.text.includes('THINKING'), 'reasoning narration while thinking');
    release();
    await until(() => view.stdout.text.includes('First') && view.stdout.text.includes('tail') && view.stdout.text.includes('3 in 4 out'), 'answer and footer');
    // Owner 2026-09-27 night (TL-A D6): while it streams the reasoning shows as a dim live preview, but it is never printed to the
    // scrollback: the last frame (every printed row and the live region after the answer) no longer carries it.
    await settle(30);
    expect(view.stdout.text).toContain('SECRET-REASONING');
    expect(view.stdout.text.slice(view.stdout.text.lastIndexOf('hello'))).not.toContain('SECRET-REASONING');
    expect(view.stdout.text).not.toContain('**line**');
    view.stdin.write('again\r');
    await until(() => seen.length === 2, 'second turn');
    expect(seen[1]).toContain('assistant:## Title\nFirst **line**\ntail');
    expect(seen[1]!.join('\n')).not.toContain('SECRET-REASONING');
  });

  it('shows each tool call as one line, prints the closure note, and continues the next turn from the agent history', async () => {
    const seen: (readonly { role: string; content: string }[])[] = [];
    const call = { id: 'c1', name: 'read_file', argumentsJson: '{"path":"src/a.ts"}' };
    const streamTurn = async function* (messages: readonly { role: string; content: string }[]) {
      seen.push(messages); const files = { key: 'files', text: 'NOTICE-FILES' }, other = { key: 'other', text: 'NOTICE-OTHER' }; if (seen.length > 1) { yield { kind: 'text' as const, text: 'second' }; yield { kind: 'done' as const, finish: 'stop' as const, notices: [files, other] }; return; }
      yield { kind: 'message' as const, message: { role: 'assistant' as const, content: '', toolCalls: [call] } };
      yield { kind: 'tool' as const, phase: 'started' as const, callId: 'c1', name: 'read_file', target: 'src/a.ts', status: null, ms: null };
      yield { kind: 'tool' as const, phase: 'finished' as const, callId: 'c1', name: 'read_file', target: 'src/a.ts', status: 'ok' as const, ms: 12 };
      yield { kind: 'message' as const, message: { role: 'tool' as const, toolCallId: 'c1', name: 'read_file', content: 'export const a = 1;' } };
      yield { kind: 'tool' as const, phase: 'started' as const, callId: 'c2', name: 'grep', target: 'secret', status: null, ms: null };
      yield { kind: 'tool' as const, phase: 'finished' as const, callId: 'c2', name: 'grep', target: 'secret', status: 'denied' as const, ms: 1 };
      yield { kind: 'done' as const, finish: 'error' as const, note: 'CLOSURE-NOTE', notices: [files] };
    };
    const view = mount({ completeTurn: async () => 'unused', streamTurn, historyMessages: 10,
      labels: { ...labels, render: { ...labels.render, elapsed: '{seconds} SEC' } } });
    await settle(20);
    view.stdin.write('read it\r');
    await until(() => view.stdout.text.includes('CLOSURE-NOTE'), 'closure note');
    // The duration uses the locale's elapsed label, never a hard-coded unit.
    expect(view.stdout.text).toContain('TOOL read_file src/a.ts · 0.0 SEC');
    expect(view.stdout.text).toContain('TOOL grep secret'); expect(view.stdout.text).toContain('TOOL-DENIED');
    // The tool result is history, never printed as the answer.
    expect(view.stdout.text).not.toContain('export const a = 1;');
    view.stdin.write('again\r');
    await until(() => seen.length === 2, 'second turn');
    expect(seen[1]!.map(message => message.role)).toEqual(['system', 'user', 'assistant', 'tool', 'user']);
    expect(seen[1]![3]).toMatchObject({ role: 'tool', toolCallId: 'c1', content: 'export const a = 1;' });
    await until(() => view.stdout.frame.includes('NOTICE-OTHER'), 'tema L6: a new notice key'); expect(view.stdout.frame.match(/NOTICE-FILES/gu)).toHaveLength(1); // once per key, after the answer
    expect(view.stdout.frame.indexOf('CLOSURE-NOTE')).toBeLessThan(view.stdout.frame.indexOf('NOTICE-FILES'));
  });

  it('replaces the history with a compaction and continues the next turn from it', async () => {
    await checkCompactedHistory('early steer');
    await checkCompactedHistory('mid-turn steer');
    await checkCompactedHistory('engine note');
  });

  it('saves every turn, resumes an earlier conversation into the next turn, starts a new one, and reports the context', async () => {
    const saved: { sessionId: string; messages: readonly { role: string; content: string }[] }[] = [], FILES = { role: 'user' as const, content: '--- attached file a.txt (1 bytes) ---\nA\n--- end of a.txt ---', attachment: true as const }; // 267: resumed, the pair stays, the mark stays local
    const earlier = { sessionId: '11111111-2222-4333-8444-555555555555', updatedAtMs: 0, messages: 2, preview: 'old question' };
    const port = { async save(input: { sessionId: string; messages: readonly { role: string; content: string }[] }) { saved.push(input); },
      async list() { return [earlier]; },
      async load(id: string) { return id === earlier.sessionId ? [FILES, { role: 'user' as const, content: 'old question' },
        { role: 'assistant' as const, content: 'old answer', toolCalls: [] }] : null; } };
    const seen: (readonly { role: string; content: string }[])[] = [];
    const streamTurn = async function* (messages: readonly { role: string; content: string }[]) {
      seen.push(messages);
      yield { kind: 'context' as const, promptTokens: 1500, windowTokens: 6000, quality: 'provider-count' as const };
      yield { kind: 'message' as const, message: { role: 'assistant' as const, content: `reply ${seen.length}`, toolCalls: [] } };
      yield { kind: 'text' as const, text: `reply ${seen.length}` }; yield { kind: 'done' as const, finish: 'stop' as const };
    };
    const view = mount({ completeTurn: async () => 'unused', streamTurn, historyMessages: 20, sessions: port });
    await settle(20); view.stdin.write('/context\r'); await until(() => view.stdout.text.includes('CTX-NONE 0'), 'no context yet');
    view.stdin.write('first\r'); await until(() => saved.length === 1, 'first save');
    // The whole history without the system prompt is saved after the turn, and the measured context is reported.
    expect(saved[0]!.messages).toEqual([{ role: 'user', content: 'first' }, { role: 'assistant', content: 'reply 1', toolCalls: [] }]);
    view.stdin.write('/context\r'); await until(() => view.stdout.text.includes('CTX 1,500/6,000 25% 2'), 'context line');
    view.stdin.write('/resume\r'); await until(() => view.stdout.text.includes('> SESSION 1 11111111'), 'picker');
    view.stdin.write('\u001b'); await until(() => !view.stdout.frame.includes('> SESSION 1 11111111'), 'picker dismissed');
    // The dismiss frame does not prove the composer's passive useInput subscription has taken over yet.
    await view.instance.waitUntilRenderFlush();
    view.stdin.write('/resume 1\r'); await until(() => view.stdout.text.includes('RESUMED 3 11111111'), 'resumed'); expect(view.stdout.text).not.toContain('--- attached file');
    view.stdin.write('continue\r'); await until(() => seen.length === 2, 'second turn');
    expect(seen[1]).toEqual([{ role: 'system', content: 'SYSTEM' }, { role: 'user', content: FILES.content }, { role: 'user', content: 'old question' },
      { role: 'assistant', content: 'old answer', toolCalls: [] }, { role: 'user', content: 'continue' }]); expect(seen[1]!.map(message => Object.keys(message).join())).toEqual(['role,content', 'role,content', 'role,content', 'role,content,toolCalls', 'role,content']);
    await until(() => saved.length === 2, 'saved into the resumed session');
    expect(saved[1]!.sessionId).toBe(earlier.sessionId); expect(saved[1]!.messages[0]).toEqual(FILES);
    view.stdin.write('/clear\r'); await until(() => view.stdout.text.includes('NEW-SESSION'), 'new session');
    view.stdin.write('fresh\r'); await until(() => seen.length === 3, 'third turn');
    expect(seen[2]).toEqual([{ role: 'system', content: 'SYSTEM' }, { role: 'user', content: 'fresh' }]);
    await until(() => saved.length === 3, 'third save');
    expect(saved[2]!.sessionId).not.toBe(earlier.sessionId); expect(saved[2]!.sessionId).not.toBe(saved[0]!.sessionId);
    view.stdin.write('/resume 9\r'); await until(() => view.stdout.text.includes('SESSION_LIST_STALE'), 'stale session list');
  });

  it('bounds agent history at a user message so a tool result never loses the call that asked for it', () => {
    const system = { role: 'system' as const, content: 'S' };
    const call = { id: 'c', name: 'read_file', argumentsJson: '{}' };
    const exchange = (n: number) => [{ role: 'user' as const, content: `u${n}` }, { role: 'assistant' as const, content: '', toolCalls: [call] },
      { role: 'tool' as const, toolCallId: 'c', name: 'read_file', content: `r${n}` }, { role: 'assistant' as const, content: `a${n}`, toolCalls: [] }];
    const history = [...exchange(1), ...exchange(2), ...exchange(3)];
    expect(boundAgentHistory(system, history, 6)).toEqual([system, ...exchange(3)]);
    expect(boundAgentHistory(system, history, 9)).toEqual([system, ...exchange(2), ...exchange(3)]);
    // The newest exchange stays whole even when it alone exceeds the limit.
    expect(boundAgentHistory(system, history, 2)).toEqual([system, ...exchange(3)]);
  });

  it('keeps appending after any number of rows and bounds only the bridge tail', () => {
    let buffer = EMPTY_LEDGER;
    const notice = (index: number): WorkLedgerEntry => ({ schemaVersion: 1, kind: 'notice', id: 'n', level: 'info', text: `n${index}` });
    for (let index = 0; index < 1000; index++) {
      buffer = appendLedger(buffer, [notice(index)]);
      buffer = compactLedger(buffer, buffer.pending.length);
    }
    expect(buffer.nextSeq).toBe(1000); expect(buffer.pending.length).toBeLessThan(64); expect(buffer.tail).toHaveLength(200);
    expect(buffer.epoch).toBeGreaterThan(10);
    const partial = compactLedger(appendLedger(buffer, Array.from({ length: 70 }, (_, index) => notice(index))), 64);
    expect(partial.pending.map(row => row.seq)).toEqual(Array.from({ length: partial.pending.length }, (_, index) => partial.nextSeq - partial.pending.length + index));
  });

  it('keeps the system instruction when bounding chat history', () => {
    const system = { role: 'system' as const, content: 'S' };
    const history = Array.from({ length: 9 }, (_, index) => ({ role: 'user' as const, content: `u${index}` }));
    expect(boundChatHistory(system, [system, ...history], 4)).toEqual([system, { role: 'user', content: 'u6' }, { role: 'user', content: 'u7' }, { role: 'user', content: 'u8' }]);
  });
});

describe('workline view rendered by Ink', () => {
  it('shows a pushed worker in the live window and does not poll when a follow port is connected', async () => {
    let polls = 0;
    async function* followWorkers() {
      yield [{ schemaVersion: 1 as const, kind: 'worker' as const, id: 'w', scopeId: 'scope-a', taskId: 'pushed-task', process: 'running', provider: 'docker', authority: 'next' }];
    }
    const view = mount({ labels: liveLabels, completeTurn: async () => 'ok', pollMs: 5, ledger: { scopeId: 'scope-a',
      async listWorkers() { polls += 1; return workers(1, 0); }, async inspectRun() { return null; }, followWorkers } });
    await view.type('/tasks\r');
    await until(() => view.stdout.text.includes('Task 1 · docker'), 'pushed worker');
    await settle(40);
    expect(polls).toBe(0);
  });

  it('keeps all 300 workers in the scrollable list without appending ledger cards', async () => {
    const view = mount({ completeTurn: async () => 'unused', ledger: { scopeId: 'scope-a', async listWorkers() { return workers(300, 0); }, async inspectRun() { return null; } } });
    await view.type('/workers\r'); await until(() => view.stdout.frame.includes('Task 1'), 'list'); await settle(40);
    view.stdin.write('\u001B[F'); await until(() => view.stdout.frame.includes('Task 300'), 'last row');
    view.stdin.write(ESC); await until(() => view.stdout.frame.includes('◆ deckent ·') && view.stdout.frame.includes(': 300'), 'list summary');
    expect(view.stdout.frame).not.toContain('task-299');
  });

  it('shows one row per inventory run and does not invent a run', async () => {
    const seen: string[] = [];
    const view = mount({ completeTurn: async () => 'unused', ledger: { scopeId: 'scope-a',
      async listWorkers() { return workers(0, 0); },
      async listRunIds() { return ['run-a', 'run-b']; },
      async inspectRun(runId: string) {
        seen.push(runId);
        return { runId, scopeId: 'scope-a', revision: 3, cancellationRequested: false, tasks: [{ phase: 'running' }] } as never;
      } } });
    await view.type('/runs\r');
    await until(() => view.stdout.text.includes('run-a') && view.stdout.text.includes('run-b'), 'run cards');
    expect(seen).toEqual(['run-a', 'run-b']);
  });

  it('reports an empty inventory and refuses /runs when inventory is not wired', async () => {
    const empty = mount({ completeTurn: async () => 'unused', ledger: { scopeId: 'scope-a',
      async listWorkers() { return workers(0, 0); }, async listRunIds() { return []; }, async inspectRun() { return null; } } });
    await empty.type('/runs\r');
    await until(() => empty.stdout.text.includes('Nothing observed yet'), 'empty inventory');
    const unwired = mount({ completeTurn: async () => 'unused', ledger: { scopeId: 'scope-a',
      async listWorkers() { return workers(0, 0); }, async inspectRun() { return null; } } });
    await unwired.type('/runs\r');
    await until(() => unwired.stdout.text.includes(workSurfaceLabels('en').unavailable), 'inventory not wired');
  });

  it('closes the view with /exit after a completed turn', async () => {
    const view = mount({ completeTurn: async () => { await settle(40); return 'Ankara'; } });
    await view.type('capital\r');
    await until(() => view.stdout.text.includes('● bot') && view.stdout.text.includes('  Ankara'), 'assistant reply');
    let exited = false;
    void view.instance.waitUntilExit().then(() => { exited = true; });
    await view.type('/exit\r');
    await until(() => exited, '/exit after turn');
  });

  it('cancels a running turn with Ctrl+C or Esc instead of exiting, then exits on a second idle Ctrl+C', async () => {
    const seen: string[][] = []; let aborted = 0;
    const view = mount({ completeTurn: (messages, signal) => new Promise((_resolve, reject) => {
      seen.push(messages.map(message => message.role));
      signal.addEventListener('abort', () => { aborted++; reject(new Error('TURN-ABORTED')); }, { once: true });
    }) });
    await view.type('hello\r'); await until(() => seen.length === 1, 'first turn');
    view.stdin.write('\u0003'); await until(() => aborted === 1, 'ctrl+c cancels busy turn');
    await until(() => view.stdout.text.includes('ERR:TURN-ABORTED'), 'cancel notice');
    await view.type('again\r'); await until(() => seen.length === 2, 'second turn');
    // Enter while busy queues the line (listed above the composer under its real reason: a turn runs); it runs once the turn has finished.
    await view.type('/help\r'); await until(() => view.stdout.frame.includes('QUEUED · Alt+Up') && view.stdout.frame.includes('• /help'), 'input queued while busy');
    expect(view.stdout.text).not.toContain(HELP_NOTICE);
    view.stdin.write('\u001b'); await until(() => aborted === 2, 'esc cancels');
    await until(() => view.stdout.text.includes(HELP_NOTICE), 'queued line runs after the turn');
    expect(seen).toEqual([['system', 'user'], ['system', 'user', 'user']]);
    let exited = false; void view.instance.waitUntilExit().then(() => { exited = true; });
    // Idle Ctrl+C on an empty draft arms exit with a notice; the second press inside the window exits.
    await settle(50); view.stdin.write('\u0003'); await until(() => view.stdout.text.includes('EXIT-ARMED'), 'first idle ctrl+c arms');
    expect(exited).toBe(false);
    view.stdin.write('\u0003'); await until(() => exited, 'second idle ctrl+c exits');
  });

  it('registers /clear and no longer registers /new', () => {
    const names = WORKLINE_SLASH_COMMANDS.map(command => command.name);
    expect(names).toContain('clear');
    expect(names).not.toContain('new');
  });

  // Astra 2054 R3: one serialized drain follows every line kind. Debug output repeats rows, so single execution is proven by port counters.
  it('drains the queue past an immediate slash command: text, /status, text all run in order and once', async () => {
    const sent: string[] = []; const gates: Array<() => void> = [];
    const view = mount({ completeTurn: messages => new Promise(resolve => {
      sent.push(messages.at(-1)!.content); gates.push(() => resolve(`REPLY-${sent.length}`));
    }) });
    await view.type('one\r'); await until(() => sent.length === 1, 'first turn busy');
    await view.type('two\r'); await view.type('/status\r'); await view.type('three\r');
    await until(() => view.stdout.frame.includes('• three'), 'three lines queued');
    gates[0]!(); await until(() => sent.length === 2, 'queued text turn');
    expect(view.stdout.text).not.toContain('STATUS-LINE');
    gates[1]!(); await until(() => view.stdout.text.includes('STATUS-LINE') && sent.length === 3, '/status then the next text turn');
    gates[2]!(); await until(() => view.stdout.text.includes('REPLY-3'), 'last reply');
    await settle(40);
    expect(sent).toEqual(['one', 'two', 'three']);
  });

  it('drains the queue after an awaited slash operation, once and in order', async () => {
    const sent: string[] = []; let calls = 0, release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const view = mount({ completeTurn: async messages => { sent.push(messages.at(-1)!.content); return 'REPLY-AFTER'; },
      ledger: { scopeId: 'scope-a', async listWorkers() { return workers(0, 0); }, async inspectRun() { return null; },
        async listRunIds() { calls++; await gate; return []; }, async cancelRun() { throw new Error('never'); } } as never });
    await view.type('/cancel\r'); await until(() => calls === 1, '/cancel pending'); // reads before it opens a window
    await view.type('after\r'); await until(() => view.stdout.frame.includes('• after'), 'text queued behind /cancel'); expect(view.stdout.frame).not.toContain('QUEUED');
    await settle(40);
    expect(sent).toEqual([]);
    release();
    const empty = labels.work!.live!.empty;
    await until(() => view.stdout.frame.includes(empty), 'empty Run list'); await settle(40); view.stdin.write(ESC);
    await until(() => sent.length === 1 && view.stdout.text.includes('REPLY-AFTER'), 'queued text runs after /cancel');
    await settle(40);
    expect(calls).toBe(1); expect(sent).toEqual(['after']);
    expect(view.stdout.text.indexOf(empty)).toBeLessThan(view.stdout.text.indexOf('REPLY-AFTER'));
  });

  it('applies queued slash commands in order and exits on a queued /exit without running what follows it', async () => {
    const sent: string[] = []; const gates: Array<() => void> = [];
    const view = mount({ labels: liveLabels, completeTurn: messages => new Promise(resolve => { sent.push(messages.at(-1)!.content); gates.push(() => resolve('ok')); }),
      ledger: { scopeId: 'scope-a', async listWorkers() { return workers(0, 0); }, async inspectRun() { return null; } } });
    let exited = false; void view.instance.waitUntilExit().then(() => { exited = true; });
    await view.type('one\r'); await until(() => sent.length === 1, 'turn busy');
    for (const line of ['/status', 'two', '/exit', 'never']) await view.type(`${line}\r`);
    await until(() => view.stdout.frame.includes('• /exit') && view.stdout.frame.includes('+1'), 'lines queued (three rows and +1)');
    gates[0]!(); await until(() => sent.length === 2, 'queued text turn after the queued command');
    expect(view.stdout.text).toContain('STATUS-LINE');
    expect(exited).toBe(false);
    gates[1]!(); await until(() => exited, 'queued /exit closes the view');
    await settle(40);
    expect(sent).toEqual(['one', 'two']);
  });

  it('renders no colour escape sequences at the none tier (NO_COLOR / --no-color / non-TTY)', async () => {
    const plain = mount({ completeTurn: async () => 'ok', ledger: { scopeId: 'scope-a', async listWorkers() { return workers(1, 0); }, async inspectRun() { return null; } } }, 'none');
    await plain.type('/workers\r'); await until(() => plain.stdout.text.includes('Task 1'), 'plain worker');
    const colour = new RegExp(`${String.fromCharCode(27)}\\[(3[0-7]|9[0-7]|38;)`);
    expect(plain.stdout.text).not.toMatch(colour);
  });

  it('reports a failing watch once per failure streak, never overlaps polls, and stops polling when /tasks closes', async () => {
    let calls = 0, active = 0, overlap = 0, reported = 0;
    const view = mount({ labels: liveLabels, completeTurn: async () => 'ok', pollMs: 5, errorText: error => { reported++; return `ERR:${(error as Error).message}`; },
      ledger: { scopeId: 'scope-a', async listWorkers() {
        calls++; active++; if (active > 1) overlap++;
        await settle(15); active--; throw new Error('probe down');
      }, async inspectRun() { return null; } } });
    await view.type('/tasks\r'); await until(() => calls >= 5, 'several polls');
    expect(reported).toBe(1); expect(overlap).toBe(0);
    // Esc closes the window and stops the polling.
    view.stdin.write(ESC); await until(() => view.stdout.text.includes('Background work window closed'), 'stopped');
    const after = calls; await settle(120);
    expect(calls - after).toBeLessThanOrEqual(1);
  });
});
