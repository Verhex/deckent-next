import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import type { LocalPeerIdentity } from '#adapters/index.js';
import { personEnv } from '../../contracts/support/person-env.js';

// A real OS process with a controlling terminal. It makes no approval decision and claims no alternate identity.
const driver = String.raw`
import json, os, pty, signal, sys
pid, terminal = pty.fork()
if pid == 0:
    os.write(1, (json.dumps({'pid': os.getpid(), 'uid': os.getuid(), 'gid': os.getgid()}) + '\n').encode())
    while True: signal.pause()
try:
    # PTY reads are a byte stream: retain fragments until the readiness line is complete.
    ready = bytearray()
    while b'\n' not in ready:
        chunk = os.read(terminal, 4096)
        if not chunk: raise RuntimeError('test terminal closed before readiness')
        ready.extend(chunk)
    sys.stdout.write(ready.decode()); sys.stdout.flush()
    sys.stdin.buffer.read()
finally:
    os.kill(pid, signal.SIGTERM)
    os.waitpid(pid, 0)
    os.close(terminal)
`;
export async function startInteractivePeer() {
  // A person's terminal: the runner's AI-agent and CI markers never reach it (the service classifies the peer's launch environment).
  const child = spawn('python3', ['-c', driver], { stdio: ['pipe', 'pipe', 'pipe'], env: personEnv(process.env) });
  const connection = new AbortController(); let active = true;
  const exited = new Promise<void>(resolve => child.once('close', () => { active = false; connection.abort(); resolve(); }));
  const close = async () => { child.stdin.end(); await exited; };
  try {
    const peer = await new Promise<LocalPeerIdentity>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('test terminal readiness timeout')), 5000);
      const lines = createInterface({ input: child.stdout });
      const failed = () => { clearTimeout(timer); lines.close(); reject(new Error('test terminal unavailable')); };
      child.once('error', failed); child.once('exit', failed);
      lines.once('line', line => {
        clearTimeout(timer); lines.close(); child.removeListener('error', failed); child.removeListener('exit', failed);
        try {
          // The start time the socket listener records for an accepted peer (field 22 of /proc/<pid>/stat).
          const ready = JSON.parse(line) as { pid: number }, stat = readFileSync(`/proc/${ready.pid}/stat`, 'utf8');
          resolve({ ...ready, processStart: stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)[19]!, assurance: 'linux-so-peercred', connection: connection.signal, isConnectionActive: () => active });
        } catch (error) { reject(error); }
      });
    });
    return { peer, close };
  } catch (error) { child.kill(); await exited; throw error; }
}
