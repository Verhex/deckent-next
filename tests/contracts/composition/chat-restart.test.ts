import { openTerminalSessionStore } from '#adapters/index.js';
import { interruptedReply } from '#domain/index.js';
import { agentToolArgumentsDigest } from '#engine/index.js';
import type { AgentTurnMessage, AgentTurnStreamEvent } from '#domain/index.js';
import { ErrorRegistry } from '#platform/index.js';
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { streamTerminalAgentTurn } from '#surfaces/core/terminal-turn/index.js';
import { runRuntimeChatTurn, cancelRuntimeChatTurn } from '#composition/core/runtime-service/index.js';
import { OTHER_BUILD, service } from '../support/service-build.js';
vi.mock('#platform/index.js', async original => (await import('../support/service-build.js')).withServiceBuild(original as () => Promise<object>));
import { me, runtime } from '../support/chat-turn-harness.js';

const fixture = async (grace: number) => {
  const f = await runtime({ shell: { schemaVersion: 1, realm: 'host' }, extraGrants: [
    { id: 'access', effect: 'allow', actions: ['set'], scopes: ['scope'], principals: me, resource: { kind: 'permission-mode', ids: ['full-access'] } },
    { id: 'stop', effect: 'allow', actions: ['shutdown'], scopes: ['scope'], principals: me, resource: { kind: 'service', ids: ['runtime'] } },
    { id: 'shell', effect: 'allow', actions: ['invoke'], scopes: ['scope'], principals: me, resource: { kind: 'agent-tool', ids: ['run_shell'] } },
    { id: 'execute', effect: 'allow', actions: ['execute'], scopes: ['scope'], principals: me, resource: { kind: 'operation', ids: ['host.shell.run'] } },
    { id: 'decide', effect: 'allow', actions: ['inspect', 'decide'], scopes: ['scope'], principals: me, resource: { kind: 'approval', ids: 'all' } },
    { id: 'edit', effect: 'allow', actions: ['invoke'], scopes: ['scope'], principals: me, resource: { kind: 'agent-tool', ids: ['write_file'] } },
    { id: 'write', effect: 'allow', actions: ['execute'], scopes: ['scope'], principals: me, resource: { kind: 'operation', ids: ['workspace.file.write'] } },
  ] });
  const path = join(f.project, '.deckent/config.json'), config = JSON.parse(await readFile(path, 'utf8'));
  config.service.identity = { serviceId: 'runtime', scopeId: 'scope' };
  config.service.shutdownGraceMs = grace;
  await writeFile(path, JSON.stringify(config));
  return f;
};
const children = new Set<ReturnType<typeof spawn>>();
afterEach(() => { for (const child of children) child.kill('SIGKILL'); children.clear(); service.build = undefined; });
async function serve(f: Awaited<ReturnType<typeof fixture>>) {
  const child = spawn(process.execPath, [resolve('dist/composition/core/cli/internal/entry.js'), 'runtime', 'serve', '--json'], { cwd: f.project, env: f.env });
  children.add(child);
  const closed = new Promise<number | null>(done => child.once('close', code => { children.delete(child); done(code); }));
  let out = '';
  await new Promise<void>((ready, reject) => {
    child.stdout.on('data', part => { out += part; if (out.includes('"event":"ready"')) ready(); });
    child.stderr.on('data', part => { out += part; });
    void closed.then(() => reject(new Error(out)));
  });
  return { child, closed, output: () => out };
}
const messages = [{ role: 'user' as const, content: 'write once' }];
const ask = (turnId: string) => ({ schemaVersion: 1 as const, scopeId: 'scope', turnId, messages });
const write = { toolCall: { name: 'write_file', arguments: JSON.stringify({ path: 'src/new.ts', content: 'once' }) } };
describe.skipIf(process.platform !== 'linux')('chat during service replacement', () => {
  it('SIGTERM drains a turn through an edit and its answer', async () => {
    const f = await fixture(2000), s = await serve(f);
    f.state.script = [write, { content: 'complete' }];
    let stopped = false;
    const result = await f.client(true).chatTurn(ask('finish'), event => {
      if (!stopped && event.kind === 'context') stopped = s.child.kill('SIGTERM');
    });
    expect(stopped).toBe(true);
    expect(result).toMatchObject({ finish: 'stop', answer: 'complete' });
    expect(await readFile(join(f.project, 'src/new.ts'), 'utf8')).toBe('once');
    expect(await s.closed).toBe(0);
  }, 30000);

  it.each(['allow', 'deny'] as const)('SIGTERM keeps only the open turn card available for %s', async decision => {
    const f = await fixture(5000), s = await serve(f), client = f.client();
    f.state.script = [{ toolCall: { name: 'run_shell', arguments: JSON.stringify({ command: 'touch approved.txt' }) } }, { content: 'finished' }];
    const events: AgentTurnStreamEvent[] = [];
    const running = client.chatTurn({ ...ask('card'), language: 'tr' }, event => events.push(event));
    void running.catch(() => undefined);
    await vi.waitFor(() => expect(events.some(event => event.kind === 'approval.requested')).toBe(true), { timeout: 10000 });
    const card = events.find(event => event.kind === 'approval.requested')!;
    const query = { schemaVersion: 1 as const, scopeId: 'scope', approvalId: card.approvalId };
    const answer = { ...query, decisionCapability: card.decisionCapability!, commandId: 'answer', expectedRevision: card.revision, decision, reason: 'Synthetic fixture' };
    expect(s.child.kill('SIGTERM')).toBe(true);
    await vi.waitFor(async () => expect(client.describeService()).rejects.toMatchObject({ code: 'RUNTIME_SERVICE_STOPPING' }));
    const stopped = { code: 'RUNTIME_SERVICE_STOPPING' };
    await expect(client.inspectApproval({ ...query, scopeId: 'foreign' })).rejects.toMatchObject(stopped);
    await expect(client.inspectApproval({ ...query, approvalId: 'another-card' })).rejects.toMatchObject(stopped);
    await expect(client.decideApproval({ ...answer, approvalId: 'another-card' })).rejects.toMatchObject(stopped);
    await expect(client.listApprovals({ schemaVersion: 1, scopeId: 'scope', afterId: null, limit: 10 })).rejects.toMatchObject(stopped);
    await expect(f.client(true).decideApproval({ ...answer, commandId: 'headless' })).rejects.toMatchObject({ code: 'APPROVAL_INTERACTIVE_REQUIRED' });
    await expect(client.inspectApproval(query)).resolves.toMatchObject({ status: 'pending' });
    await expect(client.decideApproval(answer)).resolves.toMatchObject({ decision: { decision } });
    expect(await running).toMatchObject({ finish: 'stop', answer: 'finished' });
    expect(await s.closed).toBe(0);
    expect(s.output()).toContain('"event":"waiting-replies","count":1,"graceMs":5000');
    expect(events.some(event => event.kind === 'text' && event.text.includes('1 yanıt bekleniyor, en çok 5 sn.'))).toBe(true);
    const file = readFile(join(f.project, 'approved.txt'), 'utf8');
    if (decision === 'allow') await expect(file).resolves.toBe('');
    else await expect(file).rejects.toMatchObject({ code: 'ENOENT' });
  }, 30000);

  it('refuses a new turn while draining and names the expired grace', async () => {
    const f = await fixture(500), s = await serve(f);
    f.state.script = [{ hold: true }];
    let stopped = 0;
    const client = f.client(true);
    const running = client.chatTurn(ask('waiting'), event => {
      if (!stopped && event.kind === 'text') { stopped = performance.now(); s.child.kill('SIGTERM'); }
    });
    const late = running.then(result => ({ result }), error => ({ error }));
    await vi.waitFor(() => expect(stopped).toBeGreaterThan(0), { timeout: 5000 });
    await new Promise(resolveWait => setTimeout(resolveWait, 100));
    await expect(client.chatTurn(ask('later'), () => undefined)).rejects.toMatchObject({ code: 'RUNTIME_SERVICE_STOPPING' });
    expect(await late).toMatchObject({ result: { finish: 'error', note: expect.stringContaining('RUNTIME_SERVICE_STOPPING') } });
    expect(performance.now() - stopped).toBeGreaterThanOrEqual(480);
    expect(await s.closed).toBe(0);
  }, 30000);

  it.each(['SIGTERM', 'shutdownService'])('drains an open approved shell effect or reports uncertainty at the deadline (%s)', async mode => {
    const expires = mode === 'SIGTERM';
    const f = await fixture(expires ? 500 : 4000), s = await serve(f), client = f.client(), control = f.client(true);
    const { instanceId } = await control.describeService();
    let stopping = false;
    f.state.script = [{ toolCall: { name: 'run_shell', arguments: JSON.stringify({ command: expires ? 'echo running; sleep 4; touch late.txt' : 'echo running; sleep 1; touch done.txt' }) } }, { content: 'finished' }];
    const deltas = [], approvals: Promise<unknown>[] = [];
    for await (const delta of streamTerminalAgentTurn({ projectRoot: f.project, scopeId: 'scope', messages, options: { env: f.env } }, {
      chatTurn: (_, command, emit) => client.chatTurn(command, emit), cancelChatTurn: cancelRuntimeChatTurn,
    })) {
      if (delta.kind === 'approval' && delta.phase === 'requested') approvals.push(client.decideApproval({ schemaVersion: 1, scopeId: 'scope',
        approvalId: delta.approvalId, decisionCapability: delta.decisionCapability, commandId: 'approve-test', expectedRevision: delta.revision, decision: 'allow', reason: 'Synthetic fixture' }));
      if (!stopping && delta.kind === 'output' && delta.text.includes('running')) {
        stopping = true;
        if (expires) s.child.kill('SIGTERM');
        else expect(await control.shutdownService({ schemaVersion: 1, commandId: 'shutdown', serviceId: 'runtime', instanceId, reason: 'Planned stop' }))
          .toMatchObject({ waiting: { count: 1, graceMs: 4000 } });
      }
      deltas.push(delta);
    }
    await Promise.all(approvals);
    expect(stopping).toBe(true);
    expect(deltas.at(-1)).toMatchObject(expires ? { interruption: { cause: 'stopped', uncertain: true } } : { finish: 'stop' });
    if (!expires) expect(await readFile(join(f.project, 'done.txt'), 'utf8')).toBe('');
    expect(await s.closed).toBe(0);
    expect(f.rows('SELECT state FROM effect_intents')).toEqual([{ state: expires ? 'unknown' : 'settled' }]);
  }, 30000);

  it('SIGKILL preserves a finished edit and a different build completes the remaining edit', async () => {
    const f = await fixture(500), s = await serve(f);
    const original = (await f.client().describeService()).build;
    f.state.script = [write, { hold: true }, { toolCall: { name: 'write_file', arguments: JSON.stringify({ path: 'src/b.ts', content: 'next' }) } }, { content: 'continued' }];
    const input = { projectRoot: f.project, scopeId: 'scope', messages, options: { env: f.env } };
    const ports = { chatTurn: runRuntimeChatTurn, cancelChatTurn: cancelRuntimeChatTurn };
    const history = [], deltas = [];
    for await (const delta of streamTerminalAgentTurn(input, ports)) {
      deltas.push(delta);
      if (delta.kind === 'message') history.push(delta.message);
      if (delta.kind === 'text') s.child.kill('SIGKILL');
    }
    expect(deltas.at(-1)).toMatchObject({ kind: 'done', interruption: { cause: 'disconnected', uncertain: false } });
    expect(history.some(message => message.role === 'tool')).toBe(true);
    expect(history.at(-2)).toMatchObject({ role: 'assistant', content: expect.stringContaining('.') });
    await s.closed;
    expect(await readFile(join(f.project, 'src/new.ts'), 'utf8')).toBe('once');
    service.build = OTHER_BUILD;
    await f.start();
    service.build = undefined;
    expect(original?.sourceTreeSha256).toBeDefined();
    expect(original?.sourceTreeSha256).not.toBe(OTHER_BUILD);
    expect((await f.client().describeService()).build?.sourceTreeSha256).toBe(OTHER_BUILD);
    await writeFile(join(f.project, 'src/new.ts'), 'later');
    expect(history.at(-1)).toMatchObject({ role: 'user', content: expect.stringMatching(/^\n\n--- deckent session note: active work /u) });
    const resumed = { ...input, messages: [...messages, ...history] };
    for await (const delta of streamTerminalAgentTurn(resumed, ports)) deltas.push(delta);
    expect(f.state.requests[2]).toBeDefined();
    expect(JSON.stringify(f.state.requests[2]?.['messages'])).toContain('wrote src/new.ts');
    expect(deltas.at(-1)).toMatchObject({ kind: 'done', finish: 'stop' });
    expect(f.state.requests[2]?.['tools']).toBeDefined();
    expect(await readFile(join(f.project, 'src/b.ts'), 'utf8')).toBe('next');
    expect(f.rows('SELECT state FROM effect_intents')).toEqual([{ state: 'settled' }, { state: 'settled' }]);
    expect(await readFile(join(f.project, 'src/new.ts'), 'utf8')).toBe('later');
  }, 30000);

  it('asks once for an uncertain shell call when the approved repeat exits nonzero', async () => {
    const f = await fixture(2000);
    await f.start();
    const client = f.client(), args = { command: 'grep absent src/a.ts' }, name = 'run_shell';
    const command = { toolCall: { name, arguments: JSON.stringify(args) } };
    f.state.script = [command, command, { content: 'finished' }];
    const note = interruptedReply('stopped', new Set([name + '#' + agentToolArgumentsDigest(name, args)]));
    const cards: string[] = [], results: string[] = [];
    const result = await client.chatTurn({ ...ask('repeat'), messages: [...messages, note] }, event => {
      if (event.kind === 'message' && event.message.role === 'tool') results.push(event.message.content);
      if (event.kind === 'approval.requested') {
        cards.push(event.summary);
        void client.decideApproval({ schemaVersion: 1, scopeId: 'scope', approvalId: event.approvalId, decisionCapability: event.decisionCapability!,
          commandId: 'allow-' + cards.length, expectedRevision: event.revision, decision: 'allow', reason: 'Synthetic fixture' });
      }
    });
    expect(result.finish).toBe('stop');
    expect(results).toHaveLength(2);
    for (const text of results) expect(text).toContain('exit 1');
    expect(cards).toEqual([expect.stringContaining('An earlier call may already have taken effect.')]);
  }, 30000);

  it('asks even in full access for a missing edit with reordered arguments, but not for another edit', async () => {
    const f = await fixture(500), client = f.client();
    await f.start();
    const input = { projectRoot: f.project, scopeId: 'scope', messages, options: { env: f.env } };
    const history: AgentTurnMessage[] = [...messages];
    for await (const delta of streamTerminalAgentTurn(input, {
      chatTurn: async (_, _command, emit) => {
        emit({ kind: 'message', message: { role: 'assistant', content: '', toolCalls: [{ id: 'old', name: 'write_file', argumentsJson: write.toolCall.arguments }] } });
        emit({ kind: 'tool.started', name: 'write_file', callId: 'old', target: 'src/new.ts' });
        throw ErrorRegistry.createError('LOCAL_RUNTIME_TRANSPORT');
      }, cancelChatTurn: cancelRuntimeChatTurn,
    })) if (delta.kind === 'message') history.push(delta.message);
    expect(history.at(-1)?.content).toContain('Outcome unknown: write_file');
    f.state.script = [{ toolCall: { name: 'write_file', arguments: JSON.stringify({ content: 'once', path: 'src/new.ts' }) } },
      { toolCall: { name: 'write_file', arguments: JSON.stringify({ path: 'src/b.ts', content: 'other' }) } }, { content: 'finished' }];
    const saved = openTerminalSessionStore(f.env.HOME), sessionId = '11111111-2222-4333-8444-555555555555';
    await saved.save({ scopeId: 'scope', sessionId, messages: history, updatedAtMs: 1 });
    const restored = await saved.load('scope', sessionId);
    expect(restored).toEqual(history);
    const cards: string[] = [];
    const result = await client.chatTurn({ ...ask('retry'), messages: restored!, sessionId, fullAccess: true }, event => {
      if (event.kind === 'approval.requested') {
        cards.push(event.summary);
        void client.decideApproval({ schemaVersion: 1, scopeId: 'scope', approvalId: event.approvalId, decisionCapability: event.decisionCapability!,
          commandId: 'deny-test', expectedRevision: event.revision, decision: 'deny', reason: 'Synthetic fixture' });
      }
    });
    expect(cards).toEqual([expect.stringContaining('src/new.ts')]);
    expect(result.finish).toBe('stop');
    await expect(readFile(join(f.project, 'src/new.ts'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(f.project, 'src/b.ts'), 'utf8')).toBe('other');
  }, 30000);
});
