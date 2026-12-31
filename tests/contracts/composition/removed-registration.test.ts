import { cp, rename, mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { FileInstallationIdentityStore, localProjectAttachmentPorts, readAttachmentBootstrapConfig } from '#adapters/index.js';
import { applyPolicyTemplateInstallation } from '#composition/core/installation/index.js';
import { configuredAttachmentStore, inspectConfiguredInstallationSource, loadConfiguredScopeContext, resolveConfiguredInstallationIdentity } from '#composition/core/scoped-request/index.js';
import { applyConfiguredUninstall, previewConfiguredUninstall } from '#composition/core/installation/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { ProjectAttachmentApplication } from '#engine/index.js';
import { clearConfigCache, productResourcePath } from '#platform/index.js';

const witness = vi.hoisted(() => ({ allowed: false }));
vi.mock('#adapters/core/local-principal/internal/interactive.js', async importOriginal => ({
  ...await importOriginal<typeof import('#adapters/core/local-principal/internal/interactive.js')>(), attestLocalInteractiveTerminal: async () => witness.allowed }));
const roots: string[] = [];
afterEach(async () => {
  witness.allowed = false;
  vi.unstubAllEnvs(); clearConfigCache();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
/** Installation A, registered as the source, and an empty folder B. The person's witness has its own tests; here it is given. */
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-removed-registration-')); roots.push(root);
  const a = join(root, 'A'), b = join(root, 'B'), options = { env: { HOME: join(root, 'home'), DECKENT_GLOBAL_HOME: join(root, 'global') } };
  for (const folder of [a, b]) await mkdir(folder, { mode: 0o700 });
  await applyPolicyTemplateInstallation(a, 'source', options);
  const make = async (target: string) => {
    const config = await readAttachmentBootstrapConfig(target, options), store = configuredAttachmentStore(config, options);
    return { store, app: new ProjectAttachmentApplication({ store, ...localProjectAttachmentPorts(config, options, store), authorize: async () => {},
      source: (from, scope, actor) => inspectConfiguredInstallationSource(from, scope, actor, options),
      install: (attachment, identity) => applyPolicyTemplateInstallation(target, attachment.scopeId, options, { attachment, identity }) }) };
  };
  const selected = await make(a);
  await selected.app.register(a, 'source', (await selected.app.registrationPreview(a, 'source')).planDigest);
  return { root, a, b, options, make, selected };
}

it.skipIf(process.platform !== 'linux').each([2, 3] as const)('another installation registers in place of a removed v%s record; a live or foreign record stays, and a project of the old one gains nothing', async version => {
  const f = await fixture(), path = productResourcePath(f.selected.store.global, 'installationRegistration'), c = join(f.root, 'C'), d = join(f.root, 'D');
  for (const [key, value] of Object.entries(f.options.env)) vi.stubEnv(key, value);
  for (const root of [c, d]) await mkdir(root, { mode: 0o700 });
  await applyPolicyTemplateInstallation(c, 'other', f.options);
  const target = await f.make(f.b), attached = await target.app.apply('target', (await target.app.preview('target')).planDigest, randomUUID()), other = (await f.make(c)).app;
  if (version === 3) await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), schemaVersion: 3 }));
  const reserved = async (root: string, scope: string) => { const { productLayout } = await loadComposedConfig(root, f.options), { source } = await inspectConfiguredInstallationSource(root, scope, record.source.owner, f.options);
    return { installationId: source.installationId, projectId: source.projectId, source: productResourcePath(productLayout, 'installationIdentity'), targetDigest: await f.selected.store.registrationTarget() } as never; };
  const refused = async () => { const bytes = await readFile(path); await expect(other.registrationPreview(c, 'other')).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' }); expect(await readFile(path)).toEqual(bytes); };
  await refused(); await target.app.detach(attached.attachment.projectId); await refused();
  await f.selected.app.unregister();
  const removed = await readFile(path), record = JSON.parse(removed.toString('utf8')); expect(record).toMatchObject({ schemaVersion: version, unregistered: true });
  for (const change of [{ source: { ...record.source, owner: { ...record.source.owner, subject: 'somebody-else' } } }, { entries: [{ ...record.entries[0], state: 'pending' }] }]) {
    await writeFile(path, JSON.stringify({ ...record, ...change })); await refused(); }
  await writeFile(path, JSON.stringify({ ...record, schemaVersion: 4 })); await expect(other.registrationPreview(c, 'other')).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_NEWER_RECORD' });
  await writeFile(path, removed);
  const { registerFreshInstallation } = await import('../../../src/composition/core/installation/internal/attachment.js');
  expect(await registerFreshInstallation(c, 'other', f.options, await reserved(c, 'other'))).toEqual({ status: 'kept' }); expect(await readFile(path)).toEqual(removed); // a record with project history waits for the person
  // The plan is for the record it was shown over, also when that changes under the lock.
  const plan = await other.registrationPreview(c, 'other');
  expect(plan.dropsProjects).toEqual([f.b]); // named on the card: it still has its own attachment record
  // A project folder that is not there now is named too: it may be on a disk that comes back.
  await rename(f.b, `${f.b}-away`); expect((await other.registrationPreview(c, 'other').finally(() => rename(`${f.b}-away`, f.b))).dropsProjects).toEqual([f.b]);
  // An empty folder that stands there instead (the mount point of a disk that is not connected) is not the project either.
  await rename(f.b, `${f.b}-away`); await mkdir(f.b, { mode: 0o700 });
  expect((await other.registrationPreview(c, 'other').finally(async () => { await rmdir(f.b); await rename(`${f.b}-away`, f.b); })).dropsProjects).toEqual([f.b]);
  // A project record that comes back while the card is open was not in the answer: nothing is written without a new card.
  const reference = productResourcePath(target.store.layout, 'projectAttachment');
  await rename(reference, `${reference}-away`); const without = await other.registrationPreview(c, 'other').finally(() => rename(`${reference}-away`, reference)); expect(without).not.toHaveProperty('dropsProjects');
  await expect(other.register(c, 'other', without.planDigest)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' }); expect(await readFile(path)).toEqual(removed);
  await writeFile(path, JSON.stringify({ ...record, registrationId: randomUUID(), entries: [] })); await expect(other.register(c, 'other', plan.planDigest)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
  await writeFile(path, removed);
  const held = f.selected.store, stale = (await held.registration())!; await writeFile(path, `${removed.toString('utf8')}\n`);
  await expect(held.hold(() => held.replaceRemoved(stale, { ...stale, schemaVersion: 1, registrationId: randomUUID(), entries: [], unregistered: undefined } as never))).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
  await writeFile(path, removed);
  // Bound to the folder the person was shown, like every first registration.
  await expect(other.register(c, 'other', plan.planDigest, undefined, 'f'.repeat(64))).rejects.toMatchObject({ code: 'INSTALLATION_REGISTRATION_TARGET_CHANGED' }); expect(await readFile(path)).toEqual(removed);
  const next = await other.register(c, 'other', plan.planDigest, undefined, await held.registrationTarget());
  expect(next).toEqual({ schemaVersion: 1, registrationId: expect.any(String), source: plan.source, entries: [] }); expect(next!.registrationId).not.toBe(record.registrationId);
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(next); clearConfigCache();
  // The detached project still names the old registration: no context, no attachment, no lifecycle under the new one.
  await expect(loadConfiguredScopeContext(f.b, 'target', f.options, 'read')).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_DENIED' });
  await expect((await f.make(f.b)).app.preview('target')).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_INVALID' });
  await expect(previewConfiguredUninstall(f.b, { schemaVersion: 2, tier: 'all', force: false, disableUnit: false }, f.options)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
  await expect(f.selected.app.registrationPreview(f.a, 'source')).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_CHANGED' });
  const fresh = (await f.make(d)).app; expect(await fresh.apply('new', (await fresh.preview('new')).planDigest, randomUUID())).toMatchObject({ status: 'attached', attachment: { registrationId: next!.registrationId } });
});

it.skipIf(process.platform !== 'linux')('a project uninstalled with deckent is not named and attaches to the new source; setup itself reactivates nothing', async () => {
  const f = await fixture(), c = join(f.root, 'C'), path = productResourcePath(f.selected.store.global, 'installationRegistration');
  for (const [key, value] of Object.entries(f.options.env)) vi.stubEnv(key, value);
  await mkdir(c, { mode: 0o700 }); await applyPolicyTemplateInstallation(c, 'other', f.options);
  const target = await f.make(f.b), other = (await f.make(c)).app;
  await target.app.apply('target', (await target.app.preview('target')).planDigest, randomUUID());
  const plan = await previewConfiguredUninstall(f.b, { schemaVersion: 2, tier: 'all', force: false, disableUnit: false }, f.options);
  for (const key of [...(await loadComposedConfig(f.b, f.options)).cli.agentEnvironment, 'CI']) vi.stubEnv(key, undefined);
  witness.allowed = true;
  expect(await applyConfiguredUninstall(f.b, { schemaVersion: 2, commandId: 'remove-attached', planDigest: plan.planDigest },
    { backupPassphrase: async () => 'fixture-only-passphrase', confirm: async () => true }, f.options)).toMatchObject({ status: 'completed' });
  clearConfigCache(); await f.selected.app.unregister();
  const record = JSON.parse(await readFile(path, 'utf8')); expect(record.entries).toMatchObject([{ state: 'revoked' }]);
  // The automatic registration: not over project history, not over this installation's own removed record, also when that is from another place.
  const shown = await other.registrationPreview(c, 'other'), folder = await f.selected.store.registrationTarget(); expect(shown).not.toHaveProperty('dropsProjects');
  expect(await other.register(c, 'other', shown.planDigest, folder)).toBeNull();
  const own = { ...record, entries: [], source: { ...shown.source, location: { ...shown.source.location, inode: `${shown.source.location.inode}1` } } };
  for (const source of [shown.source, own.source]) {
    const bytes = JSON.stringify({ ...own, source }); await writeFile(path, bytes);
    expect(await other.register(c, 'other', (await other.registrationPreview(c, 'other')).planDigest, folder)).toBeNull(); expect(await readFile(path, 'utf8')).toBe(bytes);
  }
  await writeFile(path, JSON.stringify(record));
  const next = await other.register(c, 'other', shown.planDigest); clearConfigCache();
  const again = (await f.make(f.b)).app;
  expect(await again.apply('target', (await again.preview('target')).planDigest, randomUUID())).toMatchObject({ status: 'attached', attachment: { registrationId: next!.registrationId } });
}, 60_000);

it.skipIf(process.platform !== 'linux')('a new identity is refused in a moved source that lists projects, until it is unregistered; a copy beside the registered original takes one', async () => {
  const f = await fixture(), path = productResourcePath(f.selected.store.global, 'installationRegistration'), copy = join(f.root, 'copy'), moved = join(f.root, 'moved');
  const identity = (root: string) => join(root, '.deckent/installation-identity/identity.json'), idOf = async (root: string) => (JSON.parse(await readFile(identity(root), 'utf8')) as { installationId: string }).installationId;
  const target = await f.make(f.b), attached = await target.app.apply('target', (await target.app.preview('target')).planDigest, randomUUID());
  const original = await idOf(f.a), registered = await readFile(path);
  await cp(f.a, copy, { recursive: true, preserveTimestamps: true }); clearConfigCache();
  expect(await resolveConfiguredInstallationIdentity(copy, 'new', f.options)).toMatchObject({ choice: 'new', previousInstallationId: original });
  expect(await idOf(copy)).not.toBe(original); expect(await idOf(f.a)).toBe(original); expect(await readFile(path)).toEqual(registered);
  await rename(f.a, moved); clearConfigCache();
  const refused = async () => { const bytes = await readFile(identity(moved)); clearConfigCache();
    await expect(resolveConfiguredInstallationIdentity(moved, 'new', f.options)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_SOURCE_REGISTERED', params: { identityChoice: 'new', sourceScope: 'source' } });
    expect(await readFile(identity(moved))).toEqual(bytes); };
  await refused(); await mkdir(f.a, { mode: 0o700 }); await refused(); // another folder at the old path is not the original
  const source = (await f.make(moved)).app; await source.detach(attached.attachment.projectId); await refused(); // a detached project can still be restored
  await source.unregister(); clearConfigCache();
  expect(await resolveConfiguredInstallationIdentity(moved, 'new', f.options)).toMatchObject({ choice: 'new', previousInstallationId: original });
});

it.skipIf(process.platform !== 'linux')('a copy takes no new identity while the place of the registered original holds another disk', async () => {
  const f = await fixture(), path = productResourcePath(f.selected.store.global, 'installationRegistration'), copy = join(f.root, 'copy'), file = '.deckent/installation-identity/identity.json';
  const target = await f.make(f.b); await target.app.apply('target', (await target.app.preview('target')).planDigest, randomUUID());
  await cp(f.a, copy, { recursive: true, preserveTimestamps: true });
  // The original has another device number and an identity record from before the disk's own identity was kept: only the registration knows that disk.
  const { binding, ...identity } = JSON.parse(await readFile(join(f.a, file), 'utf8'));
  await writeFile(join(f.a, file), JSON.stringify({ ...identity, binding: { ...binding, schemaVersion: 2, device: `${binding.device}1`, filesystemIdentity: undefined } }));
  const record = JSON.parse(await readFile(path, 'utf8')), before = await readFile(join(copy, file)), disk = (value: string) => ({ kind: 'linux.ext4.statfs-fsid.v1' as const, value });
  const registeredOn = async (value: string) => { await writeFile(path, JSON.stringify({ ...record, schemaVersion: 3, source: { ...record.source, location: { ...record.source.location, filesystemIdentity: disk(value) } } })); clearConfigCache(); };
  const filesystem = await import('#adapters/core/installation-files/internal/filesystem-identity.js');
  const spy = vi.spyOn(filesystem, 'inspectFilesystemIdentity').mockResolvedValue({ status: 'available', identity: disk('a'.repeat(16)) });
  try {
    await registeredOn('f'.repeat(16)); const config = await readAttachmentBootstrapConfig(f.a, f.options);
    expect(await new FileInstallationIdentityStore(config.productLayout, undefined, undefined, config.installation).read()).toMatchObject({ status: 'available', pendingDevice: true });
    await expect(resolveConfiguredInstallationIdentity(copy, 'new', f.options)).rejects.toMatchObject({ code: 'PROJECT_ATTACHMENT_SOURCE_REGISTERED' });
    expect(await readFile(join(copy, file))).toEqual(before);
    await registeredOn('a'.repeat(16)); expect(await resolveConfiguredInstallationIdentity(copy, 'new', f.options)).toMatchObject({ choice: 'new' }); // the same disk after a restart
  } finally { spy.mockRestore(); }
});
