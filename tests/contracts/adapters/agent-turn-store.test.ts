import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { withToolErrorClass } from '#capabilities/index.js';
import { afterEach, expect, it } from 'vitest';
import { createWorkspaceReadTools, openSqliteAgentTurnStore, openSqliteAuditStore } from '#adapters/index.js';
import { AGENT_TURN_ANSWER_MAX_BYTES, AGENT_TURN_INTERRUPTED_NOTE, AuditApplication, agentToolCallActionDigest, agentToolResultActionDigest, agentTurnInterruptedNote, agentTurnResultDigest,
  runDurableAgentTurn, type AgentRoundOutcome, type AgentTurnPorts } from '#engine/index.js';
import { ApprovalError, type AgentToolSpec, type AgentTurnEvent } from '#domain/index.js';
import { createHmacIntegrity, t } from '#platform/index.js';

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))));
const options = { journalMode: 'wal' as const, durability: 'full' as const, busyTimeoutMs: 2_000 };
async function file() { const root = await mkdtemp(join(tmpdir(), 'dn-agent-turn-')); roots.push(root); return join(root, 'ledger.db'); }
const claim = (turnId = 't1', requestDigest = 'a'.repeat(64), principalKey = 'host:1000') => ({ scopeId: 'scope', turnId, principalKey, requestDigest, claimedAtMs: 10 });
const outcome = { finish: 'stop' as const, note: null, rounds: 1, toolCalls: 0, answer: 'hi', answerBytes: 2, appendedDigest: 'e'.repeat(64) };
const code = (promise: Promise<unknown>) => promise.then(() => 'ok', (error: { code?: string }) => error.code);

it('restart outcomes are stored in the service locale and old English restart receipts replay in Turkish without a model call', async () => {
  const store = await openSqliteAgentTurnStore(await file(), options);
  try {
    await store.claim(claim()); await store.interruptRunning(20, 'tr');
    expect(await store.claim(claim())).toMatchObject({ outcome: { note: agentTurnInterruptedNote('tr') } });
    await store.claim(claim('old')); await store.interruptRunning(21, 'en');
    const events: AgentTurnEvent[] = [];
    const replay = await runDurableAgentTurn({ language: 'tr', claim: claim('old'), messages: [], tools: [], signal: new AbortController().signal,
      emit: event => events.push(event) }, store, ports([]).value);
    expect(replay).toMatchObject({ replayed: true, note: agentTurnInterruptedNote('tr') });
    expect(events.at(-1)).toMatchObject({ kind: 'done', note: agentTurnInterruptedNote('tr') });
    expect(await store.claim(claim('old'))).toMatchObject({ outcome: { note: AGENT_TURN_INTERRUPTED_NOTE } });
  } finally { store.close(); }
});

it('rejects invalid or late work intent and reads a legacy Turkish restart without its resend advice', async () => {
  const store = await openSqliteAgentTurnStore(await file(), options);
  try {
    await store.claim(claim());
    await expect(store.recordWorkIntent('scope', 't1', 'invalid', 'tr')).rejects.toMatchObject({ code: 'AGENT_TURN_INVALID' });
    const note = 'deckent servisi yeniden başlatıldığı için tur kesildi. Tamamlanan araç çağrıları kayıtlıdır. İsteği yeni bir turda tekrar gönderin.';
    await store.finish('scope', 't1', { ...outcome, finish: 'error', note, rounds: 0, answer: null, answerBytes: 0, appendedDigest: null }, 20);
    await expect(store.recordWorkIntent('scope', 't1', 'propose-work-' + '0'.repeat(40), 'en')).rejects.toMatchObject({ code: 'AGENT_TURN_CONFLICT' });
    const replay = await runDurableAgentTurn({ language: 'en', claim: claim(), messages: [], tools: [], signal: new AbortController().signal,
      emit: () => {} }, store, ports([]).value);
    expect(replay.note).toBe(agentTurnInterruptedNote('en'));
    expect(replay.note).not.toContain('new turn');
  } finally { store.close(); }
});

it('binds a turn id to one principal and request: running is in progress, finished replays, anything else conflicts', async () => {
  const store = await openSqliteAgentTurnStore(await file(), options);
  try {
    expect(await store.claim(claim())).toEqual({ status: 'new' });
    expect(await code(store.claim(claim()))).toBe('AGENT_TURN_IN_PROGRESS');
    expect(await code(store.claim(claim('t1', 'b'.repeat(64))))).toBe('AGENT_TURN_CONFLICT');
    expect(await code(store.claim(claim('t1', 'a'.repeat(64), 'host:1001')))).toBe('AGENT_TURN_CONFLICT');
    await store.finish('scope', 't1', outcome, 20);
    expect(await store.claim(claim())).toEqual({ status: 'finished', outcome });
    expect(await code(store.claim(claim('t1', 'b'.repeat(64))))).toBe('AGENT_TURN_CONFLICT');
    // A finished turn is final: no second finish, no late tool call.
    expect(await code(store.finish('scope', 't1', { ...outcome, finish: 'error' }, 30))).toBe('AGENT_TURN_CONFLICT');
    expect(await code(store.recordToolCall({ scopeId: 'scope', turnId: 't1', round: 1, index: 0, callId: 'c', tool: 'read_file', toolVersion: 1,
      argsDigest: null, target: null, status: 'ok', bytes: 1, resultDigest: agentTurnResultDigest('x'), atMs: 30 }))).toBe('AGENT_TURN_CONFLICT');
    expect(await code(store.recordToolCall({ scopeId: 'scope', turnId: 'unknown', round: 1, index: 0, callId: 'c', tool: 'read_file', toolVersion: 1,
      argsDigest: null, target: null, status: 'ok', bytes: 1, resultDigest: agentTurnResultDigest('x'), atMs: 30 }))).toBe('AGENT_TURN_CONFLICT');
  } finally { store.close(); }
});

it('closes turns left running by a stopped service as interrupted at the next start, never resuming them', async () => {
  const path = await file();
  const first = await openSqliteAgentTurnStore(path, options);
  await first.claim(claim('left')); await first.claim(claim('done')); await first.finish('scope', 'done', outcome, 20);
  await first.recordToolCall({ scopeId: 'scope', turnId: 'left', round: 1, index: 0, callId: 'c1', tool: 'read_file', toolVersion: 1,
    argsDigest: 'd'.repeat(64), target: 'src/a.ts', status: 'ok', bytes: 5, resultDigest: agentTurnResultDigest('hello'), atMs: 15 });
  // One record per (round, index): a second record of the same call is a conflict, not an unavailable store.
  expect(await code(first.recordToolCall({ scopeId: 'scope', turnId: 'left', round: 1, index: 0, callId: 'c1', tool: 'read_file', toolVersion: 1,
    argsDigest: null, target: null, status: 'error', bytes: 0, resultDigest: agentTurnResultDigest(''), atMs: 16 }))).toBe('AGENT_TURN_CONFLICT');
  first.close();
  const second = await openSqliteAgentTurnStore(path, options);
  try {
    expect(await second.interruptRunning(100)).toEqual({ interrupted: 1, corrupt: [] });
    expect(await second.interruptRunning(101)).toEqual({ interrupted: 0, corrupt: [] });
    expect(await second.claim(claim('left'))).toEqual({ status: 'finished', outcome: { finish: 'error', note: AGENT_TURN_INTERRUPTED_NOTE, rounds: 0, toolCalls: 1,
      answer: null, answerBytes: 0, appendedDigest: null } });
    expect(await second.claim(claim('done'))).toEqual({ status: 'finished', outcome });
  } finally { second.close(); }
});

it('refuses a damaged turn row instead of trusting it, and still closes the intact running turns around it', async () => {
  const path = await file(), store = await openSqliteAgentTurnStore(path, options);
  await store.claim(claim()); await store.finish('scope', 't1', outcome, 20); await store.claim(claim('t2')); store.close();
  const db = new DatabaseSync(path);
  // The row says running while its record is finished: the two disagree.
  db.exec("UPDATE agent_turns SET state='running' WHERE turn_id='t1'"); db.close();
  const reopened = await openSqliteAgentTurnStore(path, options);
  try {
    expect(await code(reopened.claim(claim()))).toBe('AGENT_TURN_CORRUPT');
    expect(await reopened.interruptRunning(30)).toEqual({ interrupted: 1, corrupt: [{ scopeId: 'scope', turnId: 't1' }] });
    expect(await reopened.claim(claim('t2'))).toMatchObject({ status: 'finished', outcome: { finish: 'error', note: AGENT_TURN_INTERRUPTED_NOTE } });
    expect(await code(reopened.claim(claim()))).toBe('AGENT_TURN_CORRUPT');
  } finally { reopened.close(); }
});

const readFile: AgentToolSpec = { name: 'read_file', version: 1, toolClass: 'read', description: 'Read a file.',
  inputSchema: { type: 'object', required: ['path'], properties: { path: { type: 'string' } } } };
function ports(rounds: AgentRoundOutcome[]) {
  const invoked: number[] = [];
  const value: AgentTurnPorts = {
    async invokeRound(input, onDelta) {
      invoked.push(input.round); const next = rounds[input.round - 1]!;
      if (next.status === 'responded' && next.content) onDelta({ kind: 'text', text: next.content });
      return next;
    },
    async authorize() { return 'allow'; },
    describe(_tool, args) { return typeof args['path'] === 'string' ? args['path'] : null; },
    async execute(_tool, args) { return { status: 'ok', text: `contents of ${String(args['path'])}` }; },
    now: () => 50,
  };
  return { value, invoked };
}
const rounds: AgentRoundOutcome[] = [
  { status: 'responded', content: '', reasoning: '', toolCalls: [{ id: 'c1', name: 'read_file', argumentsJson: '{"path":"src/a.ts"}' }], finish: 'tool_calls', usage: null },
  { status: 'responded', content: 'It exports a.', reasoning: '', toolCalls: [], finish: 'stop', usage: null }];

it('keeps retry guidance on a verified read-only replay, but not for missing tool evidence', async () => {
  const store = await openSqliteAgentTurnStore(await file(), options);
  try {
    for (const language of ['en', 'tr'] as const) {
      const request = { claim: claim(language), language, messages: [{ role: 'user' as const, content: 'read' }], tools: [readFile],
        signal: new AbortController().signal, emit: () => {} };
      const failure = { status: 'failed' as const, state: 'unknown', diagnosis: t('error.OPENAI_CHAT_UNREACHABLE', {}, language) };
      const live = await runDurableAgentTurn(request, store, ports([rounds[0]!, failure]).value);
      const replay = await runDurableAgentTurn(request, store, ports([]).value);
      const resend = language === 'tr' ? 'yeniden gönder' : 'send your message again';
      expect(live.note).toContain(resend);
      expect(replay.note).toContain(resend);
      const missing = claim(language + '-missing');
      await store.claim(missing);
      await store.finish('scope', missing.turnId, { ...outcome, finish: 'error', rounds: 2, toolCalls: 1, note: live.note }, 20);
      expect((await runDurableAgentTurn({ ...request, claim: missing }, store, ports([]).value)).note).not.toContain(resend);
    }
  } finally { store.close(); }
});

it('recovers every possible admission when a reported refusal has no ledger proof', async () => {
  const path = await file(), store = await openSqliteAgentTurnStore(path, options);
  const ids = ['a', 'b', 'c'].map(letter => 'propose-work-' + letter.repeat(40));
  await store.claim(claim());
  for (const id of ids) await store.recordWorkIntent('scope', 't1', id, 'tr');
  expect(await store.recordWorkIntent('scope', 't1', ids[2]!, 'tr', 'refused')).toBe('unknown');
  store.close();
  const recovered = await openSqliteAgentTurnStore(path, options);
  try {
    expect(await recovered.interruptRunning(20)).toMatchObject({ interrupted: 1 });
    const result = await runDurableAgentTurn({ claim: claim(), language: 'en', messages: [], tools: [], signal: new AbortController().signal,
      emit: () => {} }, recovered, ports([]).value);
    expect(result.note).toContain(ids[0]);
    expect(result.note).toContain(ids[1]);
    expect(result.note).toContain(ids[2]);
  } finally { recovered.close(); }
});

it('records every settled tool call of a durable turn and replays a finished turn without a model round', async () => {
  const path = await file(), store = await openSqliteAgentTurnStore(path, options);
  try {
    const first = ports(rounds), events: AgentTurnEvent[] = [];
    const run = await runDurableAgentTurn({ claim: claim(), messages: [{ role: 'user', content: 'what?' }], tools: [readFile],
      signal: new AbortController().signal, emit: event => events.push(event) }, store, first.value);
    expect(run).toMatchObject({ finish: 'stop', rounds: 2, toolCalls: 1, replayed: false }); expect(first.invoked).toEqual([1, 2]);
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = db.prepare('SELECT round,call_index,record FROM agent_turn_tool_calls').all() as { round: number; call_index: number; record: string }[];
      expect(rows).toHaveLength(1);
      expect(JSON.parse(rows[0]!.record)).toMatchObject({ round: 1, index: 0, callId: 'c1', tool: 'read_file', target: 'src/a.ts', status: 'ok',
        bytes: Buffer.byteLength('contents of src/a.ts'), resultDigest: agentTurnResultDigest('contents of src/a.ts') });
      expect(rows[0]!.record).not.toContain('contents of');
      // The turn record is bounded: summary, final answer and a digest of the appended messages, never the tool results.
      const turn = db.prepare('SELECT record FROM agent_turns').get() as { record: string };
      expect(turn.record).not.toContain('contents of');
      expect(JSON.parse(turn.record).outcome).toMatchObject({ answer: 'It exports a.', answerBytes: 13, appendedDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
    } finally { db.close(); }
    const again = ports(rounds), replayEvents: AgentTurnEvent[] = [];
    const replay = await runDurableAgentTurn({ claim: claim(), messages: [{ role: 'user', content: 'what?' }], tools: [readFile],
      signal: new AbortController().signal, emit: event => replayEvents.push(event) }, store, again.value);
    expect(again.invoked).toEqual([]);
    expect(replay).toMatchObject({ finish: 'stop', rounds: 2, toolCalls: 1, replayed: true });
    expect(replayEvents).toEqual([{ kind: 'text', text: 'It exports a.' }, { kind: 'done', finish: 'stop', note: null }]);
    expect(replay).toMatchObject({ answer: 'It exports a.', appendedCount: 0, appendedDigest: expect.stringMatching(/^[a-f0-9]{64}$/) });
  } finally { store.close(); }
});

it('still finishes the turn when the loop fails unexpectedly, so the id is never left running', async () => {
  const store = await openSqliteAgentTurnStore(await file(), options);
  try {
    const failing = ports(rounds);
    await expect(runDurableAgentTurn({ claim: claim(), messages: [{ role: 'user', content: 'what?' }], tools: [readFile], signal: new AbortController().signal,
      emit: event => { if (event.kind === 'done') throw new Error('surface closed'); } }, store, failing.value)).rejects.toThrow('surface closed');
    expect(await store.claim(claim())).toMatchObject({ status: 'finished', outcome: { finish: 'error', note: expect.stringMatching(/failed before it could finish/) } });
  } finally { store.close(); }
});

it('records an interruption raised synchronously by the closing event and emits it only once', async () => {
  const store = await openSqliteAgentTurnStore(await file(), options), controller = new AbortController();
  let done = 0;
  try {
    const result = await runDurableAgentTurn({ claim: claim(), messages: [], tools: [readFile], signal: controller.signal,
      emit(event) { if (event.kind === 'done') { done++; controller.abort(); } } }, store, ports(rounds).value);
    expect(done).toBe(1);
    expect(result).toMatchObject({ recorded: true, finish: 'cancelled', answer: 'It exports a.' });
    expect(await store.claim(claim())).toMatchObject({ status: 'finished', outcome: { finish: 'cancelled', note: result.note } });
  } finally { store.close(); }
});

it('returns an answered turn whose outcome could not be stored as unrecorded, and never masks a loop failure with a store failure', async () => {
  const store = await openSqliteAgentTurnStore(await file(), options);
  try {
    const failingFinish = { recordWorkIntent: store.recordWorkIntent.bind(store), claim: store.claim.bind(store), recordToolCall: store.recordToolCall.bind(store), interruptRunning: store.interruptRunning.bind(store),
      async finish() { throw Object.assign(new Error('AGENT_TURN_UNAVAILABLE'), { code: 'AGENT_TURN_UNAVAILABLE' }); } };
    const answered = await runDurableAgentTurn({ claim: claim(), messages: [{ role: 'user', content: 'what?' }], tools: [readFile],
      signal: new AbortController().signal, emit: () => undefined }, failingFinish, ports(rounds).value);
    expect(answered).toMatchObject({ finish: 'stop', rounds: 2, recorded: false });
    // Not stored as finished: the id stays running until the next start closes it as interrupted.
    expect(await code(store.claim(claim()))).toBe('AGENT_TURN_IN_PROGRESS');
    await expect(runDurableAgentTurn({ claim: claim('t2'), messages: [{ role: 'user', content: 'what?' }], tools: [readFile], signal: new AbortController().signal,
      emit: event => { if (event.kind === 'done') throw new Error('surface closed'); } }, failingFinish, ports(rounds).value)).rejects.toThrow('surface closed');
  } finally { store.close(); }
});

it('keeps an answer larger than the replay bound by size only, and a replay then shows no partial text', async () => {
  const store = await openSqliteAgentTurnStore(await file(), options);
  try {
    const big = 'x'.repeat(AGENT_TURN_ANSWER_MAX_BYTES + 1);
    await runDurableAgentTurn({ claim: claim(), messages: [{ role: 'user', content: 'long?' }], tools: [readFile], signal: new AbortController().signal,
      emit: () => undefined }, store, ports([{ status: 'responded', content: big, reasoning: '', toolCalls: [], finish: 'stop', usage: null }]).value);
    expect(await store.claim(claim())).toMatchObject({ status: 'finished', outcome: { answer: null, answerBytes: AGENT_TURN_ANSWER_MAX_BYTES + 1 } });
    const events: AgentTurnEvent[] = [];
    const replay = await runDurableAgentTurn({ claim: claim(), messages: [{ role: 'user', content: 'long?' }], tools: [readFile], signal: new AbortController().signal,
      emit: event => events.push(event) }, store, ports([]).value);
    expect(replay).toMatchObject({ replayed: true, answer: null, appendedCount: 0 }); expect(events).toEqual([{ kind: 'done', finish: 'stop', note: null }]);
    // A stored answer must match its recorded size; an outcome claiming a kept answer above the bound is refused.
    await store.claim(claim('other'));
    expect(await code(store.finish('scope', 'other', { ...outcome, answer: big, answerBytes: big.length }, 1))).toBe('AGENT_TURN_INVALID');
    expect(await code(store.finish('scope', 'other', { ...outcome, answerBytes: 3 }, 1))).toBe('AGENT_TURN_INVALID');
  } finally { store.close(); }
});

// B4 diagnosis (owner terminal test 2026-10-07): the tool-call record keeps where a workspace path failed (step, errno) — optional and additive.
it('keeps a tool outcome diagnostic on its call record; records without one, and rows of other shapes, stay valid (rollback-safe)', async () => {
  const path = await file(), store = await openSqliteAgentTurnStore(path, options);
  try {
    const failing = ports(rounds);
    failing.value.execute = async () => ({ status: 'error', text: '[deckent] read_file: error=not-found step=open:2 errno=ENOENT path="src/a.ts"',
      diagnostic: { step: 'open:2', errno: 'ENOENT' } });
    await runDurableAgentTurn({ claim: claim('diag'), messages: [{ role: 'user', content: 'what?' }], tools: [readFile],
      signal: new AbortController().signal, emit: () => undefined }, store, failing.value);
    await runDurableAgentTurn({ claim: claim('plain'), messages: [{ role: 'user', content: 'what?' }], tools: [readFile],
      signal: new AbortController().signal, emit: () => undefined }, store, ports(rounds).value);
    // A pre-L6 caller's record (no field) is still accepted; a diagnostic that could carry a path or text is refused.
    await store.claim(claim('open'));
    const base = { scopeId: 'scope', turnId: 'open', round: 1, callId: 'c', tool: 'read_file', toolVersion: 1, argsDigest: null, target: null, status: 'error' as const,
      bytes: 1, resultDigest: agentTurnResultDigest('x'), atMs: 30 };
    expect(await code(store.recordToolCall({ ...base, index: 0 }))).toBe('ok');
    for (const diagnostic of [{ step: 'open:/home/x' }, { step: 'realpath', errno: 'no such file' }, { step: 'realpath', errno: 'ENOENT', path: 'src/a.ts' }]) {
      expect(await code(store.recordToolCall({ ...base, index: 1, diagnostic } as never))).toBe('AGENT_TURN_INVALID');
    }
    const db = new DatabaseSync(path);
    try {
      const record = (turnId: string) => JSON.parse((db.prepare('SELECT record FROM agent_turn_tool_calls WHERE turn_id=?').get(turnId) as { record: string }).record);
      expect(record('diag')).toMatchObject({ status: 'error', diagnostic: { step: 'open:2', errno: 'ENOENT' } });
      expect(record('plain')).not.toHaveProperty('diagnostic');
      // An unknown tool record can withhold retry advice but must never block recovery.
      db.prepare('INSERT INTO agent_turn_tool_calls(scope_id,turn_id,round,call_index,record) VALUES(?,?,?,?,?)')
        .run('scope', 'open', 1, 5, JSON.stringify({ ...base, index: 5, schemaVersion: 1, diagnostic: { step: 'stat' }, futureField: true }));
    } finally { db.close(); }
    expect(await store.interruptRunning(40)).toEqual({ interrupted: 1, corrupt: [] });
    const reread = new DatabaseSync(path, { readOnly: true });
    try { expect(JSON.parse((reread.prepare("SELECT record FROM agent_turns WHERE turn_id='open'").get() as { record: string }).record).outcome).toMatchObject({ toolCalls: 2 }); }
    finally { reread.close(); }
  } finally { store.close(); }
});

it('native push settles into the same durable turn and finished replay never opens a new tool session', async () => {
  const path = await file(), store = await openSqliteAgentTurnStore(path, options);
  let invoked = 0, executions = 0;
  const p = ports([]), request = { claim: claim(), messages: [{ role: 'user' as const, content: 'what?' }], tools: [readFile],
    nativeSession: { schemaVersion: 1 as const, turnId: 't1', generation: 1, tools: [readFile], approvalTtlMs: 60_000 },
    signal: new AbortController().signal, emit() {} };
  p.value.execute = async () => { executions++; return { status: 'ok', text: 'contents' }; };
  p.value.invokeAgent = async ({ session }, _delta, signal) => {
    invoked++;
    const call = { id: 'native-call', name: 'read_file', argumentsJson: '{"path":"src/a.ts"}' };
    const correlation = { kind: 'claude-tool-use' as const, toolUseId: 'provider-call', deckentCallId: 'native-call' };
    await session.propose(call, correlation, signal); await session.propose(call, correlation, signal);
    return { status: 'responded', content: 'native answer', reasoning: '', toolCalls: [], finish: 'stop', usage: null };
  };
  try {
    await expect(runDurableAgentTurn({ ...request, nativeSession: { ...request.nativeSession, turnId: 'foreign-turn' } }, store, p.value))
      .rejects.toThrow('TOOL_SESSION_TURN_CONFLICT');
    expect(await runDurableAgentTurn(request, store, p.value)).toMatchObject({ finish: 'stop', recorded: true, toolCalls: 1, replayed: false });
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = db.prepare('SELECT round,call_index,record FROM agent_turn_tool_calls').all() as { round: number; call_index: number; record: string }[];
      expect(rows).toHaveLength(1); expect(rows[0]).toMatchObject({ round: 1, call_index: 0 });
      expect(JSON.parse(rows[0]!.record)).toMatchObject({ callId: 'native-call', status: 'ok', resultDigest: agentTurnResultDigest('contents') });
    } finally { db.close(); }
    expect(await runDurableAgentTurn({ ...request, nativeSession: { ...request.nativeSession, generation: 2 } }, store, p.value))
      .toMatchObject({ finish: 'stop', recorded: true, replayed: true, answer: 'native answer' });
    expect(invoked).toBe(1); expect(executions).toBe(1); expect(p.invoked).toEqual([]);
  } finally { store.close(); }
});

it('WER-A null-digest schema refusal retains its exact frozen call; ingress and audit failure keep separate dispositions', async () => {
  const path = await file(), store = await openSqliteAgentTurnStore(path, options), observations: unknown[] = [];
  const p = ports([]), nativeSession = { schemaVersion: 1 as const, turnId: 't1', generation: 3, tools: [readFile], approvalTtlMs: 60000 };
  let auditDown = false;
  p.value.recordIngress = async () => { if (auditDown) throw Error('record failed'); };
  p.value.invokeAgent = async ({ session }, _delta, signal) => {
    for (const [index, args] of [{}, { path: 'x\u202Ey' }, { path: 'x\u200By' }].entries()) {
      const call = { id: 'call-' + index, name: 'read_file', argumentsJson: JSON.stringify(args) };
      auditDown = index === 2;
      const correlation = { kind: 'codex-mcp' as const, callId: 'wire-' + index, itemId: 'fc-' + index, deckentCallId: call.id };
      const result = await session.propose(call, correlation, signal);
      observations.push([result.outcome.status, session.recordedError?.(call, result),
        session.recordedError?.({ ...call, argumentsJson: '{"path":"other"}' }, result), session.recordedError?.(call, { ...result })]);
    }
    return rounds[1]!;
  };
  try {
    const result = await runDurableAgentTurn({ claim: claim(), nativeSession, messages: [], tools: nativeSession.tools,
      signal: new AbortController().signal, emit() {} }, store, p.value);
    expect(result).toMatchObject({ recorded: true, toolCalls: 0, finish: 'stop' });
    expect(observations).toEqual(['ordinary', 'session', 'uncertain'].map(kind => ['error', kind, undefined, undefined]));
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const rows = db.prepare('SELECT record FROM agent_turn_tool_calls ORDER BY call_index').all() as { record: string }[];
      expect(rows.map(row => JSON.parse(row.record).argsDigest)).toEqual([null, null, null]);
    } finally { db.close(); }
  } finally { store.close(); }
});
it('WER-A an unwritten presentation audit makes a successful workspace read uncertain and prevents reuse', async () => {
  const path = await file(), root = dirname(path);
  const payload = 'visible-fixture' + String.fromCodePoint(0xe0061);
  await writeFile(join(root, 'marked.txt'), payload);
  const workspace = await createWorkspaceReadTools(root);
  using db = new DatabaseSync(path);
  const store = await openSqliteAgentTurnStore(path, options);
  const journal = await openSqliteAuditStore(path, options);
  const audit = new AuditApplication(journal, createHmacIntegrity('fixture', randomBytes(32)));
  const p = ports([]), nativeSession = { schemaVersion: 1 as const, turnId: 't1', generation: 3, tools: workspace.specs, approvalTtlMs: 60_000 };
  const events: AgentTurnEvent[] = [], observations: [string, string | undefined, string][] = [], reads: string[] = [];
  let attempts = 0, approvals = 0;
  try {
    db.exec("CREATE TRIGGER fail_ingress BEFORE INSERT ON audit_events WHEN NEW.kind = 'model-ingress' BEGIN SELECT RAISE(ABORT, 'unavailable'); END;");
    p.value.execute = async (tool, args, signal) => {
      const result = await workspace.execute(tool.name, args, signal);
      expect(result).toMatchObject({ status: 'ok', text: expect.stringContaining(payload) });
      reads.push(result.status);
      return result;
    };
    p.value.recordIngress = async notice => {
      if (notice.disposition === 'unchanged') return;
      audit.record({ schemaVersion: 1, eventId: `audit-${++attempts}`, scopeId: 'scope', principal: { issuer: 'fixture', subject: 'agent' },
        policyRevision: 'fixture', atMs: 50, subject: { kind: 'model-ingress', fieldDigest: notice.fieldDigest, projectedDigest: notice.projectedDigest,
          decodedDigest: notice.decodedDigest, codePoints: notice.codePoints, disposition: notice.disposition } });
    };
    p.value.requestApproval = async () => { approvals++; return 'allow'; };
    p.value.invokeAgent = async ({ session }, _delta, signal) => {
      for (const index of [0, 1]) {
        const call = { id: `read-${index}`, name: 'read_file', argumentsJson: '{"path":"marked.txt"}' };
        const result = await session.propose(call, { kind: 'codex-mcp', callId: `wire-${index}`, itemId: `fc-${index}`, deckentCallId: call.id }, signal);
        observations.push([result.outcome.status, session.recordedError?.(call, result), result.outcome.text]);
      }
      return rounds[1]!;
    };
    const turn = await runDurableAgentTurn({ claim: claim(), nativeSession, messages: [], tools: nativeSession.tools,
      signal: new AbortController().signal, emit: event => events.push(event) }, store, p.value);
    const rows = db.prepare('SELECT record FROM agent_turn_tool_calls ORDER BY call_index').all() as { record: string }[];
    expect({
      observations, reads, attempts, approvals, toolCalls: turn.toolCalls,
      finished: events.flatMap(event => event.kind === 'tool.finished' ? [event.status] : []),
      records: rows.map(({ record }) => { const { status, resultDigest } = JSON.parse(record); return [status, resultDigest]; }),
    }).toEqual({
      observations: [0, 1].map(() => ['error', 'uncertain', expect.stringContaining('result withheld')]),
      reads: ['ok', 'ok'], attempts: 2, approvals: 0, toolCalls: 2, finished: ['error', 'error'],
      records: observations.map(([, , text]) => ['error', agentTurnResultDigest(text)]),
    });
    expect(JSON.stringify(observations)).not.toContain('visible-fixture');
    expect(db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE kind = 'model-ingress'").get()?.['n']).toBe(0);
  } finally { journal.close(); store.close(); }
});

it('WER-A quarantine preserves an ordinary error only for a verified denial of this call\'s result', async () => {
  const store = await openSqliteAgentTurnStore(await file(), options);
  const p = ports([]), nativeSession = { schemaVersion: 1 as const, turnId: 't1', generation: 3, tools: [readFile], approvalTtlMs: 60_000 };
  const payload = 'visible-fixture' + String.fromCodePoint(0xe0061);
  let approvals = 0, audited = 0;
  const observed: unknown[] = [];
  p.value.execute = async () => withToolErrorClass({ status: 'error' as const, text: payload }, 'ordinary');
  p.value.recordIngress = async () => { audited++; };
  p.value.requestApproval = async ({ round, index, call, tool, target, argsDigest, personDenied, purpose }) => {
    approvals++; if (purpose.kind !== 'show-result') throw new Error('only the result is asked here');
    if (approvals === 1 || approvals >= 5) {
      const subject = { kind: 'agent-tool-call' as const, turnId: nativeSession.turnId, round, index, tool: call.name, toolVersion: tool.version,
        resource: target ?? '(no target)', argsDigest };
      const { resultDigest, shownDigest, displayRule } = purpose, result = { ...subject, purpose: 'show-result' as const, resultDigest, shownDigest, displayRule };
      // A denial of running the same call (5), of another result of it (6) or of the same result of another call (7), proves nothing about showing this result.
      const denied = approvals === 1 ? result : approvals === 5 ? subject : approvals === 6 ? { ...result, resultDigest: 'b'.repeat(64) } : { ...result, argsDigest: 'b'.repeat(64) };
      personDenied?.({ approvalId: `approval-${index}`, actionDigest: 'purpose' in denied ? agentToolResultActionDigest('scope', denied) : agentToolCallActionDigest('scope', denied), subject: denied });
    }
    if (approvals === 1 || approvals >= 4) return 'deny';
    if (approvals === 2) throw new Error('approval store unavailable');
    throw new ApprovalError('APPROVAL_UNSETTLED');
  };
  p.value.invokeAgent = async ({ session }, _delta, signal) => {
    for (const index of [0, 1, 2, 3, 4, 5, 6]) {
      const call = { id: `quarantine-${index}`, name: 'read_file', argumentsJson: '{"path":"src/a.ts"}' };
      const result = await session.propose(call, { kind: 'codex-mcp', callId: `wire-${index}`, itemId: `fc-${index}`, deckentCallId: call.id }, signal);
      expect(result.outcome).toMatchObject({ status: 'error', text: expect.stringContaining('result withheld') });
      expect(result.outcome.text).not.toContain('visible-fixture');
      observed.push(session.recordedError?.(call, result));
    }
    return rounds[1]!;
  };
  try {
    await runDurableAgentTurn({ claim: claim(), nativeSession, messages: [], tools: nativeSession.tools, signal: new AbortController().signal, emit() {} }, store, p.value);
    expect([approvals, audited]).toEqual([7, 7]);
    expect(observed).toEqual(['ordinary', 'uncertain', 'uncertain', 'uncertain', 'uncertain', 'uncertain', 'uncertain']);
  } finally { store.close(); }
});

it('WER-A quarantine distinguishes a missing approval port from presentation allowed without approval', async () => {
  const store = await openSqliteAgentTurnStore(await file(), options);
  const observed: unknown[] = [];
  try {
    for (const fullAccess of [false, true]) {
      const turnId = fullAccess ? 'full' : 'limited', p = ports([]);
      const nativeSession = { schemaVersion: 1 as const, turnId, generation: 3, tools: [readFile], approvalTtlMs: 60_000 };
      p.value.execute = async () => withToolErrorClass({ status: 'error' as const, text: 'visible-fixture' + String.fromCodePoint(0xe0061) }, 'ordinary');
      p.value.recordIngress = async () => {};
      p.value.invokeAgent = async ({ session }, _delta, signal) => {
        const call = { id: 'read-1', name: 'read_file', argumentsJson: '{"path":"src/a.ts"}' };
        const result = await session.propose(call, { kind: 'codex-mcp', callId: 'wire-1', itemId: 'fc-1', deckentCallId: call.id }, signal);
        expect(result.outcome).toMatchObject({ status: 'error', text: expect.stringContaining('result withheld') });
        expect(result.outcome.text).not.toContain('visible-fixture');
        observed.push(session.recordedError?.(call, result));
        return rounds[1]!;
      };
      await runDurableAgentTurn({ claim: claim(turnId), nativeSession, messages: [], tools: nativeSession.tools, fullAccess,
        signal: new AbortController().signal, emit() {} }, store, p.value);
    }
    expect(observed).toEqual(['uncertain', 'ordinary']);
  } finally { store.close(); }
});
it('keeps the command instead of suggesting a resend when compaction fails after admission', async () => {
  const store = await openSqliteAgentTurnStore(await file(), options);
  const commandId = 'propose-work-' + 'a'.repeat(40);
  const events: AgentTurnEvent[] = [];
  const input = { claim: claim(), messages: Array.from({ length: 15 }, (_, i) => i % 2 ? { role: 'assistant' as const, content: 'reply', toolCalls: [] } : { role: 'user' as const, content: 'request ' + i }),
    tools: [readFile], signal: new AbortController().signal, emit: (event: AgentTurnEvent) => events.push(event) };
  let admitted = false;
  const service = { ...ports(rounds).value, workCommand: () => admitted ? { commandId, uncertain: false } : null,
    execute: async () => { admitted = true; return { status: 'ok' as const, text: 'admitted' }; },
    measure: async () => ({ promptTokens: admitted ? 9000 : 10, windowTokens: 10_000, quality: 'provider-count' as const }),
    summarize: async () => null };
  try {
    const live = await runDurableAgentTurn(input, store, service);
    expect(live).toMatchObject({ finish: 'error', toolCalls: 1, recorded: true });
    expect(events.at(-1)).toMatchObject({ kind: 'done', note: live.note });
    expect(await store.claim(claim())).toMatchObject({ outcome: { note: live.note } });
    expect(await runDurableAgentTurn(input, store, ports([]).value)).toMatchObject({ replayed: true, note: live.note });
    expect(live.note).toMatch(/summary|compact/iu);
    expect(live.note).not.toMatch(/send .*again|retry|new conversation/iu);
    expect(live.note).toContain(commandId);
  } finally { store.close(); }
});

it('reads v1 intent rows and refuses a new intent before any earlier reference could be truncated', async () => {
  const path = await file(), store = await openSqliteAgentTurnStore(path, options);
  try {
    const id = (i: number) => 'propose-work-' + i.toString(16).padStart(40, '0');
    await store.claim(claim());
    const db = new DatabaseSync(path);
    try {
      db.prepare("UPDATE agent_turns SET record=json_set(record, '$.workIntent', json(?)) WHERE turn_id='t1'")
        .run(JSON.stringify({ schemaVersion: 1, commandId: id(0), language: 'en' }));
    } finally { db.close(); }
    const accepted = [id(0)];
    for (let i = 1; i <= 80; i++) {
      const result = await code(store.recordWorkIntent('scope', 't1', id(i), 'en'));
      if (result === 'AGENT_TURN_INVALID') break;
      expect(result).toBe('ok');
      accepted.push(id(i));
    }
    expect(accepted.length).toBeGreaterThan(1);
    expect(accepted.length).toBeLessThan(81);
    expect(await store.interruptRunning(20)).toEqual({ interrupted: 1, corrupt: [] });
    expect(await store.claim(claim())).toMatchObject({ outcome: { note: expect.stringContaining(accepted.join(', ')) } });
  } finally { store.close(); }
});
