import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveGlobalConfigPaths } from '#platform/index.js';
import { cli, COLUMNS, DRIVER, execute, ROWS } from '../support/init-pty.js';
import { personEnv } from '../support/person-env.js';
import { terminalBuffers } from '../../fixtures/terminal-screen.js';

/**
 * I-S4 on a real pseudo-terminal through the production entry (compiled CLI): bare `deckent init` opens the guided window, answers move
 * from stage to stage, the window keeps one height (its bottom border row never moves), Esc closes it, and nothing is written to the
 * folder. Requires `npm run build`.
 */
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

describe.skipIf(process.platform === 'win32')('bare deckent init on a real PTY (production entry)', () => {
  it('107/108: separate /task /policy keys then Enter leave the folder question open with an EN/TR hint; Enter again answers', async () => {
    await access(cli);
    for (const locale of ['en', 'tr'] as const) {
      const home = await mkdtemp(join(tmpdir(), 'deckent-init-consent-home-')), root = await mkdtemp(join(tmpdir(), 'deckent-init-consent-root-'));
      roots.push(home, root);
      await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'erp-demo' }));
      const copy = locale === 'en' ? { keys: 'Enter confirm', folder: '> 3. Folder and scope', hint: 'Text typed here is not an answer.', unchosen: 'Nothing was chosen.', profile: '> 5. Who uses this installation', yes: 'Yes (y)' }
        : { keys: 'Enter onayla', folder: '> 3. Klasör ve kapsam', hint: 'Buraya yazılan metin bir cevap değildir.', unchosen: 'Hiçbir şey seçilmedi.', profile: '> 5. Kurulumu kim kullanacak', yes: 'Evet (y)' };
      // DRIVER writes each character separately, waits for armed hints and leaves 150 ms between stdin reads.
      // A fresh home opens on the language step: Enter accepts its recommended answer, then the folder question takes the typed text.
      const steps = [[copy.keys, '\r'], [copy.folder, '/task /policy'], [copy.hint, '\r'], [copy.unchosen, '\r'], [copy.profile, '\u001b']];
      const env = { PATH: process.env['PATH'] ?? '', HOME: home, XDG_CONFIG_HOME: join(home, '.config'), LANG: 'en_US.UTF-8', TERM: 'xterm-256color', NO_COLOR: '1' };
      const { stdout } = await execute('python3', ['-c', DRIVER, JSON.stringify(steps), JSON.stringify([process.execPath, cli, 'init', '--lang', locale]), root],
        { env, timeout: 120_000, maxBuffer: 16 * 1024 * 1024 }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '{}' }));
      const run = JSON.parse(stdout) as { status?: number | string; output: string; marks: number[]; timeout?: string };
      expect(run.timeout, run.output?.slice(-3000)).toBeUndefined(); expect(run.status, run.output?.slice(-2000)).toBe(1);
      const screen = (mark: number) => terminalBuffers(run.output.slice(0, run.marks[mark]!), COLUMNS, ROWS).text;
      expect(screen(1)).toContain(copy.folder); expect(screen(1)).toContain(copy.yes);
      expect(screen(2)).toContain(copy.folder); expect(screen(2)).toContain(copy.hint); expect(screen(2)).toContain(copy.yes);
      expect(screen(3)).toContain(copy.folder); expect(screen(3)).toContain(copy.unchosen); expect(screen(3)).toContain(copy.keys); expect(screen(3)).not.toContain(copy.hint);
      expect(screen(4)).toContain(copy.profile);
      expect(await readdir(root)).toEqual(['package.json']);
    }
  }, 240_000);

  it('guides stage by stage in one fixed-height window, closes on Esc and writes nothing', async () => {
    await access(cli);
    const home = await mkdtemp(join(tmpdir(), 'deckent-init-pty-home-')), root = await mkdtemp(join(tmpdir(), 'deckent-init-pty-root-'));
    roots.push(home, root);
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'erp-demo' }));
    // A clean environment: no AI-agent or CI marker (the test runner may itself run inside one), English, a real terminal type.
    const env = { PATH: process.env['PATH'] ?? '', HOME: home, XDG_CONFIG_HOME: join(home, '.config'), LANG: 'en_US.UTF-8', TERM: 'xterm-256color', NO_COLOR: '1' };
    // Owner 2026-10-26: each step highlights its recommended answer (the detected English, the suggested scope), so Enter alone accepts it.
    const steps = [['Enter confirm', '\r'], ['> 3. Folder and scope', '\r'], ['> 5. Who uses', '\u001b']];
    const { stdout } = await execute('python3', ['-c', DRIVER, JSON.stringify(steps), JSON.stringify([process.execPath, cli, 'init']), root],
      { env: { ...env, PATH: process.env['PATH'] ?? '' }, timeout: 120_000, maxBuffer: 16 * 1024 * 1024 }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '{}' }));
    const run = JSON.parse(stdout) as { status?: number | string; output: string; marks: number[]; timeout?: string };
    expect(run.timeout, run.output?.slice(-3000)).toBeUndefined();
    expect(run.status, run.output.slice(-2000)).toBe(1);
    expect(run.output).not.toContain('^[[B');
    // Cut at the last complete frame (synchronized-output end) before the mark: a mark can fall inside a frame being written.
    const complete = (end: number) => { const at = run.output.lastIndexOf('\u001b[?2026l', end); return at < 0 ? end : at + '\u001b[?2026l'.length; };
    const screen = (mark: number) => terminalBuffers(run.output.slice(0, complete(run.marks[mark]!)), COLUMNS, ROWS).text.split('\n');
    const bottom = (rows: readonly string[]) => rows.findLastIndex(row => /^[╰+└]/u.test(row));
    const rows = [0, 1, 2].map(mark => bottom(screen(mark)));
    expect(screen(0).join('\n')).toMatch(/[›>] 1\. English/u);
    // I-S3: the detection families are registered (12 stages: Git repository after the folder, execution environment, sign-ins).
    // The language, folder and profile steps: the same window, the same bottom border row.
    expect(rows[0]).toBeGreaterThan(5);
    expect(rows).toEqual([rows[0], rows[0], rows[0]]);
    expect(screen(1).join('\n')).toContain('> 3. Folder and scope');
    expect(screen(2).join('\n')).toContain('> 5. Who uses this installation'); expect(screen(2).join('\n')).toMatch(/1\. Solo/u);
    // After Esc the plain summary stays in the scrollback; the folder holds only what the test put there.
    expect(run.output.slice(run.marks[2])).toContain('deckent setup plan'); expect(run.output).toContain('Nothing was applied.');
    expect(await readdir(root)).toEqual(['package.json']);
  }, 150_000);
});

it.skipIf(process.platform !== 'linux')('walk 119: the inline wizard yields its selection marker to the permission card at 60 columns', async () => {
  const home = await mkdtemp(join(tmpdir(), 'deckent-walk-home-')), root = await mkdtemp(join(tmpdir(), 'deckent-walk-root-'));
  roots.push(home, root);
  const env = personEnv({ HOME: home, XDG_CONFIG_HOME: join(home, '.config'), PATH: process.env['PATH'], TERM: 'xterm-256color', NO_COLOR: '1' });
  const steps = [['Enter confirm', '\r'], ['> 3. Folder', '\r'], ['> 5. Who uses', '\r'], ['> 6. Permissions', '\r'],
    ['Apply these choices', '\u001b[F'], ['', '\r'], ['Let AI carry out work?', 'SNAPSHOT'], ['', '\u001b'], ['Enter confirm', '\u001b']];
  const { stdout } = await execute('python3', ['-c', DRIVER, JSON.stringify(steps), JSON.stringify([process.execPath, cli, 'init', '--here', '--lang', 'en']), root, '[24,60]'],
    { env, timeout: 100_000, maxBuffer: 8 * 1024 * 1024 }).catch(error => ({ stdout: String(error.stdout ?? '{}') }));
  const result = JSON.parse(stdout);
  expect(result.timeout, result.output?.slice(-2500)).toBeUndefined(); expect(result.status).toBe(0);
  const frame = terminalBuffers(result.output.slice(0, result.marks[6]), 60, 24).text;
  expect(frame).toContain('Grant permission and continue'); expect(frame.match(/[›>] [12]\./gu)).toHaveLength(1);
  // Walks A5/B4: the policy grant lines and the revision digest wait behind "Show the permission lines".
  expect(frame).toContain('Show the permission lines'); expect(result.output.slice(0, result.marks[6])).not.toMatch(/a-[0-9a-f]{40}|\+ grant first-run/u);
  expect(frame).not.toContain('Apply these choices');
  const transcripts = process.env['DECKENT_I_S3_TRANSCRIPTS'];
  if (transcripts) await writeFile(join(transcripts, '119-handoff-frame.txt'), frame);
}, 110_000);
it.skipIf(process.platform !== 'linux')('a first interactive setup in a new home ends with the encrypted secret store', async () => {
  const base = await mkdtemp(join(tmpdir(), 'deckent-first-setup-')), home = join(base, 'home'), root = join(base, 'project'); roots.push(base);
  for (const folder of [home, root]) await mkdir(folder, { mode: 0o700 });
  // Only the observed disk and the account folder of the signed record are fixtures.
  const env = personEnv({ HOME: home, XDG_CONFIG_HOME: join(home, '.config'), PATH: process.env['PATH'], TERM: 'xterm-256color', NO_COLOR: '1', NODE_OPTIONS: `--import ${resolve('tests/contracts/support/store-platform.fixture.mjs')}` });
  const steps = [['Enter confirm', '\r'], ['> 3. Folder', '\r'], ['> 5. Who uses', '\r'], ['> 6. Permissions', '\r'], ['Apply these choices', '\u001b[F'], ['', '\r'],
    ['Let AI carry out work?', '\r'], ['Nothing more to answer here', '\r']];
  const { stdout } = await execute('python3', ['-c', DRIVER, JSON.stringify(steps), JSON.stringify([process.execPath, cli, 'init', '--here', '--lang', 'en']), root],
    { env, timeout: 150_000, maxBuffer: 16 * 1024 * 1024 }).catch(error => ({ stdout: String(error.stdout ?? '{}') }));
  const run = JSON.parse(stdout);
  expect(run.timeout, run.output?.slice(-2500)).toBeUndefined(); expect(run.status, run.output.slice(-2500)).toBe(0);
  expect(run.output).not.toContain('SECRET_STORE_TRUST_REQUIRED');
  expect(JSON.parse(await readFile(resolveGlobalConfigPaths({ HOME: home }).platformPath, 'utf8')).secrets).toEqual({ store: 'core.secret-store.encrypted-file@1' });
  expect(await readdir(join(base, 'machine', '.deckent-trust'))).toHaveLength(1);
}, 160_000);
