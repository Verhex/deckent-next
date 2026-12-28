import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';
import { personEnv } from './person-env.js';
import { terminalBuffers } from '../../fixtures/terminal-screen.js';
import { DECISION_CARRIED_MS } from '#surfaces/core/terminal-window/index.js';

// A program on its own controlling PTY that stays open while the test acts elsewhere (the shared DRIVER types a fixed list of steps instead).
const ROWS = 50, COLUMNS = 160;
const RELAY = String.raw`
import fcntl, json, os, pty, select, signal, struct, sys, termios
argv = json.loads(sys.argv[1])
pid, fd = pty.fork()
if pid == 0: os.execvp(argv[0], argv)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', ${ROWS}, ${COLUMNS}, 0, 0))
while True:
    ready = select.select([fd, 0], [], [])[0]
    if 0 in ready:
        keys = os.read(0, 4096)
        if not keys: break
        os.write(fd, keys)
    if fd in ready:
        try: chunk = os.read(fd, 65536)
        except OSError: break
        if not chunk: break
        os.write(1, chunk)
try: os.kill(pid, signal.SIGKILL)
except ProcessLookupError: pass
os.waitpid(pid, 0)
`;
/** `notes`: what the service behind the program reported so far; a missing text is shown with it. */
export function livePty(argv: readonly string[], cwd: string, env: NodeJS.ProcessEnv, notes: readonly unknown[] = []) {
  const child = spawn('python3', ['-c', RELAY, JSON.stringify(argv)], { cwd, env: { ...personEnv(process.env), ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = new Promise<void>(resolve => { child.once('close', () => resolve()); });
  let raw = '', mark = 0; child.stdout.setEncoding('utf8').on('data', (chunk: string) => { raw += chunk; });
  const output = () => stripVTControlCharacters(raw);
  return {
    output,
    /** What stands on the terminal now, without what was drawn over. */
    screen: () => terminalBuffers(raw, COLUMNS, ROWS).text,
    /** Waits for the text in what was drawn after the last keys. */
    async shows(text: string, timeoutMs = 40_000) {
      for (const end = Date.now() + timeoutMs; !output().slice(mark).includes(text); await sleep(50)) if (Date.now() > end) throw new Error(`waited for ${JSON.stringify(text)}${notes.length ? ` (the service reported ${JSON.stringify(notes)})` : ''}\n${output().slice(-6000)}`);
    },
    /** A `y` is a separate press: the same yes key counts again only `DECISION_CARRIED_MS` after the last one (a card that follows at once would
     * swallow it, and the journey would wait for ever). The wait starts after the card was seen, so the product has taken the earlier key by then. */
    async type(keys: string) { await sleep(keys === 'y' ? DECISION_CARRIED_MS + 100 : 500); mark = output().length; for (const key of keys) { child.stdin.write(key); await sleep(15); } },
    async close() { child.stdin.end(); await closed; },
  };
}
