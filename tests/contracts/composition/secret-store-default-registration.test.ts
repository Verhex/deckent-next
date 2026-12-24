// Automatic shared registration after a first setup: the witnessed replay windows, the older journal and what each later summary says.
import { lstat, mkdir, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { applyPolicyTemplateInstallationWithSecretDefault } from '#composition/core/installation/index.js';
import { observeBootstrapState, productResourcePath, resolveProductLayout } from '#platform/index.js';
import { FileProjectAttachmentStore, FileInstallationIdentityStore, withInstallationJournal } from '#adapters/index.js';
import { ProjectAttachmentApplication } from '#engine/index.js';
import { configuredAttachmentStore } from '#composition/core/scoped-request/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { openPtySession } from '../support/pty-session.js';
import { cli, removeProcessFixtures, fixture, witnessedInstall, confirmGuidedPrompts, unproven, command, asOlder, answerYes, resumedLine } from '../support/secret-default-process.js';

// The person's terminal witness is off unless a test turns it on (in-process rows only).
const witness = vi.hoisted(() => ({ allowed: false }));
vi.mock('#adapters/core/local-principal/internal/interactive.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/local-principal/internal/interactive.js')>(), attestLocalInteractiveTerminal: async () => witness.allowed }));
// The CLI children observe one synthetic disk identity (store-platform.fixture); this process reads their installation with the same one.
vi.mock('#adapters/core/installation-files/internal/filesystem-identity.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/installation-files/internal/filesystem-identity.js')>(),
  inspectFilesystemIdentity: async () => ({ status: 'available', identity: { kind: 'linux.ext4.statfs-fsid.v1', value: '0123456789abcdef' } }) }));
afterEach(async () => { witness.allowed = false; await removeProcessFixtures(); });

it.skipIf(process.platform !== 'linux')('automatic registration keeps a removal between the empty read and preview', async () => {
  const f = await witnessedInstall(witness), original = ProjectAttachmentApplication.prototype.registrationPreview;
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
  const f = await witnessedInstall(witness), register = ProjectAttachmentApplication.prototype.register;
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
  const f = await witnessedInstall(witness), write = FileProjectAttachmentStore.prototype.write;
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

it.skipIf(process.platform !== 'linux')('a reserved identity swapped right before the registration preview registers nothing', async () => {
  // REVISE-2 with the witness (in process): a first installation whose reserved identity is replaced by another valid one right before the
  // registration preview registers nothing (the base registered the other identity as the shared source).
  const layoutOf = (project: string) => resolveProductLayout({ projectRoot: project });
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
}, 60_000);

it.skipIf(process.platform !== 'linux').each([['init --yes', ['init', '--yes']], ['init policy --apply', ['init', 'policy', '--apply']]] as const)(
  'a later summary after %s says whether the shared registration still belongs to this identity', async (_label, args) => {
    const r = await fixture(), env = { ...r.env, TERM: 'xterm-256color' };
    // The folder exists first, so no key store is trusted for it (#281): a trusted one would rightly refuse the replaced identity below
    // (`SECRET_STORE_TRUST_REQUIRED`, other owner) and keep the final check open, while the subject here is registration.
    await mkdir(r.env.DECKENT_GLOBAL_HOME, { mode: 0o700 });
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
  }, 120_000);
