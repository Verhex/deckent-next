import { acquireLedgerLock } from '#adapters/core/local-runtime-socket/index.js';
import { spawnSync } from 'node:child_process';
import { bubblewrapObservation } from '#adapters/core/host-shell/index.js';
import { withRecordedToolError, errorCallArgs } from '../../fixtures/native-headless/recorded-error.js';
import { mkdir, readFile, readdir, rename, stat, symlink, writeFile } from 'node:fs/promises';
import * as files from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { parseModelBindingDefinition, modelInvocationProfileSchema, readHeadlessRejection, type AgentTurnEvent, type ModelInvocationDelta, type ModelInvocationDeltaSink, type NativeCallObservation } from '#domain/index.js';
import { createNativeAgentDriver, preflightNativeAgent, readNativeAgentObservation, headlessFlagSetDigest, headlessLoginLockPath, nativeCliHeadlessDefinitionSchema } from '#adapters/core/native-cli-headless/index.js';
import { inspectNativeCliWorker } from '#adapters/core/native-cli-worker/index.js';
import { nativeCliAgent } from '#adapters/core/native-cli-registry/index.js';
import { createNativeToolBridge } from '#adapters/core/native-tool-bridge/index.js';
import { openSqliteAgentTurnStore } from '#adapters/core/sqlite-agent-turn/index.js';
import { nativeEgressLimits, nativeQuotaPolicy } from '#adapters/core/native-connection/index.js';
import { inspectSubscriptionReadiness } from '#composition/core/subscription-readiness/index.js';
import { inspectNativeChat, nativeChatVerificationExecution } from '#composition/core/terminal-chat/index.js';
import { createClaudeAgentDriver, nativeQuotaText, nativeWorkerProcessResult, nativeAgentReasonText, type SameTurnPlanningPort, type SameTurnToolSessionPort, type ToolSessionPort } from '#capabilities/index.js';
import { redactForRecord, snapshotKnownSecrets, clockText, t } from '#platform/index.js';
import { runDurableAgentTurn, type AgentTurnPorts } from '#engine/core/agent-turn/index.js';
import { renderAssistantStream, startAssistantStream, type AssistantUnit } from '#surfaces/core/terminal/index.js';
import { streamTerminalAgentTurn } from '#surfaces/core/terminal-turn/index.js';
import { connection, cleanupConnections, testIsolation } from '../../fixtures/native-headless/connection.js';
import * as processRunner from '#adapters/core/process-runner/index.js';
import { codexAnswer, fakeCodexNpm } from '../../fixtures/native-headless/codex.js';
import { nativeAgentRealmAvailable, writeFakeAgentCli, type FakeAgentScenario } from '../../fixtures/native-headless/agent.js';
import { assistantLine, initLine, noticeLine, PINNED, resultLine } from '../../fixtures/native-headless/stream.js';
import registry from '../../../assets/native-coding/commands.json' with { type: 'json' };

vi.mock('node:fs/promises', async original => ({ ...await original<typeof files>() }));
const close: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const fn of close.splice(0).reverse()) await fn(); await cleanupConnections(); });
const families = [registry.adapters.claude.capabilities.eventStream, registry.adapters.codex.headless.protocolFamily];
async function fixture(family: string, scenario: FakeAgentScenario = {}, npm = false) {
  const c = await connection(), bin = join(c.root, 'agent-bin'); await mkdir(bin);
  const executable = await writeFakeAgentCli(bin, family, scenario), entry = nativeCliAgent(family)!;
  const installation = npm ? await fakeCodexNpm(c.root, { logPath: join(c.configDir, 'config.toml') }) : null;
  const connectedPath = installation?.chosen ?? join(bin, 'connected-cli');
  if (installation) await rename(executable, installation.payload); else await symlink(executable, connectedPath);
  const profile = modelInvocationProfileSchema.parse({ ...c.profile, protocol: { family, version: 'v1' },
    adapter: { ...c.profile.adapter, definition: { ...c.profile.adapter.definition, executable: connectedPath } } });
  const session = { schemaVersion: 1 as const, turnId: 'agent-fixture', generation: 1, approvalTtlMs: 120_000,
    tools: [{ name: 'read_file', version: 1, toolClass: 'read' as const, description: 'Read a scoped file', inputSchema: { type: 'object' as const, properties: {} } }] };
  const closure = { turnId: session.turnId, generation: 1, pendingCallIds: [], termination: 'confirmed' as const, effects: 'unknown' as const };
  const propose = vi.fn<ToolSessionPort['propose']>(async call => ({ schemaVersion: 1, turnId: session.turnId, generation: 1,
    deckentCallId: call.id, outcome: { status: 'ok', text: 'scoped read result' + (scenario.loginCanary ?? '') } }));
  const port: ToolSessionPort = { session, propose, cancel: async () => ({ ...closure, kind: 'cancelled' }), revoke: async () => ({ ...closure, kind: 'revoked' }) };
  const start = async (paidExtraUsage: 'continue' | 'stop-at-limit' = 'continue', onPaidUsage: (() => Promise<void>) | null = async () => undefined, host: SameTurnToolSessionPort = port, user = 'Read the scoped fixture.') => {
    const sealed = await preflightNativeAgent(profile, Date.now, testIsolation);
    const driver = createNativeAgentDriver({ profile, execution: sealed.execution, session: host, now: Date.now, isolation: testIsolation, paidExtraUsage, ...(onPaidUsage ? { onPaidUsage } : {}) });
    close.push(() => driver.close());
    const configured = snapshotKnownSecrets(scenario.loginCanary ? [{ name: 'FIXTURE_LOGIN', value: scenario.loginCanary }] : []);
    const bridge = await createNativeToolBridge({ port: driver.port, bridge: entry.bridge, knownSecrets: configured,
      correlationKind: entry.agent.transport.kind === 'claude-mcp' ? 'claude-tool-use' : 'codex-mcp',
      limits: { idleMs: nativeEgressLimits().idleMs, maxConnections: entry.bridge.maxConnections!, replayMaxEntries: entry.bridge.replayMaxEntries!, replayMaxBytes: entry.bridge.replayMaxBytes! } });
    close.push(() => bridge.close());
    const native = driver.native(bridge, { configured,
      turn: snapshotKnownSecrets([{ name: bridge.tokenEnvName, value: bridge.turnToken }]) });
    const model = 'vendor-model-pinned';
    const binding = parseModelBindingDefinition({ encodingVersion: 1, provider: { id: profile.reference.providerId, version: 1 }, model: { id: profile.reference.modelId,
      version: 1, nativeId: model, protocols: [{ family, version: 'v1', capabilities: [] }] } });
    await driver.admit();
    const prepared = await native.prepare(profile, binding, { model, messages: [{ role: 'system', content: 'Use governed tools.' }, { role: 'user', content: user }], stream: false });
    const deltas: ModelInvocationDelta[] = [], observations: NativeCallObservation[] = [];
    return { ...sealed, driver, bridge, native, prepared, deltas, observations, run: (signal?: AbortSignal, onDelta?: ModelInvocationDeltaSink) => native.send(prepared, signal, delta => {
      deltas.push(delta); onDelta?.(delta);
    }, observation => { observations.push(observation); }) };
  };
  return { c, profile, entry, start, propose, port, program: installation?.payload ?? executable };
}

/** Owner 2026-11-05: a refused turn writes no negative observation, so the next turn is not paused. */
async function notPaused(profile: Parameters<typeof readNativeAgentObservation>[0]) {
  const observed = await readNativeAgentObservation(profile);
  expect(observed?.toolSurface).not.toBe(false); expect(observed?.plugins).not.toBe(false);
}
it('keeps no-model preflight observations incomplete, never upgrades text seals, and invalidates executable metadata changes', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  const f = await fixture(families[0]!);
  expect(await readNativeAgentObservation(f.profile)).toBeNull();
  const before = headlessFlagSetDigest(f.entry), sealed = await preflightNativeAgent(f.profile, Date.now, testIsolation);
  await writeFile(join(f.c.configDir, 'other-session'), '');
  const observed = await readNativeAgentObservation(f.profile);
  expect(observed).toMatchObject({ cli: true, login: true, environment: true, execution: sealed.execution });
  expect(observed?.toolSurface).toBeNull(); expect(observed?.plugins).toBeNull();
  expect(sealed.execution.flagSetDigest).not.toBe(before); expect(headlessFlagSetDigest(f.entry)).toBe(before);
  const state = await inspectSubscriptionReadiness({ surface: 'chat', scopeId: f.profile.scopeId, reference: f.profile.reference,
    profileDigest: sealed.execution.profileDigest, flagSetDigest: sealed.execution.flagSetDigest }, { read: async () => observed });
  expect(state.state).toBe('unknown');
  expect(f.propose).not.toHaveBeenCalled();
  expect(await readNativeAgentObservation(f.profile, () => Date.now() + f.entry.agent.observationMaxAgeMs! + 1)).toBeNull();
  await writeFile(String(f.profile.adapter.definition['executable']), '\n', { flag: 'a' });
  expect(await readNativeAgentObservation(f.profile)).toBeNull();
});

// Exercise the real preflight and file checks even on hosts without the bundled sandbox. Only the fixture CLI runs.
async function observationFixture(family = families[1]!) {
  const f = await fixture(family), info = await files.lstat(process.execPath, { bigint: true });
  const runner = vi.spyOn(processRunner, 'runNodeProcess').mockImplementation(async input => {
    const args = input.args.slice(input.args.lastIndexOf(f.program) + 1);
    const result = spawnSync(f.program, args, { env: { [f.entry.headless.env.configDir]: f.c.configDir }, cwd: f.c.root, timeout: 3000 });
    return { schemaVersion: 1, requestId: input.requestId, started: true, reason: 'exit', exitCode: result.status, signal: null,
      stdoutBase64: result.stdout.toString('base64'), stderrBase64: result.stderr.toString('base64'), stdoutTruncated: false, stderrTruncated: false, durationMs: 1 };
  });
  close.push(async () => runner.mockRestore());
  return { f, runner, check: (signal?: AbortSignal, onWait?: Parameters<typeof preflightNativeAgent>[5]) => preflightNativeAgent(f.profile, Date.now, async () => ({ ...bubblewrapObservation('available'), status: 'available',
    launcher: { source: 'system', path: process.execPath, version: '0.13.0', sha256: null, overlay: false,
      identity: `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}` } }), signal, undefined, onWait) };
}
it.skipIf(process.platform !== 'linux')('announces a cold preflight blocked on the real login guard and cancels before spawning', async () => {
  const { f, check, runner } = await observationFixture(families[0]!), cancel = new AbortController(), notice = vi.fn();
  await mkdir(join(f.c.root, 'login-locks'), { mode: 0o700 });
  const path = headlessLoginLockPath(f.c.configDir, join(f.c.root, 'state')) + '.guard';
  const held = acquireLedgerLock(path), pending = check(cancel.signal, notice);
  try {
    await vi.waitFor(() => expect(notice).toHaveBeenCalledOnce());
    expect(notice).toHaveBeenCalledWith(expect.objectContaining({ remainingMs: expect.any(Number), limit: 1, execution: 1 }));
    cancel.abort();
    await expect(pending).rejects.toMatchObject({ code: 'HEADLESS_PREFLIGHT_FAILED', params: { check: 'cancelled' } });
    expect(runner).not.toHaveBeenCalled();
    expect(() => acquireLedgerLock(path)).toThrow('LOCAL_RUNTIME_ALREADY_RUNNING');
  } finally { cancel.abort(); held.release(); await pending.catch(() => undefined); }
  await check(undefined, notice);
  expect(notice).toHaveBeenCalledOnce();
});

async function duringPublication(check: () => Promise<unknown>, path: string) {
  const write = files.writeFile;
  const during = vi.spyOn(files, 'writeFile').mockImplementation(async (...args) => {
    await write(...args);
    if (String(args[0]).includes('/agent-') && String(args[0]).endsWith('.tmp')) await write(path, 'changed');
  });
  try { await check(); } finally { during.mockRestore(); }
}
it.skipIf(process.platform !== 'linux')('keeps a shared login observation through unrelated writes during publication and before a worker read', async () => {
  const { f, check } = await observationFixture(), dir = f.c.configDir;
  await duringPublication(check, join(dir, 'other-session'));
  await stat(join(dir, 'other-session'));
  expect.soft(await readNativeAgentObservation(f.profile)).toMatchObject({ cli: true, login: true });
  await check();
  await writeFile(join(dir, 'another-session'), '');
  expect(await readNativeAgentObservation(f.profile)).toMatchObject({ cli: true, login: true });
});

it.skipIf(process.platform !== 'linux')('invalidates the observation on login metadata, directory, symlink and Deckent login changes', async () => {
  const { f, runner, check } = await observationFixture(), dir = f.c.configDir, old = dir + '-old';
  const marker = headlessLoginLockPath(dir, join(f.c.root, 'state')).replace(/\.lock$/u, '.login');
  await check();
  const read = () => readNativeAgentObservation(f.profile);
  const inspect = files.lstat;
  const changedOwner = vi.spyOn(files, 'lstat').mockImplementation(async (path, options) => {
    const info = await inspect(path, options);
    if (path === dir) Object.assign(info, { uid: BigInt(process.getuid!() + 1) });
    return info;
  });
  try { expect(await read()).toBeNull(); } finally { changedOwner.mockRestore(); }
  await files.chmod(dir, 0o750);
  expect(await read()).toBeNull();
  await files.chmod(dir, 0o700);
  await rename(dir, old);
  await mkdir(dir, { mode: 0o700 });
  expect(await read()).toBeNull();
  await rename(dir, dir + '-new');
  await symlink(old, dir);
  expect(await read()).toBeNull();
  await files.unlink(dir);
  await rename(old, dir);
  expect(await read()).toMatchObject({ cli: true });
  await writeFile(marker, 'sign-in');
  expect(await read()).toBeNull();
  await files.unlink(marker);
  const login = join(dir, 'auth.json');
  await writeFile(login, 'first', { mode: 0o600 });
  expect(await read()).toBeNull();
  await check();
  expect(await read()).toMatchObject({ cli: true });
  await files.chmod(login, 0o400);
  expect(await read()).toBeNull();
  await files.chmod(login, 0o600);
  await check();
  await writeFile(login, 'renewed');
  expect(await read()).toBeNull();
  runner.mockClear();
  await check();
  expect(runner.mock.calls.some(([input]) => input.args.at(-1) === 'status')).toBe(true);
  expect(await read()).toMatchObject({ cli: true });
  await writeFile(f.program, '\n', { flag: 'a' });
  expect(await read()).toBeNull();
});

it.skipIf(process.platform !== 'linux')('reports a login change that prevents publishing the first observation', async () => {
  const { f, check } = await observationFixture();
  await expect(duringPublication(check, join(f.c.configDir, 'auth.json'))).rejects.toMatchObject({
    code: 'HEADLESS_PREFLIGHT_FAILED', params: { check: 'agent-observation-identity-unverified' } });
  expect(await readNativeAgentObservation(f.profile)).toBeNull();
});

it('does not mark the guarded surface ready when native run-file removal fails', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  const f = await fixture(families[1]!), h = await f.start();
  const runner = vi.spyOn(processRunner, 'runNodeProcess').mockImplementation(async (input, signal, onLine) => {
    for (const line of codexAnswer('guarded fixture answer')) {
      expect(await onLine?.(JSON.stringify(line), signal ?? new AbortController().signal)).not.toBe('stop');
    }
    return { schemaVersion: 1, requestId: input.requestId, started: true, reason: 'exit', exitCode: 0, signal: null,
      stdoutBase64: '', stderrBase64: '', stdoutTruncated: false, stderrTruncated: false, durationMs: 1 };
  });
  const remove = files.rm, failed = vi.fn();
  const cleanup = vi.spyOn(files, 'rm').mockImplementation(async (...args) => {
    await remove(...args);
    if (typeof args[0] === 'string' && /\/agent-run-[^/]+$/u.test(args[0])) { failed(); throw new Error('fixture run-directory disposal failed'); }
  });
  try {
    await expect(h.run()).rejects.toMatchObject({ code: 'HEADLESS_PREFLIGHT_FAILED', params: { check: 'agent-run-remove' } });
    expect(runner).toHaveBeenCalledOnce();
    expect(failed).toHaveBeenCalledOnce();
    expect(await readNativeAgentObservation(f.profile)).toMatchObject({ toolSurface: null, bridge: null });
  } finally { cleanup.mockRestore(); runner.mockRestore(); }
});

it('keeps a newer observation and skips a readiness write prepared for a changed program', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  for (const change of ['newer observation', 'program identity', 'unreadable login'] as const) {
    const f = await fixture(families[1]!), h = await f.start();
    const stateDir = join(f.c.root, 'state');
    const names = (await readdir(stateDir)).filter(name => name.startsWith('agent-'));
    expect(names).toHaveLength(1);
    const path = join(stateDir, names[0]!);
    const original = await readFile(path, 'utf8');
    const checkedAtMs = Date.now() + 60_000;
    const expected = change === 'newer observation' ? JSON.stringify({ ...JSON.parse(original), checkedAtMs }) : original;
    const remove = files.rm, duringDisposal = vi.fn();
    const cleanup = vi.spyOn(files, 'rm').mockImplementation(async (...args) => {
      await remove(...args);
      if (typeof args[0] !== 'string' || !/\/agent-run-[^/]+$/u.test(args[0])) return;
      duringDisposal();
      if (change === 'newer observation') await writeFile(path, expected, { mode: 0o600 });
      else if (change === 'unreadable login') await symlink('missing', join(f.c.configDir, 'auth.json'));
      else await writeFile(f.program, '\n', { flag: 'a' });
    });
    try {
      expect(await h.run()).toMatchObject({ native: { choices: [{ message: { content: 'agent completed' } }] } });
      expect(duringDisposal).toHaveBeenCalledOnce();
      expect(await readFile(path, 'utf8'), change).toBe(expected);
      expect((await readdir(stateDir)).filter(name => name.startsWith('agent-'))).toEqual(names);
    } finally { cleanup.mockRestore(); }
  }
});

it('runs both real isolated CLI drivers through R with exact correlation, readonly MCP config and no token/login canary in deltas or receipts', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  for (const family of families) {
    const f = await fixture(family!, { calls: [{ name: 'read_file', arguments: { path: 'scoped.txt' } }], preamble: 'Before the tool.\n', echoToken: true, loginCanary: 'FIXTURE-LOGIN-CANARY-4cf027' });
    const h = await f.start(), result = await h.run();
    expect(result).toMatchObject({ schemaVersion: 1, native: { choices: [{ message: { content: expect.stringContaining('agent completed') }, finish_reason: 'stop' }] } });
    const content = (result as { native: { choices: { message: { content: string } }[] } }).native.choices[0]!.message.content;
    expect(content).toBe(h.deltas.map(delta => delta.text).join('')); expect(content).toMatch(/^Before the tool\.\n/u);
    expect(h.deltas.every(delta => delta.kind === 'text')).toBe(true);
    expect(content.match(/Before the tool\./gu)).toHaveLength(1);
    expect(f.propose).toHaveBeenCalledOnce();
    expect(f.propose.mock.calls[0]![1]).toMatchObject({ kind: f.entry.agent.transport.kind === 'claude-mcp' ? 'claude-tool-use' : 'codex-mcp' });
    const projected = JSON.stringify({ result, deltas: h.deltas });
    expect(projected).not.toContain(h.bridge.turnToken); expect(projected).not.toContain('FIXTURE-LOGIN-CANARY-4cf027');
    expect(await readNativeAgentObservation(f.profile)).toMatchObject({ toolSurface: true, plugins: true, bridge: true, execution: h.execution });
    expect(await inspectNativeChat(f.profile, { readiness: { read: async () => readNativeAgentObservation(f.profile) } })).toMatchObject({ state: 'ready' });
    const records = (await readdir(join(f.c.root, 'state'))).filter(name => name.startsWith('agent-'));
    expect(records).toHaveLength(1);
    const path = join(f.c.root, 'state', records[0]!);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readFile(path, 'utf8')).not.toContain(h.bridge.turnToken);
    expect(await readdir(join(f.c.root, 'state', 'run'))).toEqual([]);
  }
});

it.each(families.flatMap(family => ['Enter password: ', ['-----BEGIN', 'PRIVATE KEY-----'].join(' ') + '\n' + btoa(['ABC', 'DEF'].join('')) + '\n(cut)', "password: '" + ['a', 'bc'].join('')]
  .map(text => [family!, text] as const)))('correlates exactly one tool result with incomplete text in %s %j', async (family, text) => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  const f = await fixture(family, { calls: [{ name: 'read_file', arguments: { path: 'a' } }] });
  f.propose.mockImplementation(async call => ({ schemaVersion: 1, turnId: f.port.session.turnId, generation: 1,
    deckentCallId: call.id, outcome: { status: 'ok', text } }));
  const turn = await f.start(), result = await turn.run();
  expect(f.propose).toHaveBeenCalledOnce();
  expect(turn.driver.refusalCheck()).toBeNull();
  expect(result).toMatchObject({ native: { choices: [{ message: { content: 'agent completed' } }] } });
});

const claudeProse = (id: string, ...chunks: string[]) => ({
  ...assistantLine(''), message: { id, type: 'message', role: 'assistant', model: PINNED, content: chunks.map(text => ({ type: 'text', text })) },
});

it('preserves Claude text block and record chunks within one message ID across a tool exchange', async () => {
  const { entry, port } = await fixture(families[0]!);
  const deltas: string[] = [];
  const driver = createClaudeAgentDriver({ entry, port, model: PINNED, cliVersion: '9.1.0', runDir: '/run/dir',
    outputMaxBytes: 8192, quotaPolicy: nativeQuotaPolicy(), onDelta: delta => deltas.push(delta.text) });
  const feed = (event: unknown) => expect(driver.line(JSON.stringify(event))).toBeUndefined();
  const name = entry.bridge.toolPrefix + 'read_file', input = { path: 'scoped.txt' }, id = 'read-1';
  feed(initLine({ tools: [name], mcp_servers: [{ name: entry.bridge.serverName, status: 'connected' }] }));
  feed(claudeProse('preamble', 'I will che'));
  feed(claudeProse('preamble', '', 'ck the ', 'file.'));
  const tool = claudeProse('preamble');
  feed({ ...tool, message: { ...tool.message, content: [{ type: 'tool_use', id, name, input }] } });
  await driver.propose({ id, name: 'read_file', argumentsJson: JSON.stringify(input) },
    { kind: 'claude-tool-use', toolUseId: id, deckentCallId: id }, new AbortController().signal);
  feed({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } });
  feed(claudeProse('answer', '', 'The file is ', 'readable.'));
  feed(claudeProse('follow-up', ' Already spaced.'));
  feed(claudeProse('no-tool', 'Still contiguous.'));
  feed(resultLine('The file is readable. Already spaced.'));
  expect(driver.finish({ reason: 'exit', exitCode: 0, stdoutTruncated: false, stderrTruncated: false })).toMatchObject({ kind: 'completed' });
  expect(deltas).toEqual(['I will che', 'ck the ', 'file.', '\n\nThe file is ', 'readable.', ' Already spaced.', 'Still contiguous.']);
});

it.each(['tool first', 'text first', 'same message', 'existing whitespace', 'unsettled tool'] as const)(
  'uses only an intervening verified Claude tool for a paragraph boundary (%s)', async order => {
    const { entry, port } = await fixture(families[0]!);
    const deltas: string[] = [];
    const driver = createClaudeAgentDriver({ entry, port, model: PINNED, cliVersion: '9.1.0', runDir: '/run/dir',
      outputMaxBytes: 8192, quotaPolicy: nativeQuotaPolicy(), onDelta: delta => deltas.push(delta.text) });
    const feed = (event: unknown) => expect(driver.line(JSON.stringify(event))).toBeUndefined();
    const name = entry.bridge.toolPrefix + 'read_file', input = { path: 'scoped.txt' }, id = 'read-1';
    const settle = () => driver.propose({ id, name: 'read_file', argumentsJson: JSON.stringify(input) },
      { kind: 'claude-tool-use', toolUseId: id, deckentCallId: id }, new AbortController().signal);
    feed(initLine({ tools: [name], mcp_servers: [{ name: entry.bridge.serverName, status: 'connected' }] }));
    feed(claudeProse('first', 'Before.'));
    if (order !== 'unsettled tool') await settle();
    const prose = order === 'existing whitespace' ? ' After.' : 'After.';
    const line = claudeProse(order === 'same message' ? 'first' : 'second', prose), tool = { type: 'tool_use', id, name, input };
    const blocks = line.message.content;
    feed({ ...line, message: { ...line.message, content: order === 'text first' ? [...blocks, tool] : [tool, ...blocks] } });
    if (order === 'unsettled tool') await settle();
    feed(claudeProse('third', 'Next.'));
    expect(deltas).toEqual(['Before.', order === 'tool first' ? '\n\n' + prose : prose,
      order === 'text first' || order === 'unsettled tool' ? '\n\nNext.' : 'Next.']);
  });

it.each(['Claude', 'Codex'] as const)('separates %s prose around a settled tool in streamed and retained text', async provider => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  const canary = 'FIXTURE-LOGIN-CANARY-4cf027', masked = '‹secret:FIXTURE_LOGIN›';
  const before = 'I will check the file.', after = 'The file is readable.';
  const events = [claudeProse('preamble', 'I will che'), claudeProse('preamble', `ck the ${canary.slice(0, 12)}`, `${canary.slice(12)} file.`)];
  const f = await fixture(families[provider === 'Claude' ? 0 : 1]!, {
    calls: [{ name: 'read_file', arguments: { path: 'scoped.txt' } }],
    ...(provider === 'Claude' ? { events } : { preamble: before }),
    answer: after, loginCanary: canary,
  });
  const h = await f.start(), result = await h.run();
  const expectedBefore = provider === 'Claude' ? `I will check the ${masked} file.` : before;
  const expected = `${expectedBefore}\n\n${after} ${masked}`;
  expect(f.propose).toHaveBeenCalledOnce();
  expect(h.deltas.map(delta => delta.text).join('')).toBe(expected);
  expect(result).toMatchObject({ native: { choices: [{ message: { content: expected } }] } });
});

it.each(['ordinary prose', 'split registered secret'] as const)('renders real native deltas around a declined call and replays the recorded answer (%s)', async variant => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  const split = variant === 'split registered secret', prefix = 'fragment.', suffix = 'continuation-572394abc';
  const before = 'I will check the file.', after = 'The file was skipped.';
  const f = await fixture(families[0]!, { calls: [{ name: 'read_file', arguments: { path: 'scoped.txt' } }],
    events: [claudeProse('preamble', split ? `I saw ${prefix}` : before)], answer: split ? suffix : after,
    ...(split ? { loginCanary: prefix + suffix } : {}) });
  const expected = split ? 'I saw ‹secret:FIXTURE_LOGIN› ‹secret:FIXTURE_LOGIN›' : `${before}\n\n${after}`;
  const store = await openSqliteAgentTurnStore(join(f.c.root, 't5.sqlite'), { journalMode: 'wal', durability: 'full', busyTimeoutMs: 2_000 });
  close.push(async () => store.close());
  const tool = f.port.session.tools[0]!;
  const tools = [{ ...tool, inputSchema: { ...tool.inputSchema, properties: { path: { type: 'string' as const } } } }];
  const nativeSession = { ...f.port.session, tools }, messages = [{ role: 'user' as const, content: 'Read the scoped fixture.' }];
  const claim = { scopeId: 'scope', turnId: nativeSession.turnId, principalKey: 'fixture', requestDigest: 'a'.repeat(64), claimedAtMs: 1_000 };
  const input = { claim, messages, tools, nativeSession, signal: new AbortController().signal };
  const live: AgentTurnEvent[] = [], execute = vi.fn<AgentTurnPorts['execute']>();
  const invokeAgent = vi.fn<NonNullable<AgentTurnPorts['invokeAgent']>>(async ({ session }, onDelta, signal) => {
    const h = await f.start('continue', null, session);
    const response = await h.run(signal, onDelta);
    if (!('native' in response)) throw new Error('Expected native completion');
    const content = (response.native as { choices: { message: { content: string } }[] }).choices[0]!.message.content;
    return { status: 'responded', content, reasoning: '', toolCalls: [], finish: 'stop', usage: null };
  });
  const ports: AgentTurnPorts = { invokeAgent, execute, now: () => 1_000, describe: () => 'scoped.txt',
    invokeRound: async () => { throw new Error('unexpected pull round'); }, authorize: async () => 'require-approval',
    async requestApproval({ call }) {
      live.push({ kind: 'approval.requested', callId: call.id, approvalId: 'a', revision: 0, summary: 'Read the file', preview: 'scoped.txt', expiresAt: 2_000 });
      live.push({ kind: 'approval.settled', callId: call.id, approvalId: 'a', outcome: 'deny' });
      return 'deny';
    },
  };
  const result = await runDurableAgentTurn({ ...input, emit: event => live.push(event) }, store, ports);
  expect(result).toMatchObject({ finish: 'stop', answer: expected, toolCalls: 0, recorded: true, replayed: false });
  expect(live.filter(event => event.kind === 'text').map(event => event.text).join('')).toBe(expected);
  const units: AssistantUnit[] = [];
  let state = startAssistantStream(1_000);
  for await (const delta of streamTerminalAgentTurn({ projectRoot: f.c.root, scopeId: claim.scopeId, messages, options: {} }, {
    async chatTurn(_root, { turnId }, onEvent) {
      for (const event of live) if (event.kind !== 'done') onEvent(event);
      return { ...result, turnId, notices: [] };
    }, cancelChatTurn: async () => undefined, toolClass: () => 'read',
  })) {
    const step = renderAssistantStream(state, delta, 1_000);
    state = step.state; units.push(...step.staticUnits);
    if (split) for (const fragment of [prefix, suffix]) {
      expect(JSON.stringify({ units, tail: step.liveTail, delta })).not.toContain(fragment);
    }
  }
  if (split) expect(units).toMatchObject([
    { kind: 'text', markdown: 'I saw ', lead: true },
    { kind: 'tool', name: 'read_file', status: 'denied', declined: true },
    { kind: 'text', markdown: '‹secret:FIXTURE_LOGIN› ‹secret:FIXTURE_LOGIN›', lead: false },
  ]);
  else expect([units[0], units[1], units.at(-1)]).toMatchObject([
    { kind: 'text', markdown: expect.stringMatching(/^I will check the /u), lead: true },
    { kind: 'tool', name: 'read_file', target: 'scoped.txt', status: 'denied', declined: true },
    { kind: 'text', markdown: after, lead: false },
  ]);
  const replay: AgentTurnEvent[] = [];
  await expect(runDurableAgentTurn({ ...input, emit: event => replay.push(event) }, store, ports))
    .resolves.toMatchObject({ answer: expected, recorded: true, replayed: true, appendedCount: 0 });
  expect(replay).toEqual([{ kind: 'text', text: expected }, { kind: 'done', finish: 'stop', note: null }]);
  expect(invokeAgent).toHaveBeenCalledOnce();
  expect(execute).not.toHaveBeenCalled();
});

it.each(['Claude', 'Codex'] as const)('N1 2026-12-28: writes the whole %s sentence before the tool starts, once, and keeps a possible secret start back', async provider => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  const claude = provider === 'Claude', family = families[claude ? 0 : 1]!;
  const run = async (before: string, after: string, loginCanary?: string) => {
    const f = await fixture(family, { calls: [{ name: 'read_file', arguments: { path: 'scoped.txt' } }], answer: after, ...(loginCanary ? { loginCanary } : {}),
      ...(claude ? { events: [claudeProse('preamble', before)] } : { preamble: before }) });
    const seen: string[] = [];
    const propose = vi.fn<ToolSessionPort['propose']>(async (...args) => { seen.push('<tool>'); return f.propose(...args); });
    const h = await f.start('continue', null, { ...f.port, propose });
    const result = await h.run(undefined, delta => seen.push(delta.text)) as { native: { choices: { message: { content: string } }[] } };
    const shown = seen.join('');
    expect(result.native.choices[0]!.message.content).toBe(shown.replace('<tool>', ''));
    return shown;
  };
  expect(await run('Bilinen sınırlarını kontrol edeceğim.', 'Belgede ayrı bölümler var.'))
    .toBe('Bilinen sınırlarını kontrol edeceğim.<tool>\n\nBelgede ayrı bölümler var.');
  // What follows is kept verbatim, shown and retained alike: a comment, indented code (the driver adds its paragraph only before text), a last lone slash.
  for (const after of ['// açıklama', '    if (x) {\n\treturn 1;\n    }', '/']) expect(await run('Örnek:', after)).toBe(`Örnek:<tool>${after.startsWith(' ') ? '' : '\n\n'}${after}`);
  // A credential the tool interrupts: shown and retained are the record projection of the whole text.
  for (const [before, after] of [['önce Bearer', 'w12.Fictional0123456789 son'], ['API_KEY =', 'w12.Fictional0123456789 son'], ['önce sk-w12Fictional.', '0123 son'], ['önce eyJfictional.payload.signature', 'son'], ['önce https://user:w12Fictional@a.invalid.', 'son']] as const) {
    const shown = await run(before, after);
    expect(shown.replace('<tool>', '')).toBe(redactForRecord(`${before}\n\n${after}`)); expect(shown).not.toMatch(/fictional/iu);
  }
  // A tail that may still become a registered value is not released by the tool: neither part of it is ever shown.
  const split = await run('I saw fragment.', 'continuation-572394abc', 'fragment.continuation-572394abc');
  expect(split).toMatch(/^I saw <tool>/u); expect(split).not.toMatch(/fragment|continuation/u);
});

it('shows the sentence before the handed-over tool, and nothing after its cancellation', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  const f = await fixture(families[0]!, { events: [claudeProse('preamble', 'I will check the file.')], delayMs: 100,
    calls: [{ name: 'read_file', arguments: { path: 'scoped.txt' } }] });
  const controller = new AbortController(), onDelta = vi.fn<ModelInvocationDeltaSink>();
  const propose = vi.fn<ToolSessionPort['propose']>((...args) => {
    controller.abort();
    return f.propose(...args);
  });
  const h = await f.start('continue', null, { ...f.port, propose });
  await expect(h.run(controller.signal, onDelta)).rejects.toThrow('HEADLESS_OUTCOME_UNKNOWN');
  expect(propose).toHaveBeenCalledOnce();
  expect(onDelta).toHaveBeenCalledBefore(propose);
  expect(h.deltas.map(delta => delta.text)).toEqual(['I will check the ', 'file.']);
});

it('WER-A chat continues after synthetic nonzero and sealed NO, and stops session and uncertain records', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  for (const variant of ['nonzero', 'person-no', 'session', 'uncertain'] as const) {
    const f = await fixture(families[1]!, { failedTool: true, calls: [{ name: 'run_shell', arguments: errorCallArgs }] });
    await withRecordedToolError(f.c.root, variant, async port => {
      const h = await f.start('continue', null, port), response = await h.run();
      expect(response, variant).toMatchObject(variant === 'nonzero' || variant === 'person-no' ?
        { native: { choices: [{ message: { content: 'agent completed' } }] } } : { kind: 'rejected' });
    });
  }
});
it.skipIf(process.platform !== 'linux' || process.arch !== 'x64')('uses the native program for governed chat and worker readiness, then discards the old observation after a payload update', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  const f = await fixture(families[1]!, {}, true), h = await f.start();
  expect(h.execution.executable).toBe(f.program);
  const read = () => readNativeAgentObservation(f.profile), runtime = { readiness: { read } };
  expect(await read()).toMatchObject({ toolSurface: null, plugins: null, bridge: null });
  expect(await nativeChatVerificationExecution(f.profile, runtime)).toEqual(h.execution);
  expect(await h.run()).toMatchObject({ native: { choices: [{ message: { content: 'agent completed' } }] } });
  expect(await read()).toMatchObject({ toolSurface: true, execution: { executable: f.program } });
  expect(await inspectNativeChat(f.profile, runtime)).toEqual({ state: 'ready', execution: h.execution });
  const binding = { schemaVersion: 1 as const, connectionId: '00000000-0000-4000-8000-000000000001', resourceKey: 'npm-fixture',
    profileDigest: h.execution.profileDigest, protocolFamily: f.profile.protocol.family,
    definition: nativeCliHeadlessDefinitionSchema.parse(f.profile.adapter.definition) };
  const readiness = () => inspectNativeCliWorker(binding, { async readiness() {
    const current = await read();
    return current ? { state: 'ready', execution: current.execution } : { state: 'unknown', reason: 'NATIVE_AGENT_CAPABILITY_UNSEALED' };
  }, f08: async () => h.execution });
  expect(await readiness()).toMatchObject({ state: 'ready', execution: { executable: f.program } });
  await writeFile(f.program, '\n// updated native program\n', { flag: 'a' });
  expect(await read()).toBeNull();
  expect(await readNativeAgentObservation(f.profile, Date.now, true)).toBeNull();
  expect(await nativeChatVerificationExecution(f.profile, runtime)).toBeNull();
  expect(await inspectNativeChat(f.profile, runtime)).toEqual({ state: 'unknown', reason: 'NATIVE_AGENT_CLI_UNAVAILABLE' });
  expect(await readiness()).toMatchObject({ state: 'waiting', reason: 'NATIVE_AGENT_CAPABILITY_UNSEALED' });
});

it('stops unexpected Claude plugins and Codex native items before accepting tools; the refusal stops only that turn', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  for (const family of families) {
    const f = await fixture(family!, { pluginMismatch: true, nativeItem: true, calls: [{ name: 'read_file', arguments: { path: 'scoped.txt' } }] });
    const h = await f.start();
    expect(await h.run()).toMatchObject({ kind: 'rejected' });
    expect(f.propose).not.toHaveBeenCalled();
    expect(h.driver.refusal()).toBe(f.entry.agent.transport.kind === 'claude-mcp' ? 'NATIVE_AGENT_PLUGIN_UNEXPECTED' : 'NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED');
    await notPaused(f.profile);
  }
});

it('R5b: retains which Claude stream check refused and identifier-only facts, never the call arguments', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  const f = await fixture(registry.adapters.claude.capabilities.eventStream!, { calls: [{ name: 'list_dir', arguments: { path: '/secret-argument-canary' } }] });
  const h = await f.start(), result = await h.run();
  expect(result).toMatchObject({ kind: 'rejected' });
  const body = result.kind === 'rejected' ? readHeadlessRejection(result.evidence) : null;
  expect(body).toMatchObject({ refusal: 'guard', field: 'agent-surface:tool-use', subtype: "name=? prefix=1 offered=0" });
  expect(JSON.stringify(body)).not.toContain('secret-argument-canary');
  expect(f.propose).not.toHaveBeenCalled();
  // Y25/Y26: a model check returns its own rejection (the receipt names it) and keeps its check for a turn whose receipt cannot be recorded.
  const other = await (await fixture(registry.adapters.claude.capabilities.eventStream!, { events: [{ type: 'assistant', message: { model: 'other-model', content: [] } }] })).start();
  const mismatch = await other.run();
  expect(mismatch.kind === 'rejected' ? readHeadlessRejection(mismatch.evidence) : null).toMatchObject({ refusal: 'model-mismatch', field: 'assistant', subtype: 'model-reported' });
  expect(other.driver.refusal()).toBeNull();
  expect(other.driver.returnedRefusal()).toEqual({ reason: 'NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED', check: 'agent-surface:assistant' });
  await notPaused(f.profile);
});
it('R6b/R5b: Claude keepalive and thinking-token notices keep the turn; a keepalive naming an unknown call still stops it', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  const calls = [{ name: 'read_file', arguments: { path: 'scoped.txt' } }], family = registry.adapters.claude.capabilities.eventStream!;
  const ok = await (await fixture(family, { heartbeat: 'known', thinkingTokens: true, calls })).start();
  expect(await ok.run()).toMatchObject({ native: { choices: [{ message: { content: 'agent completed' } }] } });
  const foreign = await fixture(family, { heartbeat: 'foreign', calls }), h = await foreign.start(), result = await h.run();
  expect(result.kind === 'rejected' ? readHeadlessRejection(result.evidence) : null).toMatchObject({ field: 'agent-surface:subagent' });
});
it('owner 2026-11-05: an unrecognised Claude event is a turn note; a registry stop event stops only that turn', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  const calls = [{ name: 'read_file', arguments: { path: 'scoped.txt' } }], family = registry.adapters.claude.capabilities.eventStream!;
  const noted = await (await fixture(family, { events: [{ type: 'system', subtype: 'future_notice', text: 'never echoed' }], calls })).start();
  expect(await noted.run()).toMatchObject({ native: { choices: [{ message: { content: 'agent completed' } }] } });
  expect(noted.driver.notices()).toEqual(['system/future_notice']);
  const names = ['cc-plugin-sec-default', 'cc-plugin-agents-md', 'cc-plugin-telemetry', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring', 'cc-plugin-unseen'];
  const plugins = names.map(name => ({ name, path: 'builtin', source: `${name}@builtin` }));
  const builtin = await (await fixture(family, { init: { plugins }, calls })).start();
  expect(await builtin.run()).toMatchObject({ native: { headless: { builtinPlugins: expect.arrayContaining(['cc-plugin-unseen']) } } });
  for (const init of [{ plugin_errors: [{ plugin: 'cc-plugin-unseen', type: 'failed' }] }, { skills: ['extra'] }, { slash_commands: ['extra'] }]) {
    const bad = await fixture(family, { init: { plugins, ...init }, calls }), blocked = await bad.start();
    expect(await blocked.run()).toMatchObject({ kind: 'rejected' });
    expect(bad.propose).not.toHaveBeenCalled();
  }

  const f = await fixture(family, { events: [{ type: 'system', subtype: 'permission_denied' }], calls }), h = await f.start(), result = await h.run();
  expect(result.kind === 'rejected' ? readHeadlessRejection(result.evidence) : null).toMatchObject({ field: 'agent-surface:event', subtype: 'system/permission_denied' });
  await notPaused(f.profile);
  for (const event of [{ type: 'system', subtype: 'Permission_Denied' }, { type: 'system', subtype: 'odd name' }]) {
    const g = await fixture(family, { events: [event], calls }), r = await (await g.start()).run();
    expect(r.kind === 'rejected' ? readHeadlessRejection(r.evidence) : null).toMatchObject({ field: 'agent-surface:event' });
  }
});
it('keeps cancelled calls unknown, closes the process and removes token-bearing files for both CLI families', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  for (const family of families) {
    const f = await fixture(family!, { hang: true }), h = await f.start();
    const signal = AbortSignal.timeout(750);
    const pending = h.run(signal);
    await expect(pending).rejects.toThrow();
    expect(signal.aborted).toBe(true);
    await expect(pending).rejects.toBe(signal.reason);
    expect(h.deltas.map(delta => delta.text).join('')).toContain('K16-WAITING');
    expect((await readdir(join(f.c.root, 'state'))).filter(name => name.startsWith('agent-run-'))).toEqual([]);
    expect(await readdir(join(f.c.root, 'state', 'run'))).toEqual([]);
    expect(await readNativeAgentObservation(f.profile)).not.toMatchObject({ toolSurface: true });
    expect(f.propose).not.toHaveBeenCalled();
  }
});

it('records Claude subscription limits in the existing strict refusal and renders the same EN/TR family as plain chat', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  for (const info of [
    { status: 'rejected', rateLimitType: 'five_hour', resetsAt: 1792773600 },
    { status: 'rejected', rateLimitType: 'seven_day_opus', overageStatus: 'rejected' },
    { status: 'rejected', rateLimitType: 'odd\n\u001b' + 'x'.repeat(200) },
    { status: 'future-status', rateLimitType: 'seven_day' }, {},
    { status: 'rejected', errorCode: 'credits_required' },
  ]) {
    const f = await fixture(families[0]!, { events: [{ type: 'rate_limit_event', rate_limit_info: info }] });
    const h = await f.start(), result = await h.run();
    expect(result.kind).toBe('rejected');
    const body = result.kind === 'rejected' ? readHeadlessRejection(result.evidence) : null;
    expect(body).not.toBeNull(); expect(body!.schemaVersion).toBe(1);
    expect(body).toMatchObject({ resetsAtMs: 'resetsAt' in info ? 1792773600000 : null });
    expect(f.propose).not.toHaveBeenCalled();
    expect(h.driver.refusal()).toBeNull(); // A limit never becomes the misleading unexpected-tool notice.
    if ('errorCode' in info) expect.soft(h.driver.returnedRefusal()).toMatchObject({ body: { refusal: 'credits-required' } });
    for (const language of ['en', 'tr'] as const) {
      const text = nativeQuotaText(body!, language)!;
      expect(text).not.toMatch(/\{\w+\}/u); expect(text).not.toContain('\n'); expect(text).not.toContain('\u001b');
      if ('errorCode' in info) { expect(text).toContain(language === 'en' ? 'extra credits' : 'ek kredi'); continue; }
      if (!('status' in info) || info.status === 'future-status') {
        expect(text).toContain(language === 'en' ? 'Unknown limit status' : 'Bilinmeyen limit durumu');
        expect(text).toContain('status' in info ? 'future-status' : '?'); continue;
      }
      expect(body).toMatchObject({ refusal: 'quota', subtype: 'rejected' });
      expect(text).toContain(language === 'en' ? 'stopped this turn instead of continuing on paid extra usage' : 'bu turu ücretli ek kullanımla sürdürmek yerine durdurdu');
      expect(text).toContain('deckent models login --connection claude-cli-subscription');
      expect(text).toContain('resetsAt' in info ? clockText(1792773600000) : language === 'en' ? 'unknown' : 'bilinmiyor');
      if (info.rateLimitType === 'five_hour') expect(text).toContain(language === 'en' ? 'five-hour window' : 'beş saatlik pencere');
      if (info.rateLimitType === 'seven_day_opus') expect(text).toContain(language === 'en' ? 'weekly window for Opus' : 'Opus için haftalık pencere');
      if (info.rateLimitType?.startsWith('odd')) { expect(body).toMatchObject({ field: 'odd__' + 'x'.repeat(19) }); expect(text).toContain('odd__' + 'x'.repeat(19)); }
    }
  }
  // C4: a failed result with a registered provider status keeps that classification; the evidence stays incomplete (the outcome is not moved).
  const failed = await (await fixture(families[0]!, { result: { is_error: true, subtype: 'error_during_execution', api_error_status: 429 } })).start(), settled = await failed.run();
  expect(settled.kind === 'rejected' ? [settled.evidence.reason, settled.evidence.body.complete, readHeadlessRejection(settled.evidence)] : null)
    .toMatchObject(['interrupted', false, { refusal: 'quota', status: 429 }]);
  expect(failed.driver.returnedRefusal()).toMatchObject({ body: { refusal: 'quota', status: 429 } });
});

it('names a Claude CLI notice by its typed error in guarded chat and in a worker, and shows none of it as an answer', async () => {
  const { entry, port } = await fixture(families[0]!), exit = { reason: 'exit', exitCode: 0, stdoutTruncated: false, stderrTruncated: false };
  for (const [error, refusal, failureCode] of [['authentication_failed', 'login-required', 'NATIVE_AGENT_LOGIN_REQUIRED'], ['rate_limit', 'quota', 'HEADLESS_WORKER_RESULT__REASON_QUOTA'],
    ['billing_error', 'credits-required', 'HEADLESS_CREDITS_REQUIRED'], ['server_error', 'provider-error', 'HEADLESS_WORKER_RESULT__REASON_PROVIDER_ERROR']] as const) {
    const deltas: string[] = [], driver = createClaudeAgentDriver({ entry, port, model: PINNED, cliVersion: '9.1.0', runDir: '/run/dir',
      outputMaxBytes: 8192, quotaPolicy: nativeQuotaPolicy(), onDelta: delta => deltas.push(delta.text) });
    driver.line(JSON.stringify(initLine({ tools: [entry.bridge.toolPrefix + 'read_file'], mcp_servers: [{ name: entry.bridge.serverName, status: 'connected' }] })));
    expect(driver.line(JSON.stringify(noticeLine('Notice', error)))).toBe('stop');
    expect(driver.line(JSON.stringify(resultLine('Notice')))).toBe('stop');
    const finished = driver.finish(exit);
    expect(finished).toMatchObject({ kind: 'refused', rejection: { refusal } });
    expect(deltas).toEqual([]);
    expect(nativeWorkerProcessResult({ ...exit, limit: null }, false, false, finished)).toMatchObject({ status: 'failed', failureCode });
  }
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  const h = await (await fixture(families[0]!, { events: [noticeLine('Not logged in', 'authentication_failed')] })).start(), result = await h.run();
  expect(result.kind === 'rejected' ? readHeadlessRejection(result.evidence) : null).toMatchObject({ refusal: 'login-required' });
  expect(h.driver.refusal()).toBeNull();
  expect(h.driver.returnedRefusal()).toMatchObject({ body: { refusal: 'login-required' } });
});

it('D2 preserves a typed Codex usage limit and names a guard check without claiming an unexpected tool', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  const quota = await (await fixture(families[1]!, { events: [{ type: 'turn.failed', error: { message: 'Rate limit reached' } }] })).start();
  const result = await quota.run();
  expect(result.kind).toBe('rejected');
  const guard = await (await fixture(families[1]!, { events: [{ type: 'turn.completed', usage: null }] })).start();
  expect(await guard.run()).toMatchObject({ kind: 'rejected' });
  expect(guard.driver.refusalCheck()).toBe('usage');
  const body = result.kind === 'rejected' ? readHeadlessRejection(result.evidence) : null;
  expect(body).toMatchObject({ refusal: 'quota' }); expect(quota.driver.refusal()).toBeNull();
  for (const locale of ['en', 'tr'] as const) {
    expect(nativeQuotaText(body!, locale)).toContain(locale === 'en' ? 'usage limit' : 'kullanım sınırı');
    const text = nativeAgentReasonText(guard.driver.refusal()!, locale, false, true, guard.driver.refusalCheck());
    expect(text).toBe(locale === 'en' ? "The CLI's tool surface or tool protocol could not be verified as expected. (usage)"
      : "CLI'ın araç yüzeyi veya araç protokolü beklendiği gibi doğrulanamadı. (usage)");
    expect(text).not.toContain(locale === 'en' ? 'unexpected tool' : 'beklenmedik bir araç');
  }
});

it('keeps paid extra usage in open native evidence and stops it only on the configured choice', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  for (const info of [{ status: 'rejected', overageStatus: 'allowed', rateLimitType: 'five_hour', resetsAt: 1792773600 },
    { status: 'allowed', overageInUse: true }]) {
    const secret = 'canary-plugin-secret', f = await fixture(families[0]!, { events: [{ type: 'rate_limit_event', rate_limit_info: info }], loginCanary: secret,
      init: { plugins: [{ name: secret, path: 'builtin', source: `${secret}@builtin` }] } });
    const delivered = vi.fn(async () => { expect(continued.deltas).toEqual([]); });
    const continued = await f.start('continue', delivered);
    expect(await continued.run()).toMatchObject({ native: { headless: { paidExtraUsage: { kind: 'overage', status: info.status } } } });
    expect(delivered).toHaveBeenCalledTimes(1);
    const noNotice = await f.start('continue', null), refused = await noNotice.run();
    expect(refused.kind).toBe('rejected');
    if (refused.kind === 'rejected') expect(readHeadlessRejection(refused.evidence)).toMatchObject({ refusal: 'quota' });
    const throws = await f.start('continue', async () => { throw new Error('delivery'); });
    expect((await throws.run()).kind).toBe('rejected');
    // The plan-usage writer keeps the first paid fact however the notice went: delivered, no receiver, or failed.
    // A built-in plugin named like a known secret is only counted, never kept.
    for (const ran of [continued, noNotice, throws]) expect(ran.observations).toEqual([expect.objectContaining({ builtinPlugins: { names: [], omitted: 1 },
      paidExtraUsage: expect.objectContaining({ kind: 'overage', status: info.status }) })]);
    expect(JSON.stringify(continued.observations)).not.toContain(secret);
    // One attribution rule for the stored fact: a paid line naming no session is this call's; one naming another session is shown and the turn
    // continues as before, but its fact is never stored.
    // A malformed (numeric) session id never counts as the accepted session, even when the init carried the same value.
    for (const named of [null, 's-other', 7]) {
      const g = await fixture(families[0]!, { events: [{ type: 'rate_limit_event', rate_limit_info: info, session_id: named }], ...(named === 7 ? { init: { session_id: 7 } } : {}) });
      const turn = await g.start('continue', async () => undefined);
      expect(await turn.run(), String(named)).toMatchObject({ native: { headless: { paidExtraUsage: { kind: 'overage', status: info.status } } } });
      expect(turn.observations, String(named)).toEqual(named === null ? [expect.objectContaining({ paidExtraUsage: expect.objectContaining({ kind: 'overage', status: info.status }) })] : []);
    }
    const stopped = await f.start('stop-at-limit'), result = await stopped.run();
    expect(result.kind).toBe('rejected');
    if (result.kind === 'rejected') expect(readHeadlessRejection(result.evidence)).toMatchObject({ refusal: 'quota', subtype: info.status });
  }
});

it('refuses a Codex collaboration item before a Deckent proposal even when the first surface has no seal', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  const f = await fixture(families[1]!, { nativeItem: 'collab_tool_call', calls: [{ name: 'read_file', arguments: { path: 'scoped.txt' } }] });
  const h = await f.start();
  expect(await h.run()).toMatchObject({ kind: 'rejected' });
  expect(f.propose).not.toHaveBeenCalled();
  expect(h.driver.refusal()).toBe('NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED');
  await notPaused(f.profile);
  expect(f.entry.agent.args).toContain('agents.enabled=false');
  expect(f.entry.agent.args).toContain('features.plugins=false');
});

it('holds a Codex MCP call until its item arrives; one whose item never comes before the output ends is refused, never delegated', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  const f = await fixture(families[1]!, { proposalBeforeItem: true, calls: [{ name: 'read_file', arguments: { path: 'scoped.txt' } }] });
  const h = await f.start();
  expect(await h.run()).toMatchObject({ kind: 'rejected' });
  expect(f.propose).not.toHaveBeenCalled();
  expect(h.driver.refusal()).toBe('NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED'); expect(h.driver.refusalCheck()).toBe('proposal-order');
  await notPaused(f.profile);
  // A line past the runner's limit while the call waits keeps the response-limit result; the unmatched call still never runs.
  const over = await fixture(families[1]!, { proposalBeforeItem: true, overlongLine: true, calls: [{ name: 'read_file', arguments: { path: 'scoped.txt' } }] }), limited = await (await over.start()).run();
  expect(limited.kind === 'rejected' && readHeadlessRejection(limited.evidence)).toMatchObject({ refusal: 'response-limit' }); expect(over.propose).not.toHaveBeenCalled();
  // The call reaches the bridge before its item.started line: it waits for that line and runs once, as in the usual order.
  const late = await fixture(families[1]!, { itemAfterCall: true, calls: [{ name: 'read_file', arguments: { path: 'scoped.txt' } }] }), held = await late.start();
  expect(await held.run()).not.toMatchObject({ kind: 'rejected' });
  expect(late.propose).toHaveBeenCalledTimes(1); expect(held.driver.refusal()).toBeNull();
  // A call held while the turn waits keeps why it never ran: a person's cancel is the cancel result, the turn's own timeout the unknown one.
  const heldCall = (h2: Awaited<ReturnType<typeof f.start>>, signal: AbortSignal) => h2.driver.port.propose({ id: 'held', name: 'read_file', argumentsJson: JSON.stringify({ path: 'scoped.txt' }) },
    { kind: 'codex-mcp', callId: 'held', itemId: 'wire-held', deckentCallId: 'held' }, signal);
  for (const ending of ['cancel', 'timeout'] as const) {
    const waiting = await fixture(families[1]!, { hang: true }), turn = await waiting.start(), stop = new AbortController(), run = turn.run(stop.signal);
    await vi.waitFor(() => expect(turn.deltas.map(delta => delta.text).join('')).toContain('K16-WAITING'));
    const call = heldCall(turn, stop.signal);
    if (ending === 'cancel') stop.abort();
    await expect(call, ending).rejects.toMatchObject({ code: 'HEADLESS_REQUEST_INVALID' });
    if (ending === 'cancel') await expect(run).rejects.toBe(stop.signal.reason); else await expect(run).rejects.toThrow('HEADLESS_OUTCOME_UNKNOWN');
    expect(waiting.propose, ending).not.toHaveBeenCalled(); expect(turn.driver.refusal(), ending).toBeNull();
  }
});

it('Card 168 stops the Codex chat turn with the reservation reason and accepts the next message on the same target', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  const family = families[1]!, name = 'read_file', args = { path: 'scoped.txt' }, entry = nativeCliAgent(family)!;
  const f = await fixture(family, { calls: [{ name, arguments: args }], turns: [{ when: 'Read the scoped fixture.', hang: true,
    events: [{ type: 'item.started', item: { id: 'open-item', type: 'mcp_tool_call', server: entry.bridge.serverName,
      tool: name, arguments: args, status: 'in_progress', result: null, error: null } }] }] });
  const h = await f.start(), stop = new AbortController(), pending = h.run(stop.signal);
  const propose = (id: string) => h.driver.port.propose({ id, name, argumentsJson: JSON.stringify(args) },
    { kind: 'codex-mcp', callId: id, itemId: `wire-${id}`, deckentCallId: id }, stop.signal);
  try {
    await vi.waitFor(() => expect(h.deltas.map(delta => delta.text).join('')).toContain('K16-WAITING'));
    const first = await propose('first');
    await expect(propose('second')).rejects.toMatchObject({ code: 'HEADLESS_REQUEST_INVALID' });
    expect(first).toMatchObject({ deckentCallId: 'first', outcome: { status: 'ok', text: 'scoped read result' } });
    expect(f.propose).toHaveBeenCalledOnce();
    const result = await pending;
    expect(result.kind === 'rejected' && readHeadlessRejection(result.evidence)).toMatchObject({ refusal: 'guard', field: 'mcp-item-reservation' });
    expect(h.driver.refusalCheck()).toBe('mcp-item-reservation');
    await notPaused(f.profile);
  } finally { stop.abort(); await pending.catch(() => undefined); }
  const next = await f.start('continue', null, f.port, 'Read the fixture again.');
  expect(await next.run()).toMatchObject({ native: { choices: [{ message: { content: 'agent completed' } }] } });
  expect(f.propose).toHaveBeenCalledTimes(2);
});

it('Card 168 renders the reservation refusal in both languages during active Codex planning', async () => {
  if (!await nativeAgentRealmAvailable(expect.getState().testPath ?? 'unknown', expect.getState().currentTestName ?? 'unknown')) return;
  const family = families[1]!, name = 'propose_work', args = { request: 'Prepare work' }, entry = nativeCliAgent(family)!;
  const f = await fixture(family, { hang: true, events: [{ type: 'item.started', item: { id: 'open-item', type: 'mcp_tool_call',
    server: entry.bridge.serverName, tool: name, arguments: args, status: 'in_progress', result: null, error: null } }] });
  let active = false;
  const planning: SameTurnPlanningPort = {
    get active() { return active; }, pin: null, normalClosed: false, bindDeliveryProjection: vi.fn(), bindNativeSession: vi.fn(),
    beforeTool: vi.fn(), privateResult: () => null, preparationSettled: vi.fn(), preparationDelivered: vi.fn(),
    terminalEnvelope: vi.fn(), nativeClosed: vi.fn(), responseBody: vi.fn(), abandon: vi.fn(),
  };
  const host: SameTurnToolSessionPort = {
    ...f.port, planning, session: { ...f.port.session, tools: [{ ...f.port.session.tools[0]!, name }] },
    propose: (...parameters) => { active = true; return f.propose(...parameters); },
  };
  const h = await f.start('continue', null, host), stop = new AbortController();
  const pending = expect(h.run(stop.signal)).rejects.toMatchObject({ code: 'BRAIN_SAME_TURN_REFUSED' });
  const propose = (id: string) => h.driver.port.propose({ id, name, argumentsJson: JSON.stringify(args) },
    { kind: 'codex-mcp', callId: id, itemId: `wire-${id}`, deckentCallId: id }, stop.signal);
  try {
    await vi.waitFor(() => expect(h.deltas.map(delta => delta.text).join('')).toContain('K16-WAITING'));
    expect(await propose('first')).toMatchObject({ deckentCallId: 'first' });
    expect(planning.active).toBe(true);
    await expect(propose('second')).rejects.toMatchObject({ code: 'HEADLESS_REQUEST_INVALID' });
    expect(f.propose).toHaveBeenCalledOnce();
    await pending;
    const reason = h.driver.refusal();
    expect(reason).toBe('NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED');
    for (const locale of ['en', 'tr'] as const) {
      expect.soft(nativeAgentReasonText(reason!, locale, false, true, h.driver.refusalCheck())).toBe(t('headless.agent.toolItemStopped', {}, locale));
    }
  } finally { stop.abort(); await pending.catch(() => undefined); }
});
