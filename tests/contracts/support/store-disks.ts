import { lstatSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { vi } from 'vitest';
import * as socket from '#adapters/core/local-runtime-socket/index.js';
import * as platform from '#platform/index.js';
import { kernelStat } from './store-statfs.js';

/** One mounted disk as the kernel shows it. `bus`: the sysfs path of its device (absent: none is visible). `number`: its device number in mountinfo
 * (absent: the real one of the folder). `under`: a filesystem mounted at the same place before it. `pool`: every device of a btrfs filesystem. */
export type Disk = Readonly<{ type: string; bus?: string; base?: string; number?: string; source?: string; under?: string; pool?: readonly string[]; slaves?: readonly string[];
  transport?: string; image?: string; fsid?: string }>;
const PCI = 'devices/pci0000:00/0000:00:1f.0/', TYPES: Readonly<Record<string, number>> = { ext4: 61267, xfs: 1481003842, btrfs: 2435016766, overlay: 2035054128 };
export const BUS = { ata: PCI + 'ata1/host0/target0:0:0/0:0:0:0/block/sda', nvme: PCI + 'nvme/nvme0/nvme0n1', virtio: PCI + 'virtio1/block/vda', mmc: 'devices/platform/fe320000.mmc/mmc_host/mmc0/mmc0:0001/block/mmcblk0',
  usb: PCI + 'usb1/1-1/1-1:1.0/host6/target6:0:0/6:0:0:0/block/sdb', xen: 'devices/vbd-51712/block/xvda', loop: 'devices/virtual/block/loop0', crypt: 'devices/virtual/block/dm-0',
  iscsi: 'devices/platform/host3/session1/target3:0:0/3:0:0:0/block/sdc', rbd: 'devices/rbd/0/block/rbd0', nbd: 'devices/virtual/block/nbd0', fabrics: 'devices/virtual/nvme-fabrics/ctl/nvme1/nvme1n1',
  multipath: 'devices/virtual/nvme-subsystem/nvme-subsys1/nvme1n1', fibre: PCI + 'host7/rport-7:0-0/target7:0:0/7:0:0:1/block/sdd' } as const;

const real = platform.readHostMetadata;
/** A case's installation, store and trust folders lie under one base folder, mounted here as a disk of its own. Only what the kernel reports is
 * replaced: mountinfo, sysfs, statfs and the filesystem id. The rules, the decision and the signed record are the product's. */
export async function storeDisks(first: Disk) {
  const sys = await mkdtemp(join(tmpdir(), 'deckent-sysfs-'));
  let base = '', mounts = '';
  vi.spyOn(platform, 'readHostMetadata').mockImplementation(async (path, limit) => path === '/proc/self/mountinfo' && mounts ? mounts : real(path, limit));
  const link = async (target: string, path: string) => { await mkdir(dirname(path), { recursive: true }); await rm(path, { force: true }); await symlink(target, path); };
  const device = async (bus: string, disk: Partial<Disk> = {}): Promise<string> => {
    const path = join(sys, bus); for (const part of ['slaves', 'device']) await mkdir(join(path, part), { recursive: true });
    await mkdir(join(sys, 'bus/block'), { recursive: true }); await link(join(sys, 'bus/block'), join(path, 'device/subsystem'));
    if (disk.transport) await writeFile(join(dirname(path), 'transport'), disk.transport + '\n');
    if (disk.image) { await mkdir(join(path, 'loop'), { recursive: true }); await writeFile(join(path, 'loop/backing_file'), disk.image + '\n'); }
    for (const slave of disk.slaves ?? []) await link(await device(slave), join(path, 'slaves', basename(slave)));
    return path;
  };
  /** Mounts `disk` at the base folder in place of what was there, and `inside` at folders below it. */
  const use = async (disk: Disk, inside: Readonly<Record<string, Disk>> = {}) => {
    const { dev } = lstatSync(base, { bigint: true }), rows = ['20 1 8:240 / / rw - ext4 /dev/sdz rw', '21 20 0:4 net:[4026532001] /run/docker/netns/default rw - nsfs nsfs rw'];
    // Nothing of the disk that was here before stays visible.
    for (const part of ['fs', 'dev', 'class']) await rm(join(sys, part), { recursive: true, force: true });
    let id = 30;
    for (const [path, row] of Object.entries({ '': disk, ...inside })) {
      const at = path ? join(base, path) : base, number = row.number ?? platform.linuxDeviceNumber(dev);
      if (row.under) rows.push(`${id++} 20 0:77 / ${at} rw - ${row.under} systemd-1 rw`);
      rows.push(`${id++} 20 ${number} ${row.base ?? '/'} ${at} rw,relatime shared:1 - ${row.type} ${row.source ?? row.type} rw`);
      if (!row.bus) continue;
      await link(await device(row.bus, row), row.number?.startsWith('0:') ? join(sys, 'class/block', basename(row.source ?? row.bus)) : join(sys, 'dev/block', number));
      for (const member of row.pool ?? []) await link(await device(member), join(sys, 'fs/btrfs/6f1c0a52-0000-4000-8000-000000000001/devices', basename(member)));
    }
    mounts = rows.join('\n') + '\n'; kernelStat.type = TYPES[disk.type] ?? 1;
    vi.spyOn(socket, 'nativeFilesystemIdentity').mockImplementation(path => {
      const info = lstatSync(path, { bigint: true });
      return { type: kernelStat.type!, fsid: disk.fsid ?? '033b6aacc3f1ba86', device: String(info.dev + BigInt(kernelStat.boot)), inode: String(info.ino) };
    });
    platform.clearConfigCache();
  };
  return { sys, use, place: async (at: string) => { base = at; await use(first); }, clean: async () => { Object.assign(kernelStat, { type: null, boot: 0 }); await rm(sys, { recursive: true, force: true }); } };
}
export type StoreDisks = Awaited<ReturnType<typeof storeDisks>>;
