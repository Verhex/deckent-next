import { cp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as platform from '#platform/index.js';
import * as principal from '#adapters/core/local-principal/index.js';
import { attachedProjectsArrived, attachmentLifecycle, FileInstallationIdentityStore, inspectFilesystemIdentity, installationSecretRoot } from '#adapters/index.js';
import { PROJECT_VAULT } from '#engine/index.js';
import { openProjectSecrets, setProjectSecret } from '#composition/core/secrets/index.js';
import { configuredAttachmentStore, inspectSourceBeforeUpgrade, loadConfiguredInstallationIdentity, loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { applyPolicyTemplateInstallation } from '#composition/core/installation/index.js';
import { contentOf } from '../support/store-move.js';
import { BUS, storeDisks, type Disk } from '../support/store-disks.js';
import { kernelStat } from '../support/store-statfs.js';
import { ADOPT } from '../support/store-interruptions.js';
import { cli, succeed } from '../support/store-person.js';
import { attach, installation, PHRASE, storeUpgradeCase, type Project } from '../support/store-upgrade.js';

// A restart that gives the same disk another device number (btrfs, containers). Only what the kernel reports is the case's own.
const machine = vi.hoisted(() => ({ id: 'c'.repeat(32) as string | null }));
vi.mock('#surfaces/core/cli-human/index.js', async original => (await import('../support/store-cards.js')).personAtCards(await original()));
vi.mock('node:fs/promises', async original => {
  const real = (await import('../support/store-statfs.js')).withKernelStat(await original());
  return { ...real, readFile: (async (...args: Parameters<typeof real.readFile>) => {
    if (args[0] !== '/etc/machine-id') return real.readFile(...args);
    if (machine.id === null) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
    return machine.id;
  }) as typeof real.readFile };
});
storeUpgradeCase();
const disks: Awaited<ReturnType<typeof storeDisks>>[] = [];
afterEach(async () => { machine.id = 'c'.repeat(32); for (const disk of disks.splice(0)) await disk.clean(); });
const BTRFS: Disk = { type: 'btrfs', number: '0:31', base: '/@home', source: '/dev/sda', bus: BUS.ata, pool: [BUS.ata] }, EXT4: Disk = { type: 'ext4', bus: BUS.ata };
const on = async (first: Disk) => { const disk = await storeDisks(first); disks.push(disk); return disk; };
const LIST = ['secret', 'list', '--scope', 'scope'], RELOCATED = { code: 'INSTALLATION_IDENTITY_RELOCATED' };
const restart = async (disk: Awaited<ReturnType<typeof storeDisks>>) => { kernelStat.boot += 16; await disk.use({ ...BTRFS, number: `0:${31 + kernelStat.boot}` }); };
type Identity = { installationId: string; lastResolution: unknown; binding: { device: string } };
const identityFile = (p: Pick<Project, 'layout'>) => join(platform.productResourcePath(p.layout, 'installationIdentity'), 'identity.json');
const identity = async (p: Pick<Project, 'layout'>) => JSON.parse(await readFile(identityFile(p), 'utf8')) as Identity;
const context = (p: Project, access: 'read' | 'write', firstUse?: 'require') => { platform.clearConfigCache(); return loadConfiguredScopeContext(p.root, p.scope, { env: p.env, force: true }, access, undefined, undefined, firstUse); };
const rebinds = async (p: Project) => (await p.events()).filter(event => event.kind === 'installation-rebind');

describe.skipIf(process.platform !== 'linux')('a new device number of the same disk', () => {
  it('stops nothing: reads change no byte, a caller that may create nothing goes on, and the first admitted write records the number once', async () => {
    const disk = await on(BTRFS), f = await installation({ files: 'pair', ledger: 'new', disk }); await succeed(f, ADOPT);
    const before = await readFile(identityFile(f), 'utf8'), { binding: { device } } = await identity(f); await restart(disk);
    const list = await succeed(f, LIST); expect(list.cards).toEqual([]);
    expect((await context(f, 'read')).identity.installation).toMatchObject({ status: 'available', pendingDevice: true });
    expect((await context(f, 'write', 'require')).installationId).toBe((await identity(f)).installationId);
    expect(await readFile(identityFile(f), 'utf8')).toBe(before); expect(await rebinds(f)).toEqual([]);
    await context(f, 'write'); const after = await identity(f);
    expect(after).toMatchObject({ installationId: (JSON.parse(before) as Identity).installationId, lastResolution: null }); expect(after.binding.device).not.toBe(device);
    expect((await rebinds(f)).map(event => [event['class'], event['phase'], event['changedFields']])).toEqual([['device-only', 'intent', ['device']], ['device-only', 'succeeded', ['device']]]);
    await context(f, 'write'); expect(await rebinds(f)).toHaveLength(2); expect((await context(f, 'read')).identity.installation).not.toHaveProperty('pendingDevice');
    expect(await (await f.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE);
  }, 60_000);
  it('a service starts by itself after it, and the boot command that names the repair still works', async () => {
    const disk = await on(BTRFS), f = await installation({ files: 'pair', ledger: 'new', disk }); await succeed(f, ADOPT);
    await restart(disk); const service = await f.start(); await succeed(f, ['secret', 'set', 'GOAL', '--main', '--scope', 'scope'], { value: 'reached' });
    expect(await (await f.open()).get('GOAL')).toBe('reached'); await f.stop(service);
    await restart(disk); await succeed(f, ['init', 'identity', '--keep']); expect((await context(f, 'read')).identity.installation).not.toHaveProperty('pendingDevice');
  }, 60_000);
  it('with an attached project: both read before anything is recorded, each first write repairs its own records, and the attachment stays', async () => {
    const disk = await on(BTRFS), f = await installation({ files: 'pair', ledger: 'new', disk }), p = await attach(f); await succeed(f, ADOPT);
    const before = await readFile(identityFile(f), 'utf8'); await restart(disk);
    expect((await context(p, 'read')).installationId).toBe((await identity(f)).installationId); expect((await context(f, 'read')).installationId).toBe((await identity(f)).installationId);
    await succeed(p, ['secret', 'list', '--scope', 'attached']); expect(await readFile(identityFile(f), 'utf8')).toBe(before);
    // A start records nothing; the first write in the source's own scope records identity and registration together.
    const own = await f.start(), attached = await p.start(); expect(await readFile(identityFile(f), 'utf8')).toBe(before); await context(f, 'write'); expect((await identity(f)).binding.device).not.toBe((JSON.parse(before) as Identity).binding.device);
    await f.stop(own); await p.stop(attached); await restart(disk);
    // The attached project may be the first to write as well.
    await context(p, 'write'); await context(f, 'write'); expect((await context(f, 'read')).identity.installation).not.toHaveProperty('pendingDevice'); expect((await context(p, 'read')).projectId).toBeTruthy();
  }, 90_000);
  it.each(['another machine', 'a copy', 'no machine identity', 'another filesystem'] as const)('still stops for %s', async what => {
    const disk = await on(what === 'another filesystem' ? EXT4 : BTRFS), f = await installation({ files: 'pair', ledger: 'new', disk });
    if (what === 'another machine') machine.id = 'd'.repeat(32);
    if (what === 'no machine identity') machine.id = null;
    if (what === 'a copy') { await rename(f.data, f.data + '-original'); await cp(f.data + '-original', f.data, { recursive: true }); await rm(f.data + '-original', { recursive: true }); }
    if (what === 'another filesystem') await disk.use({ ...EXT4, fsid: 'aaaaaaaaaaaaaaaa' }); else await restart(disk);
    const before = await readFile(identityFile(f), 'utf8');
    for (const access of ['read', 'write'] as const) await expect(context(f, access)).rejects.toMatchObject(RELOCATED);
    expect((await cli(f, LIST)).text).toContain(RELOCATED.code); expect(await readFile(identityFile(f), 'utf8')).toBe(before);
  }, 60_000);
  it.each(['machine', 'weak'] as const)('a project vault recorded under the former number stays closed to readers and writers with a %s identity, and nothing in it changes', async strength => {
    if (strength === 'weak') machine.id = null;
    const disk = await on(BTRFS), f = await installation({ files: 'pair', ledger: 'new', disk }), options = { env: f.env }, human = { attest: async () => true }, closed = { code: 'SECRET_PROJECT_VAULT_OWNER_UNOBSERVABLE' };
    if (strength === 'machine') await succeed(f, ADOPT);
    await setProjectSecret(f.root, 'scope', 'OWN', 'own-value', options, human);
    const parent = join(installationSecretRoot(f.env)!, PROJECT_VAULT.directory), [vault] = await readdir(parent), path = join(parent, vault!, PROJECT_VAULT.projectFile);
    // The former number as the vault's own record keeps it. That record names no machine, so today's proof of one says nothing about the former one.
    const record = JSON.parse(await readFile(path, 'utf8')) as { anchor: { binding: { device: string }; repository: { device: string } | null } };
    record.anchor.binding.device += '7'; if (record.anchor.repository) record.anchor.repository.device += '7'; await writeFile(path, JSON.stringify(record)); const before = await contentOf(join(parent, vault!));
    await expect(openProjectSecrets(await context(f, 'read'), options).then(async found => found?.store?.get('OWN'))).rejects.toMatchObject(closed);
    await expect(setProjectSecret(f.root, 'scope', 'OWN', 'next', options, human)).rejects.toMatchObject(closed);
    expect(await contentOf(join(parent, vault!))).toEqual(before);
  }, 60_000);
  // A stopped repair left the older identity record, which cannot tell two disks apart, beside a source registration that names the disk itself.
  const halfRepaired = async () => {
    vi.spyOn(principal, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
    const disk = await on(EXT4), f = await installation({ files: 'pair', ledger: 'new', disk }), options = { env: f.env, force: true }; await attach(f);
    const store = configuredAttachmentStore(await platform.loadConfig(f.root, options), options), registration = (await store.registration())!, seen = await inspectFilesystemIdentity(f.data);
    if (seen.status !== 'available') throw new Error(seen.reason);
    await store.hold(() => store.writeJoined(registration, { ...registration, schemaVersion: 3, source: { ...registration.source, location: { ...registration.source.location, filesystemIdentity: seen.identity } } }));
    const saved = await identity(f) as Identity & { binding: Record<string, string> }, { machineDigest, canonicalRoot, inode, device } = saved.binding;
    await writeFile(identityFile(f), JSON.stringify({ ...saved, binding: { schemaVersion: 1, machineDigest, canonicalRoot, inode, device } }));
    const renumber = async (fsid?: string) => { kernelStat.boot += 16; await disk.use({ ...EXT4, number: platform.linuxDeviceNumber((await stat(f.data, { bigint: true })).dev), ...fsid ? { fsid } : {} }); };
    return { f, options, store, registration, disk: seen.identity, renumber };
  };
  it.each([['the same disk', 'in force'], ['another disk', RELOCATED.code], ['an unreadable registration', 'PROJECT_ATTACHMENT_INVALID']] as const)('%s under a new number: every use of the identity answers alike', async (which, answer) => {
    const { f, options, store, renumber } = await halfRepaired(), installer = await import('#composition/core/installation/internal/apply.js');
    // The fixture's own files are not an installer's, so `init policy` ends at them once the identity is admitted: as before the new number.
    const initPolicy = () => applyPolicyTemplateInstallation(f.root, 'scope', options).then(() => 'in force', (error: { code?: string }) => error.code ?? String(error)), usual = await initPolicy(); await renumber(which === 'another disk' ? 'aaaaaaaaaaaaaaaa' : undefined);
    if (which === 'an unreadable registration') await writeFile(platform.productResourcePath(store.global, 'installationRegistration'), '{}');
    const before = await contentOf(f.data, f.global), config = await platform.loadConfig(f.root, options), uses = {
      'direct read': () => loadConfiguredInstallationIdentity(f.root, options), 'service start': async () => f.stop(await f.start()), installer: () => installer.assertConfiguredInstallationIdentity(f.root, false, options),
      'installer preflight': async () => { const own = new FileInstallationIdentityStore(f.layout, 2000, undefined, config.installation); await (installer.admitInstallationWrite?.(own, store) ?? own.admitWrite()); },
      backup: () => attachmentLifecycle(config, options).identityId(), 'source read for a move': () => inspectSourceBeforeUpgrade(f.root, 'scope', principal.readLocalOsIdentity(), options), 'scoped read': () => context(f, 'read'), 'scoped write': () => context(f, 'write', 'require') }, answers: Record<string, string> = {};
    for (const [name, use] of Object.entries(uses)) answers[name] = await use().then(() => 'in force', (error: { code?: string }) => error.code ?? String(error));
    expect(answers).toEqual(Object.fromEntries(Object.keys(uses).map(name => [name, answer])));
    expect(await initPolicy()).toBe(answer === 'in force' ? usual : answer); if (answer !== 'in force') expect(await contentOf(f.data, f.global)).toEqual(before);
  }, 90_000);
  it('an attached project that is recorded with its disk arrived only on that disk', async () => {
    const { registration, disk, renumber } = await halfRepaired(), [entry] = registration.entries;
    const arrived = () => attachedProjectsArrived({ ...registration, entries: [{ ...entry!, attachment: { ...entry!.attachment, location: { ...entry!.attachment.location, filesystemIdentity: disk } } }] } as never);
    await renumber(); expect(await arrived()).toBe(true); await renumber('aaaaaaaaaaaaaaaa'); expect(await arrived()).toBe(false);
  }, 60_000);
  it('a binding without a machine identity still stops for the number alone', async () => {
    machine.id = null; const disk = await on(BTRFS), f = await installation({ files: 'pair', ledger: 'new', disk }); await restart(disk);
    await expect(context(f, 'read')).rejects.toMatchObject(RELOCATED);
  });
});
