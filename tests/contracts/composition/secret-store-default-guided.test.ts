// The guided `deckent init` lost during a first setup and run again: what it completes and what it says.
import { lstat, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { observeBootstrapState, productResourcePath, resolveProductLayout, secretHostEnvironment } from '#platform/index.js';
import { createInstallationSecretCustody, createInstallationSecretStoreSelection, FileInstallationIdentityStore, isRegisteredSecretStore, openRegisteredSecretStore } from '#adapters/index.js';
import { policySecretStoreSwitchAuthorization, SecretStoreSwitch } from '#engine/index.js';
import { configuredAttachmentStore, loadConfiguredScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { missingEnvironmentReferenceNames } from '#composition/core/secrets/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { openPtySession } from '../support/pty-session.js';
import { cli, SEALED, KILL_AT, removeProcessFixtures, fixture, confirmGuidedPrompts, unproven, command, resumedLine } from '../support/secret-default-process.js';

// The person's terminal witness is off unless a test turns it on (in-process rows only).
const witness = vi.hoisted(() => ({ allowed: false }));
vi.mock('#adapters/core/local-principal/internal/interactive.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/local-principal/internal/interactive.js')>(), attestLocalInteractiveTerminal: async () => witness.allowed }));
// The CLI children observe one synthetic disk identity (store-platform.fixture); this process reads their installation with the same one.
vi.mock('#adapters/core/installation-files/internal/filesystem-identity.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/installation-files/internal/filesystem-identity.js')>(),
  inspectFilesystemIdentity: async () => ({ status: 'available', identity: { kind: 'linux.ext4.statfs-fsid.v1', value: '0123456789abcdef' } }) }));
// An in-process read of a child-created store takes the children's private account too (store-machine.fixture), never this one's.
const account = vi.hoisted(() => ({ home: '' }));
vi.mock('#adapters/core/secret-store/internal/machine-trust.js', async importOriginal => {
  const actual = await importOriginal<typeof import('#adapters/core/secret-store/internal/machine-trust.js')>();
  return { ...actual, machineStoreTrust: (input: Parameters<typeof actual.machineStoreTrust>[0]) => actual.machineStoreTrust(input, account.home ? {
    home: account.home, unsafeStoreDirectory: async () => null,
    observe: async () => ({ device: '1', machine: 'a'.repeat(64), disk: 'b'.repeat(64), store: 'c'.repeat(64) }) } : undefined) };
});
afterEach(async () => { witness.allowed = false; account.home = ''; await removeProcessFixtures(); });

const install = ['English', 'Install deckent in this folder', 'Solo', 'Add the first-run permissions', 'Apply these choices'];

it.skipIf(process.platform !== 'linux').each([['project-identity', 'set'], ['after:"phase":"committed"', 'set'], ['store:', 'kept']] as const)(
  'a guided setup lost at %s completes, says so once and then stays settled', async (killAt, storeOutcome) => {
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
      account.home = join(dirname(r.env.HOME), 'machine');
      const context = await loadConfiguredScopeContext(r.project, scopeId, { env }, 'write');
      const switched = await withScopeAudit(context, audit => new SecretStoreSwitch({ has: isRegisteredSecretStore, open: id => openRegisteredSecretStore(id, secretHostEnvironment(env, r.project, scopeId)), // as the product opens it
        selection: createInstallationSecretStoreSelection(env), custody: createInstallationSecretCustody(env), now: Date.now,
        authorize: policySecretStoreSwitchAuthorization(context.document, context.principal), audit: async event => { audit.record(event); },
        environmentReferences: target => missingEnvironmentReferenceNames(r.project, { env }, target) })
        .switch({ principal: { issuer: context.principal.issuer, subject: context.principal.subject }, scopeId, to: envStore, confirmDowngrade: true }));
      expect(switched).toMatchObject({ status: 'switched', from: SEALED, to: envStore });
      expect((await r.globalConfig()).secrets?.store).toBe(envStore);
      await expect(lstat(lock)).rejects.toMatchObject({ code: 'ENOENT' });
    }
  }, 120_000);

it.skipIf(process.platform !== 'linux')('a guided resume beside an identity published by someone else does not register it', async () => {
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
}, 120_000);

it.skipIf(process.platform !== 'linux')('a resumed setup that can trust no key store records why and names the command that opens it', async () => {
  const r = await fixture();
  expect((await r.run(['init', 'policy', '--scope', 'project', '--apply'], 'installation-identity')).code).toBeNull();
  const session = openPtySession([process.execPath, cli, 'init'], r.project, { ...r.env, TERM: 'xterm-256color' });
  try {
    await confirmGuidedPrompts(session, [...install, 'Let AI carry out work?', 'Close']);
    await session.waitFor('Installation complete.', 0, 15_000);
    expect(await session.closed).toBe(0);
    const summary = session.flat().slice(session.flat().lastIndexOf('deckent setup plan')).replace(/\s+/gu, ' ');
    expect.soft(summary).toContain('Keys: they are read from environment variables for now');
    expect.soft(summary).toContain(`deckent secret store --to ${SEALED} --scope project`);
  } finally { await session.close(); }
  expect((await observeBootstrapState(r.project)).record?.recovery).toMatchObject({ secretStoreCode: 'SECRET_STORE_TRUST_REQUIRED', steps: { secretStore: 'not-set' } });
  expect((await r.globalConfig()).secrets?.store).toBeUndefined();
}, 120_000);
