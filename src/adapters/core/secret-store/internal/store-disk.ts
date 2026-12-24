import { lstat, readdir, readlink, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { PersonalCustodyError } from '#engine/index.js';
import { linuxMountStack, readHostMetadata } from '#platform/index.js';
import { inspectFilesystemIdentity } from '#adapters/core/installation-files/index.js';
import { custodyDigest, observeLocalBacking } from './personal-host.js';
import { PERSONAL_CUSTODY_REGISTRY as registry } from './personal-registry.js';

/** What deckent can say about the disk under one folder of the shared encrypted store. A disk seen to be remote is a refusal, never a value.
 * `proven`: a known filesystem identity on a known local device. Otherwise the disk is only not recognized, and a person decides.
 * `identity`: the filesystem's own identity, where one survives a restart (Linux ext4). */
type StoreDisk = Readonly<{ identity: string | null; proven: boolean }>;
const unobserved = () => new PersonalCustodyError('unknown-locality');
export const readMounts = () => readHostMetadata('/proc/self/mountinfo', registry.hostMaxBytes).catch(() => { throw unobserved(); });
/** A device whose own name says so, also where sysfs cannot be read. A name a person gave (`/dev/mapper/...`) says nothing. */
const remoteNames = new RegExp(`^/dev/(?:${registry.remoteDeviceNames.join('|')})$`, 'u'), remoteName = (source: string) => remoteNames.test(source);
const remoteType = (type?: string) => !!type && registry.remoteFilesystems.some(name => type.startsWith(name));

/** The disks under several folders at one moment. Folders of the same mounts share one search for remote parts; nothing is kept for the next look. */
export async function observeStoreDisks(paths: readonly string[], mounts: string, sys = '/sys'): Promise<StoreDisk[]> {
  const searched = new Map<string, Promise<boolean>>(), disks: StoreDisk[] = [];
  const remote = (path: string) => {
    const mount = JSON.stringify(linuxMountStack(path, mounts)), known = searched.get(mount) ?? seenRemote(path, mounts, sys);
    searched.set(mount, known); return known;
  };
  for (const path of paths) disks.push(await observeStoreDisk(path, sys, remote));
  return disks;
}

async function observeStoreDisk(path: string, sys: string, remote: (path: string) => Promise<boolean>): Promise<StoreDisk> {
  // Asked first and over every device: one remote part decides, whatever else is unknown.
  if (await remote(path)) throw new PersonalCustodyError('remote-store');
  const { dev } = await lstat(path), fs = await inspectFilesystemIdentity(path);
  // The place moved while it was read, or could not be read at all. That is no statement about the disk.
  if (fs.status !== 'available' && ['platform-unsupported', 'mount-unavailable', 'location-changed'].includes(fs.reason)) throw unobserved();
  const local = await observeLocalBacking(path, dev, sys).then(() => true, (error: unknown) => {
    if (error instanceof PersonalCustodyError && error.reason === 'unknown-locality') return false;
    throw error;
  });
  return { identity: fs.status === 'available' ? custodyDigest(fs.identity) : null, proven: fs.status === 'available' && local };
}

/** Whether an inode number of this folder's filesystem survives a restart. ext4, xfs and btrfs keep it on disk; overlay may change it even while
 * mounted (kernel documentation, overlayfs "Inode properties"). A device number is never kept: btrfs and overlay take a new one with each mount. */
export function keepsInodes(path: string, mounts: string): boolean {
  const type = linuxMountStack(path, mounts).filter(row => row.type !== 'autofs').at(-1)?.type;
  return !!type && Object.hasOwn(registry.filesystemTypes, type);
}

/** Positive evidence only. What cannot be read stays "not recognized". */
async function seenRemote(path: string, mounts: string, sys: string, depth = 0): Promise<boolean> {
  const stack = linuxMountStack(path, mounts);
  if (stack.some(row => remoteType(row.type))) return true;
  for (const row of stack) {
    const nodes = [join(sys, 'dev/block', row.device ?? '')];
    // btrfs and other filesystems with an anonymous device number name their device only as the mount source.
    if (row.source.startsWith('/dev/')) {
      const source = await realpath(row.source).catch(() => row.source), name = basename(source);
      // Where the name is a link that leads somewhere, only the device it leads to counts.
      if (remoteName(source)) return true;
      nodes.push(join(sys, 'class/block', name));
      if (row.type === 'btrfs') nodes.push(...await poolDevices(sys, name));
    }
    for (const node of nodes) if (await remoteDevice(node, mounts, sys, new Set(), depth)) return true;
  }
  return false;
}
/** Every device of the btrfs filesystem that `name` belongs to. */
async function poolDevices(sys: string, name: string): Promise<string[]> {
  for (const id of await names(join(sys, 'fs/btrfs'))) {
    const devices = join(sys, 'fs/btrfs', id, 'devices'), members = await names(devices);
    if (members.includes(name)) return members.map(member => join(devices, member));
  }
  return [];
}
const names = (path: string) => readdir(path).catch(() => [] as string[]);
const text = (path: string) => readHostMetadata(path, registry.metadataMaxBytes).then(value => value.trim(), () => null);
async function remoteDevice(node: string, mounts: string, sys: string, seen: Set<string>, depth: number): Promise<boolean> {
  const device = await realpath(node).catch(() => null);
  // Past the bound nothing more was seen, so the disk stays not recognized.
  if (!device || seen.has(device) || seen.size >= registry.deviceMaxDepth ** 2 || depth >= registry.deviceMaxDepth) return false;
  seen.add(device);
  if (registry.remoteDevicePatterns.some(part => device.toLowerCase().includes(part))) return true;
  if (/iscsi|fabrics|network/su.test(await readlink(join(device, 'device', 'subsystem')).catch(() => ''))) return true;
  if (device.includes('/nvme') && await remoteController(device)) return true;
  // An image file is as remote as the folder it lies in.
  const image = await text(join(device, 'loop/backing_file'));
  if (image && await seenRemote(image, mounts, sys, depth + 1)) return true;
  const below = (await names(join(device, 'slaves'))).map(slave => join(device, 'slaves', slave));
  if (await lstat(join(device, 'partition')).then(() => true, () => false)) below.push(dirname(device));
  for (const next of below) if (await remoteDevice(next, mounts, sys, seen, depth)) return true;
  return false;
}
/** A multipath NVMe disk hangs below its subsystem, which lists its controllers. */
async function remoteController(device: string): Promise<boolean> {
  for (let parent = device; dirname(parent) !== parent; parent = dirname(parent)) {
    const controllers = [parent, ...(await names(parent)).filter(name => /^nvme\d+$/u.test(name)).map(name => join(parent, name))];
    for (const controller of controllers) if (registry.remoteTransports.includes(await text(join(controller, 'transport')) ?? '')) return true;
    if (!parent.includes('/nvme')) return false;
  }
  return false;
}
