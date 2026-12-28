import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { streamTerminalAgentTurn } from '#surfaces/core/terminal-turn/index.js';
import { runRuntimeChatTurn, cancelRuntimeChatTurn } from '#composition/core/runtime-service/index.js';
import { me, runtime } from '../support/chat-turn-harness.js';

const fixture = async (grace: number) => {
  const f = await runtime({ shell: { schemaVersion: 1, realm: 'host' }, extraGrants: [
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
afterEach(() => { for (const child of children) child.kill('SIGKILL'); children.clear(); });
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
  return { child, closed };
}
const messages = [{ role: 'user' as const, content: 'write once' }];
const ask = (turnId: string) => ({ schemaVersion: 1 as const, scopeId: 'scope', turnId, messages });
const write = { toolCall: { name: 'write_file', arguments: JSON.stringify({ path: 'src/a.ts', content: 'once' }) } };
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
    expect(await readFile(join(f.project, 'src/a.ts'), 'utf8')).toBe('once');
    expect(await s.closed).toBe(0);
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
        else await control.shutdownService({ schemaVersion: 1, commandId: 'shutdown', serviceId: 'runtime', instanceId, reason: 'Planned stop' });
      }
      deltas.push(delta);
    }
    await Promise.all(approvals);
    expect(stopping).toBe(true);
    expect(deltas.at(-1)).toMatchObject(expires ? { interruption: { cause: 'stopped', uncertain: true } } : { finish: 'stop' });
    if (!expires) expect(await readFile(join(f.project, 'done.txt'), 'utf8')).toBe('');
    expect(f.rows('SELECT state FROM effect_intents')).toEqual([{ state: expires ? 'unknown' : 'settled' }]);
    expect(await s.closed).toBe(0);
  }, 30000);

  it.each(['answer', 'repeat'])('SIGKILL keeps delivered results and partial text, continuation cannot repeat the edit (%s)', async mode => {
    const f = await fixture(500), s = await serve(f);
    f.state.script = [write, { hold: true }, mode === 'repeat' ? write : { content: 'continued' }];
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
    expect(history.at(-1)).toMatchObject({ role: 'assistant', content: expect.stringContaining('.') });
    await s.closed;
    expect(await readFile(join(f.project, 'src/a.ts'), 'utf8')).toBe('once');
    const next = await serve(f);
    await writeFile(join(f.project, 'src/a.ts'), 'later');
    const resumed = { ...input, messages: [...messages, ...history, { role: 'user' as const, content: 'continue' }], continuation: true as const };
    for await (const delta of streamTerminalAgentTurn(resumed, ports)) deltas.push(delta);
    expect(f.state.requests[2]).toBeDefined();
    expect(JSON.stringify(f.state.requests[2]?.['messages'])).toContain('wrote src/a.ts');
    if (mode === 'answer') expect(deltas.at(-1)).toMatchObject({ kind: 'done', finish: 'stop' });
    expect(f.state.requests[2]?.['tools']).toBeUndefined();
    expect(f.rows('SELECT state FROM effect_intents')).toEqual([{ state: 'settled' }]);
    expect(await readFile(join(f.project, 'src/a.ts'), 'utf8')).toBe('later');
    next.child.kill('SIGTERM'); await next.closed;
  }, 30000);
});
