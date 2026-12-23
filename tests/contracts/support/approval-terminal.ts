import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { ErrorRegistry, resolveProductLayout } from '#platform/index.js';
import { runtimeSocketLocation } from '#adapters/index.js';
import { isRuntimeServiceGlobalFolderOperation, RUNTIME_SERVICE_SCHEMA_VERSION, type RuntimeServiceOperation } from '#engine/index.js';
import { withGlobalFolder } from './global-folder.js';
import { personEnv } from './person-env.js';

// A PTY belongs to the child, not the test runner. Piped input/output variants retain the controlling TTY.
const DRIVER = String.raw`
import json, os, pty, re, select, sys, time
argv, mode = json.loads(sys.argv[1]), sys.argv[2]
answer = sys.argv[4] if len(sys.argv) > 4 else ''
answered = False
if len(sys.argv) > 3 and sys.argv[3]: os.chdir(sys.argv[3])
pid, fd = pty.fork()
if pid == 0:
    if answer.startswith('review-'):
        import fcntl, struct, termios
        size = (8, 24) if mode == 'narrow' else (4, 16) if mode == 'tiny' else (24, 80)
        fcntl.ioctl(1, termios.TIOCSWINSZ, struct.pack('HHHH', *size, 0, 0))
    if mode == 'piped-input': os.dup2(os.open('/dev/null', os.O_RDONLY), 0)
    if mode == 'redirected-output': os.dup2(2, 1); os.dup2(os.open('/dev/null', os.O_WRONLY), 1)
    os.execvp(argv[0], argv)
out = b''
end = time.monotonic() + 25
while time.monotonic() < end:
    if select.select([fd], [], [], 0.1)[0]:
        try: chunk = os.read(fd, 65536)
        except OSError: break
        if not chunk: break
        out += chunk
        if answer.startswith('review-') and not answered and out.endswith(b' > '):
            fingerprint = re.search(rb'\b([0-9a-f]{8})\b', out.rsplit(b'\n', 1)[-1])
            answered = bool(fingerprint) or answer == 'review-quit'
            reply = b'q' if answer == 'review-quit' else b'' if not fingerprint else fingerprint[1] if answer == 'review-match' else b'wrong'
            os.write(fd, reply + b'\n')
        elif answer and not answered and b'y/N: ' in out:
            answered = True
            os.write(fd, b'\x04' if answer == 'EOF' else (answer + '\n').encode())
else:
    os.kill(pid, 9)
_, status = os.waitpid(pid, 0)
os.close(fd)
sys.stdout.write(json.dumps({'status': status, 'output': out.decode('utf8', 'replace')}))
`;
export async function terminalRequest(f: { project: string; data: string; env: NodeJS.ProcessEnv }, operation: string, input: unknown,
  automatic?: 'allow' | 'deny', mode = 'tty') {
  // INSTALL-FLOW: the runtime socket lives in a short private per-installation directory (runtimeSocketLocation), not under the data root.
  const endpoint = runtimeSocketLocation(resolveProductLayout({ projectRoot: f.project, root: f.data }));
  const request = { schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'terminal-fixture', operation,
    input: isRuntimeServiceGlobalFolderOperation(operation as RuntimeServiceOperation) ? await withGlobalFolder(input, f.env) : input, delivery: { maxResultBytes: 65536 } };
  const argv = [process.execPath, resolve('tests/fixtures/approval-terminal-peer.mjs'), endpoint, JSON.stringify(request), automatic ?? ''];
  return driveTerminal(argv, f.env, mode);
}
async function driveTerminal(argv: string[], env: NodeJS.ProcessEnv, mode = 'tty', person = false) {
  const result = await terminalProgram(argv, env, undefined, mode, '', person);
  if (result.status !== 0) throw new Error(result.output);
  const line = result.output.split(/\r?\n/u).find(value => value.startsWith('{"response":'));
  if (!line) throw new Error(result.output);
  return JSON.parse(line) as { response: { ok: boolean; result?: unknown; error?: { code: string; params?: Record<string, unknown> } }; events: unknown[]; decisions: unknown[] };
}
/** `person`: the child gets the caller's environment without the AI-agent and CI markers (a person's own terminal); markers the test
 * sets itself in `env` are removed too, so a negative passes `person = false` with its marker. */
export async function terminalProgram(argv: string[], env: NodeJS.ProcessEnv, cwd?: string, mode = 'tty', answer = '', person = false) {
  // Q1: the service classifies a peer's launch environment, so the runner's own AI-agent or CI markers never reach the PTY child; a test marks it explicitly.
  const merged = { ...personEnv(process.env), ...env };
  const { stdout } = await promisify(execFile)('python3', ['-c', DRIVER, JSON.stringify(argv), mode, cwd ?? '', answer],
    { env: person ? personEnv(merged) : merged, timeout: 30_000, maxBuffer: 1_000_000 });
  const result = JSON.parse(stdout) as { status: number; output: string };
  return result;
}
export async function terminalApplication<T = unknown>(f: { project: string; env: NodeJS.ProcessEnv }, operation: 'policy-upgrade' | 'mcp-capability' | 'decide' | 'project-init', scopeId: string, input: unknown, person = false): Promise<T> {
  const argv = [process.execPath, resolve('tests/fixtures/approval-terminal-application.mjs'), f.project, JSON.stringify({ operation, scopeId, input })];
  const value = await driveTerminal(argv, f.env, 'tty', person);
  if (!value.response.ok) throw ErrorRegistry.createError(value.response.error!.code);
  return value.response.result as T;
}
