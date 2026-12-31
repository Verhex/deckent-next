import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { access, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { applyPolicyTemplateInstallation } from '#composition/core/installation/index.js';
import { clearConfigCache, t } from '#platform/index.js';
import { terminalBuffers } from '../../fixtures/terminal-screen.js';
import { PERSON_PACE } from '../support/person-pace.js';

/**
 * I-S5 (owner D8) on a real pseudo-terminal through the production entry (compiled CLI): bare `deckent` in a folder with no installation asks
 * a person "There is no Deckent installation here. Start setup?". Yes opens the same guided `deckent init` window; closing it with no scope
 * gives the human answer naming `deckent init`; a scope set in the window continues into the terminal. No or Esc writes nothing (folder and
 * HOME stay empty) and exits 2 as before. An AI agent, CI, a dumb terminal or a pipe never sees the card and keeps today's answer; an
 * installation with no scope keeps TERMINAL_SCOPE_REQUIRED. Requires `npm run build`.
 */
const execute = promisify(execFile);
const cli = resolve('dist/composition/core/cli/internal/entry.js');
const python = (process.env['PATH'] ?? '').split(':').map(dir => join(dir, 'python3')).find(path => existsSync(path)) ?? 'python3';
const ROWS = 40, COLUMNS = 110;
const CARD = 'There is no deckent installation here. Start setup?';
const MISSING = 'No deckent installation in this folder. Run `deckent init` to set it up. [CLI_INSTALLATION_MISSING]';
const SCOPE_REQUIRED = 'In a new folder, run `deckent init` first. The scope id selects where your work and permissions apply: run `deckent init policy --scope <id> --apply`, then `deckent --scope <id>`. [TERMINAL_SCOPE_REQUIRED]';
/** Waits for each `[text, keys]` step's text in the output since the previous step, then types the keys one by one (never a burst). */
const PTY = String.raw`
import fcntl, json, os, pty, select, struct, sys, termios, time
steps, argv, cwd = json.loads(sys.argv[1]), json.loads(sys.argv[2]), sys.argv[3]
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    os.execvp(argv[0], argv)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', ${ROWS}, ${COLUMNS}, 0, 0))
out = b''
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
${PERSON_PACE}
since = 0
for wait, send in steps:
    deadline = time.time() + 60
    while wait.encode() not in out[since:]:
        alive = read_for(0.1)
        if wait.encode() in out[since:]: break
        if time.time() > deadline or not alive:
            os.kill(pid, 9); sys.stdout.write(json.dumps({'timeout': wait, 'output': out.decode('utf8', 'replace')})); sys.exit(3)
    read_for(0.5)
    since = len(out)
    for char in send:
        person_pace(char); os.write(fd, char.encode()); time.sleep(0.12)
deadline = time.time() + 60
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
/** The compiled CLI over the same PTY with only the attachment apply result supplied by the fixture: an unfinished attachment. */
const PENDING_ENTRY = ['--input-type=module', '--eval', `
  import { main } from ${JSON.stringify(resolve('dist/surfaces/core/cli/index.js'))};
  import { createCliHost } from ${JSON.stringify(resolve('dist/composition/core/cli/internal/host.js'))};
  const base = { root: process.cwd(), locale: process.env.LANG.slice(0, 2), signal: new AbortController().signal };
  const host = createCliHost(base);
  process.exitCode = await main([], { ...base, ...host,
    projectAttachment: (root, input, ...options) => input.action === 'apply'
      ? Promise.resolve({ status: 'pending' }) : host.projectAttachment(root, input, ...options),
  });
`];
const roots: string[] = [];
const services: { pid: number; root: string }[] = [];
// /proc answers for a pid: present, gone (ENOENT/ESRCH) or unknown (any other read error, e.g. EACCES or EIO).
async function procRead(pid: number, name: 'cmdline' | 'environ' | 'stat'): Promise<string | 'missing' | 'unknown'> {
  try { return await readFile(`/proc/${pid}/${name}`, 'utf8'); } catch (error) {
    return ['ENOENT', 'ESRCH'].includes(String((error as NodeJS.ErrnoException).code)) ? 'missing' : 'unknown';
  }
}
// A zombie has exited and writes nothing more; its parent may reap it later.
async function processState(pid: number): Promise<'exited' | 'running' | 'unknown'> {
  const stat = await procRead(pid, 'stat');
  if (stat === 'missing') return 'exited';
  if (stat === 'unknown') return 'unknown';
  const state = stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3);
  return state === 'Z' || state === 'X' ? 'exited' : state ? 'running' : 'unknown';
}
// A runtime service the terminal started, identified by its own printed pid and this case's root only (never signals anything else).
// It may still be writing its state after an accepted shutdown, so the caller removes the root only when this answers 'absent'.
// A live pid that no longer matches the identity proves nothing about the service: 'unknown', the root is kept.
async function stopOwnService(pid: number, root: string, waitMs = 10_000, kill: (pid: number, signal: NodeJS.Signals) => void = process.kill) {
  const initial = await processState(pid);
  if (initial !== 'running') return initial === 'exited' ? 'absent' : 'unknown';
  const command = await procRead(pid, 'cmdline'), environ = await procRead(pid, 'environ');
  if (command === 'missing' || environ === 'missing') return await processState(pid) === 'exited' ? 'absent' : 'unknown';
  if (command === 'unknown' || environ === 'unknown' || !command.includes('runtime') || !environ.includes(root)) return 'unknown';
  try { kill(pid, 'SIGTERM'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return 'absent';
    throw error;
  }
  for (const end = Date.now() + waitMs; ;) {
    const state = await processState(pid);
    if (state === 'exited') return 'absent';
    if (state === 'unknown') return 'unknown';
    if (Date.now() >= end) return 'alive';
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}
afterEach(async () => {
  clearConfigCache();
  const kept: string[] = [];
  for (const { pid, root } of services.splice(0)) if (await stopOwnService(pid, root) !== 'absent') kept.push(root);
  const removable = roots.splice(0).filter(root => !kept.some(home => home === root || home.startsWith(`${root}/`)));
  await Promise.all(removable.map(root => rm(root, { recursive: true, force: true })));
  if (kept.length) throw new Error(`Runtime service still running or unknown after shutdown; root kept: ${kept.join(', ')}`);
});

describe.skipIf(process.platform !== 'linux')('stopOwnService', () => {
  // A stand-in service: argv carries 'runtime', env carries the root, and it prints 'ready' once its handlers are installed.
  async function standIn(root: string, ignoreTerm: boolean, role = 'runtime') {
    const program = `${ignoreTerm ? 'process.on("SIGTERM", () => {}); ' : ''}setInterval(() => {}, 1000); process.stdout.write("ready");`;
    const child = spawn(process.execPath, ['-e', program, role], { env: { ...process.env, I_S5_ROOT: root }, stdio: ['ignore', 'pipe', 'ignore'] });
    const closed = new Promise(resolve => child.once('close', resolve));
    const stop = async () => { child.kill('SIGKILL'); await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 5000))]); };
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('stand-in service not ready in 5 s')), 5000);
        child.stdout.once('data', () => { clearTimeout(timer); resolve(); });
      });
    } catch (error) { await stop(); throw error; }
    return { pid: child.pid!, stop };
  }

  it('treats a service that exits between the identity read and SIGTERM as absent', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-i-s5-stop-')); roots.push(root);
    const service = await standIn(root, false);
    const kills: number[] = [];
    const gone = (pid: number) => { kills.push(pid); process.kill(pid, 'SIGKILL'); throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' }); };
    try {
      await expect(stopOwnService(service.pid, root, 1000, gone)).resolves.toBe('absent');
      expect(kills).toEqual([service.pid]);
    } finally { await service.stop(); }
  });

  it.each([
    { label: 'command', role: 'other', env: (root: string) => root },
    { label: 'root', role: 'runtime', env: () => join(tmpdir(), 'deckent-i-s5-other-root') },
  ])('treats a live pid whose $label does not match as unknown and never signals it', async ({ role, env }) => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-i-s5-stop-')); roots.push(root);
    const service = await standIn(env(root), false, role);
    const kills: number[] = [];
    try {
      await expect(stopOwnService(service.pid, root, 300, pid => { kills.push(pid); })).resolves.toBe('unknown');
      expect(kills).toEqual([]);
    } finally { await service.stop(); }
  });

  it('reports a service still alive at the deadline so its root is kept', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deckent-i-s5-stop-')); roots.push(root);
    const service = await standIn(root, true);
    try { await expect(stopOwnService(service.pid, root, 300)).resolves.toBe('alive'); }
    finally { await service.stop(); }
  });
});
type Steps = ReadonlyArray<readonly [string, string]>;
type Run = { status?: number | string; output: string; timeout?: string };

async function fixture(repository = false) {
  const base = await mkdtemp(join(tmpdir(), 'deckent-i-s5-pty-')); roots.push(base);
  const root = join(base, 'erp-demo'), home = join(base, 'home'), bin = join(base, 'bin');
  for (const dir of [root, home, bin]) await mkdir(dir, { recursive: true });
  // Only this node, never its install directory: coding CLIs installed globally there (claude, codex) are host state that adds the work-kind screen.
  await symlink(process.execPath, join(bin, 'node'));
  // A person's terminal: no AI-agent or CI marker (the runner may itself run inside one), a real terminal type, no Deckent variables.
  const env: NodeJS.ProcessEnv = { PATH: `${bin}:/usr/local/bin:/usr/bin:/bin`, HOME: home, XDG_CONFIG_HOME: join(home, '.config'),
    LANG: 'en_US.UTF-8', TERM: 'xterm-256color', NO_COLOR: '1', GIT_OPTIONAL_LOCKS: process.env['GIT_OPTIONAL_LOCKS'] };
  // U7 recommends the nearest Git top: keep positive setup cases inside their own repository, never an ambient parent (such as /tmp).
  if (repository) await execute('git', ['init', '--quiet', root], { env, timeout: 10_000 });
  const pty = async (label: string, steps: Steps, extra: NodeJS.ProcessEnv = {}, argv: readonly string[] = [], cwd = root, entry = [cli]): Promise<Run> => {
    const { stdout } = await execute(python, ['-c', PTY, JSON.stringify(steps), JSON.stringify([process.execPath, ...entry, ...argv]), cwd], { env: { ...env, ...extra },
      timeout: 180_000, maxBuffer: 32 * 1024 * 1024 }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '{}' }));
    const run = JSON.parse(stdout) as Run;
    const dir = process.env['DECKENT_I_S5_TRANSCRIPTS'];
    if (dir) {
      await writeFile(join(dir, `pty-${label}.raw.txt`), run.output);
      let rendered: string; try { rendered = terminalBuffers(run.output, COLUMNS, ROWS).main; } catch (error) { rendered = `(not rendered: ${String(error)})`; }
      await writeFile(join(dir, `pty-${label}.rendered.txt`), `exit: ${String(run.status)}\n${rendered}`);
    }
    return run;
  };
  const deckent = (args: readonly string[], extra: NodeJS.ProcessEnv = {}) => execute(process.execPath, [cli, ...args], { cwd: root, env: { ...env, TERM: 'dumb', ...extra },
    timeout: 120_000, maxBuffer: 16 * 1024 * 1024 })
    .then(result => ({ code: 0, ...result }), (error: { code?: number; stdout?: string; stderr?: string }) => ({ code: error.code ?? -1, stdout: error.stdout ?? '', stderr: error.stderr ?? '' }));
  const empty = async () => ({ root: await readdir(root), home: await readdir(home) });
  return { root, home, env, pty, deckent, empty };
}

describe.skipIf(process.platform !== 'linux')('I-S5 bare `deckent` in a folder with no installation (real PTY, compiled CLI)', () => {
  it.each([
    { label: 'no', key: 'n', lang: 'en_US.UTF-8', card: CARD, missing: MISSING },
    { label: 'esc', key: '\u001b', lang: 'en_US.UTF-8', card: CARD, missing: MISSING },
    { label: 'no-tr', key: 'n', lang: 'tr_TR.UTF-8', card: 'Burada deckent kurulumu yok. Kuruluma başla?',
      missing: 'Bu klasörde deckent kurulumu yok. Kurmak için `deckent init` çalıştırın. [CLI_INSTALLATION_MISSING]' },
  ])('NEGATIVE: the card, then $label: nothing is written in the folder or HOME, the human answer names `deckent init`, exit 1', async ({ label, key, lang, card, missing }) => {
    await access(cli);
    const f = await fixture();
    const run = await f.pty(`card-${label}`, [[card, key]], { LANG: lang });
    if (label === 'esc') { const eof = await f.pty('card-eof', [[card, '\u0004']], { LANG: lang });
      expect(eof.timeout, eof.output.slice(-2000)).toBeUndefined(); expect(eof.status).toBe(1); expect(await f.empty()).toEqual({ root: [], home: [] }); }
    expect(run.timeout, run.output.slice(-2000)).toBeUndefined();
    expect(run.output).toContain(card);
    // alpha.59 L3: a main-screen card never takes mouse reports, so the terminal's own selection works on it; Ctrl+Y is the quick copy.
    expect(run.output).not.toContain('\u001b[?1000h'); expect(run.output).toContain(lang.startsWith('tr') ? 'Ctrl+Y kopyala' : 'Ctrl+Y copy');
    expect(run.output).toContain(missing);
    expect(run.output).not.toMatch(/init policy|TERMINAL_SCOPE_REQUIRED|deckent setup|deckent kurulumu plan|deckent workline/u);
    expect(run.status, run.output.slice(-2000)).toBe(1);
    expect(await f.empty()).toEqual({ root: [], home: [] });
  }, 120_000);

  it.each([
    { label: 'full-access', argv: ['--full-access'] }, { label: 'terminal', argv: ['terminal'] }, { label: 'terminal-full-access', argv: ['terminal', '--full-access', '--lang', 'en'] },
  ])('`deckent $label` offers the same setup; No or an unfinished setup opens no terminal and no full access, and writes nothing in the folder', async ({ label, argv }) => {
    await access(cli);
    const f = await fixture(true);
    const no = await f.pty(`${label}-no`, [[CARD, 'n']], {}, argv);
    expect(no.timeout, no.output.slice(-2000)).toBeUndefined();
    expect(no.output).toContain(MISSING); expect(no.status, no.output.slice(-2000)).toBe(1);
    expect(await readdir(f.home)).toEqual([]);
    const closed = await f.pty(`${label}-yes-close`, [[CARD, 'y'], ['Continue in English?', '\u001b']], {}, argv);
    expect(closed.timeout, closed.output.slice(-2000)).toBeUndefined();
    expect(closed.output).toContain('Nothing was applied.'); expect(closed.status, closed.output.slice(-2000)).toBe(1);
    for (const run of [no, closed]) expect(run.output).not.toMatch(/TERMINAL_SCOPE_REQUIRED|deckent workline|full access/iu);
    expect(await readdir(f.root)).toEqual(['.git']);
    const agent = await f.pty(`${label}-agent`, [], { CLAUDECODE: '1' }, argv);
    expect(agent.output).not.toContain(CARD); expect(agent.output).toContain(SCOPE_REQUIRED); expect(agent.status, agent.output).toBe(2);
  }, 180_000);

  it('Yes opens guided setup (also for `deckent --lang en`, which the setup keeps). Leaving it unfinished, also with Not now on the one Apply card, keeps the setup explanation and exits 1', async () => {
    await access(cli);
    const f = await fixture(true);
    // A Turkish system with `--lang en`: the global option still offers setup, in English, and the guided setup asks in English too.
    const run = await f.pty('yes-close', [[CARD, 'y'], ['Continue in English?', '\u001b']], { LANG: 'tr_TR.UTF-8' }, ['--lang', 'en']);
    expect(run.timeout, run.output.slice(-2000)).toBeUndefined();
    expect(run.output).toContain(`Folder: ${f.root}`);
    // One Ink owner at a time: the card closed before the setup window drew its title.
    expect(run.output.indexOf('deckent setup')).toBeGreaterThan(run.output.indexOf(CARD));
    expect(run.output).toContain('Nothing was applied.');
    expect(run.output).not.toMatch(/TERMINAL_SCOPE_REQUIRED|deckent workline/u);
    // The window applied nothing: no installation in the folder (I-S3: its observation may create HOME's instruction-trust directory only).
    expect(await readdir(f.root)).toEqual(['.git']);

    const partial = await fixture(true);
    // Owner 250: every choice is answered, then Not now on the one Apply card: nothing is written and the setup says what was put off.
    const unfinished = await partial.pty('yes-close-not-applied', [[CARD, 'y'], ['Continue in English?', '1\r'], ['> 3. Folder', '1\r'], ['> 5. Who uses', '1\r'],
      ['> 6. Permissions', '1\r'], ['Apply these choices', 'n'], ['1. Run (y)', '\u001b']]);
    expect(unfinished.timeout, unfinished.output.slice(-3000)).toBeUndefined();
    expect(unfinished.output).toContain('You postponed “Permissions”. Run deckent init in this folder to continue.');
    expect(unfinished.output).toContain('Nothing was applied.');
    expect(await readdir(partial.root)).toEqual(['.git']);
    expect(unfinished.output).not.toMatch(/deckent workline|Step 1\/|TERMINAL_SCOPE_REQUIRED/u);
    expect(unfinished.status, unfinished.output.slice(-2000)).toBe(1);
    expect(run.status, run.output.slice(-2000)).toBe(1);
  }, 180_000);

  it('`deckent --full-access`, Yes and a completed setup: full access still asks its own card; No there opens no terminal and grants nothing', async () => {
    await access(cli);
    const f = await fixture(true);
    const run = await f.pty('full-access-setup', [[CARD, 'y'], ['Continue in English?', '1\r'], ['> 3. Folder', '1\r'], ['> 5. Who uses', '1\r'],
      ['> 6. Permissions', '1\r'], ['Apply these choices', '1\r'], ['Let AI carry out work?', 'n'], ['Nothing more to answer here', '\u001b'], ['Open full access', 'n']], {}, ['--full-access']);
    // The launch started its service before the card; No ends before the line that names its pid.
    for (const name of await readdir('/proc')) if (/^\d+$/u.test(name) && (await procRead(Number(name), 'cmdline')).includes('runtime\0serve') && (await procRead(Number(name), 'environ')).includes(f.home)) services.push({ pid: Number(name), root: f.home });
    expect(services).toHaveLength(1);
    expect(run.timeout, run.output.slice(-3000)).toBeUndefined();
    expect(run.output.indexOf('Open full access')).toBeGreaterThan(run.output.indexOf('Installation complete.'));
    expect(run.output).not.toContain('deckent workline');
    expect(await readFile(join(f.root, '.deckent/policy.json'), 'utf8')).not.toContain('full-access');
  }, 180_000);

  it('Yes, then completed setup: the terminal opens once on the selected root and /exit leaves with 0; in another folder the offered session exits 1 with its explanation when declined or unfinished and opens the attached root once on yes', async () => {
    await access(cli);
    const f = await fixture(true);
    const run = await f.pty('yes-setup-terminal', [[CARD, 'y'], ['Continue in English?', '1\r'], ['> 3. Folder', '1\r'], ['> 5. Who uses', '1\r'],
      ['> 6. Permissions', '1\r'], ['Apply these choices', '1\r'], ['Let AI carry out work?', 'n'], ['Nothing more to answer here', '\u001b'],
      // The Git folder offers worker setup even without a host CLI. Follow each card by title: Later can change the remaining step count.
      ['Your management rights', '\u001b'], ['Model connection', '\u001b'],
      ['No coding CLI is installed', '\u001b'], ['First Git commit', '\u001b'], ['Project instructions', '\u001b'], ['Connect a model with /provider', '/exit\r']]);
    const pid = /Runtime service started in the background \(pid (\d+)/u.exec(run.output)?.[1];
    expect(run.output).toContain('it outlives this terminal'); // walk A5: never "keeps running" against the idle stop
    if (pid) services.push({ pid: Number(pid), root: f.home });
    expect(run.timeout, run.output.slice(-3000)).toBeUndefined();
    expect(run.output).toContain(`Folder: ${f.root}`);
    expect(run.status, run.output.slice(-3000)).toBe(0);
    const complete = run.output.indexOf('Installation complete.');
    expect(complete).toBeGreaterThan(run.output.indexOf('Starting permissions: applied'));
    // Walk A5 #6: "Installation complete" already says deckent sets up the first job when it opens; no stale "no worker pool … open /setup" after it.
    expect(run.output.slice(complete, run.output.indexOf('deckent workline'))).not.toContain('no worker pool is set up');
    expect(run.output.indexOf('deckent workline')).toBeGreaterThan(complete);
    expect(run.output.indexOf('deckent workline')).toBeLessThan(run.output.indexOf('Step 1/'));
    expect(run.output.lastIndexOf('deckent workline')).toBeGreaterThan(run.output.indexOf('Project instructions'));
    const terminal = run.output.slice(complete);
    expect(terminal).toContain(`Project erp-demo · ${f.root}`);
    // One launch draws the Workline, yields to onboarding, then restores the Workline.
    expect(terminal.split('Step 1/')).toHaveLength(2);
    expect(terminal.split('\u001b[?1049h')).toHaveLength(3);
    expect(terminal).not.toContain(CARD);
    expect(run.output).not.toMatch(/CLI_INSTALLATION_MISSING|TERMINAL_SCOPE_REQUIRED/u);
    expect((await readdir(f.root)).sort()).toEqual(['.deckent', '.git']);
    expect(JSON.parse(await readFile(join(f.root, '.deckent/config.json'), 'utf8'))).toMatchObject({ terminal: { scopeId: 'erp-demo' } });
    // The service the terminal started (owner 2026-09-23) is stopped through the product command, with its audited reason.
    if (pid) {
      const stop = await f.deckent(['runtime', 'shutdown', '--reason', 'I-S5 test cleanup']);
      expect(stop.stdout + stop.stderr).toContain('shutdown accepted');
    }

    // The completed setup registered its source (and chose English): bare `deckent` in an empty sibling folder offers a session on it. One
    // run per outcome; n/Esc/Ctrl+D are askCliCard's keys (pinned on the setup card above); the Turkish texts are pinned by the no-tr row
    // above, cli-help-locale.test.ts and the catalog line below.
    const target = resolve(f.root, '..', 'attached'), offer = 'Open a session in this folder?';
    await mkdir(target, { mode: 0o700 });
    expect(t('setup.session.title', {}, 'tr')).toBe('Bu klasörde oturum aç?');
    expect(t('setup.session.body', { scope: 'erp-demo' }, 'tr')).toContain('Kapsam: erp-demo');
    const declined = await f.pty('attachment-esc', [[offer, '\u001b']], {}, [], target);
    expect(declined.timeout, declined.output).toBeUndefined();
    expect.soft(declined.status, 'declined session offer').toBe(1);
    // Walk A6 #2: the card names the new scope's real id with its folder, the same id the decline's command carries.
    const declinedScope = /--scope ([a-f0-9-]{36}) --preview/u.exec(declined.output)?.[1];
    expect(declined.output.replace(/[│\r]/gu, ' ').replace(/\s+/gu, ' ')).toContain(`Scope: new, ${declinedScope} (for this folder, attached); commands use this id`);
    const cancelled = (scope: string | undefined) => `Connection cancelled. No new connection was made in this step. To see the connection plan again, run \`deckent terminal attach --scope ${scope} --preview\` in this folder. \`deckent init\` starts a new, separate installation here.`;
    expect.soft(declined.output.replaceAll('\r', ''), 'declined session offer').toContain(cancelled(declinedScope));
    expect(declined.output).not.toMatch(/deckent workline|Start setup\?/u);
    // Walk B6 F3: an answered card leaves one line with its answer; no frame with the options (and a stale cursor) is drawn after it.
    expect(declined.output).toContain(`${offer} · no answer; nothing was chosen.`);
    const explicit = await f.pty('explicit-attachment-ctrl-d', [['Connect this folder to the selected installation?', '\u0004']], {},
      ['terminal', 'attach', '--scope', 'target', '--apply', '--expect', 'a'.repeat(64), '--command-id', '11111111-1111-4111-8111-111111111111'], target);
    expect(explicit.timeout, explicit.output).toBeUndefined();
    expect.soft(explicit.status, 'declined explicit attach').toBe(1);
    expect.soft(explicit.output.replaceAll('\r', ''), 'declined explicit attach').toContain(cancelled('target'));
    expect(await readdir(target), 'declines write nothing').toEqual([]);
    const pending = await f.pty('attachment-pending', [[offer, 'y']], { NODE_ENV: 'production' }, [], target, PENDING_ENTRY);
    expect(pending.timeout, pending.output).toBeUndefined();
    const scope = /--scope ([a-f0-9-]{36}) --preview/u.exec(pending.output)?.[1];
    expect(scope, pending.output).toBeDefined();
    expect(pending.output).toContain(`The attachment did not complete. Preview the current plan with \`deckent terminal attach --scope ${scope} --preview\`. A pending or active connection cannot be replaced by a new attachment. Resume with the original attach command or ask an installation administrator for help. [PROJECT_ATTACHMENT_INCOMPLETE]`);
    expect.soft(pending.status, 'unfinished attachment').toBe(1);
    expect(pending.output).not.toMatch(/deckent workline|Step 1\/|Runtime service started/u);
    expect(pending.output.lastIndexOf('2. No (n)')).toBeLessThan(pending.output.indexOf(`${offer} · answered: Yes`));
    expect(await readdir(target), 'an unfinished attachment writes nothing').toEqual([]);
    const attached = await f.pty('attachment-yes', [[offer, 'y'], ['Step 1/', '\u0003'], ['Connect a model with /provider', '/exit\r']], {}, [], target);
    const attachedPid = /Runtime service started in the background \(pid (\d+)/u.exec(attached.output)?.[1];
    if (attachedPid) services.push({ pid: Number(attachedPid), root: f.home });
    expect(attached.timeout, attached.output.slice(-3000)).toBeUndefined();
    expect(attached.status, attached.output.slice(-3000)).toBe(0);
    expect(attached.output).toContain(`Project attached · ${target}`);
    expect(attached.output.split('Step 1/')).toHaveLength(2);
    expect(attached.output.split('\u001b[?1049h')).toHaveLength(3);
  }, 240_000);

  it.each([
    { label: 'agent', extra: { CLAUDECODE: '1' } },
    { label: 'ci', extra: { CI: '1' } },
  ])('NEGATIVE: $label on a real terminal never sees the card: TERMINAL_SCOPE_REQUIRED unchanged, exit 2, nothing written', async ({ label, extra }) => {
    await access(cli);
    const f = await fixture();
    const run = await f.pty(`negative-${label}`, [], extra);
    expect(run.output).not.toContain(CARD);
    expect(run.output).toContain(SCOPE_REQUIRED);
    expect(run.status, run.output).toBe(2);
    expect(await f.empty()).toEqual({ root: [], home: [] });
  }, 120_000);

  it('NEGATIVE: a dumb terminal and a pipe never see the card: bare `deckent` prints the help as before (exit 0), nothing written', async () => {
    await access(cli);
    const f = await fixture();
    const dumb = await f.pty('negative-dumb', [], { TERM: 'dumb' });
    expect(dumb.output).not.toContain(CARD);
    expect(dumb.output).toContain('Exit codes:');
    expect(dumb.status, dumb.output).toBe(0);
    const piped = await f.deckent([], { TERM: 'xterm-256color' });
    expect(piped.stdout + piped.stderr).not.toContain(CARD);
    expect(piped.stdout).toContain('Exit codes:');
    expect(piped.code).toBe(0);
    // The terminal itself from a pipe keeps its typed answer (no card): `deckent terminal session` with no scope.
    const plain = await f.deckent(['terminal'], { TERM: 'xterm-256color' });
    expect(plain.stderr).toContain('[TERMINAL_SCOPE_REQUIRED]'); expect(plain.code).toBe(2);
    const session = await f.deckent(['terminal', 'session'], { TERM: 'xterm-256color' });
    expect(session.stdout + session.stderr).not.toContain(CARD);
    expect(session.stderr).toContain('[TERMINAL_SCOPE_REQUIRED]');
    expect(session.code).toBe(2);
    expect(await f.empty()).toEqual({ root: [], home: [] });
  }, 120_000);

  it('NEGATIVE: an installation with no scope chosen is not "no installation": no card, TERMINAL_SCOPE_REQUIRED unchanged', async () => {
    await access(cli);
    const f = await fixture();
    await applyPolicyTemplateInstallation(f.root, 'installation');
    const file = join(f.root, '.deckent/config.json'), config = JSON.parse(await readFile(file, 'utf8')) as { terminal?: Record<string, unknown> };
    delete config.terminal?.['scopeId']; await writeFile(file, JSON.stringify(config)); clearConfigCache();
    const run = await f.pty('negative-installation-no-scope', []);
    expect(run.output).not.toContain(CARD); expect(run.output).not.toContain('Preparing…'); // alpha.60 C: no scope keeps the old path (no launch shell)
    expect(run.output).toContain(SCOPE_REQUIRED);
    expect(run.status, run.output).toBe(2);
  }, 120_000);
});
