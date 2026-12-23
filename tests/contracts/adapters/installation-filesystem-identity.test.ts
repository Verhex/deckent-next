import { mkdir, mkdtemp, rename, rm, stat, statfs, symlink } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, parse } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { localInstallationBindingSource, inspectFilesystemIdentity } from '#adapters/core/installation-files/index.js';
import { resolveProductLayout, linuxMountAliases, linuxMountOverlap, linuxMountsAt, linuxDeviceNumber, readHostMetadata } from '#platform/index.js';
const nativeFault = vi.hoisted(() => ({ unavailable: false }));
vi.mock('node:module', async importOriginal => {
  const original = await importOriginal<typeof import('node:module')>();
  return { ...original, createRequire: (...args: Parameters<typeof original.createRequire>) => {
    if (nativeFault.unavailable) throw new Error('NATIVE_NOT_INSTALLED');
    return original.createRequire(...args);
  } };
});
const { assessFilesystemIdentity } = await import('#adapters/core/installation-files/internal/filesystem-identity.js');
const { nativeFilesystemIdentity } = await import('#adapters/core/local-runtime-socket/internal/filesystem-identity.js');
const root = '/srv/data root', device = '2049', inode = '131', fs = { type: 61267, fsid: '033b6aacc3f1ba86', device, inode };
const mount = '36 25 8:1 / / rw,relatime - ext4 /dev/sda1 rw\n';

it.skipIf(process.platform !== 'linux')('projects a state root through parent, direct and subtree mounts but excludes covered mounts', async () => {
  const table = mount + [
    '37 36 8:1 /home /work/parent rw - ext4 /dev/sda1 rw',
    '38 36 8:1 /home/state /work/direct rw - ext4 /dev/sda1 rw',
    '39 36 8:1 /home/state/sub /work/sub rw - ext4 /dev/sda1 rw',
    '40 36 8:1 / /work/covered rw - ext4 /dev/sda1 rw',
    '41 40 0:2 / /work/covered ro - tmpfs tmpfs ro',
  ].join('\n');
  expect((await linuxMountAliases(['/home/state'], '/work', async () => table)).sort())
    .toEqual(['/work/direct', '/work/parent/state', '/work/sub']);
});

it('uses shared longest-mount parsing and refuses every unproven or inconsistent kernel observation', () => {
  const alias = '37 36 8:1 /home /backup/copy rw - ext4 /dev/sda1 rw\n';
  for (const [mounts, copied, refused] of [
    [mount, '/backup', false], [mount, '/home', true], [mount + alias, '/backup', true],
    [mount + alias, '/backup/copy/user', true], [mount + alias, '/backup/copy/other', false],
    [mount + alias.replace('/backup/copy', '/home/user/.deckent-trust/nested'), '/backup', true],
    ['', '/backup', true],
    // Docker and snap show namespace files as mounts; a mount on demand stays listed below the disk it brought. Neither hides a folder.
    [mount + '37 36 0:4 net:[4026532001] /run/docker/netns/default rw - nsfs nsfs rw\n', '/backup', false],
    [mount + '37 36 0:50 / /home rw - autofs systemd-1 rw\n38 37 8:2 / /home rw - ext4 /dev/sda2 rw\n', '/backup', false],
    [mount + '37 36 8:2 / /home rw - ext4 /dev/sda2 rw\n38 37 8:3 / /home rw - ext4 /dev/sda3 rw\n', '/backup', true],
  ] as const) expect(linuxMountOverlap('/home/user/.deckent-trust', mounts, [copied])).toBe(refused);
  expect(linuxDeviceNumber(2049n)).toBe('8:1');
  expect(linuxMountsAt(root, `${mount}37 36 8:1 /nested /srv/data\\040root rw - ext4 /dev/sda1 rw\n`)[0]).toMatchObject({ id: '37', base: '/nested', path: root });
  for (const [text, kernel, reason] of [
    [mount, fs, null],
    ['', fs, 'mount-unavailable'],
    [mount.replace(' / / ', ' /subdir / '), fs, 'bind-mount'],
    [mount + '37 36 8:1 /nested /srv/data\\040root rw - ext4 /dev/sda1 rw\n', fs, 'bind-mount'],
    [mount + '37 36 8:1 / /mnt/wslg/distro rw - ext4 /dev/sda1 rw\n', fs, null], // full-root alias elsewhere
    [mount + '37 36 8:1 / /srv/data\\040root rw - ext4 /dev/sda1 rw\n', fs, null], // own full-root mount
    [mount + '37 36 8:2 / /srv/data\\040root rw - ext4 /dev/sdb1 rw\n', fs, 'device-mismatch'],
    [mount, { ...fs, type: 0x58465342 }, 'filesystem-mismatch'],
    [mount.replace('8:1', '8:2'), fs, 'device-mismatch'],
    [mount, { ...fs, inode: '132' }, 'location-changed'],
    [mount, { ...fs, device: '2050' }, 'location-changed'],
    [mount, { ...fs, fsid: '0000000000000000' }, 'identity-zero'],
  ] as const) {
    expect(assessFilesystemIdentity(root, device, inode, text, kernel)).toEqual(reason ? { status: 'unavailable', reason }
      : { status: 'available', identity: { kind: 'linux.ext4.statfs-fsid.v1', value: fs.fsid } });
  }
  for (const type of ['xfs', 'btrfs', 'overlay', 'tmpfs', '9p', 'drvfs', 'nfs', 'ext3']) {
    expect(assessFilesystemIdentity(root, device, inode, mount.replace('ext4', type), fs)).toEqual({ status: 'unavailable', reason: 'filesystem-unproven' });
  }
  // A different filesystem at the same path is observed under its own identity, never the older device's identity.
  expect(assessFilesystemIdentity(root, '2050', inode,
    mount + '37 36 8:2 / /srv/data\\040root rw - ext4 /dev/sdb1 rw\n', { ...fs, device: '2050', fsid: '133b6aacc3f1ba86' }))
    .toEqual({ status: 'available', identity: { kind: 'linux.ext4.statfs-fsid.v1', value: '133b6aacc3f1ba86' } });
});

it('without a loadable native module the producer is unavailable, never a subprocess fallback', async () => {
  nativeFault.unavailable = true;
  try {
    expect(nativeFilesystemIdentity(process.cwd())).toBeNull();
    if (process.platform !== 'linux') expect(await inspectFilesystemIdentity(process.cwd())).toEqual({ status: 'unavailable', reason: 'platform-unsupported' });
    else if ((await statfs(parse(process.cwd()).root)).type === 61267) {
      expect(await inspectFilesystemIdentity(parse(process.cwd()).root)).toEqual({ status: 'unavailable', reason: 'native-unavailable' });
    }
  } finally { nativeFault.unavailable = false; }
});

it.skipIf(process.platform !== 'linux')('refuses a captured directory replaced by a symlink to the same inode at another canonical path', async () => {
  const temporary = await mkdtemp(join(tmpdir(), 'deckent-fsid-swap-'));
  try {
    const root = join(temporary, 'original'), moved = join(temporary, 'moved');
    await mkdir(root);
    const info = await stat(root, { bigint: true });
    await rename(root, moved); await symlink(moved, root);
    expect(await inspectFilesystemIdentity(root, { device: String(info.dev), inode: String(info.ino) }))
      .toEqual({ status: 'unavailable', reason: 'location-changed' });
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

it('on a real ext4 host the native identity is captured and remains observation only', async context => {
  if (process.platform !== 'linux') context.skip('verify-not-run: no filesystem identity producer outside Linux');
  // The worktree is itself a sandbox bind mount; observe only filesystem metadata at the OS root, without opening an installation.
  const hostRoot = parse(process.cwd()).root;
  if ((await statfs(hostRoot)).type !== 61267) context.skip('verify-not-run: real host filesystem is not ext4; only ext4 producer proven');
  const kernel = nativeFilesystemIdentity(hostRoot);
  expect(kernel, 'native Release artifact must be built before the real-host assertion').not.toBeNull();
  // Independent host oracle (test only); production never spawns stat or reads udev.
  expect(kernel!.fsid).toBe(execFileSync('stat', ['-f', '-c', '%i', hostRoot], { encoding: 'utf8', timeout: 2000 }).trim().padStart(16, '0'));
  const actual = await inspectFilesystemIdentity(hostRoot);
  expect(actual).toEqual({ status: 'available', identity: { kind: 'linux.ext4.statfs-fsid.v1', value: kernel!.fsid } });
  const capture = await localInstallationBindingSource(resolveProductLayout({ projectRoot: hostRoot, root: hostRoot })).capture();
  expect(capture).toHaveProperty('filesystemIdentity', actual.status === 'available' ? actual.identity : null);
  // Exercise the shared bounded metadata reader as well as the fixture parser.
  await expect(readHostMetadata('/proc/self/mountinfo', 1)).rejects.toThrow('HOST_METADATA_LIMIT');
});

it.skipIf(process.platform !== 'linux')('uses visible nested mounts as independent sources and ignores descendants hidden by a later mount', async () => {
  const table = mount + [
    '45 44 8:5 /deep /state/install/child rw - ext4 /dev/sde1 rw',
    '37 36 8:2 / /state/install rw - ext4 /dev/sdb1 rw',
    '38 37 8:3 / /state/install/old rw - ext4 /dev/sdc1 rw',
    '39 36 8:3 / /work/hidden rw - ext4 /dev/sdc1 rw',
    '40 36 8:4 / /work/parent rw - ext4 /dev/sdd1 rw',
    '41 36 8:5 /deep/sub /work/partial rw - ext4 /dev/sde1 rw',
    '42 36 8:4 /new /work/direct rw - ext4 /dev/sdd1 rw',
    '43 36 8:2 / /work/covered rw - ext4 /dev/sdb1 rw',
    '44 37 8:4 /new /state/install rw - ext4 /dev/sdd1 rw',
  ].join('\n');
  expect((await linuxMountAliases(['/state'], '/work', async () => table)).sort()).toEqual(['/work/direct', '/work/parent/new', '/work/partial']);
});
