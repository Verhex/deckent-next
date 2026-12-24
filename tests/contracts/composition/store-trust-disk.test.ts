import { readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as adapters from '#adapters/index.js';
import * as platform from '#platform/index.js';
import { storeReviewText } from '#surfaces/core/cli-kit/index.js';
import { cli, succeed, untilStarted } from '../support/store-person.js';
import { BUS, storeDisks, type Disk } from '../support/store-disks.js';
import { ADOPT, EMPTY, stateOf } from '../support/store-interruptions.js';
import { crash } from '../support/store-crash.js';
import { contentOf, identityFile, REPLACED } from '../support/store-move.js';
import { reviewStore } from '#composition/core/model-connect/index.js';
import { kernelStat } from '../support/store-statfs.js';
import { installation, PHRASE, refusal, storeUpgradeCase, type Project } from '../support/store-upgrade.js';

// The shared encrypted store on a disk that deckent does not recognize (owner decision 360): one person decision at a terminal opens it. A disk
// seen to be remote never opens. Mountinfo, sysfs, statfs and device numbers are the case's own; every rule above them is the product's.
const machine = vi.hoisted(() => ({ missing: false, links: {} as Record<string, string> }));
vi.mock('#surfaces/core/cli-human/index.js', async original => (await import('../support/store-cards.js')).personAtCards(await original()));
vi.mock('node:fs/promises', async original => {
  const real = (await import('../support/store-crash.js')).interruptible((await import('../support/store-statfs.js')).withKernelStat(await original()));
  return { ...real, readFile: (async (...args: Parameters<typeof real.readFile>) => {
    if (args[0] === '/etc/machine-id' && machine.missing) throw Object.assign(new Error('absent'), { code: 'ENOENT' });
    return real.readFile(...args);
  }) as typeof real.readFile, realpath: (async (path: string) => machine.links[path] ?? real.realpath(path)) as typeof real.realpath };
});
storeUpgradeCase();
const disks: Awaited<ReturnType<typeof storeDisks>>[] = [];
afterEach(async () => { machine.missing = false; machine.links = {}; Object.assign(crash, { within: null, at: Infinity, count: 0 }); for (const disk of disks.splice(0)) await disk.clean(); });
const on = async (first: Disk) => { const disk = await storeDisks(first); disks.push(disk); return disk; };
const LIST = ['secret', 'list', '--scope', 'scope'], ANON = '0:31';
type Signed = { disk: string | null; weak?: true; owners: { disk: string | null; weak?: true }[] };
const signed = async (f: Parameters<typeof stateOf>[0]) => await stateOf(f) as unknown as Signed;
const LOCAL: Record<string, Disk> = {
  'ext4 on SATA': { type: 'ext4', bus: BUS.ata }, 'ext4 on local NVMe': { type: 'ext4', bus: BUS.nvme, transport: 'pcie' }, 'ext4 in an encrypted volume on SATA': { type: 'ext4', bus: BUS.crypt, slaves: [BUS.ata] },
};
const UNPROVEN: Record<string, Disk> = {
  'btrfs subvolume': { type: 'btrfs', number: ANON, base: '/@home', source: '/dev/sda', bus: BUS.ata, pool: [BUS.ata] }, 'btrfs without a visible device': { type: 'btrfs', number: ANON, base: '/@home' },
  xfs: { type: 'xfs', bus: BUS.ata }, 'ext4 on virtio': { type: 'ext4', bus: BUS.virtio }, 'xfs on virtio': { type: 'xfs', bus: BUS.virtio }, 'ext4 on an SD card': { type: 'ext4', bus: BUS.mmc },
  'ext4 on USB': { type: 'ext4', bus: BUS.usb }, 'ext4 on Xen': { type: 'ext4', bus: BUS.xen }, 'ext4 in a local image file': { type: 'ext4', bus: BUS.loop, image: '/srv/image' }, 'container layer': { type: 'overlay', number: '0:52' },
  'Docker volume': { type: 'ext4', bus: BUS.ata, base: '/var/lib/docker/volumes/deckent/_data' }, 'ext4 mounted on demand': { type: 'ext4', bus: BUS.ata, under: 'autofs' }, 'device without sysfs': { type: 'ext4' }, 'volume a person named like one, without sysfs': { type: 'ext4', source: '/dev/mapper/nbd0-data' }, 'device nbdata without sysfs': { type: 'ext4', source: '/dev/nbdata1' },
  // A name a person gave that only starts like a network device.
  ...Object.fromEntries(['nbd0-data', 'rbd1-local', 'drbd2-backup', 'nbd/data', 'rbd/data', 'nbd0p1x', 'drbd/data', 'etherd/data'].map(name => [`${name} without sysfs`, { type: 'ext4', source: '/dev/' + name }])),
};
const REMOTE: Record<string, Disk> = {
  nfs: { type: 'nfs', number: '0:60' }, nfs4: { type: 'nfs4', number: '0:60' }, 'folder of an NFS mount': { type: 'nfs4', number: '0:60', base: '/export/home' }, 'nfs mounted on demand': { type: 'nfs4', number: '0:60', under: 'autofs' },
  cifs: { type: 'cifs', number: '0:60' }, smb3: { type: 'smb3', number: '0:60' }, '9p': { type: '9p', number: '0:60', source: 'C:\\134' }, drvfs: { type: 'drvfs', number: '0:60' }, sshfs: { type: 'fuse.sshfs', number: '0:60' }, fuseblk: { type: 'fuseblk', number: '0:60' },
  virtiofs: { type: 'virtiofs', number: '0:60' }, ceph: { type: 'ceph', number: '0:60' }, iscsi: { type: 'ext4', bus: BUS.iscsi }, rbd: { type: 'xfs', bus: BUS.rbd }, nbd: { type: 'ext4', bus: BUS.nbd },
  'NVMe over TCP': { type: 'ext4', bus: BUS.fabrics, transport: 'tcp' }, 'multipath NVMe over RDMA': { type: 'ext4', bus: BUS.multipath, transport: 'rdma' }, 'Fibre Channel': { type: 'ext4', bus: BUS.fibre },
  'nbd without sysfs': { type: 'ext4', source: '/dev/nbd0' }, 'nbd partition without sysfs': { type: 'ext4', source: '/dev/nbd0p1' }, 'rbd without sysfs': { type: 'ext4', source: '/dev/rbd0' }, 'mapped rbd image without sysfs': { type: 'ext4', source: '/dev/rbd/pool/image' },
  'drbd without sysfs': { type: 'ext4', source: '/dev/drbd1' }, 'AoE without sysfs': { type: 'ext4', source: '/dev/etherd/e0.1' },
  ...Object.fromEntries(['nbd15', 'rnbd0', 'rnbd0p2', 'rbd0p1', 'rbd/pool/image-part1', 'rbd/pool/namespace/image', 'drbd1p1', 'drbd/by-res/r0/0', 'drbd/by-disk/sda1', 'etherd/e0.1p1'].map(name => [`${name} without sysfs`, { type: 'ext4', source: '/dev/' + name }])),
  'encrypted volume with one iSCSI part': { type: 'ext4', bus: BUS.crypt, slaves: [BUS.virtio, BUS.iscsi] }, 'btrfs over a local and an iSCSI disk': { type: 'btrfs', number: ANON, base: '/@home', source: '/dev/sda', bus: BUS.ata, pool: [BUS.ata, BUS.iscsi] },
};
/** The text a person reads for a refusal, in both languages. */
const words = (error: unknown) => (['en', 'tr'] as const).map(locale => (error as platform.DeckentError).localize!(locale).message);
const refusedWith = async (work: Promise<unknown>, reason: string, about = reason) => { const error = await work.then(() => null, (failure: unknown) => failure); expect(error, about).toMatchObject(refusal(reason)); return words(error); };
const key = async (p: Project) => (await p.open()).get('BACKUP_PASSPHRASE');

describe.skipIf(process.platform !== 'linux')('the encrypted store of beta.2.2 on a disk', () => {
  it.each(Object.entries(LOCAL))('%s is recognized: the card and the record name no weaker check', async (_, disk) => {
    const f = await installation({ files: 'pair', ledger: 'new', disk: await on(disk) });
    expect(await f.review()).toBe('accepted'); expect(f.seen.at(-1)).toMatchObject({ upgrade: true, weak: false }); expect(await key(f)).toBe(PHRASE);
    const state = await signed(f); expect([state.weak, state.owners[0]!.weak]).toEqual([null, undefined]); expect(state.disk).not.toBeNull();
    expect(JSON.stringify(f.seen.map(review => storeReviewText(review, 'en')))).not.toContain('does not recognize');
  });
  it.each(Object.entries(UNPROVEN))('%s is not recognized: one card opens it and the signed record says so', async (_, disk) => {
    const f = await installation({ files: 'pair', ledger: 'new', disk: await on(disk) });
    await expect(key(f)).rejects.toMatchObject(refusal('unadopted'));
    expect(await f.review()).toBe('accepted'); expect(f.seen).toHaveLength(1); expect(f.seen[0]).toMatchObject({ upgrade: true, weak: true, weakened: false });
    expect(storeReviewText(f.seen[0]!, 'en').warning).toContain('deckent does not recognize the disk'); expect(storeReviewText(f.seen[0]!, 'tr').warning).toContain('bulunduğu diski tanımıyor');
    expect(await key(f)).toBe(PHRASE); expect(await signed(f)).toMatchObject({ weak: true, owners: [{ weak: true }] }); expect(await f.review()).toBe('current');
  });
  it('a device name that is a link says nothing itself: the device it leads to decides', async () => {
    machine.links = { '/dev/rbd/pool/image': '/dev/sda1', '/dev/disk/by-label/data': '/dev/nbd0p1' };
    const disk = await on({ type: 'ext4', source: '/dev/rbd/pool/image' }), f = await installation({ files: 'pair', ledger: 'new', disk });
    expect(await f.review()).toBe('accepted'); expect(await key(f)).toBe(PHRASE);
    await disk.use({ type: 'ext4', source: '/dev/disk/by-label/data' }); await refusedWith(key(f), 'remote-store');
  });
  it.each(['ext4', 'another filesystem'])('a disk seen to be remote (%s) is refused under every folder and for every decision, and nothing changes', async kind => {
    // A network filesystem never has an identity to read, so the installation's own one is made without it.
    const local = UNPROVEN[kind === 'ext4' ? 'ext4 on virtio' : 'btrfs subvolume']!, disk = await on(local), f = await installation({ files: 'pair', ledger: 'new', disk });
    for (const [name, remote] of Object.entries(REMOTE).filter(([, row]) => (row.type === 'ext4') === (kind === 'ext4'))) {
      await disk.use(remote);
      for (const intent of ['selected', 'switch', 'start-empty'] as const) for (const text of await refusedWith(f.review(true, intent), 'remote-store', name)) expect(text, name).toMatch(/network or shared storage|ağ depolamasında/u);
    }
    for (const folder of ['data', 'global', 'machine']) {
      await disk.use(local, { [folder]: REMOTE[kind === 'ext4' ? 'iscsi' : 'nfs4']! }); await refusedWith(f.review(), 'remote-store', folder);
    }
    expect(f.seen).toEqual([]); await expect(readFile(f.journal)).rejects.toMatchObject({ code: 'ENOENT' });
    await disk.use(local); expect(await f.review()).toBe('accepted');
    // An adopted store closes as soon as its disk is seen to be remote.
    await disk.use(REMOTE[kind === 'ext4' ? 'iscsi' : 'rbd']!); await refusedWith(key(f), 'remote-store'); await disk.use(local); expect(await key(f)).toBe(PHRASE);
  });
  it.each([['btrfs subvolume', 'before-upgrade'], ['xfs', 'before-upgrade'], ['ext4 on virtio', 'before-upgrade']] as const)('an upgrade on %s reaches a running service through the named command, and doctor shows the weaker check', async (name, backup) => {
    const f = await installation({ files: 'pair', ledger: 'old', backup, disk: await on(UNPROVEN[name]!) });
    const { service, walked } = await untilStarted(f); expect(walked).toEqual(['secret store adopt']); await succeed(f, LIST); await f.stop(service);
    for (const [language, text] of [['en', 'on a disk deckent does not recognize'], ['tr', "deckent'in tanımadığı bir diskte açık"]] as const) expect((await cli(f, ['doctor', '--lang', language])).text).toContain(text);
    expect((await cli(f, ['doctor', '--json'])).text).toContain('"weakDisk":true');
  }, 120_000);
  it('only a person at a terminal may allow it', async () => {
    const f = await installation({ files: 'pair', ledger: 'new', disk: await on(UNPROVEN['ext4 on virtio']!) }), witness = { code: 'AUTHORITY_WITNESS_REQUIRED' };
    vi.mocked(adapters.attestLocalInteractiveTerminal).mockResolvedValue(false); await expect(f.review()).rejects.toMatchObject(witness);
    vi.mocked(adapters.attestLocalInteractiveTerminal).mockResolvedValue(true);
    vi.mocked(platform.automationMarker).mockReturnValue('CLAUDECODE'); await expect(f.review()).rejects.toMatchObject(witness); vi.mocked(platform.automationMarker).mockReturnValue(null);
    await expect(adapters.withMcpPrincipal(() => f.review())).rejects.toMatchObject(witness);
    expect((await cli(f, [...ADOPT, '--yes'])).exit).not.toBe(0); expect(await f.review(false)).toBe('cancelled');
    await expect(readFile(f.journal)).rejects.toMatchObject({ code: 'ENOENT' }); await expect(key(f)).rejects.toMatchObject(refusal('unadopted'));
  });
  it('a store without files starts empty, one with a lost record starts again, and a store with a sign-in binding is adopted', async () => {
    const empty = await installation({ files: 'none', ledger: 'new', disk: await on(UNPROVEN['container layer']!) });
    await succeed(empty, ADOPT); await (await empty.open()).set('NEW', 'value'); expect(await (await empty.open()).get('NEW')).toBe('value');
    await writeFile(empty.journal, '{}'); await refusedWith((await empty.open()).get('NEW'), 'binding-changed'); await succeed(empty, EMPTY);
    expect(await signed(empty)).toMatchObject({ weak: true }); expect(await (await empty.open()).listNames()).toEqual([]);
    const bound = await installation({ files: 'pair', ledger: 'new', disk: await on(UNPROVEN['ext4 on virtio']!) });
    await writeFile(join(bound.global, 'personal-store-binding.v1.json'), '{}\n', { mode: 0o600 }); expect(await bound.review()).toBe('accepted'); expect(await key(bound)).toBe(PHRASE);
  }, 60_000);
  it('moving to the store and joining it ask for the same weaker check', async () => {
    const f = await installation({ files: 'pair', ledger: 'new', store: 'core.secret-store.env@1', disk: await on(UNPROVEN['btrfs subvolume']!) }), service = await f.start();
    await succeed(f, ['secret', 'store', '--to', 'core.secret-store.encrypted-file@1', '--scope', 'scope']); expect(await signed(f)).toMatchObject({ weak: true }); expect(await key(f)).toBe(PHRASE); await f.stop(service);
    const second = await installation({ files: 'pair', ledger: 'new', beside: f }); await expect(key(second)).rejects.toMatchObject(refusal('other-owner'));
    expect(await second.review()).toBe('accepted'); expect(second.seen.at(-1)).toMatchObject({ weak: true, weakened: false }); expect(await key(second)).toBe(PHRASE);
    expect((await signed(f)).owners).toMatchObject([{ weak: true }, { weak: true }]);
  }, 60_000);
  it('without a machine identity no confirmation opens it', async () => {
    const f = await installation({ files: 'pair', ledger: 'new', disk: await on(UNPROVEN['container layer']!) }); machine.missing = true;
    await expect(f.review()).rejects.toBeInstanceOf(platform.DeckentError); expect(f.seen).toEqual([]);
  });
});
describe.skipIf(process.platform !== 'linux')('an adopted store whose disk is seen differently later', () => {
  it.each(['btrfs subvolume', 'container layer'])('%s: a new device number after a restart needs no decision about the store', async name => {
    const disk = await on(UNPROVEN[name]!), f = await installation({ files: 'pair', ledger: 'new', disk }); expect(await f.review()).toBe('accepted');
    const before = await readFile(f.journal, 'utf8'); kernelStat.boot = 16; await disk.use({ ...UNPROVEN[name]!, number: '0:47' });
    // The installation goes on by itself as well; the command beta.2.2 named still works and touches no key.
    await succeed(f, LIST); await succeed(f, ['init', 'identity', '--keep']);
    expect(await key(f)).toBe(PHRASE); expect(await f.review()).toBe('current'); expect(await readFile(f.journal, 'utf8')).toBe(before);
    await (await f.open()).set('LATER', 'value'); expect(await (await f.open()).get('LATER')).toBe('value');
  });
  it.each(['btrfs subvolume', 'container layer'])('%s: a new device number changes no outcome of an interrupted key change, and old, changed or half content stays refused', async kind => {
    const f = await installation({ files: 'pair', ledger: 'new', disk: await on(UNPROVEN[kind]!) }), sealed = join(f.global, 'secrets.sealed.json'), key = join(f.global, 'secrets.key');
    expect(await f.review()).toBe('accepted'); await (await f.open()).set('LATER', 'old'); const stale = await readFile(sealed), outcomes: string[] = [];
    const within = (path: string) => path.startsWith(f.global) || path.startsWith(f.machine);
    for (let at = 0, cut = true; cut; at++) {
      const store = await f.open(), was = await store.get('LATER'); Object.assign(crash, { within, at, count: 0 });
      cut = await store.set('LATER', 'new-' + at).then(() => false, () => true); Object.assign(crash, { within: null, at: Infinity });
      kernelStat.boot += 16; await succeed(f, ['init', 'identity', '--keep']);
      const now = await (await f.open()).get('LATER'); outcomes.push(now === was ? 'before' : 'after'); expect(await (await f.open()).get('BACKUP_PASSPHRASE')).toBe(PHRASE);
    }
    expect(outcomes.join(' ')).toMatch(/^(before )+(after ?)+$/u);
    const files = [await readFile(sealed), await readFile(key)] as const, closed = async () => { await expect((await f.open()).get('LATER')).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' }); await writeFile(sealed, files[0]); await writeFile(key, files[1]); };
    await writeFile(sealed, stale); await closed(); await writeFile(sealed, '{}'); await closed(); await unlink(key); await closed();
  }, 90_000);
  it('a recognized disk that is not recognized any more closes the store until a person decides, and only for unchanged content', async () => {
    const disk = await on(LOCAL['ext4 on SATA']!), f = await installation({ files: 'pair', ledger: 'new', disk }), second = await installation({ files: 'none', ledger: 'new', beside: f });
    expect(await f.review()).toBe('accepted'); expect(await second.review()).toBe('accepted'); const before = await readFile(f.journal, 'utf8'), sealed = join(f.global, 'secrets.sealed.json'), content = await readFile(sealed);
    await disk.use(UNPROVEN['ext4 on virtio']!);
    const [en, tr] = await refusedWith(key(f), 'weak-disk'); expect(en).toContain('deckent secret store adopt --scope scope'); expect(tr).toContain('deckent secret store adopt --scope scope'); expect(en).not.toContain('start-empty');
    await refusedWith(f.review(true, 'start-empty'), 'weak-disk'); await refusedWith(key(second), 'weak-disk');
    vi.mocked(platform.automationMarker).mockReturnValue('CLAUDECODE'); await expect(f.review()).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' }); vi.mocked(platform.automationMarker).mockReturnValue(null);
    expect(await f.review(false)).toBe('cancelled'); expect(f.seen.at(-1)).toMatchObject({ weak: true, weakened: true, others: [second.root === f.root ? '' : expect.any(String)] }); expect(await readFile(f.journal, 'utf8')).toBe(before);
    expect(storeReviewText(f.seen.at(-1)!, 'en').title).toContain('Go on with this encrypted store'); expect(storeReviewText(f.seen.at(-1)!, 'tr').title).toContain('devam edilsin mi');
    // Changed content stays refused, whatever a person would confirm; another disk is a move, which the person confirms as one.
    await writeFile(sealed, Buffer.concat([content, Buffer.from('\n')])); await refusedWith(f.review(), 'binding-changed'); await writeFile(sealed, content);
    await disk.use({ ...UNPROVEN['ext4 on virtio']!, fsid: 'aaaaaaaaaaaaaaaa' }); expect(await f.review(false)).toBe('cancelled'); expect(f.seen.at(-1)).toMatchObject({ move: true, weak: true }); await disk.use(UNPROVEN['ext4 on virtio']!);
    expect((await succeed(f, ADOPT)).cards).toEqual(['Go on with this encrypted store on a disk deckent does not recognize?']);
    expect(await key(f)).toBe(PHRASE); expect(await signed(f)).toMatchObject({ weak: true });
    // Each installation decides for the disk under its own folder.
    await refusedWith(key(second), 'weak-disk'); expect(await second.review()).toBe('accepted'); expect(await key(second)).toBe(PHRASE); expect(await key(f)).toBe(PHRASE);
    await disk.use(LOCAL['ext4 on SATA']!); expect(await key(f)).toBe(PHRASE); expect((await cli(f, ['doctor', '--json'])).text).not.toContain('weakDisk');
  }, 60_000);
  // The installation's own identity knows an ext4 disk, which the disk seen now cannot show: the one card keeps the identity as well, and says so.
  const unverified = async () => {
    const disk = await on(LOCAL['ext4 on SATA']!), f = await installation({ files: 'pair', ledger: 'new', disk }); expect(await f.review()).toBe('accepted');
    await disk.use({ type: 'xfs', bus: BUS.ata }); const told = await cli(f, LIST); expect(told.text).toContain('INSTALLATION_IDENTITY_RELOCATED'); return f;
  };
  it('the card for an unrecognized disk also says that it keeps the identity: declining changes nothing, confirming does both', async () => {
    const f = await unverified(), files = async () => [await readFile(identityFile(f), 'utf8'), await readFile(f.journal, 'utf8')], before = await files();
    expect(await f.review(false)).toBe('cancelled'); expect(f.seen.at(-1)).toMatchObject({ weakened: true, identity: true, move: false }); expect(await files()).toEqual(before);
    for (const [locale, words] of [['en', 'keeps its identity here'], ['tr', 'kurulumun kimliğini burada korur']] as const) {
      const card = storeReviewText(f.seen.at(-1)!, locale); expect(card.warning).toContain(words); expect(card.guide.join(' ')).toContain(f.data);
    }
    let body = ''; expect((await succeed(f, ADOPT, { card: (_title, shown) => { body = shown; return 'apply'; } })).cards).toEqual(['Go on with this encrypted store on a disk deckent does not recognize?']);
    expect(body).toContain('keeps its identity here'); expect(body).toContain(`Former place of this installation: ${f.data}, on this computer`); expect(await key(f)).toBe(PHRASE); expect(await signed(f)).toMatchObject({ weak: true });
    expect((await f.events()).filter(event => ['installation-rebind', 'store-trust'].includes(event.kind)).slice(-3)).toMatchObject([{ kind: 'installation-rebind', phase: 'intent' }, { kind: 'installation-rebind', phase: 'succeeded' }, { kind: 'store-trust', action: 'join' }]);
  }, 60_000);
  it.each(Object.keys(REPLACED))('that card serves only what it showed: %s put back with the same content writes nothing', async what => {
    const f = await unverified(), all = () => contentOf(f.data, f.global, f.machine); let before: unknown;
    await expect(reviewStore(f.root, 'scope', { env: f.env }, async review => { expect(review).toMatchObject({ weakened: true, identity: true }); await REPLACED[what]!(f); before = await all(); return true; })).rejects.toBeInstanceOf(platform.DeckentError);
    expect(before).toBeDefined(); expect(await all()).toEqual(before);
  }, 60_000);
  it('a disk that changes while the card is open voids the confirmation', async () => {
    const disk = await on(LOCAL['ext4 on SATA']!), f = await installation({ files: 'pair', ledger: 'new', disk });
    const { reviewStore } = await import('#composition/core/model-connect/index.js');
    await expect(reviewStore(f.root, 'scope', { env: f.env }, async review => { expect(review.weak).toBe(false); await disk.use(UNPROVEN['ext4 on virtio']!); return true; })).rejects.toMatchObject({ code: 'SECRET_STORE_TRUST_REQUIRED' });
    await expect(readFile(f.journal)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
