import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeModelBindingDefinition } from '#domain/core/provider-catalog/index.js';
import { openSqliteModelActivationStore, readLocalOsIdentity } from '#adapters/index.js';
import { FIRST_RUN_TOOL_NAMES, ModelActivationApplication, modelInvocationTargetId } from '#engine/index.js';
import { firstRunPolicyTemplate } from '#domain/index.js';
import { composeCore } from '#composition/core/root/index.js';
import { createConfiguredRun, proposeConfiguredRun } from '#composition/core/runs/index.js';
import { openConfiguredAttemptStore } from '../support/configured-open.js';
import { businessWorkClasses, fixtureDockerRegistry } from '../support/execution-registry.js';
import { proposalFixture } from '../support/run-proposal.js';
import { ModelBindingApplication } from '#engine/core/provider-catalog/index.js';
import { clearConfigCache, prepareProductFile, resolveProductLayout } from '#platform/index.js';
import { fixtureBudget } from '../../fixtures/priced-provider.js';
import { settleOnboarding } from '../../fixtures/onboarding-settled.js';

// FETCH S7 at the real boundary: compiled CLI in a real pseudo-terminal, a real runtime service process (no test transport: the product's
// own resolver and public-address check), a real policy file. `terminal.fetch` egress `approval`: the model asks for a host outside the
// allowlist, the owner sees the full URL on the card and presses y; the service resolves `localhost`, finds a loopback address and sends
// nothing — the model gets the typed refusal and answers; the ledger holds one refused `network-fetch` effect.
const execute = promisify(execFile);
const cli = resolve('dist/composition/core/cli/internal/entry.js');
const roots: string[] = [], servers: Server[] = [], runtimes: ChildProcess[] = [];
const sqlite = { busyTimeoutMs: 1_000, journalMode: 'delete' as const, durability: 'full' as const };
afterEach(async () => {
  for (const child of runtimes.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) { child.kill('SIGTERM'); await new Promise<void>(done => child.once('exit', () => done())); }
  }
  clearConfigCache();
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

/** python3 `pty` driver (as in terminal-mode-pty-process); a `fresh` step waits for its text after the previous step's keys only. */
const DRIVER = String.raw`
import fcntl, json, os, pty, select, struct, sys, termios, time, re
argv, steps, columns = json.loads(sys.argv[1]), json.loads(sys.argv[2]), int(sys.argv[3])
pid, fd = pty.fork()
if pid == 0:
    os.execvp(argv[0], argv)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 50, columns, 0, 0))
out = b''
sent_at = 0
matched_at = 0
def read_for(seconds):
    global out
    end = time.time() + seconds
    while time.time() < end:
        ready, _, _ = select.select([fd], [], [], 0.05)
        if ready:
            try: chunk = os.read(fd, 65536)
            except OSError: return False
            if not chunk: return False
            out += chunk
    return True
for step in steps:
    wait, send = step[0], step[1]
    # 'fresh': after the previous step's keys; 'next': after the previous step's matched text (a decision's keys show only once armed).
    since = matched_at if len(step) > 2 and step[2] == 'next' else sent_at if len(step) > 2 else 0
    deadline = time.time() + 25
    while wait.encode() not in out[since:]:
        if time.time() > deadline or not read_for(0.1):
            sys.stdout.write(json.dumps({'timeout': wait, 'output': out.decode('utf8', 'replace')})); sys.exit(3)
    matched_at = out.index(wait.encode(), since) + len(wait.encode())
    read_for(0.5)
    # One write per key: an escape sequence (PgDn, an arrow) stays whole, as a terminal sends it (CI 2026-10-18: byte by byte it split into
    # several reads on a loaded host and a decision window rightly refused the multi-event read).
    for char in re.findall(r'\x1b\[[A-Z0-9~;<]+|.', send, re.S):
        os.write(fd, char.encode()); time.sleep(0.01)
    sent_at = len(out)
deadline = time.time() + 25
status = None
while status is None and time.time() < deadline:
    read_for(0.1)
    finished, code = os.waitpid(pid, os.WNOHANG)
    if finished: status = os.waitstatus_to_exitcode(code)
if status is None:
    os.kill(pid, 9); status = 'killed'
read_for(0.2)
sys.stdout.write(json.dumps({'status': status, 'output': out.decode('utf8', 'replace')}))
`;
/**
 * TERMINAL-SABIT R2: Ctrl+O and the decision key are separate steps; the key waits for the window's focus label after this Ctrl+O. Written
 * back to back, a loaded host reads both bytes in one chunk, which Ink 7.1.1 parses as one text input (`\x0fy`, not Ctrl+O) and the y lands
 * in the composer (CI run 38503250233; ALPHA36-CI2 DECISIONS).
 */
async function inPty(cwd: string, env: NodeJS.ProcessEnv, args: readonly string[], steps: ReadonlyArray<readonly [string, string] | readonly [string, string, 'fresh' | 'next']>, columns = 160) {
  const { stdout } = await execute('python3', ['-c', DRIVER, JSON.stringify([process.execPath, cli, ...args]), JSON.stringify(steps), String(columns)],
    { cwd, env, timeout: 120_000, maxBuffer: 16 * 1024 * 1024 }).catch(error => ({ stdout: String(error.stdout ?? '') }));
  return JSON.parse(stdout) as { status?: number | string; timeout?: string; output: string };
}

async function startRuntime(projectRoot: string, env: NodeJS.ProcessEnv): Promise<void> {
  const child = spawn(process.execPath, [cli, 'runtime', 'serve', '--json'], { cwd: projectRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
  runtimes.push(child);
  let stderr = '', buffer = '';
  child.stderr!.on('data', chunk => { stderr += String(chunk); });
  await new Promise<void>((done, reject) => {
    const timer = setTimeout(() => reject(new Error(`RUNTIME_READY_TIMEOUT:${stderr.slice(-800)}`)), 20_000);
    const failed = () => { clearTimeout(timer); reject(new Error(`RUNTIME_START_FAILED:${stderr.slice(-800)}`)); };
    child.once('error', failed); child.once('exit', failed);
    child.stdout!.on('data', chunk => {
      buffer += String(chunk);
      const lines = buffer.split('\n'); buffer = lines.pop() ?? '';
      for (const line of lines) {
        try { if ((JSON.parse(line) as { event?: string }).event === 'ready') { clearTimeout(timer); child.off('error', failed); child.off('exit', failed); done(); } }
        catch { /* The ready line is JSON. */ }
      }
    });
  });
}

const RUN = '3f2b8c1e-1111-4222-8333-444455556666';
/** A local model that asks for one fetch outside the allowlist, then answers; it records the tool result it was given. */
async function fetchProject(ask?: { readonly args: object; readonly answer: (result: string) => string }) {
  await access(cli).catch(() => { throw new Error('BUILD_REQUIRED'); });
  const root = await mkdtemp(join(tmpdir(), 'deckent-fetch-pty-')); roots.push(root);
  const projectRoot = join(root, 'project'), data = join(root, 'data'), home = join(root, 'home');
  await Promise.all([mkdir(join(projectRoot, '.deckent'), { recursive: true, mode: 0o700 }), mkdir(data, { mode: 0o700 }), mkdir(home, { mode: 0o700 })]);
  const seen = { requests: 0, system: [] as string[], toolResults: [] as string[], tools: [] as string[][] };
  const chunk = (delta: Record<string, unknown>, finish: string | null = null) => `data: ${JSON.stringify({ id: 'fetch-pty', object: 'chat.completion.chunk',
    created: 1, model: 'native-chat', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const usage = `data: ${JSON.stringify({ id: 'fetch-pty', object: 'chat.completion.chunk', created: 1, model: 'native-chat', choices: [],
    usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 } })}\n\n`;
  const toolCall = (name: string, args: unknown) => [chunk({ role: 'assistant', content: '' }),
    chunk({ tool_calls: [{ index: 0, id: `call_${name}`, type: 'function', function: { name, arguments: '' } }] }),
    chunk({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify(args) } }] }), chunk({}, 'tool_calls'), usage];
  const server = createServer((req, res) => {
    const body: Buffer[] = [];
    req.on('data', part => body.push(part));
    req.on('end', () => {
      const request = JSON.parse(Buffer.concat(body).toString('utf8')) as { messages: { role: string; content: string }[]; tools?: { function: { name: string } }[] };
      seen.system.push(request.messages[0]?.content ?? ''); seen.tools.push((request.tools ?? []).map(tool => tool.function.name));
      for (const message of request.messages) if (message.role === 'tool') seen.toolResults.push(message.content);
      const step = seen.requests++ % 2;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end((step === 0 ? ask ? toolCall('deckent', ask.args) : toolCall('fetch_url', { url: 'https://localhost/status?probe=1' })
        : [chunk({ role: 'assistant', content: ask ? ask.answer(seen.toolResults.at(-1) ?? '') : 'Fetch turn done.' }), chunk({}, 'stop'), usage]).join('') + 'data: [DONE]\n\n');
    });
  });
  servers.push(server);
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('FIXTURE_ADDRESS');
  const reference = { providerId: 'local-openai', providerVersion: 1, modelId: 'chat', modelVersion: 1 };
  const model = { id: 'chat', version: 1, nativeId: 'native-chat', protocols: [{ family: 'openai-chat-completions', version: 'v1',
    capabilities: [{ id: 'tool-calls', version: 1, state: 'supported' }] }] };
  const catalog = { schemaVersion: 1 as const, revision: 'catalog-1', providers: [{ id: 'local-openai', version: 1, models: [model] }] };
  const definition = { encodingVersion: 1 as const, provider: { id: 'local-openai', version: 1 }, model };
  const binding = { encodingVersion: 1 as const, algorithm: 'sha256' as const, digest: createHash('sha256').update(encodeModelBindingDefinition(definition)).digest('hex') };
  const tariff = { kind: 'operator-static', version: 1, currency: 'USD', inputMinorUnitsPerMillionTokens: 0, outputMinorUnitsPerMillionTokens: 0 } as const;
  const profile = { schemaVersion: 1, id: 'local', version: 1, scopeId: 'scope', reference, bindingDigest: binding.digest,
    protocol: { family: 'openai-chat-completions', version: 'v1' }, adapter: { id: 'openai-chat-http', version: 4,
      definition: { endpoint: `http://127.0.0.1:${address.port}/v1/chat/completions`, maxOutputTokens: 256, authentication: { type: 'none' }, tariff } },
    allocation: { id: 'allocation', maxCalls: null, maxInFlight: 2 }, limits: { requestMaxBytes: 262144, responseMaxBytes: 65536, timeoutMs: 5000 } };
  await writeFile(join(projectRoot, '.deckent/config.json'), JSON.stringify({ layout: { root: data }, storage: { driver: 'sqlite', sqlite },
    provider_catalog: catalog, provider_invocation_profiles: { schemaVersion: 1, profiles: [profile] }, provider_spending: fixtureBudget(),
    terminal: { autostartService: false, chat: { schemaVersion: 1, reference, maxCompletionTokens: 128 },
      fetch: { schemaVersion: 1, egress: 'approval', allowedHosts: ['docs.example'] } },
    cancellation: { maxConcurrentDeliveries: 1, recoveryPageSize: 1, maxAttempts: 1, retryDelayMs: 10, claimTtlMs: 100 },
    ...(ask ? { admission: { poolId: 'p', executionSlots: 1, inFlightSlots: 2, ordering: 'input-order', registry: { ...fixtureDockerRegistry(['purchase']), workClasses: businessWorkClasses() } } } : {}),
    cancellationRuntime: { scopeIds: ['scope'], pollIntervalMs: 1000, failureBackoffMs: 1000 } }), { mode: 0o600 });
  const ledger = await prepareProductFile(resolveProductLayout({ projectRoot, root: data }), 'ledger', ['-wal', '-shm', '-journal']);
  await settleOnboarding(resolveProductLayout({ projectRoot, root: data }));
  const principal = { ...readLocalOsIdentity(), scopeIds: ['scope'] };
  const me = { issuer: principal.issuer, subject: principal.subject };
  await new ModelActivationApplication({ async verify() { return principal; } }, { async authorize() { return { revision: 'seed', ruleId: 'seed' }; } },
    new ModelBindingApplication({ async read() { return catalog; } }), async () => openSqliteModelActivationStore(ledger, sqlite), () => 1)
    .admit({ schemaVersion: 1, action: 'activate', commandId: 'activate', scopeId: 'scope', reference, expectedRevision: 0, catalogRevision: 'catalog-1', expectedBinding: binding });
  const grant = (id: string, effect: string, actions: string[], kind: string, ids: string[] | 'all') => ({ id, effect, actions, scopes: ['scope'], principals: [me], resource: { kind, ids } });
  const template = ask && firstRunPolicyTemplate({ scopeId: 'scope', principal: me, ...FIRST_RUN_TOOL_NAMES });
  if (template) await writeFile(join(data, 'bindings.json'), JSON.stringify(template.bindings), { mode: 0o600 });
  await writeFile(join(data, 'policy.json'), JSON.stringify(template ? template.policy : { schemaVersion: 1, revision: 'p1', restrictions: [], grants: [
    grant('invoke', 'allow', ['invoke', 'inspect', 'inspect-content', 'cancel-invocation'], 'model-invocation', [modelInvocationTargetId(reference)]),
    grant('scope', 'allow', ['inspect'], 'scope', ['scope']), grant('decide', 'allow', ['inspect', 'decide'], 'approval', 'all'),
    grant('fetch-tool', 'allow', ['invoke'], 'agent-tool', ['fetch_url']), grant('fetch-run', 'allow', ['execute'], 'operation', ['network.fetch'])] }), { mode: 0o600 });
  const env = { PATH: process.env['PATH'] ?? '', HOME: home, XDG_CONFIG_HOME: join(home, '.config'), DECKENT_GLOBAL_HOME: join(home, 'global'),
    DECKENT_LANGUAGE: 'en', TERM: 'xterm-256color', NO_COLOR: '1' };
  if (ask) { composeCore(); // One real job of the person, admitted before the service starts, so it waits for a worker.
    const { store } = await openConfiguredAttemptStore(projectRoot, { env });
    try { await store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity: { executionSlots: 1, inFlightSlots: 2 } }); } finally { store.close(); }
    const draft = proposalFixture('business', { id: principal.id, ...me });
    await createConfiguredRun(projectRoot, { schemaVersion: 1, scopeId: 'scope', runId: RUN, commandId: 'create', graph: { ...draft.graph, tasks: draft.graph.tasks.map(task => ({ ...task, id: 'kagit-siparisi' })) } }, { env });
    await proposeConfiguredRun(projectRoot, { ...draft, scopeId: 'scope' }, { env }); // asked for, not a job yet: its card waits for the person
  }
  return { projectRoot, data, env, seen, ledger };
}

describe.skipIf(process.platform !== 'linux')('fetch_url in a real pseudo-terminal against a real runtime service (FETCH S7)', () => {
  it('asks for a host outside the allowlist with the full URL, and after y the service refuses the loopback answer without sending', async () => {
    const f = await fetchProject();
    await startRuntime(f.projectRoot, f.env);
    const run = await inPty(f.projectRoot, f.env, ['terminal', 'workline', '--scope', 'scope'], [
      ['deckent workline', 'check the local status page\r'],
      // An early y answers nothing: it shows the last page, which names the policy rule behind this decision; a separate y answers.
      ['https://localhost/status?probe=1', ''], ['Enter confirm', 'y', 'next'], ['(fetch-unlisted)', '', 'fresh'], ['Nothing was approved: press Yes again', ''], ['(fetch-unlisted)', 'y'],
      ['Fetch turn done.', '/exit\r'],
    ]);
    expect(run.timeout, run.output).toBeUndefined();
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain('Approval needed · web page fetch'); expect(run.output).toContain('fetch_url');
    expect(run.output).toContain('not on this installation');
    // The model was offered the tool and told about the network; it got the typed refusal as the call's result.
    expect(f.seen.tools[0]).toContain('fetch_url'); expect(f.seen.system[0]).toContain('- Network: fetch_url');
    expect(f.seen.toolResults).toEqual(['[deckent] fetch_url: error=address-not-public; nothing was sent']);
    const db = new DatabaseSync(f.ledger, { readOnly: true });
    try { expect(db.prepare('SELECT target_kind, state FROM effect_intents').all()).toEqual([{ target_kind: 'network-fetch', state: 'refused' }]); }
    finally { db.close(); }
  }, 180_000);
});

// Owner 379: a person asks in their own words; the model reads deckent's real state itself and the person never types a command.
describe.skipIf(process.platform !== 'linux')('the deckent tool in a real pseudo-terminal, on the first-run policy (owner 379)', () => {
  it('"Hangi işlerim bekliyor?" → the model lists the real job, no card opens and nothing is written', async () => {
    const f = await fetchProject({ args: { operation: 'runs.list' }, answer: result => {
      const { total, awaitingApproval, runs } = JSON.parse(result) as { total: number; awaitingApproval: number; runs: { run: string; title: string }[] };
      return `Bekleyen ${total} is: ${runs.map(run => `${run.title} (${run.run})`).join(', ')}, onay bekleyen ${awaitingApproval}.`; } });
    await startRuntime(f.projectRoot, f.env);
    const work = () => { const db = new DatabaseSync(f.ledger, { readOnly: true }); try { return JSON.stringify(['runs', 'run_receipts', 'approvals', 'effect_intents'].map(table => db.prepare(`SELECT * FROM ${table}`).all())); } finally { db.close(); } };
    const files = () => Promise.all([join(f.projectRoot, '.deckent/config.json'), join(f.data, 'policy.json')].map(path => readFile(path, 'utf8')));
    // The service's own scheduler parks the job first (the fixture image cannot run); from then on only the turn could write.
    await vi.waitFor(() => expect(work()).toContain('\\"kind\\":\\"parked'), { timeout: 20_000, interval: 100 });
    const before = [work(), await files()];
    const run = await inPty(f.projectRoot, f.env, ['terminal', 'workline', '--scope', 'scope'], [
      ['deckent workline', 'Hangi işlerim bekliyor?\r'], ['Bekleyen 1 is: kagit-siparisi (3f2b8c1e), onay bekleyen 1.', '/exit\r']]);
    expect(run.timeout, run.output).toBeUndefined(); expect(run.status, run.output).toBe(0);
    expect(f.seen.tools[0]).toContain('deckent'); expect(f.seen.system[0]).toContain('Operations offered now: runs.list, runs.show');
    expect(f.seen.toolResults).toHaveLength(1); expect(f.seen.toolResults[0]).not.toContain(RUN);
    expect(run.output).not.toContain('Approval needed');
    expect([work(), await files()]).toEqual(before);
  }, 180_000);

  it('installation.check answers from the doctor\'s own measurement inside the running service', async () => {
    const f = await fetchProject({ args: { operation: 'installation.check' }, answer: result => {
      const { state, total } = JSON.parse(result) as { state: string; total: number }; return `Kurulum ${state}, ${total > 0 ? 'sorun var' : 'sorun yok'}.`; } });
    await startRuntime(f.projectRoot, f.env);
    const run = await inPty(f.projectRoot, f.env, ['terminal', 'workline', '--scope', 'scope'], [['deckent workline', 'Kurulumda sorun var mı?\r'], ['Kurulum ', '/exit\r']]);
    expect(run.timeout, `${run.output}\n${f.seen.toolResults.join('\n')}`).toBeUndefined();
    const answer = JSON.parse(f.seen.toolResults[0]!) as { problems: { check: string; text: string }[] };
    expect(answer.problems.length).toBeGreaterThan(0); expect(answer.problems[0]).toMatchObject({ check: expect.any(String), text: expect.any(String) });
  }, 180_000);
});
