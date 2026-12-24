import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { applyPolicyTemplateInstallationWithSecretDefault } from '#composition/core/installation/index.js';
import { createLayoutPolicySource } from '#composition/core/policy/index.js';
import { productResourcePath, resolveProductLayout, resolveGlobalConfigPaths } from '#platform/index.js';

// SECRET-DEFAULT (owner 2026-10-08, Jev 60bdc5e6) on the governed store switch (Jev a0284b73, 0950f08e): a fresh installation on Linux/WSL/macOS
// selects the encrypted secret store through `deckent init policy --apply`; an existing installation, a replay or a config that already names a store is
// left as it is, and native Windows keeps the environment store until the OS keyring backend.
const roots: string[] = [], cli = resolve('dist/composition/core/cli/internal/entry.js');
const SEALED = 'core.secret-store.encrypted-file@1';
// KC-R11: the CLI process kills itself (a real process loss) right before it creates the identity directory named by KC_R11_KILL_AT.
const KILL_AT = `data:text/javascript,${encodeURIComponent(`import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
const mkdir = fs.promises.mkdir; fs.promises.mkdir = async function (path, ...rest) {
  if (String(path).endsWith('/' + process.env.KC_R11_KILL_AT)) process.kill(process.pid, 'SIGKILL'); return mkdir.call(this, path, ...rest); };
syncBuiltinESMExports();`)}`;
afterEach(async () => { vi.unstubAllEnvs(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function fixture(own: (project: string) => Record<string, string> = () => ({})) {
  const root = await mkdtemp(join(tmpdir(), 'deckent-secret-default-')); roots.push(root);
  const project = join(root, 'project'), home = join(root, 'home'); await mkdir(project); await mkdir(home, { mode: 0o700 });
  const env = { HOME: home, USERPROFILE: home, DECKENT_GLOBAL_HOME: join(home, 'global'), DECKENT_LANGUAGE: 'en', NO_COLOR: '1', PATH: process.env.PATH ?? '', ...own(project) };
  const globalPath = resolveGlobalConfigPaths(env, 'linux').platformPath;
  async function run(args: string[], killAt?: string) {
    const capture = await mkdtemp(join(root, 'capture-')), output = join(capture, 'stdout'), error = join(capture, 'stderr'), stdin = join(capture, 'stdin');
    await writeFile(stdin, '');
    const handles = await Promise.all([open(stdin, 'r'), open(output, 'w'), open(error, 'w')]);
    try {
      const child = spawn(process.execPath, ['--import', resolve('tests/contracts/support/store-platform.fixture.mjs'), ...(killAt ? ['--import', KILL_AT] : []), cli, ...args], { cwd: project, env: { ...env, ...(killAt ? { KC_R11_KILL_AT: killAt } : {}) },
        stdio: handles.map(handle => handle.fd) });
      const code = await new Promise<number | null>((accept, reject) => {
        const timer = setTimeout(() => { child.kill(); reject(new Error('SECRET_DEFAULT_PROCESS_TIMEOUT')); }, 20_000);
        child.once('error', failure => { clearTimeout(timer); reject(failure); });
        child.once('close', status => { clearTimeout(timer); accept(status); });
      });
      return { code, stdout: await readFile(output, 'utf8'), stderr: await readFile(error, 'utf8') };
    } finally { await Promise.all(handles.map(handle => handle.close())); }
  }
  const globalConfig = async () => JSON.parse(await readFile(globalPath, 'utf8').catch(() => '{}')) as { secrets?: { store?: string } };
  return { project, globalPath, run, globalConfig };
}

it.skipIf(process.platform !== 'linux')('a fresh `init policy --apply` selects the encrypted store in the installation config; a replay changes nothing; doctor names it', async () => {
  const f = await fixture();
  const applied = await f.run(['init', 'policy', '--scope', 'installation', '--apply', '--json']);
  expect(applied.code, applied.stderr).toBe(0);
  // The switch's own record is the command result (no ledger yet at this point): decided by the policy this run installed, nothing moved.
  expect(JSON.parse(applied.stdout)).toMatchObject({ status: 'installed', secretStore: { status: 'set', backend: SEALED, record: {
    policyRevision: (await createLayoutPolicySource(resolveProductLayout({ projectRoot: f.project }), process.getuid!(), 1_048_576).load()).revision, subject: { kind: 'secret-store-switch', from: 'core.secret-store.env@1', to: SEALED,
      entries: 0, downgrade: false, decision: { effect: 'allow', ruleId: 'first-run-secret-switch' } } } } });
  expect((await f.globalConfig()).secrets).toEqual({ store: SEALED });
  const before = await readFile(f.globalPath, 'utf8');
  // The same command again is not a fresh installation: no default step, the installation config byte-identical.
  const again = await f.run(['init', 'policy', '--scope', 'installation', '--apply', '--json']);
  expect(again.code, again.stderr).toBe(0);
  expect(JSON.parse(again.stdout)).not.toHaveProperty('secretStore');
  expect(await readFile(f.globalPath, 'utf8')).toBe(before);
  const doctor = await f.run(['doctor', '--verbose']);
  // The installation directory the switch created is owner-only, so the selected store is usable right away (not refused as not private).
  expect(doctor.stdout).toContain(`Secret store: ${SEALED} (ready)`);
  expect(doctor.stdout).toContain('other programs running as your user can');
  // KC-R11: a first installation (over an existing ledger, or with none) interrupted before its installation identity, or before its project
  // identity, stays pending. The original reservation belongs to the original identity only. A replacement identity cannot inherit
  // an orphaned zero, even if no envelope was ever written. The registration attempt still requires a witness.
  const resumed = async (killAt: string, ledger: boolean) => {
    const r = await fixture(), init = ['init', 'policy', '--scope', 'installation', '--apply', '--json'];
    if (ledger) {
      const path = productResourcePath(resolveProductLayout({ projectRoot: r.project }), 'ledger');
      await mkdir(dirname(path), { recursive: true, mode: 0o700 }); await writeFile(path, '', { mode: 0o600 });
    }
    const killed = await r.run(init, killAt), resume = await r.run(init), result = JSON.parse(resume.stdout || '{}') as { status?: string; secretStore?: { status: string }; registration?: { status: string } };
    return { killed: killed.code, status: result.status, secretStore: result.secretStore?.status, registration: result.registration?.status, store: (await r.globalConfig()).secrets?.store };
  };
  const done = { killed: null, status: 'installed', secretStore: 'set', store: SEALED };
  const orphan = { ...done, registration: 'witness-required', secretStore: 'not-set', store: undefined };
  expect.soft({ ledgerFirst: await resumed('installation-identity', true), ledgerSecond: await resumed('project-identity', true), first: await resumed('installation-identity', false) })
    .toMatchObject({ ledgerFirst: orphan, ledgerSecond: done, first: orphan });
}, 180_000);

it.skipIf(process.platform !== 'linux')('a store the installation config already names is kept; an existing installation is never switched', async () => {
  const f = await fixture();
  await mkdir(dirname(f.globalPath), { recursive: true, mode: 0o700 });
  await writeFile(f.globalPath, JSON.stringify({ secrets: { store: 'core.secret-store.file@1' } }), { mode: 0o600 });
  const kept = await f.run(['init', 'policy', '--scope', 'installation', '--apply', '--json']);
  expect(kept.code, kept.stderr).toBe(0);
  expect(JSON.parse(kept.stdout)).toMatchObject({ secretStore: { status: 'kept', backend: 'core.secret-store.file@1' } });
  expect((await f.globalConfig()).secrets).toEqual({ store: 'core.secret-store.file@1' });
  // An installation that already has its policy (here: the one just installed) and no store selection stays on the environment store.
  await writeFile(f.globalPath, JSON.stringify({}), { mode: 0o600 });
  const existing = await f.run(['init', 'policy', '--scope', 'installation', '--apply', '--json']);
  expect(existing.code, existing.stderr).toBe(0);
  expect(JSON.parse(existing.stdout)).not.toHaveProperty('secretStore');
  expect((await f.globalConfig()).secrets).toBeUndefined();
}, 60_000);

it.skipIf(process.platform === 'win32')('[unsupported on Windows: installation policy template needs POSIX layout and OS-user identity] native Windows keeps the environment store until the OS keyring backend: the default is not offered', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-secret-default-win-')); roots.push(root);
  // A Linux host capable of issuing a birth record must still respect the requested Windows target.
  const filesystem = await import('#adapters/core/installation-files/internal/filesystem-identity.js');
  const probe = vi.spyOn(filesystem, 'inspectFilesystemIdentity').mockResolvedValue({ status: 'available',
    identity: { kind: 'linux.ext4.statfs-fsid.v1', value: '0123456789abcdef' } });
  const result = await applyPolicyTemplateInstallationWithSecretDefault(root, 'installation', { platform: 'win32', env: { USERPROFILE: root } })
    .finally(() => probe.mockRestore());
  expect(result).toMatchObject({ status: 'installed', secretStore: { status: 'platform', backend: null } });
});

it.skipIf(process.platform === 'win32').each(['linux', 'wsl', 'darwin'])('platform %s refuses an existing empty directory without a trust record', async platform => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-secret-platform-')); roots.push(root);
  const global = join(root, 'global'); await mkdir(global, { mode: 0o700 });
  const env = { HOME: root, DECKENT_GLOBAL_HOME: global, ...(platform === 'wsl' ? { WSL_DISTRO_NAME: 'test-wsl' } : {}) };
  const result = await applyPolicyTemplateInstallationWithSecretDefault(root, 'installation', { platform: platform === 'wsl' ? 'linux' : platform, env });
  expect(result).toMatchObject({ status: 'installed', secretStore: { status: 'not-set', backend: null, code: 'SECRET_STORE_TRUST_REQUIRED' } });
});

it.skipIf(process.platform !== 'linux')('a global folder inside the project is the installation\'s own: the encrypted store is set there; where it is the project config folder itself, the store stays unset with its reason', async () => {
  for (const [variable, folder, store] of [['DECKENT_HOME', 'data', { status: 'set', backend: SEALED }], ['DECKENT_GLOBAL_HOME', 'global', { status: 'set', backend: SEALED }],
    ['DECKENT_GLOBAL_HOME', '.deckent', { status: 'not-set', backend: null, code: 'SECRETS_PROJECT_LAYER_FORBIDDEN' }]] as const) {
    const f = await fixture(project => ({ DECKENT_GLOBAL_HOME: '', [variable]: join(project, folder) })), applied = await f.run(['init', 'policy', '--scope', 'installation', '--apply', '--json']);
    expect(applied.code, applied.stderr).toBe(0); expect(JSON.parse(applied.stdout)).toMatchObject({ status: 'installed', secretStore: store });
    const doctor = await f.run(['doctor', '--verbose']); // the installation it leaves can be read
    if (store.status === 'set') expect(doctor.stdout).toContain(`Secret store: ${SEALED} (ready)`); else expect(doctor.stdout).toContain('Secret store: core.secret-store.env@1');
  }
}, 180_000);

// Two real processes select a folder that does not exist, then both create it: neither first use is refused. After a card it is.
it.skipIf(process.platform === 'win32').each([false, true])('two processes using one new global folder at the same moment (a card was shown first: %s)', async asked => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-first-use-')); roots.push(root);
  const code = `const p = await import(${JSON.stringify(pathToFileURL(resolve('dist/platform/index.js')).href)}); const { env } = await p.globalConfigOptions({ env: { DECKENT_GLOBAL_HOME: ${JSON.stringify(join(root, 'global'))} } });
    ${asked ? 'p.personAsked();' : ''} process.stdout.write('selected\\n'); await new Promise(go => process.stdin.once('data', go));
    process.stdout.write(await p.assertGlobalConfigEnvironment(env, { create: true }).then(() => 'created', error => error.code)); process.exit(0);`;
  const each = [0, 1].map(() => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['pipe', 'pipe', 'inherit'], timeout: 20_000 }); let text = '';
    const selected = new Promise<void>(accept => child.stdout.on('data', chunk => { text += String(chunk); if (text.includes('selected')) accept(); }));
    return { child, selected, done: new Promise<string>(accept => child.once('close', () => accept(text.replace('selected\n', '')))) };
  });
  await Promise.all(each.map(one => one.selected)); for (const one of each) one.child.stdin.write('go\n');
  expect((await Promise.all(each.map(one => one.done))).sort()).toEqual(asked ? ['CONFIG_CONCURRENT_REVISION_HOLD', 'created'] : ['created', 'created']);
}, 30_000);
