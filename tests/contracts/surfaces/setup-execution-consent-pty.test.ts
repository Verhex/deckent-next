import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AGENT_ENVIRONMENT } from '#surfaces/core/cli-human/index.js';
import { productResourcePath, resolveGlobalConfigPaths, resolveProductLayout } from '#platform/index.js';
import { cli, DRIVER, execute } from '../support/init-pty.js';
import { personEnv } from '../support/person-env.js';
import { terminalBuffers } from '../../fixtures/terminal-screen.js';

/** 119-F1b: the execution consent card on the production init PTY (compiled CLI; requires `npm run build`). A file of its own so one CI shard does not carry every PTY journey. */
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

describe.skipIf(process.platform !== 'linux')('119-F1b execution consent on the production init PTY', () => {
  it('EN/TR: guarded quiet Enter adds exactly six cells once; rollback and missing history preselect not-now; skips write nothing', async () => {
    for (const locale of ['en', 'tr'] as const) {
      const home = await mkdtemp(join(tmpdir(), 'deckent-init-execution-home-')), root = await mkdtemp(join(tmpdir(), 'deckent-init-execution-root-'));
      roots.push(home, root);
      const env = personEnv({ PATH: process.env['PATH'] ?? '', HOME: home, XDG_CONFIG_HOME: join(home, '.config'), LANG: 'en_US.UTF-8', TERM: 'xterm-256color', NO_COLOR: '1', DOCKER_HOST: 'unix:///nonexistent/docker.sock' });
      const run = async (args: string[], steps: unknown[], expectedStatus = 0, size = [24, 60], argv = [process.execPath, cli, ...args], runEnv = env) => {
        const { stdout } = await execute('python3', ['-c', DRIVER, JSON.stringify(steps), JSON.stringify(argv), root, JSON.stringify(size)],
          { env: runEnv, timeout: 120_000, maxBuffer: 32 * 1024 * 1024 }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '{}' }));
        const result = JSON.parse(stdout) as { status: number; output: string; marks: number[]; snapshots: Record<string, string | null>[]; timeout?: string };
        expect(result.timeout, result.output?.slice(-4000)).toBeUndefined(); expect(result.status, result.output?.slice(-4000)).toBe(expectedStatus);
        return result;
      };
      await execute(process.execPath, [cli, 'init', '--yes', '--scope', 'erp', '--lang', locale, '--json'], { cwd: root, env: { ...env, TERM: 'dumb' }, timeout: 120_000 });
      const observed = await execute(process.execPath, [cli, 'policy', 'upgrade', '--template', 'current', '--only', 'ai-execution', '--scope', 'erp', '--preview', '--json'], { cwd: root, env, timeout: 120_000 });
      expect(JSON.parse(observed.stdout)).toMatchObject({ executionHistory: 'unknown' }); // Governed CLI stays archive-only.
      if (locale === 'en') { // M1 (reviewer 3866): an installation file that exists but does not parse is no person evidence: no closed-mode card, nothing written
        const installation = resolveGlobalConfigPaths(env).platformPath, kept = await readFile(installation, 'utf8'), policy = productResourcePath(resolveProductLayout({ projectRoot: root }), 'policy');
        const before = await readFile(policy, 'utf8');
        await writeFile(installation, '{', { mode: 0o600 });
        const refused = await run(['init', 'policy', '--modes', 'full-auto', '--scope', 'erp', '--apply', '--lang', locale], [], 1);
        expect([refused.output.includes('Enter confirm'), await readFile(policy, 'utf8') === before]).toEqual([false, true]);
        await writeFile(installation, kept, { mode: 0o600 });
      }
      // A real, witnessed non-execution write before a second init must preserve the fresh-origin default.
      // K3: the installation list is set to [] here, so CLAUDECODE is no marker: the person's --modes card opens (it used to refuse with the default list).
      const installed = resolveGlobalConfigPaths(env).platformPath, original = await readFile(installed, 'utf8').catch(() => null);
      await mkdir(dirname(installed), { recursive: true }); await writeFile(installed, JSON.stringify({ ...JSON.parse(original ?? '{}') as object, cli: { agentEnvironment: [] } }));
      const modesArgs = ['init', 'policy', '--modes', 'full-auto', '--scope', 'erp', '--apply', '--lang', locale];
      await run(modesArgs, [[locale === 'en' ? 'Enter confirm' : 'Enter onayla', 'y']], 0, [24, 60], [process.execPath, cli, ...modesArgs], { ...env, CLAUDECODE: '1' });
      await (original === null ? rm(installed) : writeFile(installed, original)); // the later marked steps run with the default list again
      // The installer grant publication above is keyed; permanent /mode writes are two distinct keyless edges.
      const modes = await execute(process.execPath, ['--input-type=module', '-e', `
        const { FilePolicySource, LocalOsSessionAuthority } = await import(${JSON.stringify(resolve('dist/adapters/index.js'))});
        const { PermissionModeApplication } = await import(${JSON.stringify(resolve('dist/engine/index.js'))});
        const { resolveProductLayout, productResourcePath, getConfigFieldDefault } = await import(${JSON.stringify(resolve('dist/platform/index.js'))});
        const layout = resolveProductLayout({ projectRoot: process.cwd() });
        const source = new FilePolicySource({ path: productResourcePath(layout, 'policy'), bindingsPath: productResourcePath(layout, 'bindings'),
          archivePath: productResourcePath(layout, 'audit') + '/authority-revisions', ownerUid: process.getuid(), maxBytes: getConfigFieldDefault('inspection').policyMaxBytes });
        const clock = { sample: () => ({ wallMs: Date.now(), monotonicMs: 0 }) };
        const sessions = await LocalOsSessionAuthority.create(['erp'], 600000, clock);
        const { principal } = await sessions.verifySession(undefined);
        const app = new PermissionModeApplication(source, () => {}, Date.now);
        for (const mode of ['full-auto', 'standart']) {
          const result = await app.set(principal, { schemaVersion: 1, scopeId: 'erp', mode, expectedRevision: (await source.load()).revision });
          if (!result.changed) throw new Error('mode must write');
        }
        console.log(JSON.stringify(await source.authorityHistory()));
      `], { cwd: root, env, timeout: 120_000 });
      const keyless = (JSON.parse(modes.stdout) as { key: string | null; after: { revision: string } }[]).filter(entry => entry.key === null);
      expect(keyless).toHaveLength(2);
      expect(new Set(keyless.map(entry => entry.after.revision)).size).toBe(2);
      const wizardPreview = await execute(process.execPath, ['--input-type=module', '-e', `
        const { createCliHost } = await import(${JSON.stringify(resolve('dist/composition/core/cli/internal/host.js'))});
        const host = createCliHost({ root: process.cwd(), locale: 'en', signal: new AbortController().signal });
        console.log(JSON.stringify(await host.previewSetupExecutionPermission(process.cwd(), 'erp', { env: process.env })));
      `], { cwd: root, env, timeout: 120_000 });
      expect(JSON.parse(wizardPreview.stdout)).toMatchObject({ executionHistory: 'never' });
      const title = locale === 'en' ? 'Let AI carry out work?' : 'Yapay zekâya işleri yürütme izni verilsin mi?';
      const keys = locale === 'en' ? 'Enter confirm' : 'Enter onayla', profile = locale === 'en' ? '> 5. Who uses' : '> 5. Kurulumu kim';
      const governed = ['policy', 'upgrade', '--template', 'current', '--only', 'ai-execution', '--scope', 'erp', '--apply', '--lang', locale, '--expect', JSON.parse(wizardPreview.stdout).revision];
      const policyFile = join(root, '.deckent/policy.json'), archive = join(root, '.deckent/audit/authority-revisions');
      const before = await readFile(policyFile), historyFiles = await readdir(archive);
      const pipe = await execute(process.execPath, [cli, ...governed, '--json'], { cwd: root, env }).then(result => result, error => ({ stdout: String(error.stdout), stderr: String(error.stderr) }));
      expect(pipe.stdout + pipe.stderr).toContain('AUTHORITY_WITNESS_REQUIRED');
      const marked = await execute('python3', ['-c', DRIVER, '[]', JSON.stringify([process.execPath, cli, ...governed, '--json']), root],
        { env: { ...env, [AGENT_ENVIRONMENT[0]!]: '1' }, timeout: 40_000 });
      const denied = JSON.parse(marked.stdout);
      expect(denied.output).toContain('AUTHORITY_WITNESS_REQUIRED'); expect(denied.output).not.toContain(title);
      expect(await readFile(policyFile)).toEqual(before); expect(await readdir(archive)).toEqual(historyFiles);
      if (locale === 'en') {
        const pipedText = await execute(process.execPath, [cli, ...governed], { cwd: root, env }).then(result => result,
          error => ({ stdout: String(error.stdout), stderr: String(error.stderr) }));
        const markedText = await execute('python3', ['-c', DRIVER, '[]', JSON.stringify([process.execPath, cli, ...governed]), root],
          { env: { ...env, [AGENT_ENVIRONMENT[0]!]: '1' }, timeout: 40_000 });
        for (const text of [pipedText.stdout + pipedText.stderr, JSON.parse(markedText.stdout).output]) {
          expect(text).toMatch(/needs a person at an interactive terminal/u);
          expect(text).not.toContain(title);
        }
        expect(await readFile(policyFile)).toEqual(before); expect(await readdir(archive)).toEqual(historyFiles);
      }
      const interruptible = `process.once('SIGUSR1', () => process.stdin.push(null)); const { main } = await import(${JSON.stringify(resolve('dist/composition/core/cli/internal/cli-main.js'))}); process.exitCode = await main(${JSON.stringify(governed)});`;
      for (const key of ['n', '\u001b', '\u0003', 'SIGNAL:10']) {
        const cancelled = await run(governed, [[keys, key]], 1, [24, 60], key === 'SIGNAL:10' ? [process.execPath, '--input-type=module', '-e', interruptible] : undefined);
        const frame = terminalBuffers(cancelled.output.slice(0, cancelled.marks[0]!), 60, 24).text;
        expect(frame).toContain(title); expect(frame.match(/[›>] 1\./gu)).toHaveLength(1);
        expect(cancelled.output).toContain(locale === 'en' ? 'Cancelled; nothing was written.' : 'İptal edildi; hiçbir şey yazılmadı.');
        expect(await readFile(policyFile)).toEqual(before); expect(await readdir(archive)).toEqual(historyFiles);
      }
      const typed = locale === 'en' ? 'Text typed here is not an answer.' : 'Buraya yazılan metin bir cevap değildir.';
      const unchosen = locale === 'en' ? 'Nothing was chosen.' : 'Hiçbir şey seçilmedi.';
      const grant = locale === 'en' ? 'Grant permission and continue' : 'İzni ver ve devam et';
      const notNow = locale === 'en' ? 'Not now' : 'Şimdi değil';
      // No input, buffered Return/repeat/burst/paste, and text+Enter must all leave this very same card open.
      const accepted = await run(['init', '--lang', locale], [[title, '\r\r\r\r', 0], [keys, 'RAW:\r\r'], ['', 'RAW:\u001b[200~grant\r\u001b[201~'],
        [typed, '\r'], [unchosen, '\u001b[A'], ['', '/policy'], [typed, '\r'], [unchosen, '\u001b[A'],
        ['', '\u001b[6~'], ['', '\u001b[5~'], ['', '\u001b[F'], ['', '\u001b[H'], ['', 'RESIZE:[30,90]'], ['', '\u001b[F'], ['', '\r'], [profile, '\u001b']], 1);
      const transcripts = process.env['DECKENT_I_S3_TRANSCRIPTS'];
      if (transcripts) await writeFile(join(transcripts, `119-execution-${locale}.json`), JSON.stringify(accepted));
      const first = terminalBuffers(accepted.output.slice(0, accepted.marks[1]!), 60, 24).text;
      expect(first).toContain('PageUp/PageDown');
      expect(first).toContain(grant); expect(first).toContain(notNow); expect(first).toMatch(/[›>] 1\./u); expect(first).toMatch(/\d+-\d+\/\d+/u);
      const fixedHintRows: number[] = [];
      for (const mark of [8, 9, 10, 11]) {
        const screen = terminalBuffers(accepted.output.slice(0, accepted.marks[mark]!), 60, 24).text;
        expect(screen).toContain(grant); expect(screen).toContain(notNow); expect(screen).toContain('PageUp/PageDown');
        fixedHintRows.push(screen.split('\n').findIndex(row => row.includes('PageUp/PageDown')));
      }
      expect(fixedHintRows).toEqual(fixedHintRows.map(() => fixedHintRows[0]));
      const resized = terminalBuffers(accepted.output.slice(0, accepted.marks[13]!), 90, 30).text;
      expect(resized).toContain('PageUp/PageDown'); expect(resized).toContain(grant); expect(resized).toContain(notNow);
      const policyPath = join(root, '.deckent', 'policy.json');
      const policy = JSON.parse(await readFile(policyPath, 'utf8')) as { grants: { id: string; actions: string[]; resource: { kind: string; ids: string[] }; scopes: string[] }[] };
      const rules = policy.grants.filter(rule => rule.id.startsWith('first-run-mcp-progress-'));
      expect(rules).toHaveLength(3);
      expect(rules.flatMap(rule => rule.actions.map(action => `${rule.resource.kind}/${action}`)).sort()).toEqual(['attempt/evaluate', 'attempt/execute', 'attempt/read-output', 'attempt/recover-output', 'run/cancel', 'run/reserve']);
      expect(rules.every(rule => JSON.stringify(rule.scopes) === '["erp"]')).toBe(true);
      expect(accepted.output.match(new RegExp(title.replace('?', '\\?'), 'gu'))?.length).toBeGreaterThan(0);
      expect(accepted.output).not.toContain('Approval required');
      const covered = await run(['init', '--lang', locale], [[profile, '\u001b']], 1);
      const coveredFrame = terminalBuffers(covered.output.slice(0, covered.marks[0]!), 60, 24).text;
      const heading = locale === 'en' ? 'deckent setup plan' : 'deckent kurulum planı';
      const summary = covered.output.slice(covered.marks[0]!).split(heading)[1] ?? '';
      expect(coveredFrame.replace(/\s+/gu, ' ')).toContain(locale === 'en' ? 'PageUp/PageDown scroll' : 'PageUp/PageDown kaydır');
      for (const rule of rules) expect(summary.split(rule.id)).toHaveLength(2);
      const rollback = await run(['policy', 'upgrade', '--template', 'current', '--scope', 'erp', '--rollback', '--lang', locale], [[locale === 'en' ? 'Withdraw managed permission?' : 'Yönetilen izin kaldırılsın mı?', '\u001b[A'],
        [keys, '\u001b[F'], ['', '\r']]);
      expect(rollback.output).not.toContain(title);
      const snapshot = async () => {
        const result: Record<string, string | null> = {};
        const walk = async (path: string, prefix = ''): Promise<void> => {
          for (const file of await readdir(path, { withFileTypes: true })) {
            const name = prefix + file.name;
            if (file.isDirectory()) { result[name + '/'] = null; await walk(join(path, file.name), name + '/'); }
            else result[name] = createHash('sha256').update(await readFile(join(path, file.name))).digest('hex');
          }
        };
        await walk(join(root, '.deckent')); return result;
      };
      const withdrawn = locale === 'en' ? 'This permission was withdrawn on this installation earlier.' : 'Bu izin bu kurulumda daha önce geri alınmıştı.';
      const skipped = await run(['init', '--lang', locale], [[title, 'SNAPSHOT'], ['', '\r'], [profile, '\u001b']], 1);
      const screen = terminalBuffers(skipped.output.slice(0, skipped.marks[0]!), 60, 24).text;
      expect(screen).toContain(withdrawn.slice(0, 35)); expect(screen).toMatch(/[›>] 2\./u); expect(await snapshot()).toEqual(skipped.snapshots[0]);
      // Esc, Ctrl+C and the raw terminal's Ctrl+D cancel without touching any retained installation state.
      for (const key of ['\u001b', '\u0003', '\u0004']) {
        const cancelled = await run(['init', '--lang', locale], [[title, 'SNAPSHOT'], ['', key], [profile, '\u001b']], 1);
        expect(await snapshot()).toEqual(cancelled.snapshots[0]);
      }
      await rm(join(root, '.deckent', 'audit', 'authority-revisions'), { recursive: true, force: true });
      const unknown = await run(['init', '--lang', locale], [[title, 'SNAPSHOT'], ['', '\r'], [profile, '\u001b']], 1);
      const unknownScreen = terminalBuffers(unknown.output.slice(0, unknown.marks[0]!), 60, 24).text;
      expect(unknownScreen).toMatch(/[›>] 2\./u);
      const unknownWords = unknownScreen.split('\n').map(line => line.replace(/^│\s*|\s*│$/gu, '').trim()).join(' ').replace(/\s+/gu, ' ');
      expect(unknownWords).toContain(locale === 'en' ? 'The earlier state of this permission could not be verified. Not now is preselected.' : 'Bu iznin önceki durumu doğrulanamadı. Şimdi değil seçili.');
      expect(await snapshot()).toEqual(unknown.snapshots[0]);
      // Deliver actual stream end and AbortSignal to the assembled production card on this owned PTY.
      // init's executable has no signal-to-abort adapter; this tiny driver supplies its existing host signal seam.
      const interrupted = `
        const { createCliHost } = await import(${JSON.stringify(resolve('dist/composition/core/cli/internal/host.js'))});
        const { setupInitCommand } = await import(${JSON.stringify(resolve('dist/surfaces/core/setup/index.js'))});
        const controller = new AbortController();
        process.once('SIGUSR1', () => process.stdin.push(null)); process.on('SIGUSR2', () => controller.abort());
        const host = createCliHost({ root: process.cwd(), locale: ${JSON.stringify(locale)}, signal: controller.signal });
        host.initialize();
        await setupInitCommand(['init', '--lang', ${JSON.stringify(locale)}], host);
      `;
      const eof = await run([], [[title, 'SNAPSHOT'], ['', 'SIGNAL:10']], 0, [24, 60], [process.execPath, '--input-type=module', '-e', interrupted]);
      expect(eof.output).toContain(locale === 'en' ? 'Setup interrupted; the first policy was kept.' : 'Kurulum kesildi; ilk politika korundu.');
      expect(await snapshot()).toEqual(eof.snapshots[0]);
      const aborted = await run([], [[title, 'SNAPSHOT'], ['', 'SIGNAL:12'], [profile, '\u001b']], 0, [24, 60], [process.execPath, '--input-type=module', '-e', interrupted]);
      expect(await snapshot()).toEqual(aborted.snapshots[0]);
    }
  }, 240_000);
});
