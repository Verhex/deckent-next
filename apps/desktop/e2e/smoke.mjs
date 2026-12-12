// Embedded-WebDriver smoke: a disposable deckent installation and service in a scratch folder, the e2e build of the app pointed at it,
// and one walk: the window shows the service's status read through the Rust client (never by the renderer).
// Usage: node e2e/smoke.mjs   (after `npm run build:e2e` and the repository's `npm run build`; needs a display, e.g. xvfb-run)
//   DECKENT_SMOKE_SCRATCH  folder for the disposable HOME and project (default: a new folder under the OS temp directory)
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { remote } from 'webdriverio';

const app = new URL('..', import.meta.url).pathname, repo = join(app, '../..');
const cli = join(repo, 'dist/composition/core/cli/internal/entry.js');
const binary = join(process.env.CARGO_TARGET_DIR ?? join(app, 'src-tauri/target'), 'debug/deckent-desktop');
const POLL_MS = 100, LIMIT_MS = 60_000, PORT = Number(process.env.TAURI_WEBDRIVER_PORT ?? 4445);
for (const file of [cli, binary]) if (!existsSync(file)) { console.error(`missing ${file}: build the repository and npm run build:e2e first`); process.exit(2); }

const base = process.env.DECKENT_SMOKE_SCRATCH ?? tmpdir(); mkdirSync(base, { recursive: true });
const scratch = realpathSync(mkdtempSync(join(base, 'desktop-smoke-'))), home = join(scratch, 'home'), project = join(scratch, 'project');
mkdirSync(home); mkdirSync(project);
const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local/share'), XDG_CACHE_HOME: join(home, '.cache') };
for (const name of ['CI', 'CLAUDECODE', 'AI_AGENT', 'CLAUDE_CODE_ENTRYPOINT']) delete env[name];
const deckent = (...args) => execFileSync(process.execPath, [cli, ...args], { cwd: project, env, encoding: 'utf8' });
/** Polls `probe` until it returns a value; a throw (not up yet) counts as not yet. */
const until = async (what, probe) => {
  for (const start = Date.now(); Date.now() - start < LIMIT_MS; await delay(POLL_MS)) {
    try { const value = await probe(); if (value) return value; } catch { /* not yet */ }
  }
  throw new Error(`timed out waiting for ${what}`);
};

deckent('init', '--yes', '--scope', 's');
// The socket the service will publish: refuse to go on unless its installation path is inside this scratch folder.
const socketResource = JSON.parse(deckent('paths', '--json')).resources.runtimeSocket;
if (!realpathSync(join(socketResource, '..')).startsWith(scratch + sep)) throw new Error(`STOP: the service socket ${socketResource} is outside ${scratch}`);
const endpoint = join('/tmp', `dk-${process.getuid()}-${createHash('sha256').update(socketResource).digest('hex')}`, 's');
if (!deckent('paths').includes(endpoint)) throw new Error(`STOP: deckent paths does not name ${endpoint} as the socket really used`);
const service = spawn(process.execPath, [cli, 'runtime', 'serve'], { cwd: project, env, stdio: ['ignore', 'pipe', 'inherit'] });
let window, session;
try {
  const instance = await until('the disposable service', () => existsSync(endpoint) && JSON.parse(deckent('runtime', 'describe', '--json')).instanceId);
  window = spawn(binary, [], { env: { ...env, DECKENT_RUNTIME_ENDPOINT: endpoint, TAURI_WEBDRIVER_PORT: String(PORT) }, stdio: 'inherit' });
  session = await until('the embedded WebDriver server', () => remote({ hostname: '127.0.0.1', port: PORT, logLevel: 'error', capabilities: {},
    connectionRetryCount: 0, connectionRetryTimeout: LIMIT_MS }).catch(() => null));
  const status = await session.$('#service-status');
  await status.waitUntil(async () => (await status.getAttribute('data-state')) === 'running', { timeout: LIMIT_MS, interval: POLL_MS });
  const text = await status.getText(), page = await session.execute(() => ({ tauri: typeof window.__TAURI_INTERNALS__, body: globalThis.document.body.innerText }));
  const checks = { insideTauri: page.tauri === 'object', instanceShown: text.includes(instance.slice(0, 8)), socketNeverReachesRenderer: !page.body.includes(endpoint) };
  console.log(JSON.stringify({ instance, status: text, checks }));
  if (!Object.values(checks).every(Boolean)) process.exitCode = 1;
} finally {
  await session?.deleteSession().catch(() => undefined);
  window?.kill('SIGTERM');
  try { deckent('runtime', 'shutdown', '--reason', 'desktop smoke done'); } catch { service.kill('SIGTERM'); }
}
