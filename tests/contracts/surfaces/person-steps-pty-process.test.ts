import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { clearConfigCache, productResourcePath, resolveProductLayout } from '#platform/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { recordJob } from '../support/chat-work-records.js';
import { livePty } from '../support/live-pty.js';
import { writeFakeAgentCli } from '../../fixtures/native-headless/agent.js';
import { FAMILY, happyLines, writeFakeCli } from '../../fixtures/native-headless/stream.js';
import { settleOnboarding } from '../../fixtures/onboarding-settled.js';

// Owner 379 at the real boundary: a disposable installation made by the built CLI, its real service and first-run policy, the built terminal on a
// pseudo-terminal, and scripted OpenAI-compatible endpoints as models. The person types a sentence; every further key is counted.
const execute = promisify(execFile), cli = resolve('dist/composition/core/cli/internal/entry.js');
const roots: string[] = [], servers: Server[] = [], children: ChildProcess[] = [], terminals: ReturnType<typeof livePty>[] = [];
afterEach(async () => {
  for (const terminal of terminals.splice(0)) await terminal.close();
  for (const child of children.splice(0)) if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await new Promise<void>(done => child.once('exit', () => done())); }
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
  clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
type Message = { role: string; content: string };
type Answer = { text: string } | { operation: string; input?: Record<string, unknown> };
/** One local model server: `/v1/models` and a chat whose answer the test scripts from the last user message; it keeps what each turn received. */
async function endpoint(model: string, answer: (said: string) => Answer) {
  const turns: string[] = [];
  const server = createServer((request, response) => {
    let text = ''; request.on('data', part => { text += String(part); });
    request.on('end', () => {
      if (request.method === 'GET') { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ object: 'list', data: [{ id: model, object: 'model', max_model_len: 131_072 }] })); return; }
      const messages = (JSON.parse(text) as { messages: Message[] }).messages, last = messages.at(-1)!, said = messages.filter(row => row.role === 'user').at(-1)?.content ?? '';
      if (last.role === 'user' && said !== 'ok') turns.push(said); // `ok` is the connection's own free probe
      const reply: Answer = last.role === 'tool' ? { text: `TOOL-SAID ${last.content}` } : answer(said);
      const chunk = (delta: object, finish: string | null = null, usage?: object) => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model, choices: usage ? [] : [{ index: 0, delta, finish_reason: finish }], ...(usage ? { usage } : {}) })}\n\n`;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(('text' in reply ? chunk({ role: 'assistant', content: reply.text }) + chunk({}, 'stop')
        : chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `call-${turns.length}`, type: 'function', function: { name: 'deckent', arguments: JSON.stringify({ operation: reply.operation, input: reply.input ?? {} }) } }] }) + chunk({}, 'tool_calls'))
        + chunk({}, null, { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 }) + 'data: [DONE]\n\n');
    });
  });
  servers.push(server); await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, turns };
}
type Env = Record<string, string>;
async function serve(project: string, env: Env) {
  const child = spawn(process.execPath, [cli, 'runtime', 'serve', '--json'], { cwd: project, env, stdio: ['ignore', 'pipe', 'inherit'] }); children.push(child);
  await new Promise<void>((done, reject) => { child.once('exit', code => reject(new Error(`service exited ${code}`))); child.stdout!.on('data', part => { if (String(part).includes('"ready"')) done(); }); });
}
/** A disposable installation: `init`, one connected local model, the person's management rights; then the service and the open terminal. */
async function installation(language: 'en' | 'tr', first: { url: string }, before: (place: { project: string; home: string; data: string; ledger: string; env: Env }) => Promise<void> = async () => undefined) {
  const root = await mkdtemp(join(tmpdir(), 'deckent-step-pty-')); roots.push(root);
  const project = join(root, 'project'), home = join(root, 'home'); for (const path of [project, home, join(home, 'bin')]) await mkdir(path, { mode: 0o700 });
  const env: Env = { PATH: `${join(home, 'bin')}:${process.env['PATH'] ?? ''}`, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_STATE_HOME: join(home, '.state'), XDG_RUNTIME_DIR: '',
    DECKENT_GLOBAL_HOME: join(home, 'global'), DECKENT_LANGUAGE: language, TERM: 'xterm-256color', NO_COLOR: '1' };
  await execute(process.execPath, [cli, 'init', '--yes', '--scope', 'scope', '--json'], { cwd: project, env });
  const { layout } = await loadConfiguredScopeContext(project, 'scope', { env }, 'read'); await settleOnboarding(resolveProductLayout({ projectRoot: project, root: layout.root }));
  const open = (...args: string[]) => { const terminal = livePty([process.execPath, cli, ...args], project, env); terminals.push(terminal); return terminal; };
  const connecting = open('models', 'connect', '--connection', 'local-openai', '--scope', 'scope', '--endpoint', first.url, '--model', 'alpha-chat');
  await until(() => /@1[ ,]/u.test(connecting.output()) && connecting.output().includes('local-openai-')); await wait(1500);
  const place = { project, home, data: layout.root, ledger: productResourcePath(layout, 'ledger'), env }; await before(place); await serve(project, env);
  const ui = open('terminal', 'workline', '--scope', 'scope'); await ui.shows(language === 'en' ? 'Give me these rights' : 'Bu hakları bana ver'); await wait(1500); await ui.type('\r'); await ui.shows(language === 'en' ? 'management rights are given' : 'Yönetim haklarınız verildi');
  return { ...place, ui, say: async (text: string) => ui.type(`${text}\r`) };
}
const wait = (ms: number) => new Promise(done => setTimeout(done, ms));
async function until(check: () => boolean | Promise<boolean>) { for (const end = Date.now() + 20_000; !await check(); await wait(200)) if (Date.now() > end) throw new Error('waited too long'); }
/** A new card says its keys do not count yet; a person answers once that line is gone. */
const armed = (ui: ReturnType<typeof livePty>) => until(async () => { await wait(300); return !ui.screen().includes('tuşları birazdan çalışır'); });
/** The person's part of a Claude connection: the sign-in folder, who may use it, the result, the model. */
async function signIn(ui: ReturnType<typeof livePty>, say: (text: string) => Promise<void>) {
  await say("Claude'u bağla"); await ui.shows('önerilen'); await ui.type('\r'); await ui.shows('Onayla: siz ve ai'); await armed(ui); await ui.type('\r');
  await ui.shows('Enter ya da Esc kapatır'); await ui.type('\r'); await ui.shows('Bu sohbet hangi modeli kullansın?'); await armed(ui); await ui.type('\r');
}

describe.skipIf(process.platform !== 'linux')('steps the model asks for, opened inside the chat (owner 379)', { timeout: 240_000 }, () => {
  it('connects a local model at the typed address with two answers, uses it at once, and goes back to a named model with no key at all', async () => {
    const beta = await endpoint('beta-coder', said => said.startsWith("alpha-chat'e") ? { operation: 'model.use', input: { model: 'alpha-chat' } } : { text: 'BETA-ANSWERS' });
    const alpha = await endpoint('alpha-chat', said => said.startsWith('Use my local') ? { operation: 'provider.connect', input: { connection: 'local-openai', address: beta.url } } : { text: 'ALPHA-ANSWERS' });
    const { ui, say, project, env } = await installation('en', alpha);
    await say(`Use my local model at ${beta.url}`); await ui.shows('y use it'); await ui.type('y'); await ui.shows('n without key'); await ui.type('n');
    await ui.shows('Enter or Esc close'); expect(beta.turns).toEqual([]); await ui.type('\r');
    // The new model itself answers next: that is the connection's test, and the person wrote nothing for it.
    await ui.shows('BETA-ANSWERS'); expect(beta.turns.at(-1)).toMatch(/^\s*--- deckent session note[\s\S]*provider\.connect local-openai: connected/u);
    // No default was ever chosen: one question, and the yes is saved as the person's own default.
    await ui.shows('Use beta-coder for new sessions too?'); await wait(1500); await ui.type('y');
    await ui.shows('terminal.defaultModel');
    const later = livePty([process.execPath, cli, 'terminal', 'workline', '--scope', 'scope'], project, env); terminals.push(later); await later.shows('Model: beta-coder');
    await wait(1500); await say("alpha-chat'e geç"); await ui.shows('This session uses alpha-chat'); await wait(1500); await say('hello'); await ui.shows('ALPHA-ANSWERS');
    expect(alpha.turns.at(-1)).toBe('hello');
  });

  it('cancels and holds the named job on its own card and opens the mode window; what the message did not ask for says so and changes nothing', async () => {
    const [first, second] = ['5a5a5a5a-0000-4000-8000-000000000001', '6b6b6b6b-0000-4000-8000-000000000002'] as const;
    const job = (operation: string, run: string): Answer => ({ operation, input: { run: run.slice(0, 8) } });
    const alpha = await endpoint('alpha-chat', said => said.startsWith('README') ? job('jobs.cancel', second) : said.startsWith('Dosyayı') ? { operation: 'provider.connect', input: { connection: 'claude-cli-subscription' } }
      : said.startsWith('Test') ? job('jobs.cancel', first) : said.startsWith('Rapor') ? job('jobs.hold', second) : { operation: 'mode.change' });
    const { ui, say, project, env } = await installation('tr', alpha, async place => {
      const { store } = await openConfiguredAttemptStore(place.project, { env: place.env });
      try { await store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity: { executionSlots: 2, inFlightSlots: 4 } }); } finally { store.close(); }
      await recordJob(place, first, 'Testleri ekle', 'running'); await recordJob(place, second, 'Raporu düzelt', 'running');
    });
    const state = async (id: string) => { const { store } = await openConfiguredAttemptStore(project, { env }); try { const run = (await store.loadRun('scope', id))!; return { state: run.state.kind, revision: run.revision }; } finally { store.close(); } };
    const before = await state(second);
    // The model asks for things nobody named, as a text in a file could make it: each says so, starts from no, and Enter or Esc changes nothing.
    await say('README dosyasını özetle'); await ui.shows('y iptal iste'); expect(ui.output()).toContain('Bunu model öneriyor'); await ui.type('\r'); await ui.shows('işi iptal edilmedi');
    await wait(1500); await say('Dosyayı oku'); await ui.shows('y evet'); expect(ui.screen()).toContain('Bunu model öneriyor'); await ui.type('\r'); await ui.shows('Açılmadı');
    expect(await state(second)).toEqual(before);
    await wait(1500); await say('Test ekleme işini iptal et'); expect(alpha.turns.length).toBeGreaterThan(0); await ui.shows('y iptal iste'); await ui.type('y'); await ui.shows('iptal isteği kaydedildi');
    await wait(1500); await say('Raporu düzeltme işini beklet'); await ui.shows('y beklet'); await ui.type('y'); await ui.shows('bekletme kaydedildi');
    expect((await state(first)).revision).toBeGreaterThan(before.revision); expect(await state(second)).toMatchObject({ state: 'parked' });
    await wait(1500); await say('İzin modunu değiştir'); await ui.shows('tam erişim'); expect(ui.screen()).toContain('Şimdi: standart');
    await wait(1000); await ui.type('\u001b[B'); await ui.shows('dikkatli'); await ui.type('\r'); await ui.shows('Mod: standart → dikkatli');
  });

  it("opens Claude's own sign-in from the sentence; four Enters later Claude itself answers through the subscription", async () => {
    const alpha = await endpoint('alpha-chat', said => said.startsWith("Claude'u") ? { operation: 'provider.connect', input: { connection: 'claude-cli-subscription' } } : { text: 'ALPHA-ANSWERS' });
    const { ui, say } = await installation('tr', alpha, async place => { const bin = join(place.home, 'bin');
      await rename(await writeFakeAgentCli(bin, FAMILY, { answer: 'UNEXPECTED', turns: [{ when: 'claude-cli-subscription: connected', answer: 'CLAUDE-IN-USE' }] }), join(bin, 'claude')); });
    await signIn(ui, say); await ui.shows('CLAUDE-IN-USE'); await ui.shows('Yeni oturumlarda da');
  });

  it('a new model that cannot answer gives the session back to the old one, which answers the next message', async () => {
    const alpha = await endpoint('alpha-chat', said => said.startsWith("Claude'u") ? { operation: 'provider.connect', input: { connection: 'claude-cli-subscription' } } : { text: 'ALPHA-ANSWERS' });
    // The scripted CLI signs in, but answers as another model than the one asked for: the bridge refuses that.
    const { ui, say } = await installation('tr', alpha, async place => { const bin = join(place.home, 'bin');
      await rename(await writeFakeCli(bin, { authFromLogin: true, logPath: join(place.home, '.claude.json'), steps: happyLines('CLAUDE-ANSWERS').map(line => ({ line })) }), join(bin, 'claude')); });
    await signIn(ui, say); await ui.shows('Yeni model cevap vermedi; bu sohbet yeniden alpha-chat');
    await wait(1500); await say('merhaba'); await ui.shows('ALPHA-ANSWERS');
  });
});
