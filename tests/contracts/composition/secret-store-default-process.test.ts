import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, symlink, mkdtemp, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { applyPolicyTemplateInstallationWithSecretDefault, configuredProjectAttachment } from '#composition/core/installation/index.js';
import { contextPolicySource, createLayoutPolicySource } from '#composition/core/policy/index.js';
import { observeBootstrapState, productResourcePath, resolveProductLayout, resolveGlobalConfigPaths } from '#platform/index.js';
import { FileProjectAttachmentStore, createInstallationSecretCustody, createInstallationSecretStoreSelection, FileInstallationIdentityStore, isRegisteredSecretStore, localProjectAttachmentPorts, openRegisteredSecretStore, withInstallationJournal } from '#adapters/index.js';
import { CORE_SYSTEM_POLICY_ROWS, FIRST_RUN_TOOL_NAMES, firstRunServiceIdentity, preparePolicyTemplateInstallation, PermissionModeApplication, policySecretStoreSwitchAuthorization, ProjectAttachmentApplication, SecretStoreSwitch } from '#engine/index.js';
import { configuredAttachmentStore, loadConfiguredScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { missingEnvironmentReferenceNames } from '#composition/core/secrets/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { configuredSetup } from '#composition/core/setup/index.js';
import { CURRENT_LEDGER_VERSION } from '#adapters/core/sqlite-ledger/index.js';
import { DOWNGRADE_TO_V75_LEDGER_SQL } from '../../fixtures/ledger-previous.js';
import { openPtySession, type PtySession } from '../support/pty-session.js';

// REVISE-2: the in-process row below needs the person's terminal witness; every other row of this file runs without it.
const witness = vi.hoisted(() => ({ allowed: false }));
vi.mock('#adapters/core/local-principal/internal/interactive.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/local-principal/internal/interactive.js')>(), attestLocalInteractiveTerminal: async () => witness.allowed }));

// SECRET-DEFAULT (owner 2026-10-08, Jev 60bdc5e6) on the governed store switch (Jev a0284b73, 0950f08e): a fresh installation on Linux/WSL/macOS
// selects the encrypted secret store through `deckent init policy --apply`; an existing installation, a replay or a config that already names a store is
// left as it is, and native Windows keeps the environment store until the OS keyring backend.
const roots: string[] = [], cli = resolve('dist/composition/core/cli/internal/entry.js');
const SEALED = 'core.secret-store.encrypted-file@1';
// KC-R11: the CLI process kills itself (a real process loss) right before it creates the identity directory named by KC_R11_KILL_AT; `after:<text>`
// kills it right after, `before:<text>` right before, the journal rename whose record contains that text (REVISE-1: the post-commit windows).
// REVISE-2: KC_R11_SWAP=`<identity>|<other>|<aside>|<at>` replaces the installation identity with another valid one at the first look at the
// global installation directory `<at>`, which the automatic registration makes (its "already registered" check) after the reservation check
// and before its preview. `made:<suffix>` kills right after that directory is created, `linked:<suffix>` right after that name is linked,
// `unrenamed:<suffix>` right before the rename onto it. KC_R11_REPLACE=`<folder>` with `replace:<text>` (journal record) or
// `replace-after:<suffix>` (rename) puts another, empty directory at the same path instead of killing.
const KILL_AT = `data:text/javascript,${encodeURIComponent(`import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
const at = process.env.KC_R11_KILL_AT ?? '', [when, text] = at.includes(':') ? [at.slice(0, at.indexOf(':')), at.slice(at.indexOf(':') + 1)] : [at ? 'mkdir' : 'none', at];
const kill = () => process.kill(process.pid, 'SIGKILL'), journal = (from, to) => String(to).endsWith('/installation/journal.json') && fs.readFileSync(from, 'utf8').includes(text);
const { mkdir, rename, open, lstat, link } = fs.promises, swap = process.env.KC_R11_SWAP?.split('|');
const swapAt = path => { if (swap?.length && String(path) === swap[3]) { fs.renameSync(swap[0], swap[2]); fs.renameSync(swap[1], swap[0]); swap.length = 0; } };
// Owner 355: KC_R11_DEVICE=<directory> reports another device number for that one directory, as after a remount of its disk.
const moved = async (path, look) => { const info = await look; if (String(path) === process.env.KC_R11_DEVICE) info.dev += typeof info.dev === 'bigint' ? 1n : 1; return info; };
let replaced = false;
const replace = () => { const folder = process.env.KC_R11_REPLACE; if (replaced) return; replaced = true; fs.renameSync(folder, folder + '-replaced'); fs.mkdirSync(folder, { mode: 0o700 }); };
fs.promises.mkdir = async function (path, ...rest) { if (when === 'mkdir' && String(path).endsWith('/' + text)) kill(); const made = await mkdir.call(this, path, ...rest);
  if (when === 'made' && String(path).endsWith(text)) kill(); return made; };
fs.promises.link = async function (from, to) { await link.call(this, from, to); if (when === 'linked' && String(to).endsWith(text)) kill(); };
fs.promises.rename = async function (from, to) { if (when === 'before' && journal(from, to)) kill(); if (when === 'unrenamed' && String(to).endsWith(text)) kill();
  await rename.call(this, from, to); if (when === 'after' && journal(to, to)) kill();
  if (when === 'replace' && journal(to, to)) replace(); if (when === 'replace-after' && String(to).endsWith(text)) replace();
  if (when === 'renamed' && String(to).endsWith(text)) kill();
  if (when === 'store' && String(to).endsWith('/config.json') && fs.existsSync(to + '.secret-custody.write-lock/owner.json')) kill(); };
fs.promises.open = async function (path, ...rest) { swapAt(path); return open.call(this, path, ...rest); };
fs.promises.lstat = async function (path, ...rest) { swapAt(path); return moved(path, lstat.call(this, path, ...rest)); };
syncBuiltinESMExports();`)}`;
afterEach(async () => { witness.allowed = false; vi.unstubAllEnvs(); vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-secret-default-')); roots.push(root);
  const project = join(root, 'project'), home = join(root, 'home'); await mkdir(project); await mkdir(home, { mode: 0o700 });
  const env = { HOME: home, USERPROFILE: home, DECKENT_GLOBAL_HOME: join(home, 'global'), DECKENT_LANGUAGE: 'en', NO_COLOR: '1', PATH: process.env.PATH ?? '' };
  const globalPath = resolveGlobalConfigPaths(env, 'linux').platformPath;
  async function run(args: string[], killAt?: string, swap?: string, over: Record<string, string> = {}) {
    const capture = await mkdtemp(join(root, 'capture-')), output = join(capture, 'stdout'), error = join(capture, 'stderr'), stdin = join(capture, 'stdin');
    await writeFile(stdin, '');
    const handles = await Promise.all([open(stdin, 'r'), open(output, 'w'), open(error, 'w')]);
    try {
      const child = spawn(process.execPath, [...(killAt || swap || over['KC_R11_DEVICE'] ? ['--import', KILL_AT] : []), cli, ...args], { cwd: project,
        env: { ...env, ...over, ...(killAt ? { KC_R11_KILL_AT: killAt } : {}), ...(swap ? { KC_R11_SWAP: `${swap}|${join(env.DECKENT_GLOBAL_HOME, 'installation')}` } : {}) },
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
  return { project, globalPath, run, globalConfig, env };
}

async function witnessedInstall() {
  const { project, env } = await fixture();
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  for (const key of [...(await loadComposedConfig(project, { env })).cli.agentEnvironment, 'CI']) vi.stubEnv(key, undefined);
  witness.allowed = true;
  return { project, home: env.DECKENT_GLOBAL_HOME, apply: () => applyPolicyTemplateInstallationWithSecretDefault(project, 'project'),
    read: async () => configuredAttachmentStore(await loadComposedConfig(project, { force: true }), {}).registration() };
}

it.skipIf(process.platform !== 'linux')('automatic registration keeps a removal between the empty read and preview', async () => {
  const f = await witnessedInstall(), original = ProjectAttachmentApplication.prototype.registrationPreview;
  vi.spyOn(ProjectAttachmentApplication.prototype, 'registrationPreview').mockImplementationOnce(async function (this: ProjectAttachmentApplication, ...args) {
    await f.apply();
    await this.unregister();
    expect(await f.read()).toMatchObject({ unregistered: true });
    return original.apply(this, args);
  });
  await f.apply();
  expect(await f.read()).toMatchObject({ unregistered: true });
});

async function lostRegistrationReceipt() {
  const f = await witnessedInstall(), register = ProjectAttachmentApplication.prototype.register;
  vi.spyOn(ProjectAttachmentApplication.prototype, 'register').mockImplementationOnce(async function (this: ProjectAttachmentApplication, ...args) {
    await register.apply(this, args);
    throw new Error('receipt lost');
  });
  await expect(f.apply()).rejects.toThrow('receipt lost');
  expect(await f.read()).toMatchObject({ source: { projectRoot: f.project } });
  return f;
}

it.skipIf(process.platform !== 'linux')('automatic registration cannot replay a lost receipt into another global home', async () => {
  const f = await lostRegistrationReceipt(), saved = await f.read();
  vi.stubEnv('DECKENT_GLOBAL_HOME', f.home + '-other');
  const before = await observeBootstrapState(f.project);
  expect(before.record?.recovery['installationIdentity']).toMatchObject({ targetDigest: expect.stringMatching(/^[a-f0-9]{64}$/u) });
  expect(JSON.stringify(before.record?.recovery)).not.toContain(f.home);
  expect((await f.apply()).registration).toMatchObject({ status: 'unproven', nextCommand: command });
  expect(await f.read()).toBeNull();
  await expect(lstat(f.home + '-other')).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await observeBootstrapState(f.project)).record?.recovery['steps']).toMatchObject({ registration: 'unproven' });
  vi.stubEnv('DECKENT_GLOBAL_HOME', f.home);
  expect((await f.apply()).registration).toBeUndefined();
  expect(await f.read()).toEqual(saved);
});

it.skipIf(process.platform !== 'linux')('automatic registration recognizes the original directory after a rename', async () => {
  const f = await lostRegistrationReceipt();
  await rename(f.home, f.home + '-moved');
  await mkdir(f.home, { mode: 0o700 });
  vi.stubEnv('DECKENT_GLOBAL_HOME', f.home + '-moved');
  expect((await f.apply()).registration).toEqual({ status: 'kept' });
});

it.skipIf(process.platform !== 'linux')('automatic registration rechecks the target under the write lock', async () => {
  const f = await witnessedInstall(), write = FileProjectAttachmentStore.prototype.write;
  vi.spyOn(FileProjectAttachmentStore.prototype, 'write').mockImplementationOnce(async function (this: FileProjectAttachmentStore, ...args) {
    vi.stubEnv('DECKENT_GLOBAL_HOME', f.home + '-other');
    await write.apply(this, args);
  });
  expect((await f.apply()).registration).toMatchObject({ status: 'unproven', nextCommand: command });
  expect(await f.read()).toBeNull();
  vi.stubEnv('DECKENT_GLOBAL_HOME', f.home);
  expect((await f.apply()).registration).toBeUndefined();
  expect(await f.read()).toBeNull();
});

it.skipIf(process.platform !== 'linux')('automatic registration ends unproven for an intermediate v3 journal without a target', async () => {
  const r = await fixture(), scope = "team west's", args = ['init', 'policy', '--scope', scope, '--apply', '--json'];
  expect((await r.run(args, 'before:"registration":"witness-required"')).code).toBeNull();
  await withInstallationJournal(r.project, { timeoutMs: 5_000 }, async journal => {
    const observed = await journal.observe(), { checksum, ...record } = observed.record!; void checksum;
    const { targetDigest, ...identity } = record.recovery['installationIdentity'] as Record<string, string>;
    expect(targetDigest).toBeTruthy();
    await journal.write(observed, { ...record, recovery: { ...record.recovery, installationIdentity: identity } });
  });
  const retry = await r.run(args);
  expect(retry.code, retry.stderr).toBe(0);
  const nextCommand = String.raw`deckent terminal attach --register --scope 'team west'\''s' --apply`;
  expect(JSON.parse(retry.stdout).registration).toMatchObject({ status: 'unproven', nextCommand, message: expect.stringContaining(nextCommand) });
  const summary = await r.run(['init', '--scope', scope, '--json']);
  expect(JSON.parse(summary.stdout).registration).toMatchObject({ status: 'unproven', nextCommand });
  expect((await observeBootstrapState(r.project)).record?.recovery['steps']).toMatchObject({ registration: 'unproven' });
  expect(await configuredAttachmentStore(await loadComposedConfig(r.project, { env: r.env }), { env: r.env }).registration()).toBeNull();
}, 60_000);

async function confirmGuidedPrompts(session: PtySession, prompts: readonly string[]) {
  let mark = 0;
  for (const prompt of prompts) {
    const armed = new RegExp(`${RegExp.escape(prompt)}.*Enter confirm`, 'u');
    mark = await session.waitFor(armed, mark, 25_000);
    await session.type('\r');
  }
}

const unproven = 'The origin of this installation’s identity could not be verified. It was not automatically registered as a shared installation.';
const command = 'deckent terminal attach --register --scope project --apply', resumedLine = 'Resumed the interrupted installation.';
async function checkManualRegistrationSummaries() {
  for (const args of [['init', '--yes'], ['init', 'policy', '--apply']]) {
    const r = await fixture(), env = { ...r.env, TERM: 'xterm-256color' };
    const first = await r.run([...args, '--scope', 'project']);
    expect(first.code, first.stderr).toBe(0);
    const notice = first.stdout.split('\n').find(line => line.startsWith('This installation was not registered as shared.'));
    expect(notice).toContain(command);
    const before = await observeBootstrapState(r.project);
    expect(before.record?.recovery['steps']).toMatchObject({ registration: 'witness-required' });
    const summary = async (prompts: string[]) => {
      const session = openPtySession([process.execPath, cli, 'init'], r.project, env);
      try {
        await confirmGuidedPrompts(session, [...prompts, 'Close']);
        await session.waitFor('Installation complete.', 0, 15_000);
        expect(await session.closed).toBe(0);
        expect(session.text()).not.toContain(resumedLine);
        expect(await observeBootstrapState(r.project)).toEqual(before);
        return session.text().slice(session.text().lastIndexOf('deckent setup plan'));
      } finally { await session.close(); }
    };
    const policy = args.includes('policy');
    const prompts = ['Let AI carry out work?', ...(policy ? ['English'] : []), 'Solo', 'Apply these choices'];
    expect.soft((await summary(prompts)).split(notice!).length, args.join(' ')).toBe(2);
    const layout = resolveProductLayout({ projectRoot: r.project }), identity = productResourcePath(layout, 'installationIdentity');
    const replaceIdentity = async () => {
      await rename(identity, identity + '.original');
      await new FileInstallationIdentityStore(layout).loadOrCreate();
    };
    // Register the reserved identity in one run and a replacement in the other.
    if (policy) await replaceIdentity();
    else expect.soft(await summary([])).toContain(notice!);
    const register = openPtySession([process.execPath, cli, 'terminal', 'attach', '--register', '--apply'], r.project, env);
    try {
      await register.waitFor(/Register this source installation\?.*Enter confirm/u, 0, 15_000);
      await register.type('y'); await register.waitFor('Project connection record saved.', 0, 15_000);
      expect(await register.closed).toBe(0);
    } finally { await register.close(); }
    const registered = await summary([]);
    expect(registered).not.toContain(command);
    expect(registered).not.toContain(unproven);
    if (policy) {
      await rename(identity, identity + '.registered');
      await rename(identity + '.original', identity);
    } else await replaceIdentity();
    const changed = await summary([]);
    expect.soft(changed, args.join(' ')).toContain(unproven);
    expect(changed).not.toContain(command);
  }
}

async function checkGuidedRegistrationSummaries() {
  const install = ['English', 'Install deckent in this folder', 'Solo', 'Add the first-run permissions', 'Apply these choices'];
  await checkManualRegistrationSummaries();
  for (const [killAt, storeOutcome] of [['project-identity', 'set'], ['after:"phase":"committed"', 'set'], ['store:', 'kept']] as const) {
    const r = await fixture(), env = { ...r.env, TERM: 'xterm-256color' };
    const guided = (cut?: string) => openPtySession([process.execPath, ...(cut ? ['--import', KILL_AT] : []), cli, 'init'], r.project,
      { ...env, ...(cut ? { KC_R11_KILL_AT: cut } : {}) });
    const fresh = guided(killAt);
    try {
      await confirmGuidedPrompts(fresh, install);
      expect(await fresh.closed).toBe(247); // The PTY relay translates SIGKILL to -9 & 0xff.
    } finally { await fresh.close(); }
    const journal = async () => (await observeBootstrapState(r.project)).record!;
    expect((await journal()).recovery['steps']).toEqual({ secretStore: 'pending', registration: 'pending' });
    const lock = `${r.globalPath}.secret-custody.write-lock`;
    const interruptedLock = killAt === 'store:' ? await lstat(lock) : undefined;
    const retry = guided();
    try {
      await confirmGuidedPrompts(retry, killAt === 'project-identity' ? [...install, 'Let AI carry out work?', 'Close']
        : ['Let AI carry out work?', 'English', 'Solo', 'Apply these choices', 'Close']);
      await retry.waitFor('Installation complete.', 0, 15_000);
      expect(await retry.closed).toBe(0);
      expect.soft((await journal()).recovery['steps'], killAt).toEqual({ secretStore: storeOutcome, registration: 'registered' });
      expect.soft((await r.globalConfig()).secrets?.store, killAt).toBe(SEALED);
      const summary = retry.text().slice(retry.text().lastIndexOf('deckent setup plan'));
      expect.soft(summary.split(resumedLine).length, killAt).toBe(2);
      expect.soft(summary, killAt).toContain(storeOutcome === 'set' ? 'Selected the encrypted key store.' : 'Kept the key store already selected.');
      expect.soft(summary, killAt).toContain('Registered this installation as shared.');
    } finally { await retry.close(); }
    const settled = await journal(), registration = configuredAttachmentStore(await loadComposedConfig(r.project, { env }), { env });
    const saved = await registration.registration();
    expect.soft(saved).not.toBeNull();
    const again = guided();
    try {
      await confirmGuidedPrompts(again, ['Close']); await again.waitFor('Installation complete.', 0, 15_000);
      expect(await again.closed).toBe(0);
      expect(again.text()).not.toContain(resumedLine);
      expect(await journal()).toEqual(settled);
      expect(await registration.registration()).toEqual(saved);
    } finally { await again.close(); }
    if (interruptedLock) {
      expect((await lstat(lock)).ino).toBe(interruptedLock.ino); // A read of the chosen store leaves the dead writer's lock in place.
      const scopeId = 'project', envStore = 'core.secret-store.env@1';
      const context = await loadConfiguredScopeContext(r.project, scopeId, { env }, 'write');
      const switched = await withScopeAudit(context, audit => new SecretStoreSwitch({ has: isRegisteredSecretStore, open: id => openRegisteredSecretStore(id, env),
        selection: createInstallationSecretStoreSelection(env), custody: createInstallationSecretCustody(env), now: Date.now,
        authorize: policySecretStoreSwitchAuthorization(context.document, context.principal), audit: async event => { audit.record(event); },
        environmentReferences: target => missingEnvironmentReferenceNames(r.project, { env }, target) })
        .switch({ principal: { issuer: context.principal.issuer, subject: context.principal.subject }, scopeId, to: envStore, confirmDowngrade: true }));
      expect(switched).toMatchObject({ status: 'switched', from: SEALED, to: envStore });
      expect((await r.globalConfig()).secrets?.store).toBe(envStore);
      await expect(lstat(lock)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  }
  const foreign = await fixture(), identity = productResourcePath(resolveProductLayout({ projectRoot: foreign.project }), 'installationIdentity');
  expect((await foreign.run(['init', 'policy', '--scope', 'project', '--apply'], 'project-identity')).code).toBeNull();
  await rename(identity, identity + '.original');
  await new FileInstallationIdentityStore(resolveProductLayout({ projectRoot: foreign.project })).loadOrCreate();
  const retry = openPtySession([process.execPath, cli, 'init'], foreign.project, { ...foreign.env, TERM: 'xterm-256color' });
  try {
    await confirmGuidedPrompts(retry, [...install, 'Let AI carry out work?', 'Close']);
    await retry.waitFor('Installation complete.', 0, 15_000);
    expect(await retry.closed).toBe(0);
    expect.soft(retry.text()).toContain(unproven);
    expect(retry.text()).not.toContain(command);
  } finally { await retry.close(); }
  expect((await observeBootstrapState(foreign.project)).record?.recovery['steps']).toMatchObject({ registration: 'unproven' });
  const turkish = await foreign.run(['init', '--yes', '--scope', 'project', '--lang', 'tr']);
  expect(turkish.code, turkish.stderr).toBe(0);
  expect.soft(turkish.stdout).toContain('Bu kurulumun kimliğinin kökeni doğrulanamadı. Bu nedenle kurulum kendiliğinden ortak kurulum olarak kaydedilmedi.');
  expect(turkish.stdout).not.toContain(command);
}

const asOlder = (project: string) => withInstallationJournal(project, { timeoutMs: 5_000 }, async journal => {
  const observed = await journal.observe(), { checksum: ignored, ...record } = observed.record!; void ignored;
  const { installationIdentity: dropped, steps: gone, ...recovery } = record.recovery as Record<string, unknown>; void dropped; void gone;
  await journal.write(observed, { ...record, recovery: { ...recovery, schemaVersion: 1 } });
});

// Owner 355: every interruption point of a first installation × what the global folder looks like on the retry. Unproven (another device number,
// another folder, or no recorded digest): the project completes, the pending store is `not-set`, the pending registration `unproven`, nothing
// (not the language either) is written to the folder, and the person gets the exact commands. The same folder: setup finishes as usual.
const withoutTarget = (project: string) => withInstallationJournal(project, { timeoutMs: 5_000 }, async journal => {
  const observed = await journal.observe(), { checksum, ...record } = observed.record!; void checksum;
  const { targetDigest, ...identity } = record.recovery['installationIdentity'] as Record<string, string>; expect(targetDigest).toBeTruthy();
  await journal.write(observed, { ...record, recovery: { ...record.recovery, installationIdentity: identity } });
});
const tree = async (directory: string) => readdir(directory, { recursive: true, withFileTypes: true }).then(async entries => Object.fromEntries(
  await Promise.all(entries.map(async entry => [join(entry.parentPath, entry.name).slice(directory.length),
    entry.isFile() ? await readFile(join(entry.parentPath, entry.name), 'utf8') : 'directory'] as const))), () => null);
const CUTS = [['first journal', 'after:"phase":"pending"'], ['before the store', 'after:"phase":"committed"'], ['store not recorded', 'before:"secretStore":"set"'],
  ['before the registration', 'after:"secretStore":"set"'], ['registration not recorded', 'before:"registration":"witness-required"'],
  ['before the language', 'after:"registration":"witness-required"']] as const;

function offersOnlyFolderCommand(stdout: string, label: string) {
  const document = JSON.parse(stdout || '{}') as { globalFolder?: { command?: string } };
  if (!document.globalFolder) return;
  const offered: string[] = [];
  JSON.stringify(document, (key, value: unknown) => {
    const next = key === 'registration' ? (value as { nextCommand?: string } | null)?.nextCommand : undefined;
    if (next) offered.push(next);
    return value;
  });
  expect.soft(offered.filter(next => next !== document.globalFolder!.command), label).toEqual([]);
}

/** A card that just opened ignores keys for a moment, longer on a loaded machine: answer until the command ends. */
async function answerYes(session: PtySession, answer: 'y' | 'n' = 'y') {
  for (let tries = 0; tries < 40 && session.exited() === null; tries++) {
    await session.type(answer);
    await Promise.race([session.closed, new Promise(accept => setTimeout(accept, 1_500))]);
  }
  expect(session.exited(), session.flat()).not.toBeNull();
}

// Two halves per variant: six real interruptions with their approvals do not fit one test's time.
it.skipIf(process.platform !== 'linux').each((['same folder', 'device changed', 'another folder', 'a folder in use', 'no recorded digest'] as const)
  .flatMap(variant => [[variant, 'key store', 0, 4] as const, [variant, 'registration and language', 4, CUTS.length] as const]))(
  'an interrupted first installation with %s, cut around the %s', async (variant, _half, from, to) => {
    for (const [cut, killAt] of CUTS.slice(from, to)) {
      const r = await fixture(), scope = "west's", quoted = String.raw`'west'\''s'`, unset = { DECKENT_LANGUAGE: '' };
      const policy = ['init', 'policy', '--scope', scope, '--apply', '--json'], yes = ['init', '--yes', '--scope', scope, '--json'];
      expect((await r.run(cut === 'before the language' ? yes : policy, killAt, undefined, unset)).code, cut).toBeNull();
      if (variant === 'no recorded digest') await withoutTarget(r.project);
      const another = variant === 'another folder' || variant === 'a folder in use';
      const folder = another ? r.env.DECKENT_GLOBAL_HOME + '-other' : r.env.DECKENT_GLOBAL_HOME;
      if (variant === 'a folder in use') { // Another installation already chose its store and language there; that proves nothing about this one.
        const used = await fixture(), there = { DECKENT_GLOBAL_HOME: folder };
        for (const args of [['init', 'policy', '--scope', 'project', '--apply'], ['config', 'set', 'language', '"en"', '--global']])
          expect((await used.run(args, undefined, undefined, there)).code, cut).toBe(0);
      }
      const over = { ...unset, DECKENT_GLOBAL_HOME: folder, ...(variant === 'device changed' ? { KC_R11_DEVICE: folder } : {}) };
      const before = await tree(folder), recorded = (await observeBootstrapState(r.project)).record!.recovery['steps'] as Record<string, string>;
      // A plain summary of the still pending journal states the same and writes nothing (it may not read a project config that does not exist yet).
      const summary = await r.run(['init', '--json'], undefined, undefined, over);
      expect.soft(summary.code, `${cut} ${summary.stdout}${summary.stderr}`).toBe(0);
      const applied = await r.run(policy, undefined, undefined, over), finished = await r.run(yes, undefined, undefined, over);
      expect.soft([applied.code, finished.code], `${cut} ${applied.stderr}${finished.stderr}`).toEqual([0, 0]);
      const steps = (await observeBootstrapState(r.project)).record!.recovery['steps'] as Record<string, string>;
      for (const output of [summary, applied, finished]) offersOnlyFolderCommand(output.stdout, cut);
      const result = JSON.parse(finished.stdout || '{}') as { globalFolder?: { folder: string; commands: Record<string, string> } };
      const language = JSON.parse(await readFile(join(folder, 'config.json'), 'utf8').catch(() => '{}')) as { language?: string };
      if (variant === 'same folder') {
        expect.soft({ steps, language: language.language, notice: result.globalFolder }, cut).toEqual({
          steps: { secretStore: cut === 'store not recorded' ? 'kept' : 'set', registration: 'witness-required' }, language: 'en', notice: undefined });
        // A restart that renumbers the disk (WSL) holds nothing once that setup left nothing undone.
        const restarted = await r.run(['init', '--json'], undefined, undefined, { ...over, KC_R11_DEVICE: folder });
        expect.soft((JSON.parse(restarted.stdout) as { globalFolder?: unknown }).globalFolder, cut).toBeUndefined();
        continue;
      }
      expect.soft(await tree(folder), cut).toEqual(before);
      expect.soft(steps, cut).toEqual({ secretStore: recorded.secretStore === 'pending' ? 'not-set' : recorded.secretStore,
        registration: recorded.registration === 'pending' ? 'unproven' : recorded.registration });
      const used = variant === 'a folder in use', selected = used || (!!(await r.globalConfig()).secrets?.store && !another);
      const approvable = !another, registered = !!(await readFile(join(folder, 'installation/registration.json'), 'utf8').catch(() => '')).includes(r.project);
      const command = `deckent terminal attach --register --scope ${quoted} --apply`;
      expect.soft(result.globalFolder, cut).toMatchObject({ folder, cause: another ? 'folder' : variant === 'device changed' ? 'device' : 'unrecorded',
        skipped: [...(selected ? [] : ['secretStore']), ...(registered ? [] : ['registration']), ...(used ? [] : ['language'])],
        commands: approvable ? {} : { ...(used ? {} : { language: `deckent config set language '"en"' --global` }),
          ...(selected ? {} : { secretStore: `deckent secret store --to ${SEALED} --scope ${quoted}` }) } });
      expect.soft((result.globalFolder as { command?: string } | undefined)?.command, cut).toBe(approvable ? command : undefined);
      // The approval column: only a person at a terminal, and only for the same directory.
      const attach = ['terminal', 'attach', '--register', '--scope', scope, '--apply'], ai = { CLAUDECODE: '1' };
      const person = async (marked: Record<string, string> = {}) => {
        const session = openPtySession([process.execPath, '--import', KILL_AT, cli, ...attach], r.project, { ...r.env, ...over, ...marked, TERM: 'xterm-256color' });
        try {
          if (approvable && !marked['CLAUDECODE']) { await session.waitFor('(y)'); expect.soft(session.flat(), cut).toContain('Approve this global folder'); await answerYes(session); }
          return { code: await session.closed, text: session.flat() };
        } finally { await session.close(); }
      };
      if (!approvable) {
        const refused = await person();
        expect.soft([refused.code, refused.text.includes('INSTALLATION_GLOBAL_FOLDER_DIFFERENT')], `${cut} ${refused.text}`).toEqual([78, true]);
        expect.soft(await tree(folder), cut).toEqual(before);
        continue;
      }
      if (cut === 'first journal') {
        for (const refused of [await r.run(attach, undefined, undefined, over), await r.run(attach, undefined, undefined, { ...over, ...ai }), await person(ai)]) {
          const output = 'text' in refused ? refused.text : refused.stderr;
          expect.soft(refused.code, output).not.toBe(0);
          expect.soft(output, cut).toContain('AUTHORITY_WITNESS_REQUIRED');
          expect.soft(output.replace(/\s+/gu, ' '), cut).toContain('nothing was written');
        }
        expect.soft(await tree(folder), cut).toEqual(before);
      }
      const approved = await person();
      expect.soft([approved.code, approved.text.includes('Global folder approved')], `${cut} ${approved.text}`).toEqual([0, true]);
      const after = await r.run(['init', '--json'], undefined, undefined, over), record = (await observeBootstrapState(r.project)).record!.recovery;
      expect.soft((JSON.parse(after.stdout) as { globalFolder?: unknown }).globalFolder, cut).toBeUndefined();
      expect.soft(record['globalFolderApproval'], cut).toMatchObject({ cause: variant === 'device changed' ? 'device' : 'unrecorded' });
      expect.soft(JSON.parse(await readFile(join(folder, 'config.json'), 'utf8')), cut).toMatchObject({ language: 'en', secrets: { store: SEALED } });
      expect.soft(await readFile(join(folder, 'installation/registration.json'), 'utf8'), cut).toContain(r.project);
      expect.soft(record['steps'], cut).toMatchObject({ secretStore: expect.stringMatching(/^(set|kept)$/u), registration: expect.stringMatching(/^(registered|kept|witness-required)$/u) });
    }
  }, 300_000);

it.skipIf(process.platform !== 'linux')('a resumed v1 installation offers a preview without registering or claiming a verified origin', async () => {
  const nextCommand = 'deckent terminal attach --register --scope project --preview';
  for (const [language, warning] of [['en', unproven], ['tr', 'Bu kurulumun kimliğinin kökeni doğrulanamadı.']] as const) {
    const r = await fixture(), args = ['init', 'policy', '--scope', 'project', '--apply', '--lang', language];
    expect((await r.run(args, 'project-identity')).code).toBeNull();
    await asOlder(r.project);
    const applied = await r.run([...args, '--json']);
    expect(applied.code, applied.stderr).toBe(0);
    expect.soft(JSON.parse(applied.stdout)).toMatchObject({ resumed: true, registration: {
      status: 'unproven', nextCommand, message: expect.stringContaining(warning) } });
    const summary = await r.run(['init', '--yes', '--scope', 'project', '--lang', language]);
    expect(summary.code, summary.stderr).toBe(0);
    expect.soft(summary.stdout).toContain(warning);
    expect.soft(summary.stdout).toContain(nextCommand);
    // Nothing recorded which global folder that setup used, so approval is the way out of the hold; it says it does not register.
    expect.soft(summary.stdout.replace(/\s+/gu, ' ')).toContain(language === 'en' ? 'it does not register this installation' : 'bu kurulumu kaydetmez');
    expect.soft(summary.stdout).toContain(command);
    const plan = await r.run(['init', '--json', '--lang', language]);
    expect(JSON.parse(plan.stdout).registration).toEqual({ status: 'unproven', nextCommand, messageKey: 'setup.registration.unproven' });
    const preview = await r.run([...nextCommand.split(' ').slice(1), '--json']);
    expect(JSON.parse(preview.stdout)).toMatchObject({ status: 'preview', source: { projectRoot: r.project } });
    expect(await configuredAttachmentStore(await loadComposedConfig(r.project, { env: r.env }), { env: r.env }).registration()).toBeNull();
    if (language !== 'en') continue;
    const session = openPtySession([process.execPath, cli, ...command.split(' ').slice(1)], r.project, { ...r.env, TERM: 'xterm-256color' });
    try {
      await session.waitFor('(y)');
      expect(session.flat()).toContain('it does not register this installation');
      await answerYes(session);
      expect(await session.closed, session.flat()).toBe(0);
    } finally { await session.close(); }
    expect(await configuredAttachmentStore(await loadComposedConfig(r.project, { env: r.env, force: true }), { env: r.env }).registration()).toBeNull();
    const approved = await r.run(['init', '--json', '--lang', language]);
    expect((JSON.parse(approved.stdout) as { globalFolder?: unknown }).globalFolder).toBeUndefined();
    expect((await observeBootstrapState(r.project)).record?.recovery['globalFolderApproval']).toMatchObject({ cause: 'unrecorded' });
  }
}, 90_000);

it.skipIf(process.platform !== 'linux')('a fresh `init policy --apply` selects the encrypted store in the installation config; a replay changes nothing; doctor names it', async () => {
  await checkGuidedRegistrationSummaries();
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
  const advanced = await fixture(), apply = ['init', 'policy', '--scope', 'installation', '--apply'];
  expect((await advanced.run(apply, 'after:"phase":"committed"')).code).toBeNull();
  const layout = resolveProductLayout({ projectRoot: advanced.project }), bindings = productResourcePath(layout, 'bindings');
  const firstBindings = await readFile(bindings, 'utf8');
  await writeFile(bindings, `${firstBindings}\n`);
  const drift = await advanced.run([...apply, '--json']);
  expect(drift.stderr).toContain('INSTALLATION_PUBLICATION_CHANGED');
  expect((await advanced.globalConfig()).secrets).toBeUndefined();
  await writeFile(bindings, firstBindings);
  const context = await loadConfiguredScopeContext(advanced.project, 'installation', { env: advanced.env }, 'write');
  const mode = await withScopeAudit(context, audit => new PermissionModeApplication(contextPolicySource(context), event => { audit.record(event); }, Date.now)
    .set(context.principal, { schemaVersion: 1, scopeId: 'installation', mode: 'standart', askEdits: true, expectedRevision: context.document.revision }));
  expect(mode).toMatchObject({ changed: true, mode: 'standart', askEdits: true });
  const changed = await readFile(bindings, 'utf8');
  expect(changed).not.toBe(firstBindings);
  const completed = await advanced.run([...apply, '--json']);
  expect(completed.code, completed.stderr).toBe(0);
  expect(JSON.parse(completed.stdout)).toMatchObject({ status: 'replayed', secretStore: { status: 'set' }, registration: {
    status: 'witness-required', nextCommand: 'deckent terminal attach --register --scope installation --apply' } });
  expect(await readFile(bindings, 'utf8')).toBe(changed);
  const refused = await advanced.run(apply);
  expect(refused.stderr).toContain('The initial template was not reapplied.');
  expect.soft(refused.stderr).toContain("deckent policy status --scope installation");
  expect(refused.stderr).toContain('INSTALLATION_PUBLICATION_CHANGED');
  expect((await observeBootstrapState(advanced.project)).record?.recovery['steps']).toEqual({ secretStore: 'set', registration: 'witness-required' });
  // KC-R11: a first installation (over an existing ledger, or with none) interrupted before its installation identity, or before its project
  // identity, stays pending; the same command resumes it with the fresh steps of an uninterrupted run: the encrypted default and the
  // registration attempt (off a terminal it needs the witness). RESUME-REGISTER REVISE-1: the pending record reserves the identifier of the identity
  // the transaction publishes, so only that identity registers; one another process published in the window, one present at open, one replaced
  // after the commit before the replay starts, or (REVISE-2) one swapped in by the replay itself after its reservation check and before the
  // registration preview, does not (without the binding the swapped identity went on to the registration attempt). Owner C: the committed record holds both final steps; a run lost after the commit (on both ledger kinds), or between
  // the store effect and its record, completes them on the replay once (the chosen store is `kept`, nothing runs twice); the next run replays without
  // them. A record an older version wrote (no step states) behaves as before: a pending v1 resumes with no registration (ONCE D2) and, its global folder being unprovable, no store default (owner 355),
  // a committed one replays with neither.
  type Row = { killAt?: string; ledger?: boolean; before?: (project: string) => Promise<void>; between?: (project: string, globalPath: string) => Promise<void>;
    swap?: boolean };
  const layoutOf = (project: string) => resolveProductLayout({ projectRoot: project }), publish = (project: string) => new FileInstallationIdentityStore(layoutOf(project)).loadOrCreate();
  // REVISE-2: another valid identity, made beside the reserved one, that the replay's swap puts in its place.
  const other = async (project: string) => {
    const identity = productResourcePath(layoutOf(project), 'installationIdentity');
    await rename(identity, `${identity}.reserved`); await publish(project); await rename(identity, `${identity}.other`); await rename(`${identity}.reserved`, identity);
    return [identity, `${identity}.other`, `${identity}.reserved`].join('|');
  };
  const resumed = async ({ killAt, ledger = false, before, between, swap = false }: Row) => {
    const r = await fixture(), init = ['init', 'policy', '--scope', 'installation', '--apply', '--json'];
    if (ledger) {
      const path = productResourcePath(layoutOf(r.project), 'ledger');
      await mkdir(dirname(path), { recursive: true, mode: 0o700 }); await writeFile(path, '', { mode: 0o600 });
    }
    await before?.(r.project);
    const killed = await r.run(init, killAt); await between?.(r.project, r.globalPath);
    type Result = { status?: string; secretStore?: { status: string }; registration?: { status: string } };
    const result = JSON.parse((await r.run(init, undefined, swap ? await other(r.project) : undefined)).stdout || '{}') as Result;
    const again = JSON.parse((await r.run(init)).stdout || '{}') as Result;
    return { killed: killed.code, status: result.status, secretStore: result.secretStore?.status, registration: result.registration?.status ?? 'none',
      store: (await r.globalConfig()).secrets?.store, again: `${again.status}|${again.registration?.status ?? 'none'}` };
  };
  const done = { killed: null, status: 'installed', secretStore: 'set', store: SEALED, registration: 'witness-required', again: 'replayed|none' }, none = { ...done, registration: 'none' };
  const committed = 'after:"phase":"committed"', replaced = async (project: string) => {
    await rm(productResourcePath(layoutOf(project), 'installationIdentity'), { recursive: true }); await publish(project); };
  expect.soft({ ledgerFirst: await resumed({ killAt: 'installation-identity', ledger: true }), ledgerSecond: await resumed({ killAt: 'project-identity', ledger: true }),
    first: await resumed({ killAt: 'installation-identity' }), second: await resumed({ killAt: 'project-identity' }),
    older: await resumed({ killAt: 'project-identity', ledger: true, between: asOlder }),
    olderCommitted: await resumed({ ledger: true, between: async (project, globalPath) => { await asOlder(project); await writeFile(globalPath, '{}', { mode: 0o600 }); } }),
    ledgerCommitted: await resumed({ killAt: committed, ledger: true }), committedNoLedger: await resumed({ killAt: committed }),
    receipt: await resumed({ killAt: 'before:"secretStore":"set"', ledger: true }),
    foreign: await resumed({ killAt: 'installation-identity', ledger: true, between: publish }), presentAtOpen: await resumed({ killAt: 'project-identity', before: publish }),
    replacedAfterCommit: await resumed({ killAt: committed, between: replaced }), swappedBeforePreview: await resumed({ killAt: committed, swap: true }) })
    .toEqual({ ledgerFirst: done, ledgerSecond: done, first: done, second: done, older: { ...none, secretStore: 'not-set', store: undefined, registration: 'unproven' },
      olderCommitted: { killed: 0, status: 'replayed', secretStore: undefined, store: undefined, registration: 'none', again: 'replayed|none' },
      ledgerCommitted: { ...done, status: 'replayed' }, committedNoLedger: { ...done, status: 'replayed' }, receipt: { ...done, status: 'replayed', secretStore: 'kept' },
      foreign: { ...none, registration: 'unproven' }, presentAtOpen: none, replacedAfterCommit: { ...none, status: 'replayed', registration: 'unproven' },
      swappedBeforePreview: { ...none, status: 'replayed', registration: 'unproven' } });
  // REVISE-2 with the witness (in process): a first installation whose reserved identity is replaced by another valid one right before the
  // registration preview registers nothing (the base registered the other identity as the shared source).
  const w = await fixture(), home = join(dirname(w.project), 'home'), env = { HOME: home, DECKENT_GLOBAL_HOME: join(home, 'global') };
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  for (const key of [...(await loadComposedConfig(w.project, { env })).cli.agentEnvironment, 'CI']) vi.stubEnv(key, undefined);
  witness.allowed = true;
  const original = ProjectAttachmentApplication.prototype.registrationPreview, swapped: string[] = [];
  vi.spyOn(ProjectAttachmentApplication.prototype, 'registrationPreview').mockImplementationOnce(async function (this: ProjectAttachmentApplication, ...args) {
    await rm(productResourcePath(layoutOf(w.project), 'installationIdentity'), { recursive: true });
    swapped.push((await new FileInstallationIdentityStore(layoutOf(w.project)).loadOrCreate()).installationId);
    return original.apply(this, args);
  });
  const witnessed = await applyPolicyTemplateInstallationWithSecretDefault(w.project, 'installation', { env });
  expect([swapped.length, witnessed.registration, await configuredAttachmentStore(await loadComposedConfig(w.project, { env }), { env }).registration()])
    .toEqual([1, { status: 'unproven' }, null]);
}, 600_000);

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

it.skipIf(process.platform !== 'linux')('approving a renumbered shared folder leaves the other installation registered and says this one is not', async () => {
  const used = await fixture(), r = await fixture(), folder = r.env.DECKENT_GLOBAL_HOME, over = { DECKENT_LANGUAGE: '', KC_R11_DEVICE: folder };
  const there = { DECKENT_GLOBAL_HOME: folder, DECKENT_LANGUAGE: '' };
  expect((await used.run(['init', 'policy', '--scope', 'project', '--apply', '--json'], undefined, undefined, there)).code).toBe(0);
  const first = openPtySession([process.execPath, cli, ...ATTACH], used.project, { ...used.env, DECKENT_GLOBAL_HOME: folder, TERM: 'xterm-256color' });
  try { await first.waitFor('(y)'); await answerYes(first); expect(await first.closed, first.flat()).toBe(0); }
  finally { await first.close(); }
  expect((await r.run(['init', 'policy', '--scope', 'project', '--apply', '--json'], 'after:"phase":"pending"', undefined, { DECKENT_LANGUAGE: '' })).code).toBeNull();
  expect((await r.run(['init', 'policy', '--scope', 'project', '--apply', '--json'], undefined, undefined, over)).code).toBe(0);
  const registration = await readFile(join(folder, 'installation/registration.json'), 'utf8');
  const session = openPtySession([process.execPath, '--import', KILL_AT, cli, 'terminal', 'attach', '--register', '--scope', 'project', '--apply'], r.project, { ...r.env, ...over, TERM: 'xterm-256color' });
  try {
    await session.waitFor('(y)');
    expect(session.flat()).toContain('That folder registers another installation');
    expect(session.flat()).toContain('Approve this global folder?');
    expect(session.flat()).not.toContain('Register this source installation');
    await answerYes(session);
    expect([await session.closed, session.flat().includes('this one was not registered')], session.flat()).toEqual([0, true]);
  } finally { await session.close(); }
  expect(await readFile(join(folder, 'installation/registration.json'), 'utf8')).toBe(registration);
  const after = await r.run(['init', '--json'], undefined, undefined, over);
  expect((JSON.parse(after.stdout) as { globalFolder?: unknown }).globalFolder).toBeUndefined();
}, 120_000);

const ATTACH_TEXT = 'deckent terminal attach --register --scope project --apply';
const ATTACH = ['terminal', 'attach', '--register', '--scope', 'project', '--apply'];
/** A first setup lost after its first journal, then finished while its global folder reports another device number. */
async function held(unrecorded: boolean | 'older' = false) {
  const r = await fixture(), folder = r.env.DECKENT_GLOBAL_HOME, over = { DECKENT_LANGUAGE: '', KC_R11_DEVICE: folder };
  const apply = ['init', 'policy', '--scope', 'project', '--apply', '--json'];
  expect((await r.run(apply, 'after:"phase":"pending"', undefined, { DECKENT_LANGUAGE: '' })).code).toBeNull();
  if (unrecorded === 'older') await asOlder(r.project); else if (unrecorded) await withoutTarget(r.project);
  expect((await r.run(apply, undefined, undefined, over)).code).toBe(0);
  const approve = async (kill: Record<string, string> = {}, answer: 'y' | 'n' = 'y') => {
    const session = openPtySession([process.execPath, '--import', KILL_AT, cli, ...ATTACH], r.project, { ...r.env, ...over, ...kill, TERM: 'xterm-256color' });
    try {
      await session.waitFor(/\(y\)|(?:INSTALLATION|CONFIG|PROJECT_ATTACHMENT)_[A-Z_]+|Global folder approved|AUTHORITY_WITNESS_REQUIRED/u);
      if (session.flat().includes('(y)')) await answerYes(session, answer);
      return { code: await session.closed, text: session.flat() };
    } finally { await session.close(); }
  };
  const notice = async (extra: Record<string, string> = over) => (JSON.parse((await r.run(['init', '--json'], undefined, undefined, extra)).stdout) as { globalFolder?: { cause: string; command?: string } }).globalFolder;
  return { r, folder, over, approve, notice };
}

it.skipIf(process.platform !== 'linux').each(['device', 'unrecorded'] as const)('approval of a %s folder never passes a replaced, unsafe or linked one, --yes included, and writes nothing there', async cause => {
  const h = await held(cause === 'unrecorded'), aside = `${h.folder}-aside`;
  const refused = async (label: string, code: string) => {
    const before = await tree(h.folder), result = await h.approve();
    expect.soft([result.code !== 0, result.text.includes(code)], `${label}: ${result.text}`).toEqual([true, true]);
    expect.soft(await tree(h.folder), label).toEqual(before);
  };
  const yes = await h.r.run([...ATTACH, '--yes'], undefined, undefined, h.over);
  expect.soft([yes.code !== 0, yes.stderr.includes('CLI_USAGE')], yes.stderr).toEqual([true, true]);
  await chmod(h.folder, 0o777);
  await refused('open to others', 'CONFIG_READ_IO_HOLD');
  await chmod(h.folder, 0o700);
  await rename(h.folder, aside); await symlink(aside, h.folder);
  await refused('symbolic link', 'INSTALLATION_FILE_UNSAFE');
  await rm(h.folder); await mkdir(h.folder, { mode: 0o700 }); // The same path, another directory.
  await refused('same path, new directory', 'INSTALLATION_GLOBAL_FOLDER_DIFFERENT');
  expect((await observeBootstrapState(h.r.project)).record?.recovery['globalFolderApproval']).toBeUndefined();
}, 180_000);

// Owner 355/357: a first setup an older release left pending has no folder digest; it is recognized before anything is applied.
it.skipIf(process.platform !== 'linux')('a pending beta.2.2 journal shows the unproven global folder before the first Apply', async () => {
  for (const [lang, warning, apply] of [['en', 'could not be confirmed', ['English', 'Install deckent in this folder', 'Solo', 'Add the first-run permissions']], ['tr', 'doğrulanamadı', null]] as const) {
    const r = await fixture(), unset = { DECKENT_LANGUAGE: '' };
    expect((await r.run(['init', 'policy', '--scope', 'project', '--apply', '--json'], 'after:"phase":"pending"', undefined, unset)).code).toBeNull();
    await asOlder(r.project);
    // The released 1.0.0-beta.2.2 (af2883ec2) wrote exactly these recovery fields.
    expect(Object.keys((await observeBootstrapState(r.project)).record!.recovery).sort()).toEqual(['firstSessionTargets', 'principal', 'schemaVersion', 'scopeId', 'systemRows', 'template']);
    const before = await tree(r.env.DECKENT_GLOBAL_HOME);
    const plan = await r.run(['init', '--json', '--lang', lang], undefined, undefined, unset);
    expect.soft((JSON.parse(plan.stdout) as { globalFolder?: unknown }).globalFolder, plan.stderr).toMatchObject({ cause: 'unrecorded', folder: r.env.DECKENT_GLOBAL_HOME });
    expect.soft((JSON.parse(plan.stdout) as { globalFolder?: { message: string } }).globalFolder?.message.replace(/\s+/gu, ' '))
      .toContain(lang === 'en' ? 'cannot prove this is the folder' : 'kanıtlayamıyor');
    expect.soft(await tree(r.env.DECKENT_GLOBAL_HOME)).toEqual(before);
    if (!apply) continue;
    const session = openPtySession([process.execPath, cli, 'init'], r.project, { ...r.env, TERM: 'xterm-256color' });
    try {
      await confirmGuidedPrompts(session, apply);
      await session.waitFor(/Apply these choices.*Enter confirm/u, 0, 25_000);
      expect(session.flat(), lang).toContain(warning);
    } finally { await session.close(); }
  }
}, 120_000);

/** Rewrites a lost first setup as the release at `ledgerVersion` journaled it: same v1 recovery, its ledger target and therefore its plan digest. */
const journaledAtLedger = (project: string, ledgerVersion: number) => withInstallationJournal(project, { timeoutMs: 5_000 }, async journal => {
  const observed = await journal.observe(), { checksum: ignored, ...record } = observed.record!; void ignored;
  const recovery = record.recovery as unknown as { scopeId: string; principal: { issuer: string; subject: string }; firstSessionTargets: { resource: 'ledger' | 'config'; path: string; content: string; digest: string }[] };
  const path = (name: string) => record.resources.find(resource => resource.resource === name)!.path;
  const prepare = (firstSessionTargets: typeof recovery.firstSessionTargets) => preparePolicyTemplateInstallation({ scopeId: recovery.scopeId, principal: recovery.principal,
    paths: { policy: path('policy'), bindings: path('bindings') }, toolNames: FIRST_RUN_TOOL_NAMES, serviceId: firstRunServiceIdentity(recovery.scopeId, null).serviceId,
    firstSessionTargets, systemRows: CORE_SYSTEM_POLICY_ROWS.data }).preview;
  expect(prepare(recovery.firstSessionTargets).planDigest).toBe(record.planDigest); // The rewrite starts from the digest rule the product uses.
  const content = `${JSON.stringify({ schemaVersion: 1, ledgerVersion })}\n`, digest = createHash('sha256').update(content).digest('hex');
  const targets = recovery.firstSessionTargets.map(target => target.resource === 'ledger' ? { ...target, content, digest } : target), { planDigest, transactionId } = prepare(targets);
  await journal.write(observed, { ...record, planDigest, profileDigest: planDigest, transactionId,
    resources: record.resources.map(resource => resource.resource === 'ledger' ? { ...resource, targetDigest: digest } : resource),
    recovery: { ...record.recovery, firstSessionTargets: targets } });
});
const ledgerAt = (path: string) => { const db = new DatabaseSync(path, { readOnly: true }); try { return db.prepare('PRAGMA user_version').get()?.['user_version']; } finally { db.close(); } };
/** A first setup lost at `killAt` and left as beta.2.2 (ledger 75) left it: v1 journal, and the ledger it had already made at 75. */
async function lostAtLedger(killAt: string, ledgerVersion = 75) {
  const r = await fixture(), apply = ['init', 'policy', '--scope', 'project', '--apply', '--json'];
  expect((await r.run(apply, killAt, undefined, { DECKENT_LANGUAGE: '' })).code).toBeNull();
  await asOlder(r.project); await journaledAtLedger(r.project, ledgerVersion);
  const layout = resolveProductLayout({ projectRoot: r.project }), ledger = productResourcePath(layout, 'ledger'), made = await lstat(ledger).then(() => true, () => false);
  if (made) { const db = new DatabaseSync(ledger); try { db.exec(`BEGIN IMMEDIATE; ${DOWNGRADE_TO_V75_LEDGER_SQL}; COMMIT`); } finally { db.close(); } }
  const backups = () => readdir(productResourcePath(layout, 'ledgerBackups')).then(names => names.filter(name => name.startsWith('ledger-v')), () => [] as string[]);
  return { r, apply, ledger, made, backups };
}

// Owner 357: a first setup beta.2.2 left half done completes in this release; its ledger reaches the current version through the governed upgrade.
it.skipIf(process.platform !== 'linux').each([['the first journal', 'after:"phase":"pending"'], ['every target', 'before:"phase":"committed"']] as const)(
  'a beta.2.2 first setup lost after %s completes on a current ledger, backed up first when it already had one', async (_cut, killAt) => {
    const h = await lostAtLedger(killAt);
    const done = await h.r.run(h.apply, undefined, undefined, { DECKENT_LANGUAGE: '' });
    expect([done.code, done.stderr]).toEqual([0, '']);
    expect((await observeBootstrapState(h.r.project)).record?.phase).toBe('committed');
    expect(ledgerAt(h.ledger)).toBe(CURRENT_LEDGER_VERSION);
    expect((await h.backups()).map(name => name.slice(0, 'ledger-v75-'.length))).toEqual(h.made ? ['ledger-v75-'] : []);
    expect((await h.r.run(h.apply, undefined, undefined, { DECKENT_LANGUAGE: '' })).code).toBe(0);
  }, 120_000);

it.skipIf(process.platform !== 'linux').each([['en', CURRENT_LEDGER_VERSION + 1, 'INSTALLATION_PUBLICATION_NEWER', 'A newer deckent version started'],
  ['tr', CURRENT_LEDGER_VERSION + 1, 'INSTALLATION_PUBLICATION_NEWER', 'daha yeni bir deckent sürümü'],
  ['en', 74, 'INSTALLATION_PUBLICATION_INVALID', 'invalid']] as const)('a first setup lost at a ledger this release cannot resume (%s, %i) is refused and left as it was', async (lang, version, code, words) => {
    const h = await lostAtLedger('before:"phase":"committed"', version), before = await tree(dirname(h.ledger));
    const refused = await h.r.run(h.apply, undefined, undefined, { DECKENT_LANGUAGE: lang }), text = refused.stdout + refused.stderr;
    expect([refused.code !== 0, text.includes(code), text.includes(words)], text).toEqual([true, true, true]);
    expect([await tree(dirname(h.ledger)), await h.backups(), (await observeBootstrapState(h.r.project)).record?.phase]).toEqual([before, [], 'pending']);
  }, 120_000);

it.skipIf(process.platform !== 'linux')('a live registration of this folder under another installation identity is not "registered here"', async () => {
  const h = await held(), path = await removedRecord(h, 'live, another installation'), record = await readFile(path, 'utf8');
  expect((await h.notice()) as { skipped?: string[] }).toMatchObject({ skipped: expect.arrayContaining(['registration']) });
  const approved = await h.approve(), words = approved.text.replace(/\s+/gu, ' ');
  expect.soft([approved.code, words.includes('registers another installation'), words.includes('this one was not registered'), words.includes('registration there is unchanged')], words).toEqual([0, true, true, false]);
  expect(await readFile(path, 'utf8')).toBe(record);
}, 180_000);

// The same record while the setup is still pending: `init` answers, and never calls that record this installation's.
it.skipIf(process.platform !== 'linux')('a pending setup beside a live registration under another identity answers without claiming it, identity present or gone', async () => {
  const h = await held(); await removedRecord(h, 'live, another installation');
  await withInstallationJournal(h.r.project, { timeoutMs: 5_000 }, async journal => {
    const observed = await journal.observe(), { checksum: ignored, ...record } = observed.record!; void ignored;
    await journal.write(observed, { ...record, phase: 'pending', blockers: ['POLICY_TEMPLATE_NOT_APPLIED'] });
  });
  const answer = async () => { const plan = await h.r.run(['init', '--json'], undefined, undefined, h.over);
    return [plan.code, (JSON.parse(plan.stdout || '{}') as { globalFolder?: { skipped: string[] } }).globalFolder?.skipped.includes('registration'), plan.stderr]; };
  expect((await observeBootstrapState(h.r.project)).record?.phase).toBe('pending');
  expect(await answer()).toEqual([0, true, '']);
  await rm(productResourcePath(resolveProductLayout({ projectRoot: h.r.project }), 'installationIdentity'), { recursive: true });
  expect(await answer()).toEqual([0, true, '']);
}, 120_000);

/** A removed shared registration already in the global folder, built from this installation's real registration source. */
async function removedRecord(h: Awaited<ReturnType<typeof held>>, kind: 'another installation' | 'moved source' | 'newer format' | 'live, another installation') {
  const env = { ...h.r.env }, config = await loadComposedConfig(h.r.project, { env }), store = configuredAttachmentStore(config, { env });
  const { source } = await (await configuredProjectAttachment(h.r.project, { env })).registrationPreview(h.r.project, 'project');
  const location = kind === 'moved source' ? { ...source.location, inode: `${source.location.inode}1` }
    : kind === 'newer format' ? { ...source.location, filesystemIdentity: await localProjectAttachmentPorts(config, { env }, store).observeFilesystemIdentity!(source.location) } : source.location;
  const record = { schemaVersion: kind === 'newer format' ? 3 : 2, registrationId: randomUUID(), unregistered: kind !== 'live, another installation', entries: [],
    source: { ...source, location, ...(kind.endsWith('another installation') ? { installationId: randomUUID(), projectId: randomUUID() } : {}) } };
  const path = join(h.folder, 'installation/registration.json');
  await mkdir(dirname(path), { recursive: true, mode: 0o700 }); await writeFile(path, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  expect(await store.registration(), kind).toMatchObject({ unregistered: kind !== 'live, another installation' }); // The record is readable: a broken one would prove nothing.
  return path;
}

it.skipIf(process.platform !== 'linux').each(['another installation', 'moved source', 'newer format'] as const)(
  'a removed registration of %s is kept: approval promises no registration and finishes', async kind => {
    const h = await held(), path = await removedRecord(h, kind), record = await readFile(path, 'utf8');
    const cancelled = await h.approve({}, 'n');
    expect.soft(cancelled.text.replace(/\s+/gu, ' ')).toContain('nothing was approved');
    expect.soft(cancelled.text).not.toContain('nothing was changed');
    const approved = await h.approve(), words = approved.text.replace(/\s+/gu, ' ');
    expect.soft([approved.code, words.includes('removed registration'), words.includes('the shared installation registration of this project')], words).toEqual([0, true, false]);
    const done = (await observeBootstrapState(h.r.project)).record!.recovery;
    expect.soft(done['globalFolderApproval']).toMatchObject({ done: true });
    expect.soft(await readFile(path, 'utf8')).toBe(record);
    expect.soft(JSON.parse(await readFile(join(h.folder, 'config.json'), 'utf8'))).toMatchObject({ language: 'en', secrets: { store: SEALED } });
    expect.soft(await h.notice()).toBeUndefined();
    const summary = await h.r.run(['init', '--json'], undefined, undefined, h.over);
    expect.soft(summary.stdout).not.toContain(ATTACH_TEXT);
    const again = await h.approve();
    expect.soft([again.code, again.text.includes('(y)'), again.text.includes('removed registration')], again.text).toEqual([0, false, true]);
    // The completed answer is the person's too: a pipe, a marked pipe and a marked terminal are refused like the approval.
    const ai = { CLAUDECODE: '1' };
    for (const [label, refused] of [['pipe', await h.r.run(ATTACH, undefined, undefined, h.over)], ['marked pipe', await h.r.run(ATTACH, undefined, undefined, { ...h.over, ...ai })],
      ['marked terminal', await h.approve(ai)]] as const) {
      const output = 'text' in refused ? refused.text : refused.stdout + refused.stderr;
      expect.soft([refused.code !== 0, output.includes('AUTHORITY_WITNESS_REQUIRED'), output.includes('Global folder approved')], `${label}: ${output}`).toEqual([true, true, false]);
    }
    expect.soft((await observeBootstrapState(h.r.project)).record!.recovery).toEqual(done);
    expect.soft(await readFile(path, 'utf8')).toBe(record);
  }, 180_000);

// Every write an approval makes, each cut right after: the hold stays and the same command completes it.
it.skipIf(process.platform !== 'linux').each([['the approval record', 'after:"globalFolderApproval"'], ['the key store', 'store:'],
  ['the registration', 'renamed:/installation/registration.json'], ['the language', 'before:"done":true']] as const)(
  'an approval cut after writing %s keeps the hold until the same command completes it', async (_write, killAt) => {
    const h = await held();
    const lost = await h.approve({ KC_R11_KILL_AT: killAt });
    expect(lost.code, lost.text).not.toBe(0);
    expect((await observeBootstrapState(h.r.project)).record?.recovery['globalFolderApproval']).toMatchObject({ done: false });
    expect(await h.notice()).toMatchObject({ cause: 'device', command: ATTACH_TEXT });
    const again = await h.approve();
    expect(again.code, again.text).toBe(0);
    expect(await h.notice()).toBeUndefined();
    expect(JSON.parse(await readFile(join(h.folder, 'config.json'), 'utf8'))).toMatchObject({ language: 'en', secrets: { store: SEALED } });
    expect(await readFile(join(h.folder, 'installation/registration.json'), 'utf8')).toContain(h.r.project);
    expect((await observeBootstrapState(h.r.project)).record?.recovery).toMatchObject({ globalFolderApproval: { done: true }, globalFolderSkipped: [],
      steps: { secretStore: expect.stringMatching(/^(set|kept)$/u), registration: expect.stringMatching(/^(registered|kept)$/u) } });
  }, 180_000);

/** A killed process leaves its writer lock; the next one says it reclaimed it. */
const errors = (stderr: string) => stderr.replace(/^Recovered stale configuration lock .*\n/gmu, '');

// REV-267-r4 P1-4: a first setup lost between creating a record's name and publishing it completes under its own pending journal.
it.skipIf(process.platform !== 'linux').each([
  ['the installation identity directory', 'made:/installation-identity'], ['the project identity directory', 'made:/project-identity'],
  ['the installation identity record', 'unrenamed:/installation-identity/identity.json'], ['the project identity record', 'unrenamed:/project-identity/identity.json'],
  ['the catalog guard link', 'linked:/catalog-project.v1.json']] as const)(
  'a first setup lost between creating and publishing %s completes with the same command', async (_cut, killAt) => {
    const r = await fixture(), apply = ['init', 'policy', '--scope', 'project', '--apply', '--json'], layout = resolveProductLayout({ projectRoot: r.project });
    expect((await r.run(apply, killAt)).code).toBeNull();
    // Reading the plan changes nothing and does not fail on the half-published record; the setup command completes it.
    const plan = await r.run(['init', '--json']);
    expect.soft([plan.code, errors(plan.stderr)], 'plan').toEqual([0, '']);
    const done = await r.run(apply);
    expect.soft([done.code, errors(done.stderr)], done.stdout).toEqual([0, '']);
    expect.soft((await observeBootstrapState(r.project)).record?.phase).toBe('committed');
    for (const resource of ['installationIdentity', 'projectIdentity'] as const)
      expect.soft(await readFile(join(productResourcePath(layout, resource), 'identity.json'), 'utf8').catch(() => 'missing'), resource).toContain('schemaVersion');
    for (const resource of ['installationIdentity', 'projectIdentity'] as const)
      expect.soft((await readdir(productResourcePath(layout, resource))).filter(name => name.endsWith('.tmp')), resource).toEqual([]);
    const replay = await r.run(apply);
    expect.soft([replay.code, errors(replay.stderr)], 'replay').toEqual([0, '']);
  }, 120_000);

// The person's own path: bare `deckent init` lost there, and bare `deckent init` again.
it.skipIf(process.platform !== 'linux').each(['made:/installation-identity', 'made:/project-identity'] as const)(
  'a guided setup lost at %s completes with the same command', async killAt => {
    const r = await fixture(), env = { ...r.env, TERM: 'xterm-256color' };
    const install = ['English', 'Install deckent in this folder', 'Solo', 'Add the first-run permissions', 'Apply these choices'];
    const lost = openPtySession([process.execPath, '--import', KILL_AT, cli, 'init'], r.project, { ...env, KC_R11_KILL_AT: killAt });
    try { await confirmGuidedPrompts(lost, install); expect(await lost.closed).toBe(247); } finally { await lost.close(); }
    const retry = openPtySession([process.execPath, cli, 'init'], r.project, env);
    try {
      await confirmGuidedPrompts(retry, [...install, 'Let AI carry out work?', 'Close']);
      await retry.waitFor('Installation complete.', 0, 15_000);
      expect(await retry.closed).toBe(0);
    } finally { await retry.close(); }
    expect((await observeBootstrapState(r.project)).record?.phase).toBe('committed');
  }, 120_000);

// The same leftover outside this transaction's own pending journal stays refused: nothing is created over a record that may have been lost.
it.skipIf(process.platform !== 'linux')('an empty identity directory is not completed for a committed setup, an older journal or a flagged project', async () => {
  const apply = ['init', 'policy', '--scope', 'project', '--apply', '--json'];
  for (const [label, killAt, before] of [['committed', 'after:"phase":"committed"', async (project: string) => {
    await rm(join(productResourcePath(resolveProductLayout({ projectRoot: project }), 'installationIdentity'), 'identity.json')); }],
  ['older journal', 'made:/installation-identity', asOlder],
  ['flagged project', 'made:/project-identity', async (project: string) => {
    await writeFile(join(productResourcePath(resolveProductLayout({ projectRoot: project }), 'projectIdentity'), 'catalog-unproven.v1.json'), '{}', { mode: 0o600 }); }]] as const) {
    const r = await fixture(), layout = resolveProductLayout({ projectRoot: r.project });
    expect((await r.run(apply, killAt)).code, label).toBeNull();
    await before(r.project);
    const refused = await r.run(apply);
    expect.soft(refused.code, label).not.toBe(0);
    expect.soft(refused.stderr, label).toMatch(/(?:INSTALLATION|PROJECT)_IDENTITY_/u);
    const resource = label === 'flagged project' ? 'projectIdentity' : 'installationIdentity';
    expect.soft(await lstat(join(productResourcePath(layout, resource), 'identity.json')).then(() => true, () => false), label).toBe(false);
  }
}, 90_000);

// A project is bound only by the transaction that created the first ledger: over an existing ledger an emptied project directory stays refused.
it.skipIf(process.platform !== 'linux')('a transaction over an existing ledger publishes no guarded project into an empty directory', async () => {
  const r = await fixture(), apply = ['init', 'policy', '--scope', 'project', '--apply', '--json'], layout = resolveProductLayout({ projectRoot: r.project });
  const ledger = productResourcePath(layout, 'ledger');
  await mkdir(dirname(ledger), { recursive: true, mode: 0o700 }); await writeFile(ledger, '', { mode: 0o600 });
  expect((await r.run(apply, 'made:/project-identity')).code).toBeNull();
  await writeFile(join(productResourcePath(layout, 'installationIdentity'), 'catalog-project.v1.json'), `${JSON.stringify({ schemaVersion: 1, projectId: randomUUID() })}\n`, { mode: 0o600 });
  const refused = await r.run(apply);
  expect.soft(refused.code).not.toBe(0);
  expect.soft(refused.stderr).toContain('PROJECT_IDENTITY_');
  expect.soft(await readdir(productResourcePath(layout, 'projectIdentity'))).toEqual([]);
}, 60_000);

// REV-267-r4 P1-2: the shared registration never appears empty, a leftover empty one is completed, a broken one is never written over.
it.skipIf(process.platform !== 'linux')('the first shared registration publication survives a cut and never overwrites content', async () => {
  const cut = await held(), path = join(cut.folder, 'installation/registration.json');
  expect((await cut.approve({ KC_R11_KILL_AT: 'unrenamed:/installation/registration.json' })).code).not.toBe(0);
  expect.soft(await readFile(path, 'utf8').catch(() => null), 'after the cut').toBeNull();
  const again = await cut.approve();
  expect.soft(again.code, again.text).toBe(0);
  expect.soft(await readFile(path, 'utf8')).toContain(cut.r.project);
  const empty = await held(), emptyPath = join(empty.folder, 'installation/registration.json');
  await mkdir(dirname(emptyPath), { recursive: true, mode: 0o700 }); await writeFile(emptyPath, '', { mode: 0o600 });
  const completed = await empty.approve();
  expect.soft(completed.code, completed.text).toBe(0);
  expect.soft(await readFile(emptyPath, 'utf8')).toContain(empty.r.project);
  const broken = await held(), brokenPath = join(broken.folder, 'installation/registration.json');
  await mkdir(dirname(brokenPath), { recursive: true, mode: 0o700 }); await writeFile(brokenPath, '{', { mode: 0o600 });
  const refused = await broken.approve();
  expect.soft(refused.code, refused.text).not.toBe(0);
  expect.soft(await readFile(brokenPath, 'utf8')).toBe('{');
}, 180_000);

// REV-267-r4 P1-1: the approval is bound to the folder shown; another directory at the same path receives none of its writes.
it.skipIf(process.platform !== 'linux').each([['the approval record', 'replace:"globalFolderApproval"'], ['the key store', 'replace-after:/config.json'],
  ['the registration', 'replace-after:/installation/registration.json']] as const)(
  'a global folder replaced at the same path after %s gets no further write and a new card', async (_write, killAt) => {
    const h = await held();
    const lost = await h.approve({ KC_R11_KILL_AT: killAt, KC_R11_REPLACE: h.folder });
    expect.soft(lost.code, lost.text).not.toBe(0);
    expect(await lstat(`${h.folder}-replaced`).then(() => true, () => false), 'the folder was replaced').toBe(true);
    expect.soft(Object.keys(await tree(h.folder) ?? {}).filter(name => /config\.json$|registration\.json$|secrets/u.test(name)), lost.text).toEqual([]);
    expect.soft((await observeBootstrapState(h.r.project)).record?.recovery['globalFolderApproval']).toMatchObject({ done: false });
    expect.soft(await h.notice()).toMatchObject({ cause: 'folder' });
  }, 120_000);

it.skipIf(process.platform !== 'linux')('a stage chosen on a card that showed a missing global folder writes into the one it creates', async () => {
  const f = await witnessedInstall();
  await f.apply(); await rm(f.home, { recursive: true });
  const setup = configuredSetup({}, { attest: async () => true });
  const result = await setup.applySetupStage(f.project, { id: 'core:language', operation: { id: 'config.set', input: { keyPath: 'language', value: 'tr', layer: 'global', scopeId: 'project' } } } as never,
    { env: process.env, scopeId: 'project', shownFolder: { path: f.home, file: null } } as never);
  expect(result).toMatchObject({ status: 'applied' });
}, 60_000);

it.skipIf(process.platform !== 'linux')('a setup stage applied for a shown folder writes nothing into another one at that path', async () => {
  const f = await witnessedInstall();
  await f.apply();
  const info = await lstat(f.home, { bigint: true }), shownFolder = { path: f.home, file: `${info.dev}:${info.ino}` };
  await rename(f.home, `${f.home}-aside`); await mkdir(f.home, { mode: 0o700 });
  const setup = configuredSetup({}, { attest: async () => true });
  for (const [op, input] of [['config.set', { keyPath: 'language', value: 'tr', layer: 'global' }], ['identity-profile.preview', { profile: { id: 'core:solo', version: 1 } }]] as const) {
    const result = await setup.applySetupStage(f.project, { id: 'core:language', operation: { id: op, input: { ...input, scopeId: 'project' } } } as never,
      { env: process.env, scopeId: 'project', shownFolder } as never);
    expect.soft(result, op).toMatchObject({ status: 'refused', code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
  }
  expect(await readdir(f.home)).toEqual([]);
}, 60_000);

// REV-267-r4 P2: a missing global folder is not an unsafe one, and an approval whose key store failed is not finished.
it.skipIf(process.platform !== 'linux')('a missing global folder of an unrecorded setup can still be approved', async () => {
  const h = await held('older');
  await rm(h.folder, { recursive: true });
  expect.soft(await h.notice()).toMatchObject({ cause: 'unrecorded', command: ATTACH_TEXT });
  // Without the person's witness nothing is created: a preview, a pipe, a marked terminal and `--yes` leave the folder missing.
  const missing = () => lstat(h.folder).then(() => false, (error: NodeJS.ErrnoException) => error.code === 'ENOENT');
  for (const args of [[...ATTACH.slice(0, -1), '--preview'], ATTACH, [...ATTACH, '--yes']]) {
    await h.r.run(args, undefined, undefined, h.over);
    expect.soft(await missing(), args.join(' ')).toBe(true);
  }
  await h.approve({ CLAUDECODE: '1', AI_AGENT: '1' });
  expect.soft(await missing(), 'marked terminal').toBe(true);
  const done = await h.approve();
  expect.soft(done.code, done.text).toBe(0);
  expect.soft(await h.notice()).toBeUndefined();
}, 120_000);

it.skipIf(process.platform !== 'linux')('an approval whose key store could not be selected stays open for the same command', async () => {
  const h = await held(), lock = join(h.folder, 'config.json.secret-custody.write-lock');
  await mkdir(lock, { recursive: true, mode: 0o700 });
  await writeFile(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, nonce: randomUUID(), hostname: hostname(), createdAt: new Date().toISOString() }), { mode: 0o600 });
  const first = await h.approve();
  expect.soft(first.text).toContain('could not be selected');
  expect.soft((await observeBootstrapState(h.r.project)).record?.recovery).toMatchObject({ globalFolderApproval: { done: false } });
  expect.soft(await h.notice()).toMatchObject({ command: ATTACH_TEXT });
  await rm(lock, { recursive: true });
  const again = await h.approve();
  expect.soft(again.code, again.text).toBe(0);
  expect.soft(await h.notice()).toBeUndefined();
  expect.soft((await h.r.globalConfig()).secrets?.store).toBe(SEALED);
  expect.soft((await observeBootstrapState(h.r.project)).record?.recovery).toMatchObject({ globalFolderApproval: { done: true }, globalFolderSkipped: [] });
}, 120_000);
