import fs, { closeSync, constants, fstatSync, openSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

export function marker(path: string) {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error; }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.nlink !== 1 || (stat.mode & 0o077) || stat.size > 256) throw new Error();
    return readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
}

/** Linux observation only. Admission always takes the kernel guard and recounts under metadata.
 * Match the whole device/inode pair, never a recorded PID or a slot filename alone. */
export function lockTable() {
  try { return fs.readFileSync('/proc/locks', 'utf8'); } catch { return null; }
}
function writers(table: string) {
  const held = new Set<string>();
  for (const line of table.split('\n')) {
    const match = /^\d+: FLOCK\s+ADVISORY\s+WRITE\s+-?\d+\s+([\da-f]+):([\da-f]+):(\d+) /u.exec(line);
    if (match) held.add([parseInt(match[1]!, 16), parseInt(match[2]!, 16), match[3]].join(':'));
  }
  return (file: string, intent = false) => {
    const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (!stat?.isFile()) return false;
    if (intent && (Number(stat.uid) !== process.getuid?.() || stat.nlink !== 1n || (stat.mode & 0o777n) !== 0o600n)) return false;
    const major = (stat.dev >> 8n & 0xfffn) | (stat.dev >> 32n & ~0xfffn);
    const minor = (stat.dev & 255n) | (stat.dev >> 12n & ~255n);
    return held.has([major, minor, stat.ino].join(':'));
  };
}
export function loginOccupancy(path: string, localKey?: string) {
  const dir = dirname(path), prefix = basename(path) + '.', names = readdirSync(dir).filter(name => name.startsWith(prefix));
  const table = lockTable();
  if (table === null) return { execution: 0, pending: false, exclusive: false, terminationUnconfirmed: false, unobservable: true };
  const locked = writers(table);
  let execution = 0, pending = false, terminationUnconfirmed = false;
  for (const name of names) {
    const suffix = name.slice(prefix.length), file = join(dir, name);
    if (/^intent-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(suffix) && locked(file, true)) pending = true;
    if (!suffix.startsWith('use-') || !locked(file)) continue;
    if (suffix.endsWith('.termination-unconfirmed')) terminationUnconfirmed = true;
    if (localKey) {
      try {
        const bytes = marker(file);
        if (bytes && JSON.parse(bytes).resourceKey === localKey) continue;
      } catch { /* A changing or unreadable live slot still counts. */ }
    }
    execution++;
  }
  return { execution, pending, exclusive: locked(path + '.guard'), terminationUnconfirmed };
}
export const timedLoginWait = (path: string) => readdirSync(dirname(path)).some(name =>
  name.startsWith(basename(path) + '.wait-v1-') && Number(name.split('-').at(-2)) > Date.now());
