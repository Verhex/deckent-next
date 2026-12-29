import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { access, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { firstRunPolicyTemplate, getPolicyVocabulary, installationOwnerPermissions, INSTALLATION_OWNER_ROLE_ID } from '#domain/index.js';
import { encodeModelBindingDefinition } from '#domain/core/provider-catalog/index.js';
import { openSqliteModelActivationStore, readLocalOsIdentity } from '#adapters/index.js';
import { FIRST_RUN_TOOL_NAMES, ModelActivationApplication, modelInvocationTargetId } from '#engine/index.js';
import { ModelBindingApplication } from '#engine/core/provider-catalog/index.js';
import { mcpProjectTrustDirectory } from '#adapters/core/mcp-trust/index.js';
import { clearConfigCache, prepareProductFile, resolveProductLayout } from '#platform/index.js';
import { fixtureBudget } from '../../fixtures/priced-provider.js';
import { settleOnboarding } from '../../fixtures/onboarding-settled.js';
import { businessWorkClasses, fixtureDockerRegistry } from '../support/execution-registry.js';

// MCP-CLIENT at the real boundary (owner 2026-09-28): compiled CLI in a real pseudo-terminal, a real runtime service process, a real policy
// file and a project `.deckent/mcp.json` nobody decided on. The first message opens the launch card, then (after y, the server started) the
// tools card; after y the model is offered the pinned tool in the same turn; `/mcp` lists the server as trusted.
const execute = promisify(execFile);
const cli = resolve('dist/composition/core/cli/internal/entry.js'), FIXTURE = resolve('tests/fixtures/mcp-stdio-server.mjs');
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

/** Owner 379: `direct` replaces the MCP server with a worker registry and the first-run policy, and the model asks for one edit of GUIDE.md whenever edit_file is offered. */
async function mcpProject(direct?: { readonly directWork: boolean; readonly language: 'en' | 'tr'; /** The model proposes the MCP server instead, once the person asks for it. */ readonly proposes?: true }) {
  await access(cli).catch(() => { throw new Error('BUILD_REQUIRED'); });
  const root = await mkdtemp(join(tmpdir(), 'deckent-mcp-pty-')); roots.push(root);
  const projectRoot = join(root, 'project'), data = join(root, 'data'), home = join(root, 'home');
  await Promise.all([mkdir(join(projectRoot, '.deckent'), { recursive: true, mode: 0o700 }), mkdir(data, { mode: 0o700 }), mkdir(home, { mode: 0o700 })]);
  const tools = join(root, 'tools.json'), log = join(root, 'log.jsonl');
  writeFileSync(tools, JSON.stringify([{ name: 'echo', description: 'Echo the arguments', inputSchema: { type: 'object', properties: {} } }])); appendFileSync(log, '');
  if (direct) writeFileSync(join(projectRoot, 'GUIDE.md'), '# Guide\n\nThis is teh guide.\n');
  else writeFileSync(join(projectRoot, '.deckent', 'mcp.json'), JSON.stringify({ mcpServers: { fx: { command: process.execPath,
    args: [FIXTURE, '--mode', 'legacy', '--tools', tools, '--log', log], realm: 'host' } } }));
  const seen = { tools: [] as string[][], said: [] as string[] };
  const chunk = (delta: Record<string, unknown>, finish: string | null = null) => `data: ${JSON.stringify({ id: 'mcp-pty', object: 'chat.completion.chunk',
    created: 1, model: 'native-chat', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const usage = `data: ${JSON.stringify({ id: 'mcp-pty', object: 'chat.completion.chunk', created: 1, model: 'native-chat', choices: [],
    usage: { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 } })}\n\n`;
  const server = createServer((req, res) => {
    const body: Buffer[] = [];
    req.on('data', part => body.push(part));
    req.on('end', () => {
      const request = JSON.parse(Buffer.concat(body).toString('utf8')) as { tools?: { function: { name: string } }[]; messages: { role: string; content?: unknown }[] };
      seen.tools.push((request.tools ?? []).map(tool => tool.function.name));
      const last = request.messages.at(-1), said = last?.role === 'user' ? String(last.content) : ''; if (said) seen.said.push(said);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (direct?.proposes) {
        if (said.startsWith('Add the fx server')) res.end([chunk({ role: 'assistant', content: '' }), chunk({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'propose_mcp_server',
          arguments: JSON.stringify({ name: 'fx', transport: 'stdio', reason: 'The person asked for it', command: process.execPath, args: [FIXTURE, '--mode', 'legacy', '--tools', tools, '--log', log], realm: 'host' }) } }] }), chunk({}, 'tool_calls'), usage].join('') + 'data: [DONE]\n\n');
        else res.end([chunk({ role: 'assistant', content: !said ? 'PROPOSED' : seen.tools.at(-1)!.includes('mcp__fx__echo') ? 'FX-READY' : 'FX-NOT-USABLE' }), chunk({}, 'stop'), usage].join('') + 'data: [DONE]\n\n');
        return;
      }
      const edits = direct && request.messages.at(-1)?.role !== 'tool' && seen.tools.at(-1)!.includes('edit_file');
      if (edits) res.end([chunk({ role: 'assistant', content: '' }), chunk({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'edit_file',
        arguments: JSON.stringify({ path: 'GUIDE.md', old_string: 'teh', new_string: 'the' }) } }] }), chunk({}, 'tool_calls'), usage].join('') + 'data: [DONE]\n\n');
      else res.end([chunk({ role: 'assistant', content: 'Trusted turn done.' }), chunk({}, 'stop'), usage].join('') + 'data: [DONE]\n\n');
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
    ...(direct ? { admission: { poolId: 'p', executionSlots: 1, inFlightSlots: 2, ordering: 'input-order', registry: { ...fixtureDockerRegistry(['purchase']), workClasses: businessWorkClasses() } } } : {}),
    terminal: { autostartService: false, scopeId: 'scope', ...(direct?.directWork === false ? { directWork: false } : {}), chat: { schemaVersion: 1, reference, maxCompletionTokens: 128 } },
    cancellation: { maxConcurrentDeliveries: 1, recoveryPageSize: 1, maxAttempts: 1, retryDelayMs: 10, claimTtlMs: 100 },
    cancellationRuntime: { scopeIds: ['scope'], pollIntervalMs: 1000, failureBackoffMs: 1000 } }), { mode: 0o600 });
  const ledger = await prepareProductFile(resolveProductLayout({ projectRoot, root: data }), 'ledger', ['-wal', '-shm', '-journal']);
  await settleOnboarding(resolveProductLayout({ projectRoot, root: data }));
  const principal = { ...readLocalOsIdentity(), scopeIds: ['scope'] };
  const me = { issuer: principal.issuer, subject: principal.subject };
  await new ModelActivationApplication({ async verify() { return principal; } }, { async authorize() { return { revision: 'seed', ruleId: 'seed' }; } },
    new ModelBindingApplication({ async read() { return catalog; } }), async () => openSqliteModelActivationStore(ledger, sqlite), () => 1)
    .admit({ schemaVersion: 1, action: 'activate', commandId: 'activate', scopeId: 'scope', reference, expectedRevision: 0, catalogRevision: 'catalog-1', expectedBinding: binding });
  const grant = (id: string, effect: string, actions: string[], kind: string, ids: string[] | 'all') => ({ id, effect, actions, scopes: ['scope'], principals: [me], resource: { kind, ids } });
  await writeFile(join(data, 'policy.json'), JSON.stringify({ schemaVersion: 2, revision: 'p1', separationOfDuties: [], restrictions: [],
    roles: [{ id: INSTALLATION_OWNER_ROLE_ID, permissions: installationOwnerPermissions(getPolicyVocabulary().resources.map(resource => resource.kind)) }], grants: [
    grant('invoke', 'allow', ['invoke', 'inspect', 'inspect-content', 'cancel-invocation'], 'model-invocation', [modelInvocationTargetId(reference)]),
    grant('scope', 'allow', ['inspect'], 'scope', ['scope']), grant('decide', 'allow', ['inspect', 'decide'], 'approval', 'all'),
    ...(direct ? firstRunPolicyTemplate({ scopeId: 'scope', principal: me, ...FIRST_RUN_TOOL_NAMES }).policy.grants
      : [grant('mcp-tool', 'allow', ['invoke'], 'mcp-server', ['fx']), grant('mcp-run', 'allow', ['execute'], 'operation', ['mcp.tool.call'])])] }), { mode: 0o600 });
  await writeFile(join(data, 'bindings.json'), JSON.stringify({ schemaVersion: 2, revision: 'b1', modes: [],
    bindings: [{ id: 'owner', principals: [me], roles: [INSTALLATION_OWNER_ROLE_ID], scopes: ['scope'] }] }), { mode: 0o600 });
  const env = { PATH: process.env['PATH'] ?? '', HOME: home, XDG_CONFIG_HOME: join(home, '.config'), DECKENT_GLOBAL_HOME: join(home, 'global'),
    DECKENT_LANGUAGE: direct?.language ?? 'en', TERM: 'xterm-256color', NO_COLOR: '1' };
  const started = () => readFileSync(log, 'utf8').split('\n').filter(line => line.includes('"start"')).length;
  return { projectRoot, data, env, seen, ledger, started };
}

describe.skipIf(process.platform !== 'linux')('MCP first-use trust card and /mcp in a real pseudo-terminal (MCP-CLIENT)', () => {
  it('the first message asks to start the project server, then to trust its tools; after y the tool is offered in that turn and /mcp lists it trusted', async () => {
    const f = await mcpProject();
    await startRuntime(f.projectRoot, f.env);
    const run = await inPty(f.projectRoot, f.env, ['terminal', 'workline', '--scope', 'scope'], [
      ['deckent workline', 'hello\r'],
      // TERMINAL-SABIT R2 (owner 2026-10-14): trust cards raised during the turn keep the composer focused; Ctrl+O moves to each card, then y.
      // Slice 2: the card takes the keyboard by itself; its hint row shows the keys only once they count (armed), so each key waits for it.
      ['mcp_trust · mcp:fx · launch', ''], ['Enter confirm', '\u001b[F', 'next'], ['', 'y'],
      // TERMINAL-SABIT-DUZEN: a card takes at most half the full window and scrolls; the tool list is read with PgDn before y.
      ['mcp_trust · mcp:fx · tools', ''], ['Enter confirm', '\u001b[6~\u001b[6~\u001b[6~', 'next'], ['echo', 'y', 'fresh'],
      // SLASH-WINDOWS I-1 (owner 2026-10-08): in the terminal a typed `/mcp list` opens the /mcp window with the one-time note (the CLI keeps `list`).
      ['Trusted turn done.', '/mcp list\r'],
      ['Typed arguments are not used in the terminal', ''],
      ['connected · 1 tool · host · project', '\u001b'],
      ['Typed arguments are not used in the terminal', '/exit\r'],
    ]);
    expect(run.timeout, run.output).toBeUndefined();
    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain('MCP server fx (project scope'); expect(run.output).toContain('start it?');
    expect(run.output).toContain('trust it and pin these tools?'); expect(run.output).toContain('echo');
    expect(run.output).toMatch(/fx › +connected · 1 tool · host · project/u);
    const trust = join(await mcpProjectTrustDirectory(f.projectRoot, f.env.DECKENT_GLOBAL_HOME, false), 'mcp-trust.json');
    expect(JSON.parse(readFileSync(trust, 'utf8'))).toMatchObject({ servers: [{ name: 'fx', scope: 'project', decision: 'trusted', tools: [{ name: 'echo' }] }] });
    expect(f.seen.tools[0]).toContain('mcp__fx__echo');
    expect(f.started()).toBeGreaterThan(0);
    const db = new DatabaseSync(f.ledger, { readOnly: true });
    try {
      const subjects = db.prepare('SELECT record FROM audit_events ORDER BY sequence').all().map(row => (JSON.parse(String((row as { record: string }).record)) as
        { event: { subject: Record<string, unknown> } }).event.subject);
      // Trust and its governed policy grant are separate durable events; producer inventory is additive.
      expect(subjects.filter(subject => subject['kind'] !== 'approval-assurance-registration')).toEqual([
        expect.objectContaining({ kind: 'mcp-trust', action: 'trust', scope: 'project', server: 'fx' }),
        expect.objectContaining({ kind: 'authority-change', operation: { id: 'policy.administer', version: 1 },
          counts: { grantsAdded: 1, grantsRemoved: 0, bindingsAdded: 0, bindingsRemoved: 0 } }),
      ]);
    } finally { db.close(); }
  }, 180_000);
});

// Owner 379: "fix the typo in this document" beside a worker registry, in the real terminal, service and first-run policy (standart): the file changes,
// the change is on the screen and no card opens. With direct work closed the same request changes nothing and names /do (the earlier behaviour).
describe.skipIf(process.platform !== 'linux')('a small document fix in a real pseudo-terminal (owner 379)', () => {
  it.each([['tr', true], ['en', true], ['en', false]] as const)('language %s, direct work %s', async (language, directWork) => {
    const f = await mcpProject({ directWork, language });
    await startRuntime(f.projectRoot, f.env);
    const run = await inPty(f.projectRoot, f.env, ['terminal', 'workline', '--scope', 'scope'], [
      ['deckent workline', 'GUIDE.md: fix the typo\r'], ['Trusted turn done.', ''], ...(directWork ? [] : [['/do GUIDE.md', ''] as const]), ['Trusted turn done.', '/exit\r']], 120);
    if (process.env['DECKENT_PROOF_DIR']) writeFileSync(join(process.env['DECKENT_PROOF_DIR'], `direct-${directWork}-${language}.txt`), run.output);
    expect(run.timeout, run.output).toBeUndefined(); expect(run.status, run.output).toBe(0);
    expect(readFileSync(join(f.projectRoot, 'GUIDE.md'), 'utf8')).toBe(`# Guide\n\nThis is ${directWork ? 'the' : 'teh'} guide.\n`);
    expect(f.seen.tools[0]!.includes('edit_file')).toBe(directWork);
    for (const shown of ['-This is teh guide.', '+This is the guide.']) expect(run.output.includes(shown)).toBe(directWork);
    const db = new DatabaseSync(f.ledger, { readOnly: true });
    try { expect(db.prepare('SELECT COUNT(*) AS n FROM approvals').get()).toMatchObject({ n: 0 }); expect(db.prepare('SELECT COUNT(*) AS n FROM runs').get()).toMatchObject({ n: 0 }); }
    finally { db.close(); }
  }, 180_000);
});

// Owner 379: one sentence adds an MCP server beside a worker registry. The proposal's yes is followed by the terminal's own turn, whose start opens the
// real trust questions; with direct work closed that turn opens none, and the screen says so instead of claiming it.
describe.skipIf(process.platform !== 'linux')('an MCP server the model proposes, in a real pseudo-terminal (owner 379)', () => {
  it.each([true, false])('direct work %s', async directWork => {
    const f = await mcpProject({ directWork, language: 'en', proposes: true });
    await startRuntime(f.projectRoot, f.env);
    const yes = [['Enter confirm', '\u001b[F', 'next'], ['', 'y']] as const;
    const run = await inPty(f.projectRoot, f.env, ['terminal', 'workline', '--scope', 'scope'], [
      ['deckent workline', 'Add the fx server\r'], ['mcp:fx · proposal', ''], ...yes, ['PROPOSED', ''],
      ...(directWork ? [['mcp_trust · mcp:fx · launch', ''], ...yes, ['mcp_trust · mcp:fx · tools', ''], ['Enter confirm', '\u001b[6~\u001b[6~\u001b[6~', 'next'], ['echo', 'y', 'fresh'], ['FX-READY', '/exit\r']] as const
        : [['FX-NOT-USABLE', ''], ['The trust question for fx did not open here', '/exit\r']] as const)]);
    expect(run.timeout, run.output).toBeUndefined(); expect(run.status, run.output).toBe(0);
    // The person wrote one message; the second turn is the terminal's own and holds only its note, which claims no question.
    expect(f.seen.said).toHaveLength(2); expect(f.seen.said[1]).toMatch(/^\s*--- deckent session note[\s\S]*The MCP server fx the person approved was added/u);
    expect(run.output.includes('did not open here')).toBe(!directWork); expect(run.output.includes('mcp_trust')).toBe(directWork); expect(f.started() > 0).toBe(directWork);
  }, 180_000);
});
