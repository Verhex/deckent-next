// Release-build check: the shipped binary carries no embedded WebDriver plugin, no e2e capability and opens no listener.
// 1. `cargo tree` of the default feature set has no tauri-plugin-wdio-webdriver crate.
// 2. The release binary contains neither the plugin's crate name nor the e2e capability identifier.
// 3. Positive control first: the e2e build starts and listens on its WebDriver port 4445; then the release build runs at least three times
//    as long as the e2e build needed to listen, and neither it nor any process it starts listens on any TCP port.
// Usage: node scripts/check-release.mjs   (after `npm run build:release` and `npm run build:e2e`; needs a display, e.g. xvfb-run)
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const app = new URL('..', import.meta.url).pathname, manifest = join(app, 'src-tauri/Cargo.toml');
const target = process.env.CARGO_TARGET_DIR ?? join(app, 'src-tauri/target');
const release = join(target, 'release/deckent-desktop'), e2e = join(target, 'debug/deckent-desktop');
const PLUGIN = 'tauri-plugin-wdio-webdriver', CAPABILITY = 'e2e-wdio', POLL_MS = 100, START_LIMIT_MS = 60_000;
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`); };

for (const binary of [release, e2e]) if (!existsSync(binary)) { console.error(`missing ${binary}: run npm run build:release and npm run build:e2e first`); process.exit(2); }

const tree = execFileSync('cargo', ['tree', '--manifest-path', manifest, '--locked', '-e', 'normal', '--prefix', 'none'], { encoding: 'utf8' });
check('default feature set has no WebDriver plugin crate', !tree.includes(PLUGIN), `${tree.split('\n').filter(Boolean).length} crates`);
const bytes = readFileSync(release);
check('release binary names no WebDriver plugin', !bytes.includes('wdio_webdriver') && !bytes.includes(PLUGIN));
check('release binary carries no e2e capability', !bytes.includes(CAPABILITY));
check('e2e binary does carry them (the probe can see them)', readFileSync(e2e).includes(CAPABILITY));

/** TCP sockets in LISTEN owned by `root` or any process it started (WebKit runs helper processes). */
function listeners(root) {
  const parents = new Map();
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    try { const stat = readFileSync(`/proc/${name}/stat`, 'utf8'); parents.set(Number(name), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])); } catch { /* gone */ }
  }
  const tree = new Set([root]);
  for (let grown = true; grown;) { grown = false; for (const [pid, parent] of parents) if (tree.has(parent) && !tree.has(pid)) { tree.add(pid); grown = true; } }
  const inodes = new Set();
  for (const pid of tree) {
    try { for (const fd of readdirSync(`/proc/${pid}/fd`)) { const link = readlinkSync(`/proc/${pid}/fd/${fd}`); if (link.startsWith('socket:[')) inodes.add(link.slice(8, -1)); } } catch { /* gone */ }
  }
  const found = [];
  for (const table of ['/proc/net/tcp', '/proc/net/tcp6']) {
    for (const row of readFileSync(table, 'utf8').split('\n').slice(1)) {
      const cols = row.trim().split(/\s+/);
      if (cols[3] === '0A' && inodes.has(cols[9])) found.push(`${table.endsWith('6') ? 'tcp6' : 'tcp'} port ${parseInt(cols[1].split(':')[1], 16)}`);
    }
  }
  return found;
}
// The embedded WebDriver's default port; the probe clears any override so the positive control names the port the release must not open.
const WEBDRIVER_PORT = 4445;
// The window finds its service through the `deckent` on PATH: the probe gives it an empty HOME and folder and a PATH of system folders
// only, so it can never find, or connect to, a service on this machine.
// The windows draw only on the headless X server xvfb-run provides: never on a Wayland compositor (WSLg shows those on the Windows
// desktop even under xvfb-run, because GTK prefers Wayland) and never on a visible X display.
if (!process.env.DISPLAY || process.env.DISPLAY === ':0') { console.error('run this under xvfb-run -a: the windows must not appear on a visible display'); process.exit(2); }
const HEADLESS = { GDK_BACKEND: 'x11' };
const isolated = mkdtempSync(join(tmpdir(), 'desktop-release-check-'));
async function run(binary, watch) {
  const env = { ...process.env, PATH: '/usr/bin:/bin', HOME: isolated, XDG_CONFIG_HOME: join(isolated, '.config'), XDG_DATA_HOME: join(isolated, '.local/share'),
    XDG_CACHE_HOME: join(isolated, '.cache'), ...HEADLESS };
  delete env.TAURI_WEBDRIVER_PORT; delete env.WAYLAND_DISPLAY;
  const child = spawn(binary, [], { stdio: 'ignore', env, cwd: isolated });
  try { return await watch(child); } finally { child.kill('SIGTERM'); }
}

const started = Date.now();
const e2eListen = await run(e2e, async child => {
  for (; Date.now() - started < START_LIMIT_MS; await delay(POLL_MS)) {
    if (child.exitCode !== null) return null;
    const found = listeners(child.pid); if (found.some(item => item.endsWith(` port ${WEBDRIVER_PORT}`))) return { found, ms: Date.now() - started };
  }
  return null;
});
check(`positive control: the e2e build listens on its WebDriver port ${WEBDRIVER_PORT}`, e2eListen !== null,
  e2eListen ? `${e2eListen.found.join(', ')} after ${e2eListen.ms} ms` : `no listener on port ${WEBDRIVER_PORT}`);
if (e2eListen) {
  const window = 3 * e2eListen.ms, from = Date.now();
  const seen = await run(release, async child => {
    const all = new Set();
    for (; Date.now() - from < window; await delay(POLL_MS)) {
      if (child.exitCode !== null) return { exited: child.exitCode, all };
      for (const item of listeners(child.pid)) all.add(item);
    }
    return { exited: null, all };
  });
  check('release build stays up and listens on no TCP port', seen.exited === null && seen.all.size === 0,
    `${window} ms observed; ${seen.exited === null ? 'running' : `exited ${seen.exited}`}; listeners: ${[...seen.all].join(', ') || 'none'}`);
}
process.exitCode = results.every(result => result.ok) ? 0 : 1;
