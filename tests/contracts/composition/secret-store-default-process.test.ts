import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { applyPolicyTemplateInstallationWithSecretDefault } from '#composition/core/installation/index.js';
import { createLayoutPolicySource } from '#composition/core/policy/index.js';
import { productResourcePath, resolveProductLayout, resolveGlobalConfigPaths } from '#platform/index.js';
import { withInstallationJournal } from '#adapters/index.js';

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
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-secret-default-')); roots.push(root);
  const project = join(root, 'project'), home = join(root, 'home'); await mkdir(project); await mkdir(home, { mode: 0o700 });
  const env = { HOME: home, USERPROFILE: home, DECKENT_GLOBAL_HOME: join(home, 'global'), DECKENT_LANGUAGE: 'en', NO_COLOR: '1', PATH: process.env.PATH ?? '' };
  const globalPath = resolveGlobalConfigPaths(env, 'linux').platformPath;
  async function run(args: string[], killAt?: string) {
    const capture = await mkdtemp(join(root, 'capture-')), output = join(capture, 'stdout'), error = join(capture, 'stderr'), stdin = join(capture, 'stdin');
    await writeFile(stdin, '');
    const handles = await Promise.all([open(stdin, 'r'), open(output, 'w'), open(error, 'w')]);
    try {
      const child = spawn(process.execPath, [...(killAt ? ['--import', KILL_AT] : []), cli, ...args], { cwd: project, env: { ...env, ...(killAt ? { KC_R11_KILL_AT: killAt } : {}) },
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
  // identity, stays pending; the same command resumes it with the fresh steps of an uninterrupted run: the encrypted default and the
  // registration attempt (off a terminal it needs the witness). RESUME-REGISTER: the pending record holds that the installation identity was
  // absent when the transaction opened, so the attempt is made also after the identity was published, exactly once (the next run replays
  // without it). A pending record an older version wrote (recovery v1) leaves the origin unknown: no automatic registration (ONCE D2).
  const resumed = async (killAt: string, ledger: boolean, older = false) => {
    const r = await fixture(), init = ['init', 'policy', '--scope', 'installation', '--apply', '--json'];
    if (ledger) {
      const path = productResourcePath(resolveProductLayout({ projectRoot: r.project }), 'ledger');
      await mkdir(dirname(path), { recursive: true, mode: 0o700 }); await writeFile(path, '', { mode: 0o600 });
    }
    const killed = await r.run(init, killAt);
    if (older) await withInstallationJournal(r.project, { timeoutMs: 5_000 }, async journal => {
      const observed = await journal.observe(), { checksum: ignored, ...record } = observed.record!; void ignored;
      const { installationIdentity: dropped, ...recovery } = record.recovery as Record<string, unknown>; void dropped;
      await journal.write(observed, { ...record, recovery: { ...recovery, schemaVersion: 1 } });
    });
    type Result = { status?: string; secretStore?: { status: string }; registration?: { status: string } };
    const result = JSON.parse((await r.run(init)).stdout || '{}') as Result, again = JSON.parse((await r.run(init)).stdout || '{}') as Result;
    return { killed: killed.code, status: result.status, secretStore: result.secretStore?.status, registration: result.registration?.status ?? 'none',
      store: (await r.globalConfig()).secrets?.store, again: `${again.status}|${again.registration?.status ?? 'none'}` };
  };
  const done = { killed: null, status: 'installed', secretStore: 'set', store: SEALED, registration: 'witness-required', again: 'replayed|none' };
  expect.soft({ ledgerFirst: await resumed('installation-identity', true), ledgerSecond: await resumed('project-identity', true),
    first: await resumed('installation-identity', false), second: await resumed('project-identity', false), older: await resumed('project-identity', true, true) })
    .toEqual({ ledgerFirst: done, ledgerSecond: done, first: done, second: done, older: { ...done, registration: 'none' } });
}, 360_000);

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
  const result = await applyPolicyTemplateInstallationWithSecretDefault(root, 'installation', { platform: 'win32', env: { USERPROFILE: root } });
  expect(result).toMatchObject({ status: 'installed', secretStore: { status: 'platform', backend: null } });
});

it.skipIf(process.platform === 'win32').each(['linux', 'wsl', 'darwin'])('platform selection %s uses the encrypted default (simulated platform, real temp store)', async platform => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-secret-platform-')); roots.push(root);
  const global = join(root, 'global'); await mkdir(global, { mode: 0o700 });
  const env = { HOME: root, DECKENT_GLOBAL_HOME: global, ...(platform === 'wsl' ? { WSL_DISTRO_NAME: 'test-wsl' } : {}) };
  const result = await applyPolicyTemplateInstallationWithSecretDefault(root, 'installation', { platform: platform === 'wsl' ? 'linux' : platform, env });
  expect(result).toMatchObject({ status: 'installed', secretStore: { status: 'set', backend: SEALED } });
});
