import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, opendir, realpath, rmdir, statfs, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const CGROUP_MOUNT = '/sys/fs/cgroup';
const CGROUP2_SUPER_MAGIC = 0x63677270;
const READ_FLAGS = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;
const quantity = (value: string | undefined) => value && /^\d+$/u.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
export async function readLinuxAccounting(path: string, maxBytes: number) {
  const file = await open(path, READ_FLAGS);
  try {
    const parts: Buffer[] = [];
    let bytes = 0;
    for await (const part of file.createReadStream({ start: 0, end: maxBytes - 1, autoClose: false })) {
      const chunk = part as Buffer;
      bytes += chunk.length;
      if (bytes >= maxBytes) return null;
      parts.push(chunk);
    }
    return { text: Buffer.concat(parts).toString('utf8'), bytes };
  } finally { await file.close(); }
}
const values = (text: string | null) => new Map(text?.trim().split('\n').map(line => {
  const [key, value] = line.split(/\s+/u);
  return [key, quantity(value)] as const;
}));

async function verifiedRoot(root: string) {
  if (process.platform !== 'linux' || !root.startsWith(`${CGROUP_MOUNT}/`)) return false;
  if (await realpath(root) !== root || (await statfs(root)).type !== CGROUP2_SUPER_MAGIC) return false;
  const group = await lstat(root);
  return group.isDirectory() && group.uid === process.getuid?.();
}

/** Once under service custody, before accepting launches. Never descend into an old leaf.
 * The kernel also refuses rmdir on populated groups and groups with children. */
export async function sweepProcessCgroups(unit: string, maxBytes: number) {
  const root = await processUserServiceGroup(unit, maxBytes);
  if (!root || !await verifiedRoot(root)) return;
  let remaining = maxBytes;
  for await (const entry of await opendir(root)) {
    remaining -= Buffer.byteLength(entry.name);
    if (remaining <= 0) break;
    if (!entry.isDirectory() || !/^deckent-attempt-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(entry.name)) continue;
    const path = join(root, entry.name);
    const directory = await open(path, READ_FLAGS | constants.O_DIRECTORY).catch(() => null);
    if (!directory) continue;
    try {
      const held = await directory.stat();
      const events = await readLinuxAccounting(`/proc/self/fd/${directory.fd}/cgroup.events`, maxBytes).catch(() => null);
      const live = await lstat(path).catch(() => null);
      if (held.uid === process.getuid?.() && held.dev === live?.dev && held.ino === live.ino && values(events?.text ?? null).get('populated') === 0)
        await rmdir(path).catch(() => undefined);
    } finally { await directory.close(); }
  }
}

/** Use only the verified delegated user service's own subtree. The launch shell writes itself
 * through the inherited descriptor before it execs, keeping pid, stdio and process group. */
export async function prepareProcessCgroup(root: string, maxBytes: number) {
  let leaf: string | undefined, directory: FileHandle | undefined, membership: FileHandle | undefined;
  try {
    if (!await verifiedRoot(root)) return null;
    const candidate = join(root, `deckent-attempt-${randomUUID()}`);
    await mkdir(candidate, { mode: 0o700 }); leaf = candidate;
    directory = await open(candidate, READ_FLAGS | constants.O_DIRECTORY);
    const before = await directory.stat(), pinned = `/proc/self/fd/${directory.fd}`;
    const sameLeaf = async () => {
      const live = await lstat(candidate).catch(() => null);
      return live?.dev === before.dev && live.ino === before.ino;
    };
    if (!await sameLeaf()) throw new Error('PROCESS_CGROUP_IDENTITY');
    membership = await open(join(pinned, 'cgroup.procs'), constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const read = (name: string) => readLinuxAccounting(join(pinned, name), maxBytes).then(value => value?.text ?? null, () => null);
    return {
      membership,
      async sample(terminal: boolean) {
        if (!await sameLeaf()) return null;
        const [cpu, current, peak, events] = await Promise.all([read('cpu.stat'), read('memory.current'), read('memory.peak'), read('cgroup.events')]);
        if (!await sameLeaf() || terminal && (values(events).get('populated') !== 0 || values(await read('cgroup.events')).get('populated') !== 0)) return null;
        const ticks = values(cpu);
        return { userCpuUsec: ticks.get('user_usec') ?? null, systemCpuUsec: ticks.get('system_usec') ?? null,
          currentMemoryBytes: quantity(current?.trim()), peakMemoryBytes: quantity(peak?.trim()) };
      },
      async close() {
        await membership?.close().catch(() => undefined);
        if (await sameLeaf()) await rmdir(candidate).catch(() => undefined);
        await directory?.close().catch(() => undefined);
      },
    };
  } catch {
    await membership?.close().catch(() => undefined);
    if (directory && leaf) {
      const [held, live] = await Promise.all([directory.stat().catch(() => null), lstat(leaf).catch(() => null)]);
      if (held && live?.dev === held.dev && live.ino === held.ino) await rmdir(leaf).catch(() => undefined);
    }
    await directory?.close().catch(() => undefined);
    return null;
  }
}

/** Systemd may put the service inside a delegated subgroup. Select the verified unit component
 * in this process's unified membership, without accepting a caller-provided filesystem path. */
export async function processUserServiceGroup(unit: string, maxBytes: number) {
  try {
    const raw = (await readLinuxAccounting('/proc/self/cgroup', maxBytes))?.text;
    const membership = raw?.split('\n').find(line => line.startsWith('0::/'))?.slice(4).split('/');
    if (!membership || membership.some(part => !part || part === '.' || part === '..')) return null;
    const position = membership.lastIndexOf(unit), manager = `user@${process.getuid?.()}.service`;
    if (position < 1 || !membership.slice(0, position).includes(manager)) return null;
    const path = join(CGROUP_MOUNT, ...membership.slice(0, position + 1));
    return dirname(path) === CGROUP_MOUNT ? null : path;
  } catch { return null; }
}
