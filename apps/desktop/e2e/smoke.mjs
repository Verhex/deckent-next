// Embedded-WebDriver smoke: a disposable deckent installation and service in a scratch folder, the e2e build of the app started in its
// project folder with only this checkout's `deckent` on PATH, and one walk: the window finds the service through `deckent paths --json`
// and shows its status read through the Rust client (never by the renderer), then remembers the project in a private preference file.
// Usage: node e2e/smoke.mjs   (after `npm run build:e2e` and the repository's `npm run build`; needs a display, e.g. xvfb-run)
//   DECKENT_SMOKE_SCRATCH  folder for the disposable HOME and project (default: a new folder under the OS temp directory)
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { remote } from 'webdriverio';
import { headlessEnvironment } from '../scripts/headless.mjs';

const app = new URL('..', import.meta.url).pathname, repo = join(app, '../..');
const cli = join(repo, 'dist/composition/core/cli/internal/entry.js');
const binary = join(process.env.CARGO_TARGET_DIR ?? join(app, 'src-tauri/target'), 'debug/deckent-desktop');
const POLL_MS = 100, LIMIT_MS = 60_000, PORT = Number(process.env.TAURI_WEBDRIVER_PORT ?? 4445);
for (const file of [cli, binary]) if (!existsSync(file)) { console.error(`missing ${file}: build the repository and npm run build:e2e first`); process.exit(2); }

const base = process.env.DECKENT_SMOKE_SCRATCH ?? tmpdir(); mkdirSync(base, { recursive: true });
const scratch = realpathSync(mkdtempSync(join(base, 'desktop-smoke-'))), home = join(scratch, 'home'), project = join(scratch, 'project');
const bin = join(scratch, 'bin');
mkdirSync(home); mkdirSync(project); mkdirSync(bin);
// The window's PATH holds this checkout's CLI and the system folders only, so no other deckent on this machine can be asked.
writeFileSync(join(bin, 'deckent'), `#!/bin/sh\nexec '${process.execPath}' '${cli}' "$@"\n`, { mode: 0o700 });
const env = { ...headlessEnvironment(process.env), HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local/share'), XDG_CACHE_HOME: join(home, '.cache') };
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
if (JSON.parse(deckent('paths', '--json')).runtimeEndpoint !== endpoint) throw new Error(`STOP: deckent paths --json does not name ${endpoint} as the runtime endpoint`);
const catalogs = Object.fromEntries(['en', 'tr'].map(locale => [locale, JSON.parse(readFileSync(join(repo, `src/platform/core/i18n/locales/${locale}/desktop.json`), 'utf8'))]));
const shots = join(scratch, 'screenshots'); mkdirSync(shots);
const preference = join(env.XDG_CONFIG_HOME, 'dev.deckent.desktop', 'last-project');
const windowPath = `${bin}:/usr/bin:/bin`;

/** One window, one walk: started in `cwd` with `PATH` and `LANG`, it must settle on `state`; returns the status text and the page. */
async function walk(name, { cwd = project, path = windowPath, lang = 'en_US.UTF-8', state }) {
  const window = spawn(binary, [], { cwd, env: { ...env, PATH: path, LANG: lang, LC_ALL: lang, TAURI_WEBDRIVER_PORT: String(PORT) }, stdio: 'inherit' });
  let session;
  try {
    session = await until(`the embedded WebDriver server (${name})`, () => remote({ hostname: '127.0.0.1', port: PORT, logLevel: 'error', capabilities: {},
      connectionRetryCount: 0, connectionRetryTimeout: LIMIT_MS }).catch(() => null));
    if (state === 'running') {
      await session.waitUntil(() => session.execute(() => !!globalThis.document.querySelector('.side .service[data-state="running"]')), { timeout: LIMIT_MS });
      await (await session.$('.side .service')).click();
    }
    const status = await session.$('#service-status');
    await status.waitUntil(async () => (await status.getAttribute('data-state')) === state, { timeout: LIMIT_MS, interval: POLL_MS });
    const text = await status.getText(), page = await session.execute(() => ({ tauri: typeof window.__TAURI_INTERNALS__, body: globalThis.document.body.innerText,
      lang: globalThis.document.querySelector('main')?.lang }));
    await session.saveScreenshot(join(shots, `${name}.png`));
    // The window process itself: X11 only, no Wayland display to fall back to.
    const environ = readFileSync(`/proc/${window.pid}/environ`, 'utf8').split('\0');
    const headless = environ.includes('GDK_BACKEND=x11') && !environ.some(entry => entry.startsWith('WAYLAND_DISPLAY='));
    return { text, page, headless };
  } finally {
    await session?.deleteSession().catch(() => undefined);
    window.kill('SIGTERM');
    await new Promise(done => (window.exitCode !== null || window.signalCode !== null ? done() : window.once('exit', done)));
  }
}

const service = spawn(process.execPath, [cli, 'runtime', 'serve'], { cwd: project, env, stdio: ['ignore', 'pipe', 'inherit'] });
const results = {};
try {
  const instance = await until('the disposable service', () => existsSync(endpoint) && JSON.parse(deckent('runtime', 'describe', '--json')).instanceId);
  const running = await walk('running-en', { state: 'running' });
  results.running = { headless: running.headless, insideTauri: running.page.tauri === 'object', instanceShown: running.text.includes(instance.slice(0, 8)),
    socketNeverReachesRenderer: !running.page.body.includes(endpoint),
    projectRemembered: existsSync(preference) && readFileSync(preference, 'utf8') === `${project}\n` && (statSync(preference).mode & 0o777) === 0o600 };
  // The installation's language: set to Turkish, the window (whose own language is English) speaks Turkish; then back to English.
  deckent('config', 'set', '--global', 'language', '"tr"');
  try {
    const turkish = await walk('running-tr', { state: 'running' });
    results.turkish = { lang: turkish.page.lang === 'tr', title: turkish.page.body.includes(catalogs.tr['desktop.service.title']),
      running: turkish.text.startsWith(catalogs.tr['desktop.service.running'].split(' ')[0]), retryHidden: !turkish.page.body.includes(catalogs.tr['desktop.service.retry']) };
  } finally { deckent('config', 'set', '--global', 'language', '"en"'); }
  // Started outside any project, with an empty HOME: the last project remembered above is found instead.
  const elsewhere = join(scratch, 'elsewhere'); mkdirSync(elsewhere);
  results.lastProject = { running: (await walk('last-project', { cwd: elsewhere, state: 'running' })).text.includes(instance.slice(0, 8)) };
  // Started in the home folder, which `deckent init` made an installation too (its user-level configuration) with no service of its own
  // running: the window passes over it to the last project's service.
  const homeConfig = JSON.parse(execFileSync(process.execPath, [cli, 'paths', '--json'], { cwd: home, env, encoding: 'utf8' })).bootstrapConfigPath;
  results.fromHome = { homeIsInstallation: existsSync(homeConfig) && statSync(homeConfig).isFile(),
    running: (await walk('from-home', { cwd: home, state: 'running' })).text.includes(instance.slice(0, 8)) };
  // Bands: no deckent on PATH; no installation for the start folder nor a last project; the service stopped.
  results.notOnPath = (await walk('band-not-on-path', { path: '/usr/bin:/bin', state: 'unavailable' })).text === catalogs.en['desktop.service.deckent_missing'];
  // `deckent` installed as npm links it (the CLI entry, `#!/usr/bin/env node`) on a PATH without node: its own line, not "not installed".
  const noNode = join(scratch, 'bin-no-node'); mkdirSync(noNode); symlinkSync(cli, join(noNode, 'deckent'));
  results.nodeMissing = (await walk('band-node-missing', { path: noNode, state: 'unavailable' })).text === catalogs.en['desktop.service.node_missing'];
  const memory = readFileSync(preference, 'utf8');
  writeFileSync(preference, `${elsewhere}\n`, { mode: 0o600 });
  results.noInstallation = (await walk('band-no-installation', { cwd: elsewhere, state: 'unavailable' })).text === catalogs.en['desktop.service.installation_missing'];
  writeFileSync(preference, memory, { mode: 0o600 });
} finally {
  try { deckent('runtime', 'shutdown', '--reason', 'desktop smoke done'); } catch { service.kill('SIGTERM'); }
}
await until('the service to stop', () => !existsSync(endpoint));
const down = await walk('band-service-down', { state: 'unavailable' });
results.serviceDown = down.text === catalogs.en['desktop.service.unreachable'] && down.page.body.includes(catalogs.en['desktop.service.unreachableLabel']);
// The version band, against a build of the previous protocol (DECKENT_SMOKE_V32: its CLI entry): its CLI on PATH, then its service.
const older = process.env.DECKENT_SMOKE_V32, skipped = [];
if (!older) skipped.push('version band: DECKENT_SMOKE_V32 (a previous-protocol build) is not set');
else {
  const olderBin = join(scratch, 'bin-v32'), olderProject = join(scratch, 'project-v32'); mkdirSync(olderBin); mkdirSync(olderProject);
  writeFileSync(join(olderBin, 'deckent'), `#!/bin/sh\nexec '${process.execPath}' '${older}' "$@"\n`, { mode: 0o700 });
  results.olderCli = (await walk('band-version-cli', { path: `${olderBin}:/usr/bin:/bin`, state: 'unavailable' })).text === catalogs.en['desktop.service.version'];
  const run = (...args) => execFileSync(process.execPath, [older, ...args], { cwd: olderProject, env, encoding: 'utf8' });
  run('init', '--yes', '--scope', 'v');
  // The endpoint this checkout's CLI names for the older installation; the window asks the same CLI.
  const olderEndpoint = JSON.parse(execFileSync(process.execPath, [cli, 'paths', '--json'], { cwd: olderProject, env, encoding: 'utf8' })).runtimeEndpoint;
  if (!realpathSync(join(JSON.parse(run('paths', '--json')).resources.runtimeSocket, '..')).startsWith(scratch + sep)) throw new Error('STOP: the older service socket is outside the scratch folder');
  const olderService = spawn(process.execPath, [older, 'runtime', 'serve'], { cwd: olderProject, env, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await until('the older service', () => existsSync(olderEndpoint) && JSON.parse(run('runtime', 'describe', '--json')).instanceId);
    results.olderService = (await walk('band-version-service', { cwd: olderProject, state: 'unavailable' })).text === catalogs.en['desktop.service.version'];
  } finally {
    try { run('runtime', 'shutdown', '--reason', 'desktop smoke done'); } catch { olderService.kill('SIGTERM'); }
  }
}
console.log(JSON.stringify({ screenshots: shots, results, skipped }));
const flat = Object.values(results).flatMap(value => (typeof value === 'object' ? Object.values(value) : [value]));
if (!flat.every(Boolean)) process.exitCode = 1;
