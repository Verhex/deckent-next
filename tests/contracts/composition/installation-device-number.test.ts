import { cp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as platform from '#platform/index.js';
import { installationSecretRoot } from '#adapters/index.js';
import { PROJECT_VAULT } from '#engine/index.js';
import { openProjectSecrets, setProjectSecret } from '#composition/core/secrets/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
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
  it.each([['machine', 'opens'], ['weak', 'stays closed']] as const)('a project vault recorded under the former number: with a %s identity it %s, and its record is not rewritten', async strength => {
    if (strength === 'weak') machine.id = null;
    const disk = await on(BTRFS), f = await installation({ files: 'pair', ledger: 'new', disk }), options = { env: f.env }, human = { attest: async () => true };
    if (strength === 'machine') await succeed(f, ADOPT);
    await setProjectSecret(f.root, 'scope', 'OWN', 'own-value', options, human);
    const parent = join(installationSecretRoot(f.env)!, PROJECT_VAULT.directory), [vault] = await readdir(parent), path = join(parent, vault!, PROJECT_VAULT.projectFile);
    // The former number as the vault's own record keeps it; the installation itself is in force.
    const record = JSON.parse(await readFile(path, 'utf8')) as { anchor: { binding: { device: string }; repository: { device: string } | null } };
    record.anchor.binding.device += '7'; if (record.anchor.repository) record.anchor.repository.device += '7'; await writeFile(path, JSON.stringify(record)); const before = await readFile(path, 'utf8');
    const opened = openProjectSecrets(await context(f, 'read'), options).then(async found => found?.store?.get('OWN'));
    if (strength === 'machine') { expect(await opened).toBe('own-value'); await setProjectSecret(f.root, 'scope', 'OWN', 'next', options, human); }
    else await expect(opened).rejects.toMatchObject({ code: 'SECRET_PROJECT_VAULT_OWNER_UNOBSERVABLE' });
    expect(await readFile(path, 'utf8')).toBe(before);
  }, 60_000);
  it('a binding without a machine identity still stops for the number alone', async () => {
    machine.id = null; const disk = await on(BTRFS), f = await installation({ files: 'pair', ledger: 'new', disk }); await restart(disk);
    await expect(context(f, 'read')).rejects.toMatchObject(RELOCATED);
  });
});
