import { spawn } from 'node:child_process';
import { chmod, lstat, symlink, mkdtemp, mkdir, open, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { applyPolicyTemplateInstallationWithSecretDefault } from '#composition/core/installation/index.js';
import { contextPolicySource, createLayoutPolicySource } from '#composition/core/policy/index.js';
import { observeBootstrapState, productResourcePath, resolveProductLayout, resolveGlobalConfigPaths } from '#platform/index.js';
import { FileProjectAttachmentStore, createInstallationSecretCustody, createInstallationSecretStoreSelection, FileInstallationIdentityStore, isRegisteredSecretStore, openRegisteredSecretStore, withInstallationJournal } from '#adapters/index.js';
import { PermissionModeApplication, policySecretStoreSwitchAuthorization, ProjectAttachmentApplication, SecretStoreSwitch } from '#engine/index.js';
import { configuredAttachmentStore, loadConfiguredScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { missingEnvironmentReferenceNames } from '#composition/core/secrets/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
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
// and before its preview.
const KILL_AT = `data:text/javascript,${encodeURIComponent(`import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
const at = process.env.KC_R11_KILL_AT ?? '', [when, text] = at.includes(':') ? [at.slice(0, at.indexOf(':')), at.slice(at.indexOf(':') + 1)] : [at ? 'mkdir' : 'none', at];
const kill = () => process.kill(process.pid, 'SIGKILL'), journal = (from, to) => String(to).endsWith('/installation/journal.json') && fs.readFileSync(from, 'utf8').includes(text);
const { mkdir, rename, open, lstat } = fs.promises, swap = process.env.KC_R11_SWAP?.split('|');
const swapAt = path => { if (swap?.length && String(path) === swap[3]) { fs.renameSync(swap[0], swap[2]); fs.renameSync(swap[1], swap[0]); swap.length = 0; } };
// Owner 355: KC_R11_DEVICE=<directory> reports another device number for that one directory, as after a remount of its disk.
const moved = async (path, look) => { const info = await look; if (String(path) === process.env.KC_R11_DEVICE) info.dev += typeof info.dev === 'bigint' ? 1n : 1; return info; };
fs.promises.mkdir = async function (path, ...rest) { if (when === 'mkdir' && String(path).endsWith('/' + text)) kill(); return mkdir.call(this, path, ...rest); };
fs.promises.rename = async function (from, to) { if (when === 'before' && journal(from, to)) kill(); await rename.call(this, from, to); if (when === 'after' && journal(to, to)) kill();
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

/** A card that just opened ignores keys for a moment, longer on a loaded machine: answer until the command ends. */
async function answerYes(session: PtySession) {
  for (let tries = 0; tries < 40 && session.exited() === null; tries++) {
    await session.type('y');
    await Promise.race([session.closed, new Promise(accept => setTimeout(accept, 1_500))]);
  }
  expect(session.exited(), session.flat()).not.toBeNull();
}

// Two halves per variant: seven real interruptions with their approvals do not fit one test's time.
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

const ATTACH = ['terminal', 'attach', '--register', '--scope', 'project', '--apply'];
/** A first setup lost after its first journal, then finished while its global folder reports another device number. */
async function held() {
  const r = await fixture(), folder = r.env.DECKENT_GLOBAL_HOME, over = { DECKENT_LANGUAGE: '', KC_R11_DEVICE: folder };
  const apply = ['init', 'policy', '--scope', 'project', '--apply', '--json'];
  expect((await r.run(apply, 'after:"phase":"pending"', undefined, { DECKENT_LANGUAGE: '' })).code).toBeNull();
  expect((await r.run(apply, undefined, undefined, over)).code).toBe(0);
  const approve = async (kill: Record<string, string> = {}) => {
    const session = openPtySession([process.execPath, '--import', KILL_AT, cli, ...ATTACH], r.project, { ...r.env, ...over, ...kill, TERM: 'xterm-256color' });
    try {
      await session.waitFor(/\(y\)|(?:INSTALLATION|CONFIG)_[A-Z_]+/u);
      if (session.flat().includes('(y)')) await answerYes(session);
      return { code: await session.closed, text: session.flat() };
    } finally { await session.close(); }
  };
  const notice = async (extra: Record<string, string> = over) => (JSON.parse((await r.run(['init', '--json'], undefined, undefined, extra)).stdout) as { globalFolder?: { cause: string; command?: string } }).globalFolder;
  return { r, folder, over, approve, notice };
}

it.skipIf(process.platform !== 'linux')('an approval lost after it was recorded keeps the hold, and the same command completes it', async () => {
  const h = await held();
  expect((await h.approve({ KC_R11_KILL_AT: 'after:"globalFolderApproval"' })).code).not.toBe(0);
  expect((await observeBootstrapState(h.r.project)).record?.recovery['globalFolderApproval']).toMatchObject({ done: false });
  expect(await h.notice()).toMatchObject({ cause: 'device', command: ATTACH.join(' ').replace(/^/u, 'deckent ') });
  const again = await h.approve();
  expect(again.code, again.text).toBe(0);
  expect(await h.notice()).toBeUndefined();
  expect(JSON.parse(await readFile(join(h.folder, 'config.json'), 'utf8'))).toMatchObject({ language: 'en', secrets: { store: SEALED } });
  expect((await observeBootstrapState(h.r.project)).record?.recovery).toMatchObject({ globalFolderApproval: { done: true }, globalFolderSkipped: [], steps: { secretStore: expect.stringMatching(/^(set|kept)$/u) } });
}, 300_000);

it.skipIf(process.platform !== 'linux')('approval never passes a replaced, unsafe or linked global folder, --yes included, and writes nothing there', async () => {
  const h = await held(), aside = `${h.folder}-aside`;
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
