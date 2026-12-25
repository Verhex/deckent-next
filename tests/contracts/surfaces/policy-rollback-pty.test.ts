import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { cli, DRIVER, execute } from '../support/init-pty.js';
import { personEnv } from '../support/person-env.js';

/** 3280 F4: the rollback card of the compiled CLI on a real PTY (requires `npm run build`). A file of its own, like the consent journey. */
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

const journeys = (['en', 'tr'] as const).flatMap(locale => Object.entries({
  'two scopes': ['erp', 'other'],
  'scopes with invisible characters': ['erp', 'team,west', 'team\u202eabc', 'team\u200babc', 'team\\u202eabc'],
  'long scopes': ['erp', ...Array.from({ length: 7 }, (_, i) => `department-${i}-${'x'.repeat(70)}`)],
}).map(([name, scopes]) => ({ locale, name, scopes })));

// One journey per test: each has its own time limit, however slow the host is.
it.skipIf(process.platform !== 'linux').each(journeys)('3280 F4: real CLI prints every long affected scope before the rollback card; decline writes nothing; JSON retains scopes ($locale, $name)', async ({ locale, scopes }) => {
  const home = await mkdtemp(join(tmpdir(), 'deckent-rollback-home-')), root = await mkdtemp(join(tmpdir(), 'deckent-rollback-root-'));
  roots.push(home, root);
  const env = personEnv({ PATH: process.env['PATH'] ?? '', HOME: home, XDG_CONFIG_HOME: join(home, '.config'), LANG: 'en_US.UTF-8', TERM: 'xterm-256color', NO_COLOR: '1', DOCKER_HOST: 'unix:///nonexistent/docker.sock' });
  await execute(process.execPath, [cli, 'init', '--yes', '--scope', 'erp', '--lang', locale, '--json'], { cwd: root, env: { ...env, TERM: 'dumb' }, timeout: 120_000 });
  const policyPath = join(root, '.deckent/policy.json'), baseline = JSON.parse(await readFile(policyPath, 'utf8')) as { grants: { scopes: 'all' | string[] }[] };
  await writeFile(policyPath, JSON.stringify({ ...baseline, revision: 'a-long-baseline', grants: baseline.grants.map(rule => rule.scopes === 'all' ? rule : { ...rule, scopes }) }));
  const drive = async (args: string[], steps: unknown[], expectedStatus = 0) => {
    const { stdout } = await execute('python3', ['-c', DRIVER, JSON.stringify(steps), JSON.stringify([process.execPath, cli, ...args]), root],
      { env, timeout: 120_000, maxBuffer: 8 * 1024 * 1024 }).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? '{}' }));
    const result = JSON.parse(stdout) as { status: number; output: string; timeout?: string; snapshots: Record<string, string | null>[] };
    expect(result.timeout, result.output).toBeUndefined(); expect(result.status, result.output).toBe(expectedStatus);
    return result;
  };
  const upgraded = await drive(['policy', 'upgrade', '--template', 'current', '--scope', 'erp', '--apply', '--lang', locale], [[locale === 'en' ? 'Enter confirm' : 'Enter onayla', 'SNAPSHOT'],
    ['', 'y'], ['', 'SNAPSHOT'], ['', '\u001b[F'], ['', 'y']]);
  expect(upgraded.snapshots[1]).toEqual(upgraded.snapshots[0]);
  expect(upgraded.output)
    .toContain(locale === 'en' ? 'added' : 'eklendi');
  await execute(process.execPath, ['--input-type=module', '-e', `
    const { FilePolicySource } = await import(${JSON.stringify(resolve('dist/adapters/index.js'))});
    const { resolveProductLayout, productResourcePath, getConfigFieldDefault } = await import(${JSON.stringify(resolve('dist/platform/index.js'))});
    const layout = resolveProductLayout({ projectRoot: process.cwd() });
    const source = new FilePolicySource({ path: productResourcePath(layout, 'policy'), bindingsPath: productResourcePath(layout, 'bindings'),
      archivePath: productResourcePath(layout, 'audit') + '/authority-revisions', ownerUid: process.getuid(), maxBytes: getConfigFieldDefault('inspection').policyMaxBytes });
    await source.updateAuthority(snapshot => ({ write: { policy: { ...snapshot.policy, revision: 'a-narrowed-anchor',
      grants: snapshot.policy.grants.map(rule => rule.id === 'first-run-read-tools' ? { ...rule, scopes: ['erp'] } : rule) },
      bindings: null, order: 'policy-first' }, result: null }), 'narrow-anchor');
  `], { cwd: root, env, timeout: 120_000 });
  const title = locale === 'en' ? 'Withdraw managed permission?' : 'Yönetilen izin kaldırılsın mı?';
  const args = ['policy', 'upgrade', '--template', 'current', '--scope', 'erp', '--rollback', '--lang', locale];
  // The snapshot step already consumed the armed hint; its next frame need not repeat that hint.
  const declined = await drive(args, [[title, 'SNAPSHOT'], ['', '\r']], 1);
  const card = declined.output.indexOf(title);
  expect(card).toBeGreaterThan(0);
  for (const scope of scopes) {
    const shown = JSON.stringify(scope).replace(/\u202e/gu, '\\u202e').replace(/\u200b/gu, '\\u200b');
    const lines = declined.output.slice(0, card).split(/\r?\n/u);
    expect(lines).toContain(shown);
  }
  expect(declined.output.slice(0, card)).not.toMatch(/[\u202e\u200b]/u);
  expect(declined.output).toContain(locale === 'en' ? 'Permission kept; nothing was written.' : 'İzin korundu; hiçbir şey yazılmadı.');
  const snapshot: Record<string, string | null> = {};
  for (const entry of await readdir(join(root, '.deckent'), { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name), relative = path.slice(join(root, '.deckent').length + 1);
    snapshot[entry.isDirectory() ? `${relative}/` : relative] = entry.isDirectory() ? null : (await import('node:crypto')).createHash('sha256').update(await readFile(path)).digest('hex');
  }
  expect(snapshot).toEqual(declined.snapshots[0]);
  const applied = await drive([...args, '--json'], []);
  const line = applied.output.split(/\r?\n/u).find(value => value.startsWith('{"schemaVersion":1,"status":'))!;
  expect(JSON.parse(line)).toMatchObject({ status: 'rolled-back', executionScopes: scopes });
}, 120_000);
