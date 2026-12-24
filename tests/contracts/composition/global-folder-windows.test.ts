// The terminal's own windows over the real ports: a global folder that did not exist when the window was drawn, and that somebody else makes while it is open, gets nothing.
import { mkdir, mkdtemp, readdir, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { createElement, type ReactElement } from 'react';
import { render } from 'ink';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as adapters from '#adapters/index.js';
import { runConfiguredMcpCommand } from '#composition/core/agent-turn/index.js';
import { createConfiguredConfigApplication, resolveConfiguredConfigPrincipal } from '#composition/core/config/index.js';
import { assertGlobalConfigEnvironment, clearConfigCache, globalConfigOptions } from '#platform/index.js';
import { themePanelPort } from '#surfaces/core/cli-terminal/index.js';
import { mcpPanelPort } from '#surfaces/core/mcp-presentation/index.js';
import { McpPanel, ThemePanel } from '#surfaces/core/terminal-panels/index.js';
import { DECISION_ARM_DEFAULT, WindowStackProvider } from '#surfaces/core/terminal-window/index.js';
import { terminalPanelLabels } from '#surfaces/core/work-labels/index.js';
import { me, runtime } from '../support/chat-turn-harness.js';
import { personMarkersUnset } from '../support/person-env.js';

class Screen extends Writable {
  frame = ''; readonly isTTY = true; readonly columns = 100; readonly rows = 40;
  override _write(chunk: Buffer, _encoding: string, done: () => void) { const text = chunk.toString('utf8'); if (text.length > 20) this.frame = text; done(); }
}
const settle = (ms: number) => new Promise(resolve => setTimeout(resolve, ms)), mounted: { unmount(): void }[] = [];
beforeEach(() => { for (const key of Object.keys(personMarkersUnset())) vi.stubEnv(key, undefined); vi.spyOn(adapters, 'attestLocalInteractiveTerminal').mockResolvedValue(true); });
afterEach(() => { for (const instance of mounted.splice(0)) instance.unmount(); vi.unstubAllEnvs(); vi.restoreAllMocks(); clearConfigCache(); });
function open(node: ReactElement) {
  const stdout = new Screen(), stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
  mounted.push(render(createElement(WindowStackProvider, null, node), { stdout: stdout as never, stdin: stdin as never, debug: true, exitOnCtrlC: false, patchConsole: false }));
  return { shows: (text: string) => vi.waitFor(() => { expect(stdout.frame).toContain(text); }, { timeout: 10_000 }), press: async (key: string) => { await settle(DECISION_ARM_DEFAULT + 150); stdin.write(key); } };
}
const DOWN = '\u001B[B', ENTER = '\r';

it.skipIf(process.platform !== 'linux').each(['mcp', 'theme'])('[requires Linux isolation] /%s: a folder made by somebody else while the window is open is not the one the person answered for', async kind => {
  const f = await runtime({ noServer: true, extraGrants: [{ id: 'config', effect: 'allow', actions: ['write'], scopes: 'all', principals: me, resource: { kind: 'config', ids: 'all' } }] }), folder = join(f.data, 'later'), options = { env: { ...f.env, DECKENT_GLOBAL_HOME: folder } }, registry = join(f.project, '.deckent', 'mcp.json');
  const servers = JSON.stringify({ mcpServers: { mine: { command: '/bin/true' } } }); await writeFile(registry, servers);
  const path = join(f.project, '.deckent', 'config.json'), config = JSON.parse(await readFile(path, 'utf8')) as { terminal: object };
  await writeFile(path, JSON.stringify({ ...config, terminal: { ...config.terminal, scopeId: 'scope' } }));
  const labels = terminalPanelLabels('en'), errors: unknown[] = [], closed = vi.fn(), common = { labels, push: () => {}, onError: (error: unknown) => { errors.push(error); }, onClose: closed };
  if (kind === 'mcp') {
    const window = open(createElement(McpPanel, { ...common, errorText: String, port: mcpPanelPort(f.project, runConfiguredMcpCommand as never, options, 'en') }));
    await window.shows('mine'); await window.press(DOWN); await window.press(ENTER); await window.shows(labels.mcp.actions.remove);
    await window.press(DOWN); await window.press(DOWN); // detail, approve, remove
    await window.press(ENTER); await window.shows(`${labels.mcp.actions.remove}: mine`);
    await mkdir(folder, { mode: 0o700 }); await window.press('y');
  } else {
    const port = themePanelPort(f.project, { configApplication: createConfiguredConfigApplication, resolveConfigPrincipal: resolveConfiguredConfigPrincipal } as never, options, 'en',
      { setting: 'auto', capability: 'none', background: () => null, apply: () => {} });
    const window = open(createElement(ThemePanel, { ...common, port, openApproval: () => {} }));
    await window.shows('Dark'); await mkdir(folder, { mode: 0o700 }); await window.press(DOWN); await window.press(ENTER);
  }
  await vi.waitFor(() => { expect(errors).toHaveLength(1); }, { timeout: 10_000 });
  expect(errors[0]).toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD', params: { reason: 'global-target-changed' } });
  expect(await readdir(folder)).toEqual([]); expect(await readFile(registry, 'utf8')).toBe(servers);
}, 60_000);
it.skipIf(process.platform !== 'linux')('[requires Linux isolation] first start: a folder made by somebody else while its own question card is open is not the one the person answered for', async () => {
  const { askOnboardingQuestion } = await import('#surfaces/core/terminal-onboarding/internal/question.js');
  const root = await mkdtemp(join(tmpdir(), 'dk-onboarding-folder-')), folder = join(root, 'later');
  try {
    const { env } = await globalConfigOptions({ env: { HOME: root, DECKENT_GLOBAL_HOME: folder } }), stop = new AbortController(), stdout = new Screen();
    const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() { return stdin; }, ref() { return stdin; }, unref() { return stdin; } });
    const asked = askOnboardingQuestion({ title: 'Install here?', body: [], choices: [{ id: 'yes', label: 'Yes' }], step: 1, total: 1 },
      { stdin, stdout, stderr: new Screen(), locale: 'en', env, signal: stop.signal } as never);
    await vi.waitFor(() => { expect(stdout.frame).not.toBe(''); }, { timeout: 10_000 });
    await mkdir(folder, { mode: 0o700 }); stop.abort(); await asked;
    await expect(assertGlobalConfigEnvironment(env)).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD', params: { reason: 'global-target-changed' } });
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30_000);
