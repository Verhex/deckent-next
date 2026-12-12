import { open, readFile, readlink, stat } from 'node:fs/promises';
import LAUNCH from './launch-evidence.json' with { type: 'json' };
import { localPrincipalSurface } from './channel.js';

/** Service-held process evidence, never a client TTY flag. Both input and output must use its controlling terminal. A desktop app started from a
 * shell has one too, so a request carrying the `desktop` label is never terminal evidence, for any process. */
export async function captureLocalInteractiveTerminal(pid = process.pid, uid = process.getuid?.() ?? -1): Promise<{ processStart: string; terminal: string } | null> {
  if (process.platform !== 'linux' || !Number.isSafeInteger(pid) || pid < 1 || localPrincipalSurface() === 'desktop') return null;
  try {
    const base = `/proc/${pid}`;
    const [before, owner, input, output, inDevice, outDevice] = await Promise.all([
      readFile(`${base}/stat`, 'utf8'), stat(base), readlink(`${base}/fd/0`), readlink(`${base}/fd/1`), stat(`${base}/fd/0`), stat(`${base}/fd/1`),
    ]);
    const fields = before.slice(before.lastIndexOf(')') + 2).trim().split(/\s+/);
    const after = await readFile(`${base}/stat`, 'utf8');
    const current = after.slice(after.lastIndexOf(')') + 2).trim().split(/\s+/);
    const valid = owner.uid === uid && fields[4] !== '0' && fields[19] !== undefined && fields[19] === current[19]
      && fields[4] === current[4] && !['Z', 'X', 'x'].includes(current[0] ?? '')
      && /^\/dev\/(?:pts\/\d+|tty\d+)$/.test(input) && input === output
      && inDevice.isCharacterDevice() && outDevice.isCharacterDevice()
      && inDevice.rdev === outDevice.rdev && BigInt(inDevice.rdev) === BigInt(fields[4] ?? 0);
    return valid ? { processStart: fields[19]!, terminal: `${fields[3]}:${fields[4]}:${input}` } : null;
  } catch { return null; }
}

export async function attestLocalInteractiveTerminal(pid = process.pid, uid = process.getuid?.() ?? -1): Promise<boolean> { return await captureLocalInteractiveTerminal(pid, uid) !== null; }

/** The connecting peer's launch class: an agent or CI marker, none, or no complete evidence (never a person then). */
export type LocalPeerLaunch = 'agent' | 'ci' | 'unmarked' | 'unavailable';
/**
 * Owner Answer 205: classifies the peer's LAUNCH environment (`/proc/<pid>/environ`, NUL-separated), read between two equal terminal
 * observations of the same process (service UID, start time, controlling TTY, stdin/stdout device) on a connection live before and after.
 * The read is complete or `unavailable`: its bound is the kernel's ceiling on an exec'd argument plus environment area, 3/4 of _STK_LIM
 * (execve(2)). `mark` is the caller's marker rule (`automationMarker` with the K3 floor): each name is asked with a placeholder value, and
 * only a marker name is asked again with its value; any marked occurrence counts and an agent outranks CI. No other value leaves this
 * function, and the environment is never returned, logged, hashed or stored. `unmarked` includes the terminal witness.
 */
export async function classifyLocalPeerLaunch(peer: Readonly<{ pid: number; uid: number; isConnectionActive?: () => boolean; processStart?: string }>,
  mark: (entry: Readonly<Record<string, string>>) => 'agent' | 'ci' | null): Promise<LocalPeerLaunch> {
  // The service's own UID only (the listener admits no other); a peer without a live-connection handle is no evidence. Any throw is no evidence.
  const live = () => peer.uid === process.getuid?.() && peer.isConnectionActive?.() === true;
  let environ: Buffer | null = null;
  try {
    const before = live() ? await captureLocalInteractiveTerminal(peer.pid, peer.uid) : null;
    environ = before ? await readLaunchEnvironment(peer.pid) : null;
    const after = environ && live() ? await captureLocalInteractiveTerminal(peer.pid, peer.uid) : null;
    // The process the listener accepted (its start time then), unchanged across the read; a frame without its final NUL is incomplete.
    if (!environ || !after || after.processStart !== before?.processStart || before.processStart !== peer.processStart || after.terminal !== before.terminal || !live()
      || environ.length > 0 && environ[environ.length - 1] !== 0) return 'unavailable';
    let found: 'agent' | 'ci' | null = null;
    for (let start = 0; start < environ.length && found !== 'agent';) {
      const stop = environ.indexOf(0, start), equals = start + environ.subarray(start, stop).indexOf(0x3d);
      // Only a name that can mark (asked with a placeholder value) has its value decoded, as UTF-8 like Node's own environment; an undecodable value is no evidence.
      const name = equals > start ? environ.toString('latin1', start, equals) : '';
      if (name && mark({ [name]: '1' })) found = mark({ [name]: STRICT_UTF8.decode(environ.subarray(equals + 1, stop)) }) ?? found;
      start = stop + 1;
    }
    return found ?? 'unmarked';
  } catch { return 'unavailable'; } finally { environ?.fill(0); }
}
// A leading U+FEFF is kept (Node's environment keeps it), so a value marks the peer exactly when it marks in-process.
const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
async function readLaunchEnvironment(pid: number): Promise<Buffer | null> {
  const chunks: Buffer[] = []; let total = 0;
  try {
    const handle = await open(`/proc/${pid}/environ`, 'r');
    try {
      for (;;) {
        const chunk = Buffer.alloc(LAUNCH.readChunkBytes), { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
        if (!bytesRead) break;
        chunks.push(chunk.subarray(0, bytesRead)); total += bytesRead;
        if (total > LAUNCH.environmentMaxBytes) return null;
      }
    } finally { await handle.close(); }
    return Buffer.concat(chunks, total);
  } catch { return null; } finally { for (const chunk of chunks) chunk.fill(0); }
}
