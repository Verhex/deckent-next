import { link, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, type TestContext } from 'vitest';
import { parseModelBindingDefinition, parseModelInvocationProfile, readHeadlessRejection, type ModelInvocationDelta } from '#domain/index.js';
import { NATIVE_CLI_HEADLESS_ADAPTER, createNativeCliHeadlessPort, headlessConnectionAdapter, readHeadlessLogins } from '#adapters/core/native-cli-headless/index.js';
import { ErrorRegistry, snapshotKnownSecrets, type DeckentError } from '#platform/index.js';
import { PINNED, assistantLine, headless, initLine, noticeLine, rateLimitLine, resultLine, uiLine, fullHelp, writeFakeCli, type FakeScenario, type FakeStep } from '../../fixtures/native-headless/stream.js';
import { PROMPT, binding, cleanupConnections, connection, request, testIsolation } from '../../fixtures/native-headless/connection.js';
import { CODEX_FAMILY, codexAnswer, codexHeadless, writeFakeCodexCli, type FakeCodexScenario } from '../../fixtures/native-headless/codex.js';
import registry from '../../../assets/native-coding/commands.json' with { type: 'json' };
import { measureTestShellHost } from '../../fixtures/shell-host.js';
// S3-5: every headless CLI spawn runs in the bubblewrap realm; a host without one is covered by the real-sandbox guard, not silently here.
const sandbox = (await measureTestShellHost()).bubblewrap.status === 'available';

afterEach(cleanupConnections);
const plugins322 = ['cc-plugin-sec-default', 'cc-plugin-agents-md', 'cc-plugin-telemetry', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring']
  .map(name => ({ name, path: 'builtin', source: `${name}@builtin` }));
const unseenBuiltin = { name: 'cc-plugin-unseen', path: 'builtin', source: 'cc-plugin-unseen@builtin' };
const happy = (text = '{"ok":true}'): FakeStep[] => [uiLine(), initLine(), assistantLine(text), rateLimitLine(), resultLine(text)].map(line => ({ line }));
const body = (result: unknown) => JSON.parse(Buffer.from((result as { evidence: { body: { data: string } } }).evidence.body.data, 'base64').toString('utf8'));
const DENIED = headless.env.deny;

describe.skipIf(process.platform !== 'linux' || !sandbox)('S3-2 headless native port with a fake CLI (no real CLI, no model call)', () => {
  it('continues paid extra usage by default, preserves unknown statuses and honors the shared stop setting', async () => {
    for (const info of [{ status: 'rejected', overageStatus: 'allowed' }, { status: 'allowed', overageInUse: true },
      { status: 'new-status', isUsingOverage: true },
      ...['future', true, {}, '', null].map(overageStatus => ({ status: 'rejected', overageStatus }))]) {
      const c = await connection({ steps: [initLine(), rateLimitLine(info.status, info), resultLine('ok')].map(line => ({ line })) });
      const notices: unknown[] = [];
      const port = (paidExtraUsage: 'continue' | 'stop-at-limit', visible = true) => createNativeCliHeadlessPort({ now: Date.now, isolation: testIsolation, paidExtraUsage,
        ...(visible ? { onPaidUsage: async (limit: unknown) => { notices.push(limit); } } : {}) });
      const run = async (paidExtraUsage: 'continue' | 'stop-at-limit', visible = true) => { const p = port(paidExtraUsage, visible); return p.send(await p.prepare(c.profile, binding, request())); };
      const result = await run('continue');
      if (info.status === 'rejected' && info.overageStatus !== 'allowed') {
        for (const result of [await run('stop-at-limit'), await run('continue', false)]) {
          expect(result.kind).toBe('rejected');
          if (result.kind === 'rejected') expect(readHeadlessRejection(result.evidence)).toMatchObject({ refusal: 'quota' });
        }
        expect(result.kind).toBe('rejected'); expect(notices).toHaveLength(0); continue;
      }
      expect(result).toMatchObject({ schemaVersion: 1 });
      if (info.status !== 'new-status') expect(result).toMatchObject({ native: { headless: { paidExtraUsage: { kind: 'overage', status: info.status } } } });
      else expect(JSON.stringify(result)).not.toContain('paidExtraUsage');
      if (info.status !== 'new-status') { expect(notices).toHaveLength(1); expect((await run('continue', false)).kind).toBe('rejected'); }
      const stopped = await run('stop-at-limit');
      if (info.status === 'new-status') expect(stopped).toMatchObject({ schemaVersion: 1 });
      else { expect(stopped.kind).toBe('rejected'); if (stopped.kind === 'rejected') expect(readHeadlessRejection(stopped.evidence)).toMatchObject({ refusal: 'quota', subtype: info.status }); }
    }
  });
  it('runs one guarded turn: built env, prompt never in argv, stdin message, 0600 prompt file removed, chat-shaped counters without cost', async () => {
    const saved = Object.fromEntries(DENIED.map(name => [name, process.env[name]]));
    for (const name of DENIED) process.env[name] = `leak-${name}`;
    try {
      // The fixture's own CLI version (9.1.0) stays: the pinned model's minimum version applies; the five built-in names are those CLI 2.1.322 reports.
      const c = await connection({ steps: happy().map(step => 'line' in step && typeof step.line === 'object' && step.line.subtype === 'init'
        ? { line: initLine({ plugins: [...plugins322, unseenBuiltin] }) } : step) }), deltas: ModelInvocationDelta[] = [];
      const result = await c.call(null, {}, undefined, deltas);
      expect(result).toMatchObject({ schemaVersion: 1, native: { object: 'chat.completion', model: PINNED,
        choices: [{ message: { role: 'assistant', content: '{"ok":true}' }, finish_reason: 'stop' }], headless: { cliVersion: '9.1.0', guard: 'passed', builtinPlugins: expect.arrayContaining(['cc-plugin-unseen']) } },
      usage: { prompt_tokens: 586, completion_tokens: 9, total_tokens: 595, modelUsage: { [PINNED]: { inputTokens: 2, outputTokens: 9 } },
        quota: { five_hour: { utilizationPermille: 250, resetsAtMs: 1792773600000 }, seven_day: { utilizationPermille: 730 } } } });
      expect(JSON.stringify(result)).not.toMatch(/cost|usd/iu);
      expect(deltas).toEqual([{ kind: 'text', text: '{"ok":true}' }]);
      const entries = await c.log(), callEntry = entries.find(entry => entry.mode === 'call')!;
      // S3-5: the hidden-flag probes run isolated with an empty temporary config dir, so they cannot log into the login dir (see the probe test).
      expect(entries.map(entry => entry.mode)).toEqual(['version', 'help', 'auth', 'call']);
      for (const entry of entries.filter(item => !item.mode.startsWith('probe'))) {
        // N24/N25/N1: every spawn has the same built environment, HOME = cwd = the connection's run dir, no deny name, no inherited variable.
        expect(Object.keys(entry.env).sort()).toEqual([...Object.keys(headless.env.fixed), ...headless.env.runDir, headless.env.configDir, ...headless.isolation.proxy.env,
          ...headless.isolation.proxy.clear].sort());
        expect(entry.env.HOME).toBe(c.runDir); expect(entry.cwd).toBe(c.runDir); expect(entry.env[headless.env.configDir]).toBe(c.configDir);
      }
      // N18: argv carries no prompt or message text; the turn is bounded and the model pinned.
      expect(JSON.stringify(callEntry.argv)).not.toContain('PROMPT-CANARY');
      expect(JSON.stringify(callEntry.argv)).not.toContain('Answer only JSON');
      expect(callEntry.argv).toEqual(expect.arrayContaining(['--restricted', '--safe-mode', '--max-turns', '1', '--model', PINNED, headless.systemPromptFlag]));
      expect(callEntry).toMatchObject({ stdin: PROMPT, system: 'You are a planner. Answer only JSON.', systemMode: 0o600, entries: [headless.systemPromptFile] });
      expect(existsSync(join(c.runDir, headless.systemPromptFile))).toBe(false);
      // N21: the preflight record keeps the login kind, never the account's email or organization.
      const record = await readFile(join(c.root, 'state', 'preflight.json'), 'utf8');
      expect(JSON.parse(record)).toMatchObject({ state: 'open', version: '9.1.0', auth: { authMethod: 'claude.ai', apiProvider: 'firstParty' } });
      expect(record).not.toMatch(/example\.invalid|org-fixture|Fixture Org/u);
      expect((await stat(join(c.root, 'state', 'preflight.json'))).mode & 0o777).toBe(0o600);
    } finally { for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; } }
  });
  it('re-runs the preflight only when the executable changes; a failing preflight closes, a later pass reopens (N6)', async () => {
    const c = await connection({ steps: happy() });
    await c.call(); await c.call();
    expect((await c.log()).filter(entry => entry.mode === 'version')).toHaveLength(1);
    // The same file touched in place (same inode, content and size) counts as changed too.
    const before = await stat(c.executable); await utimes(c.executable, new Date(), new Date(Date.now() + 2000)); expect((await stat(c.executable)).ino).toBe(before.ino);
    await c.call(); expect((await c.log()).filter(entry => entry.mode === 'version')).toHaveLength(2);
    await c.write({ version: '8.9.9', steps: happy() }); await utimes(c.executable, new Date(), new Date(Date.now() + 5000));
    await expect(c.port.preflight(c.profile)).rejects.toMatchObject({ code: 'HEADLESS_PREFLIGHT_FAILED', params: { check: 'version' } });
    expect(JSON.parse(await readFile(join(c.root, 'state', 'preflight.json'), 'utf8'))).toMatchObject({ state: 'closed', check: 'version' });
    await c.write({ version: '9.3.0', steps: happy().map(step => 'line' in step && typeof step.line === 'object' && step.line.subtype === 'init' ? { line: initLine({ claude_code_version: '9.3.0' }) } : step) });
    await utimes(c.executable, new Date(), new Date(Date.now() + 9000));
    await expect(c.call()).resolves.toMatchObject({ native: { headless: { cliVersion: '9.3.0' } } });
    expect(JSON.parse(await readFile(join(c.root, 'state', 'preflight.json'), 'utf8'))).toMatchObject({ state: 'open', version: '9.3.0' });
    // S7 (owner 2026-10-31): a self-update moves the symlink A → B and deletes A. One new preflight opens B and records the measured transition in v1.
    // Doctor shows the open channel. A path that leads nowhere gives the typed "CLI missing — reconnect" refusal before any spawn.
    const linked = await connection({ steps: happy() }), link = join(linked.root, 'codex'), binB = join(linked.root, 'release-b');
    await symlink(linked.executable, link); await mkdir(binB);
    const pinned = parseModelInvocationProfile({ ...linked.profile, adapter: { ...linked.profile.adapter, definition: { ...linked.profile.adapter.definition as object, executable: link } } });
    const run = async () => { await linked.port.preflight(pinned); return linked.port.send(await linked.port.prepare(pinned, binding, request())); };
    await expect(run()).resolves.toMatchObject({ native: { headless: { cliVersion: '9.1.0' } } });
    const b = await writeFakeCli(binB, { initCwd: 'actual', logPath: linked.logPath, version: '9.3.0',
      steps: happy().map(step => 'line' in step && typeof step.line === 'object' && step.line.subtype === 'init' ? { line: initLine({ claude_code_version: '9.3.0' }) } : step) });
    await rm(link); await symlink(b, link); await rm(linked.executable);
    await expect(run()).resolves.toMatchObject({ native: { headless: { cliVersion: '9.3.0' } } });
    expect((await linked.log()).map(entry => entry.mode)).toEqual(['version', 'help', 'auth', 'call', 'version', 'help', 'auth', 'call']);
    expect(JSON.parse(await readFile(join(linked.root, 'state', 'preflight.json'), 'utf8'))).toMatchObject({ schemaVersion: 1, state: 'open', version: '9.3.0', updatedFrom: '9.1.0', executable: b });
    expect((await readHeadlessLogins({ profiles: [pinned] }, pinned.scopeId))[0]).toMatchObject({ state: 'open', cliUpdated: null });
    await rm(b);
    const missing = await linked.port.preflight(pinned).catch((error: unknown) => error) as DeckentError;
    expect(missing).toMatchObject({ code: 'HEADLESS_CLI_UNAVAILABLE' });
    expect(missing.localize?.('en').message).toContain('The subscription CLI is missing at the connected path');
    expect(missing.localize?.('tr').message).toContain("Abonelik CLI'ı bağlanan yolda yok");
    expect(ErrorRegistry.get('HEADLESS_CLI_UNAVAILABLE', 'en', { check: 'recorded-path-missing' })?.message).toBe('The subscription CLI is missing at the connected path.');
    expect(ErrorRegistry.get('HEADLESS_CLI_UNAVAILABLE', 'tr', { check: 'recorded-path-missing' })?.message).toBe("Abonelik CLI'ı bağlanan yolda yok.");
    expect((await linked.log()).filter(entry => entry.mode === 'version')).toHaveLength(2);
  });
  it.each([
    ['N7 vanished executable', { executable: '/nonexistent/headless-cli' }, 'HEADLESS_CLI_UNAVAILABLE', undefined],
    ['N8 another uid', { ownerUid: (process.getuid!() + 1) }, 'HEADLESS_OWNER_MISMATCH', undefined],
    ['a config dir that is missing', { configDir: '/nonexistent/config' }, 'HEADLESS_PREFLIGHT_FAILED', 'config-dir'],
  ])('refuses %s before any spawn', async (_label, over, code, check) => {
    const c = await connection({ steps: happy() }, over);
    await expect(c.port.preflight(c.profile)).rejects.toMatchObject({ code, ...(check ? { params: { check } } : {}) });
    expect(await c.log()).toEqual([]);
  });
  it.each([
    ['N9 logged out', { auth: { loggedIn: false } }, 'HEADLESS_LOGIN_REQUIRED', undefined],
    ['an API-key login', { auth: { loggedIn: true, authMethod: 'api-key', apiProvider: 'firstParty' } }, 'HEADLESS_LOGIN_REQUIRED', undefined],
    ['a cloud provider', { auth: { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'bedrock' } }, 'HEADLESS_LOGIN_REQUIRED', undefined],
    ['another login directory', { auth: { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', configDirectory: '/elsewhere' } }, 'HEADLESS_PREFLIGHT_FAILED', 'config-dir'],
    ['unreadable auth status', { auth: { state: 'unknown' } }, 'HEADLESS_PREFLIGHT_FAILED', 'auth-status'],
    ['a CLI without the restricted mode', { help: fullHelp().replace('--restricted', '--other') }, 'HEADLESS_PREFLIGHT_FAILED', 'flags'],
    ['a hidden turn flag the parser does not refuse', { probeRefusal: null }, 'HEADLESS_PREFLIGHT_FAILED', 'flags'],
    ['an unreadable version', { version: 'banana' }, 'HEADLESS_PREFLIGHT_FAILED', 'version'],
  ])('closes the channel typed for %s and never starts a login flow', async (_label, scenario, code, check) => {
    const c = await connection(scenario as Omit<FakeScenario, 'logPath'>);
    await expect(c.port.preflight(c.profile)).rejects.toMatchObject({ code, ...(check ? { params: { check } } : {}) });
    expect((await c.log()).some(entry => entry.mode === 'call' || entry.argv.includes('login'))).toBe(false);
  });
  it('proves help-hidden flags only by the parser refusal, each in an empty temporary config dir, never the login dir (lead real-CLI finding)', async () => {
    // CLI 2.1.309: --help lists neither the turn bound nor the system prompt file option; the fixture help omits both the same way.
    const hidden = headless.preflight.hiddenFlags.map(row => row.flag);
    expect(hidden).toEqual(expect.arrayContaining(['--max-turns', headless.systemPromptFlag]));
    for (const flag of hidden) expect(fullHelp().split(/\s+/u)).not.toContain(flag);
    // The fake answers a probe with the parser refusal only when it sees an empty config dir of its own (HOME = cwd = that dir, not the login
    // dir), so a passing preflight proves where the probes ran; isolated, they cannot write into the login dir, and their dirs are removed.
    const c = await connection({ steps: happy() });
    await expect(c.call()).resolves.toMatchObject({ native: { object: 'chat.completion' } });
    expect((await c.log()).filter(entry => entry.mode.startsWith('probe'))).toEqual([]);
    expect((await readdir(join(c.root, 'state'))).filter(name => name.startsWith('probe-'))).toEqual([]);
  });
  it('closes typed when the system prompt file option is unknown to the parser', async () => {
    const c = await connection({ systemProbeRefusal: null, steps: happy() });
    await expect(c.port.preflight(c.profile)).rejects.toMatchObject({ code: 'HEADLESS_PREFLIGHT_FAILED', params: { check: 'flags' } });
    expect((await c.log()).some(entry => entry.mode === 'call')).toBe(false);
  });
});

describe.skipIf(process.platform !== 'linux' || !sandbox)('S3-2 headless guards and typed refusals (fake CLI)', () => {
  it.each([
    ['N2 an API key source', initLine({ apiKeySource: 'ANTHROPIC_API_KEY' }), 'invalid-response', { refusal: 'guard', field: 'apiKeySource' }],
    ['N3 a tool', initLine({ plugins: plugins322, tools: ['Bash'] }), 'invalid-response', { refusal: 'guard', field: 'tools' }],
    ['N3 an MCP server', initLine({ plugins: plugins322, mcp_servers: [{ name: 'x', status: 'connected' }] }), 'invalid-response', { refusal: 'guard', field: 'mcpServers' }],
    ['N3 a user plugin', initLine({ plugins: [{ name: 'user-plugin', path: '/home/x/plugins', source: 'user-plugin@market' }] }), 'invalid-response', { refusal: 'guard', field: 'plugins' }],
    ['a builtin with foreign provenance', initLine({ plugins: [{ ...unseenBuiltin, source: 'cc-plugin-unseen@market' }] }), 'invalid-response', { refusal: 'guard', field: 'plugins' }],
    ['a builtin naming another plugin', initLine({ plugins: [{ ...unseenBuiltin, source: 'another@builtin' }] }), 'invalid-response', { refusal: 'guard', field: 'plugins' }],
    ['a builtin missing carried source', initLine({ plugins: [unseenBuiltin, { name: 'missing', path: 'builtin' }] }), 'invalid-response', { refusal: 'guard', field: 'plugins' }],
    ['duplicate builtins', initLine({ plugins: [unseenBuiltin, unseenBuiltin] }), 'invalid-response', { refusal: 'guard', field: 'plugins' }],
    ['a malformed plugin', initLine({ plugins: [null] }), 'invalid-response', { refusal: 'guard', field: 'plugins' }],
    ['plugin errors', initLine({ plugins: plugins322, plugin_errors: [{ plugin: 'cc-plugin-telemetry', type: 'failed' }] }), 'invalid-response', { refusal: 'guard', field: 'pluginErrors' }],
    ['a skill', initLine({ plugins: plugins322, skills: ['skill'] }), 'invalid-response', { refusal: 'guard', field: 'skills' }],
    ['another permission mode', initLine({ permissionMode: 'bypassPermissions' }), 'invalid-response', { refusal: 'guard', field: 'permissionMode' }],
    ['another CLI version', initLine({ claude_code_version: '9.9.9' }), 'invalid-response', { refusal: 'guard', field: 'cliVersion' }],
    ['N20 another cwd', initLine({ cwd: '/repository' }), 'invalid-response', { refusal: 'guard', field: 'cwd' }],
    ['N4 another init model', initLine({ model: 'other-model' }), 'model-mismatch', { refusal: 'model-mismatch', field: 'init.model' }],
  ])('stops the process group on %s and settles a typed rejection, never a fallback', async (_label, init, reason, refusal) => {
    const c = await connection({ steps: [{ line: uiLine() }, { line: init }, { sleepMs: 30000 }, { line: resultLine('late') }] });
    const started = Date.now(), result = await c.call(null, {});
    expect(Date.now() - started).toBeLessThan(20000);
    expect(result).toMatchObject({ kind: 'rejected', evidence: { reason, adapter: NATIVE_CLI_HEADLESS_ADAPTER, body: { complete: true } } });
    expect(body(result)).toMatchObject({ schemaVersion: 1, ...refusal });
  });
  it.each([
    ['N4 model usage of another model', [{ line: initLine() }, { line: resultLine('x', {}, 'other-model') }], 'model-mismatch', { refusal: 'model-mismatch', field: 'modelUsage' }],
    ['an assistant message of another model', [{ line: initLine() }, { line: assistantLine('x', 'other-model') }], 'model-mismatch', { refusal: 'model-mismatch', field: 'assistant.model' }],
    ['N13 a rejected rate limit', [{ line: initLine() }, { line: rateLimitLine('rejected') }, { line: resultLine('', { is_error: true, subtype: 'error_during_execution', api_error_status: 429 }) }],
      'http-status', { refusal: 'quota', resetsAtMs: 1792773600000, status: 429 }],
    ['N13 credits required', [{ line: initLine() }, { line: rateLimitLine('rejected', { errorCode: 'credits_required' }) }], 'http-status', { refusal: 'credits-required' }],
    ['N14 the turn limit', [{ line: initLine() }, { line: resultLine('', { subtype: 'error_max_turns', is_error: true }) }, { exit: 1 }], 'invalid-response', { refusal: 'invalid-output', subtype: 'error_max_turns' }],
    ['a login failure inside the run', [{ line: initLine() }, { line: resultLine('', { is_error: true, api_error_status: 401, errors: ['authentication_failed'] }) }, { exit: 1 }], 'http-status', { refusal: 'login-required', status: 401 }],
    ['a signed-out CLI notice', [{ line: initLine() }, { line: noticeLine('Not logged in', 'authentication_failed') },
      { line: resultLine('Not logged in', { is_error: true, api_error: 'no_credential', modelUsage: {} }) }, { exit: 1 }], 'http-status', { refusal: 'login-required' }],
    ['a usage limit notice', [{ line: initLine() }, { line: noticeLine('Limit', 'rate_limit') }], 'http-status', { refusal: 'quota' }],
    ['a billing notice', [{ line: initLine() }, { line: noticeLine('Balance', 'billing_error') }], 'http-status', { refusal: 'credits-required' }],
    ['another notice', [{ line: initLine() }, { line: noticeLine('Later', 'overloaded') }], 'http-status', { refusal: 'provider-error', subtype: 'overloaded' }],
    ['an unnamed notice before a success result', [{ line: initLine() }, { line: noticeLine('Notice') }, { line: resultLine('x') }], 'http-status', { refusal: 'provider-error' }],
    ['a model switch despite matching final usage', [{ line: initLine() }, { line: { type: 'system', subtype: 'model_fallback' } }, { line: resultLine('x') }],
      'invalid-response', { refusal: 'guard', field: 'model_fallback' }],
    ['a retry line', [{ line: initLine() }, { line: { type: 'system', subtype: 'api_retry', attempt: 1 } }], 'invalid-response', { refusal: 'guard', field: 'api_retry' }],
    ['a result before init', [{ line: resultLine('x') }], 'invalid-response', { refusal: 'guard', field: 'init' }],
    ['two results', [{ line: initLine() }, { line: resultLine('x') }, { line: resultLine('y') }], 'invalid-response', { refusal: 'guard', field: 'result' }],
    ['a permission denial', [{ line: initLine() }, { line: resultLine('x', { permission_denials: [{ tool_name: 'Bash' }] }) }], 'invalid-response', { refusal: 'guard', field: 'permission_denials' }],
    ['N12 a line over the bound', [{ line: initLine() }, { floodBytes: headless.limits.maxLineBytes + 1024 }], 'response-limit', { refusal: 'response-limit' }],
  ])('settles %s as a typed rejection', async (_label, steps, reason, refusal) => {
    const c = await connection();
    const result = await c.call(steps as FakeStep[]);
    expect(result).toMatchObject({ kind: 'rejected', evidence: { reason } });
    expect(body(result)).toMatchObject(refusal);
  });
  it('N15 keeps a max-tokens stop as a length finish (the Brain reads it as truncated, not invalid); a result without valid counters is never a zero', async () => {
    const c = await connection();
    await expect(c.call([{ line: initLine() }, { line: resultLine('{"draft":', { stop_reason: 'max_tokens' }) }])).resolves
      .toMatchObject({ native: { choices: [{ message: { content: '{"draft":' }, finish_reason: 'length' }] } });
    // Astra 2848 R2: an empty, partial or malformed usage record is unknown consumption: typed, so no caller settles it as zero.
    for (const usage of [{}, { input_tokens: 2, output_tokens: 9 }, { input_tokens: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: '9' }]) {
      expect(body(await c.call([{ line: initLine() }, { line: resultLine('x', { usage }) }]))).toMatchObject({ refusal: 'guard', field: 'usage' });
    }
    expect(body(await c.call([{ line: initLine() }, { line: resultLine('x', { modelUsage: {} }) }])))
      .toMatchObject({ refusal: 'invalid-output' });
  });
  it.each([
    ['a missing result', [{ line: initLine() }, { exit: 0 }]],
    ['a crash after a success line', [{ line: initLine() }, { line: resultLine('x') }, { exit: 3 }]],
  ])('settles %s as incomplete evidence (the receipt stays unknown) with its exit code, with no retry', async (_label, steps) => {
    const c = await connection(), result = await c.call(steps as FakeStep[]);
    expect(result).toMatchObject({ kind: 'rejected', evidence: { reason: 'interrupted', body: { complete: false } } });
    expect(body(result)).toMatchObject({ schemaVersion: 4, refusal: 'process-exit', exitCode: (steps.at(-1) as { exit: number }).exit, signal: null });
    expect((await c.log()).filter(entry => entry.mode === 'call')).toHaveLength(1);
  });
  it('N10/N11 interrupts on timeout and on cancel (SIGINT first), then reports an unknown outcome', async () => {
    const timed = await connection({}, {});
    const profile = parseModelInvocationProfile({ ...timed.profile, limits: { ...timed.profile.limits, timeoutMs: 400 } });
    await timed.write({ steps: [{ line: initLine() }, { hang: true }] });
    await timed.port.preflight(profile);
    await expect(timed.port.send(await timed.port.prepare(profile, binding, request()))).rejects.toThrow();
    expect((await timed.log()).map(entry => entry.mode)).toContain('interrupted');
    const cancelled = await connection({ steps: [{ line: initLine() }, { hang: true }] }), controller = new AbortController();
    await cancelled.port.preflight(cancelled.profile);
    const pending = cancelled.port.send(await cancelled.port.prepare(cancelled.profile, binding, request()), controller.signal);
    setTimeout(() => controller.abort(), 300);
    await expect(pending).rejects.toThrow();
    expect((await cancelled.log()).map(entry => entry.mode)).toContain('interrupted');
  });
  it.each([
    ['N5 a model alias', { model: registry.adapters.claude.modelAliases[0] }],
    ['a model other than the binding', { model: 'other-model' }],
    ['streaming options', { stream: true }],
    ['tools', { tools: [{ type: 'function', function: { name: 'x', parameters: {} } }] }],
    ['a template switch', { chat_template_kwargs: { enable_thinking: false } }],
    ['three messages', { messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }, { role: 'user', content: 'v' }] }],
    ['an unknown effort level', { reasoning_effort: 'none' }],
    ['a request over the profile bound', { messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'x'.repeat(70_000) }] }],
  ])('refuses %s at prepare, before any spawn', async (_label, over) => {
    const c = await connection();
    await expect(c.port.prepare(c.profile, binding, request(over))).rejects.toMatchObject({ code: 'HEADLESS_REQUEST_INVALID' });
    expect(await c.log()).toEqual([]);
  });
  it('estimates a prompt without a counter as the system and user UTF-8 bytes plus the registry framing allowance, with no spawn', async () => {
    const c = await connection(), user = 'Grüße '.repeat(10), prepared = await c.port.prepare(c.profile, binding, request({ messages: [{ role: 'system', content: 's' }, { role: 'user', content: user }] }));
    expect(headless.promptFramingAllowance).toMatchObject({ basis: 'measured', tokens: 2048 });
    expect(c.port.estimatePrompt!(prepared)).toBe(1 + Buffer.byteLength(user, 'utf8') + headless.promptFramingAllowance.tokens);
    expect(() => c.port.estimatePrompt!({})).toThrow(); expect(await c.log()).toEqual([]);
  });
  it('passes a registry effort level as the effort flag', async () => {
    const c = await connection({ steps: happy() });
    await c.call(null, { reasoning_effort: 'low' });
    expect((await c.log()).find(entry => entry.mode === 'call')!.argv.join(' ')).toContain('--effort low');
  });
  it('refuses a profile that is not a v2 subscription profile of this adapter', async () => {
    const c = await connection();
    for (const profile of [{ ...c.profile, billingAxis: 'metered' }, { ...c.profile, adapter: { ...c.profile.adapter, version: 2 } }, { ...c.profile, protocol: { family: 'codex-exec-json', version: 'v1' } }]) {
      await expect(c.port.prepare(profile, binding, request())).rejects.toMatchObject({ code: 'HEADLESS_REQUEST_INVALID' });
    }
    expect(c.port.billingAxis).toBe('subscription');
    // N5: an alias as the bound native id never reaches the argv.
    const alias = registry.adapters.claude.modelAliases[0]!, aliased = parseModelBindingDefinition({ ...binding, model: { ...binding.model, nativeId: alias } });
    await expect(c.port.prepare(c.profile, aliased, request({ model: alias }))).rejects.toMatchObject({ code: 'HEADLESS_REQUEST_INVALID', params: { reason: 'model-alias' } });
    const definition = c.profile.adapter.definition as Parameters<typeof headlessConnectionAdapter>[0];
    expect(headlessConnectionAdapter(definition, c.profile.protocol).maxInFlight).toBe(registry.adapters.claude.headless.connect.maxInFlight);
    // B2-12: no registry bound for the family is a refusal, never one assumed slot.
    expect(() => headlessConnectionAdapter(definition, { family: 'unregistered', version: 'v1' })).toThrow(expect.objectContaining({ code: 'HEADLESS_REQUEST_INVALID', params: { reason: 'connect-definition' } }));
  });
});

async function codexFixture(context: TestContext) {
  let calls = 0, lastCall = 'setup', phase = 'setup';
  context.onTestFailed(() => console.error(`CODEX_HEADLESS call=#${calls} ${lastCall} phase=${phase}`));
  const root = await realpath(await mkdtemp(join(tmpdir(), 'deckent-codex-headless-'))), configDir = join(root, 'login'), bin = join(root, 'bin'), logPath = join(configDir, 'config.toml');
  context.onTestFinished(() => rm(root, { recursive: true, force: true }));
  await mkdir(configDir, { mode: 0o700 }); await mkdir(bin);
  const installationId = '00000000-0000-4000-8000-000000000010', identityFile = join(configDir, 'installation_id');
  await writeFile(identityFile, installationId, { mode: 0o400 });
  let bump = 0;
  const write = async (scenario: Omit<FakeCodexScenario, 'logPath'>) => {
    phase = 'write';
    const path = await writeFakeCodexCli(bin, { logPath, installationId, ...scenario });
    await utimes(path, new Date(), new Date(Date.now() + ++bump * 9000));
    return path;
  };
  const executable = await write({});
  const codexBinding = parseModelBindingDefinition({ encodingVersion: 1, provider: { id: 'cli-subscription', version: 1 },
    model: { id: 'pinned', version: 1, nativeId: PINNED, protocols: [{ family: CODEX_FAMILY, version: 'v1', capabilities: [] }] } });
  const profile = parseModelInvocationProfile({ schemaVersion: 2, billingAxis: 'subscription', id: 'codex', version: 1, scopeId: 'scope',
    reference: { providerId: 'cli-subscription', providerVersion: 1, modelId: 'pinned', modelVersion: 1 }, bindingDigest: 'a'.repeat(64), protocol: { family: CODEX_FAMILY, version: 'v1' },
    adapter: { ...NATIVE_CLI_HEADLESS_ADAPTER, definition: { schemaVersion: 1, executable, configDir, stateDir: join(root, 'state'), ownerUid: process.getuid!(), minCliVersion: '9.0.0', delegatedUse: null } },
    allocation: { id: 'allocation', maxCalls: null, maxInFlight: 1 }, limits: { requestMaxBytes: 65_536, responseMaxBytes: 65_536, timeoutMs: 5000 } });
  const knownValue = 'short-known-value';
  const port = createNativeCliHeadlessPort({ now: () => 1, isolation: testIsolation, knownSecrets: snapshotKnownSecrets([{ name: null, value: knownValue }]) }), deltas: ModelInvocationDelta[] = [];
  const call = async (scenario: string) => {
    calls++;
    lastCall = scenario;
    phase = 'preflight';
    await port.preflight(profile);
    phase = 'prepare';
    const prepared = await port.prepare(profile, codexBinding, request({ reasoning_effort: 'high' }));
    phase = 'send';
    return port.send(prepared, undefined, delta => deltas.push(delta));
  };
  const log = async () => (await readFile(logPath, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as { mode: string; argv: string[]; env: Record<string, string>; stdin?: string; system?: string });
  return { root, configDir, identityFile, installationId, knownValue, deltas, write, call, log };
}

describe.skipIf(process.platform !== 'linux' || !sandbox)('Codex headless turn (fake Codex CLI, no real CLI, no model call)', () => {
  const notice = { type: 'item.completed', item: { type: 'error', message: 'Code Mode is unavailable because code-mode host is disabled. Code mode will fail closed; enable `features.code_mode_host` and install `codex-code-mode-host`.' } };
  const answered = codexAnswer('R');

  it('pins read-only argv, protects the prompt and identity, and streams the answer with usage', async context => {
    const { write, call, log, deltas, identityFile, installationId, configDir, root } = await codexFixture(context);
    await write({ steps: [notice, ...codexAnswer('{"ok":true}')].map(line => ({ line })) });
    await expect(call('answer')).resolves.toMatchObject({ native: { model: PINNED, choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }], headless: { cliVersion: '9.1.0', guard: 'passed', modelEvidence: 'argv',
      flagSetDigest: '97867eb02bfd9fbe41294be5677799d82661d2544489a5cd229681294f4f8109' } },
      usage: { prompt_tokens: 1200, completion_tokens: 7, cache_read: 1000, modelUsage: { [PINNED]: { inputTokens: 200, outputTokens: 7, cacheReadInputTokens: 1000 } } } });
    expect(deltas.map(delta => delta.text).join('')).toBe('{"ok":true}');
    // F10: Codex opens its identity read/write; only its private copy may change, never the person's existing file.
    expect(await readFile(identityFile, 'utf8')).toBe(installationId);
    expect((await stat(identityFile)).mode & 0o777).toBe(0o400);
    const spawned = await log(), made = spawned.find(entry => entry.mode === 'call')!;
    expect(spawned.map(entry => entry.mode)).toEqual(['version', 'help', 'auth', 'call']);
    expect(made.stdin).toBe(PROMPT); expect(made.system).toBe('You are a planner. Answer only JSON.'); expect(made.argv.join(' ')).not.toContain(PROMPT);
    expect(made.argv.slice(0, 11)).toEqual(['exec', '--json', '--color', 'never', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--skip-git-repo-check', '--strict-config', '--sandbox', 'read-only']);
    expect(made.argv).toEqual(expect.arrayContaining(['approval_policy="never"', 'features.code_mode_host=false', 'features.shell_tool=false', 'features.unified_exec=false', 'web_search="disabled"', 'features.view_image=false', 'features.apps=false',
      'features.multi_agent=false', 'features.hooks=false', 'model_reasoning_effort=high', '--model', PINNED]));
    expect(made.argv).not.toContain('--max-turns');
    for (const flag of codexHeadless.forbiddenFlags) expect(made.argv.some(arg => arg === flag || arg.startsWith(flag + '='))).toBe(false);
    expect(made.env).toMatchObject({ CODEX_HOME: configDir, HOME: join(root, 'state', 'run'), PATH: '/usr/bin:/bin' });
    expect(made.env).not.toHaveProperty('CODEX_SQLITE_HOME');
    for (const name of codexHeadless.env.deny) expect(made.env).not.toHaveProperty(name);
  });

  it('refuses tool execution and classifies a quota failure', async context => {
    const { write, call } = await codexFixture(context);
    await write({ steps: [...codexAnswer('x').slice(0, 2), { type: 'item.started', item: { id: 'item_2', type: 'command_execution', command: 'bash -lc ls', status: 'in_progress' } }].map(line => ({ line })) });
    expect(body(await call('tool-guard'))).toMatchObject({ refusal: 'guard', field: 'item.command_execution' });
    await write({ steps: [...codexAnswer('x').slice(0, 2), { type: 'turn.failed', error: { message: 'You have hit your usage limit reached for this plan' } }].map(line => ({ line })) });
    expect(body(await call('quota'))).toMatchObject({ refusal: 'quota' });
  });

  it('keeps a bounded, redacted stderr summary when the process exits before completion', async context => {
    const { write, call } = await codexFixture(context);
    // 1b (WALK21): a CLI that ends before a complete turn (a refused argv: exit 2, plain stderr carrying a secret) is incomplete evidence, so the outcome
    // stays unknown with its exit code and a redacted, bounded stderr tail (never a cause-less throw).
    // Astra 2875 R1: an allowlist summary. Secret forms no redaction pattern knows (JSON refresh_token, a quoted password, an opaque token line) and
    // the Bearer line are withheld and counted; only the registry's diagnostic line stays. Past the bound only the newest whole lines stay.
    const line = 'Error loading config.toml: unknown configuration field `tools.view_image` in -c/--config override', bound = codexHeadless.limits.stderrSummaryBytes;
    const secrets = ['{"refresh_token":"opaque-refresh-value-1234567890"}', 'password="fictional-value-123456"', 'w12OpaqueTokenLine0123456789abcdef', 'Authorization: Bearer w12Fictional0123456789'];
    let exited: Awaited<ReturnType<typeof call>> | undefined;
    // Astra 2878 R1: an allowlisted line keeps only its fixed text and the flag name, never the value it echoed.
    const invalid = "error: invalid value 'opaque-refresh-value-1234567890' for '--color <COLOR>'";
    const startup = 'Error: failed to initialize in-process app-server client: ', reading = 'Reading prompt from stdin...';
    for (const [stderr, summary] of [[`${secrets.slice(0, 3).join('\n')}\n${line}\n${invalid}\n${reading}\n${startup}Permission denied (os error 13)\n${startup}${secrets[1]}\n${secrets[3]}\n`,
      `${line}\nerror: invalid value '…' for '--color'\n${reading}\n${startup}…\n${startup}…\n[4 stderr lines withheld]`],
      [`sk-w12Fictional0123456789ABCDEFGH\n${`${line}\n`.repeat(40)}`, null]] as const) {
      await write({ steps: [{ stderr }, { exit: 2 }] });
      exited = await call('process-exit');
      expect(exited).toMatchObject({ kind: 'rejected', evidence: { reason: 'interrupted', httpStatus: null, body: { complete: false } } });
      expect(body(exited)).toMatchObject({ schemaVersion: 4, refusal: 'process-exit', exitCode: 2, signal: null, stderrSummary: summary ?? expect.stringMatching(/override\n\[\d+ stderr lines withheld\]$/u) });
      for (const fragment of ['refresh-value', 'fictional-value', 'OpaqueToken', 'w12Fictional', '0123456789', 'ABCDEFGH']) expect(JSON.stringify(body(exited))).not.toContain(fragment);
      expect(Buffer.byteLength(body(exited).stderrSummary)).toBeLessThanOrEqual(bound);
    }
    expect(readHeadlessRejection((exited as { evidence: Parameters<typeof readHeadlessRejection>[0] }).evidence)).toMatchObject({ schemaVersion: 4, refusal: 'process-exit', exitCode: 2 });
  });

  it('accepts only counted reconnects within the limit', async context => {
    const { write, call } = await codexFixture(context);
    // Lead 2026-10-31: the CLI's own counted reconnect notices (probe/2 shape) are tolerated up to the registry bound; past it, or any other error line, refuses.
    const reconnect = (n: number) => Array.from({ length: n }, (_, i) => ({ type: 'error', message: `Reconnecting... ${i + 2}/5 (stream disconnected before completion: failed to lookup address information: Try again; usage limit reached)` }));
    await write({ steps: [...answered.slice(0, 2), ...reconnect(2), ...answered.slice(2)].map(line => ({ line })) });
    await expect(call('reconnect')).resolves.toMatchObject({ native: { choices: [{ message: { content: 'R' } }] } });
    await write({ steps: [...answered.slice(0, 2), ...reconnect(codexHeadless.guards.maxReconnects + 1), ...answered.slice(2)].map(line => ({ line })) });
    expect(body(await call('reconnect-limit'))).toMatchObject({ refusal: 'invalid-output', subtype: 'reconnect-limit' });
    await write({ steps: [...answered.slice(0, 2), { type: 'error', message: 'Reconnecting... waiting for network' }, ...answered.slice(2)].map(line => ({ line })) });
    expect(body(await call('unexpected-error'))).toMatchObject({ refusal: 'invalid-output', subtype: 'error' });
  });

  it('accepts a single startup notice but never as an answer or after the turn', async context => {
    const { write, call, deltas } = await codexFixture(context);
    // F14 R2: one startup item notice is neither an answer nor a completed turn; every other error remains fatal.
    const beforeNotices = deltas.length;
    const missingHost = { ...notice, item: { ...notice.item, message: notice.item.message.replace('code-mode host is disabled', 'failed to spawn code-mode host /private/host: host executable was not found') } };
    await write({ steps: [answered[0]!, missingHost, ...answered.slice(1)].map(line => ({ line })) });
    await expect(call('missing-host')).resolves.toMatchObject({ native: { choices: [{ message: { content: 'R' } }] } });
    expect(deltas.slice(beforeNotices)).toEqual([{ kind: 'text', text: 'R' }]);
    await write({ steps: [notice, ...answered.filter(line => line.item === undefined)].map(line => ({ line })) });
    expect(body(await call('no-answer'))).toMatchObject({ refusal: 'invalid-output', subtype: 'no-answer' });
    await write({ steps: [notice, notice, ...answered].map(line => ({ line })) });
    expect(body(await call('notice-limit'))).toMatchObject({ refusal: 'invalid-output', subtype: 'notice-limit' });
    await write({ steps: [...answered, notice].map(line => ({ line })) });
    expect(body(await call('late-notice'))).toMatchObject({ refusal: 'guard', field: 'after-turn' });
  });

  it('rejects startup notice lookalikes and unexpected event types', async context => {
    const { write, call } = await codexFixture(context);
    for (const event of [{ type: 'error', message: notice.item.message }, { type: 'turn.failed', error: { message: notice.item.message } },
      ...['prefix ' + notice.item.message, notice.item.message + ' extra', notice.item.message + '\n', notice.item.message + '\r', notice.item.message.toLowerCase(), notice.item.message.replace('disabled', 'disabled\nsecret'),
        'Code Mode is unavailable because failed to spawn host; continuing without isolation.'].map(message => ({ ...notice, item: { ...notice.item, message } }))]) {
      await write({ steps: [event, ...answered].map(line => ({ line })) });
      expect(body(await call('invalid-notice'))).toMatchObject({ refusal: 'invalid-output', subtype: event.type === 'turn.failed' ? 'turn.failed' : 'error' });
    }
  });

  it('bounds and redacts private errors without streaming them', async context => {
    const { write, call, knownValue, deltas } = await codexFixture(context);
    // F14: other errors remain fatal; only the private evidence carries the bounded diagnostic. No message or secret becomes a delta.
    const keyBody = btoa(['fixture', 'key', 'body'].join('-')), pair = btoa(['user', 'pass'].join(':'));
    const diagnostic = `network failure ${knownValue} sk-fixtureCredential1234567890 Bearer tiny-token Basic ${pair} {"refresh_token":"short-refresh"} {"password":"aa\\"tailsecret"} password='short-pass' https://user:pass@example.test/path?q=private-query#private-fragment person@example.test kişi@örnek.test abcdefghijklmnopqrstuvwxyz0123456789 {"api_key":"open\\\\\\"halfsecret {"token":"lone space tailtoken\\ -----BEGIN TEST PRIVATE KEY-----\n${keyBody}\n(cut) next line`;
    const beforeErrors = deltas.length;
    for (const event of [{ type: 'error', message: diagnostic }, { type: 'item.completed', item: { type: 'error', message: diagnostic } },
      { type: 'turn.failed', error: { message: diagnostic } }]) {
      await write({ steps: [...answered.slice(0, 2), event, ...answered.slice(2)].map(line => ({ line })) });
      const refused = await call('redaction'), parsed = body(refused);
      expect(refused).toMatchObject({ kind: 'rejected', evidence: { reason: 'invalid-response', body: { complete: true } } });
      expect(parsed).toMatchObject({ schemaVersion: 5, refusal: 'invalid-output', subtype: event.type === 'turn.failed' ? 'turn.failed' : 'error', errorClass: 'network', egress: { connected: 0, refused: 0 } });
      expect(parsed.errorText).toBe('network failure [REDACTED] [REDACTED] [REDACTED] [REDACTED] {"refresh_token":[REDACTED]} {"password":[REDACTED]} password=[REDACTED] https://[REDACTED]@example.test/path?[REDACTED] [REDACTED] [REDACTED] [REDACTED] {"api_key":[REDACTED]token":[REDACTED]');
      for (const secret of [knownValue, 'fixtureCredential', 'tiny-token', pair, 'kişi@örnek.test', 'short-refresh', 'short-pass', 'tailsecret', 'halfsecret', 'tailtoken', keyBody.slice(0, -2), 'user:pass', 'private-query', 'private-fragment', 'person@example.test', 'abcdefghijklmnopqrstuvwxyz']) expect(parsed.errorText).not.toContain(secret);
      expect(readHeadlessRejection((refused as { evidence: Parameters<typeof readHeadlessRejection>[0] }).evidence)).toMatchObject({ schemaVersion: 5, errorClass: 'network', errorText: parsed.errorText });
      expect(Buffer.byteLength(parsed.errorText)).toBeLessThanOrEqual(1024);
    }
    await write({ steps: [{ line: { type: 'error', message: `unrecognized ${'ş '.repeat(1024)} ${'a'.repeat(65_536)} sk-fixtureCredential1234567890` } }] });
    const bounded = body(await call('bounded-error'));
    expect(bounded).toMatchObject({ errorClass: 'unclassified', refusal: 'invalid-output' });
    expect(Buffer.byteLength(bounded.errorText)).toBeLessThanOrEqual(1024);
    expect(Buffer.byteLength(bounded.errorText)).toBeGreaterThan(1000);
    expect(bounded.errorText).not.toContain('�');
    expect(deltas).toHaveLength(beforeErrors);
  });

  it('validates usage counters, preserves zero and rejects late output', async context => {
    const { write, call } = await codexFixture(context);
    // Astra 2848 R2/R3: unknown counters are no zero, and nothing after the completed turn changes its answer; a reported zero stays a zero.
    const ended = (usage: unknown, after: Record<string, unknown>[] = []) => [...codexAnswer('A').slice(0, 4), { type: 'turn.completed', usage }, ...after].map(line => ({ line }));
    const valid = { input_tokens: 10, cached_input_tokens: 4, output_tokens: 2 };
    for (const usage of [{}, { output_tokens: 2 }, { ...valid, input_tokens: '10' }, { ...valid, output_tokens: -1 }, { ...valid, cached_input_tokens: 11 }, { ...valid, cache_write_input_tokens: 1.5 }]) {
      await write({ steps: ended(usage) });
      expect(body(await call('invalid-usage'))).toMatchObject({ refusal: 'guard', field: 'usage' });
    }
    for (const late of [{ type: 'item.completed', item: { id: 'item_9', type: 'agent_message', text: 'B' } }, 'not json']) {
      await write({ steps: ended(valid, [late as Record<string, unknown>]) });
      expect(body(await call('late-output'))).toMatchObject({ refusal: 'guard', field: 'after-turn' });
    }
    await write({ steps: ended({ input_tokens: 0, output_tokens: 0 }) });
    await expect(call('zero-usage')).resolves.toMatchObject({ native: { choices: [{ message: { content: 'A' } }] }, usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } });
  });

  it('refuses non-subscription logins and unsafe identity copies, and allows an empty login directory', async context => {
    const { write, call, log, root, identityFile } = await codexFixture(context);
    for (const login of ['api-key', 'none'] as const) {
      await write({ login, steps: codexAnswer('x').map(line => ({ line })) });
      await expect(call('login')).rejects.toMatchObject({ code: 'HEADLESS_LOGIN_REQUIRED' });
      expect((await log()).filter(entry => entry.mode === 'call')).toHaveLength(0);
    }
    // Unsafe copy sources refuse before the CLI starts, without following links or touching the original.
    await write({ steps: codexAnswer('x').map(line => ({ line })) });
    const outside = join(root, 'outside-id'); await writeFile(outside, 'OUTSIDE-CANARY');
    for (const make of [() => symlink(outside, identityFile), () => link(outside, identityFile), () => mkdir(identityFile),
      () => writeFile(identityFile, 'x'.repeat(codexHeadless.isolation.configEphemeral.maxBytes + 1))]) {
      await rm(identityFile, { recursive: true, force: true }); await make();
      const before = (await log()).length;
      await expect(call('unsafe-copy')).rejects.toMatchObject({ code: 'HEADLESS_PREFLIGHT_FAILED', params: { check: 'config-dir' } });
      expect(await log()).toHaveLength(before);
      expect(await readFile(outside, 'utf8')).toBe('OUTSIDE-CANARY');
      expect((await readdir(join(root, 'state'))).some(name => name.startsWith('login-copy-'))).toBe(false);
    }
    // An empty login directory still preflights and calls; only existing identity files need copying.
    await rm(identityFile); await write({ installationId: undefined, steps: codexAnswer('empty').map(line => ({ line })) });
    await expect(call('empty-login')).resolves.toMatchObject({ native: { choices: [{ message: { content: 'empty' } }] } });
    expect((await readdir(join(root, 'state'))).some(name => name.startsWith('login-copy-'))).toBe(false);
  });
});
