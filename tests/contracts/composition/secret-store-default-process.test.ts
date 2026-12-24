import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { applyPolicyTemplateInstallationWithSecretDefault } from '#composition/core/installation/index.js';
import { contextPolicySource, createLayoutPolicySource } from '#composition/core/policy/index.js';
import { observeBootstrapState, productResourcePath, resolveProductLayout } from '#platform/index.js';
import { PermissionModeApplication } from '#engine/index.js';
import { loadConfiguredScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { SEALED, removeProcessFixtures, temporaryRoot, fixture } from '../support/secret-default-process.js';

// The person's terminal witness is off unless a test turns it on (in-process rows only).
const witness = vi.hoisted(() => ({ allowed: false }));
vi.mock('#adapters/core/local-principal/internal/interactive.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/local-principal/internal/interactive.js')>(), attestLocalInteractiveTerminal: async () => witness.allowed }));
// The CLI children observe one synthetic disk identity (store-platform.fixture); this process reads their installation with the same one.
vi.mock('#adapters/core/installation-files/internal/filesystem-identity.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/installation-files/internal/filesystem-identity.js')>(),
  inspectFilesystemIdentity: async () => ({ status: 'available', identity: { kind: 'linux.ext4.statfs-fsid.v1', value: '0123456789abcdef' } }) }));
afterEach(async () => { witness.allowed = false; await removeProcessFixtures(); });

// SECRET-DEFAULT (owner 2026-10-08, Jev 60bdc5e6) on the governed store switch (Jev a0284b73, 0950f08e): a fresh installation on Linux/WSL/macOS
// selects the encrypted secret store through `deckent init policy --apply`; an existing installation, a replay or a config that already names a store is
// left as it is, and native Windows keeps the environment store until the OS keyring backend.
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
}, 60_000);

it.skipIf(process.platform !== 'linux')('a lost default selection is completed only over unchanged publications, and a later permission change is kept', async () => {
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
}, 90_000);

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
  const root = await temporaryRoot('deckent-secret-default-win-');
  // A Linux host capable of issuing a birth record (the mock above) must still respect the requested Windows target.
  const result = await applyPolicyTemplateInstallationWithSecretDefault(root, 'installation', { platform: 'win32', env: { USERPROFILE: root } });
  expect(result).toMatchObject({ status: 'installed', secretStore: { status: 'platform', backend: null } });
});

it.skipIf(process.platform === 'win32').each(['linux', 'wsl', 'darwin'])('platform %s refuses an existing empty directory without a trust record', async platform => {
  const root = await temporaryRoot('deckent-secret-platform-');
  const global = join(root, 'global'); await mkdir(global, { mode: 0o700 });
  const env = { HOME: root, DECKENT_GLOBAL_HOME: global, ...(platform === 'wsl' ? { WSL_DISTRO_NAME: 'test-wsl' } : {}) };
  const result = await applyPolicyTemplateInstallationWithSecretDefault(root, 'installation', { platform: platform === 'wsl' ? 'linux' : platform, env });
  expect(result).toMatchObject({ status: 'installed', secretStore: { status: 'not-set', backend: null, code: 'SECRET_STORE_TRUST_REQUIRED' } });
});
