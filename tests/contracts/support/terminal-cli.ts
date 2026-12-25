import { PERSON_PACE } from './person-pace.js';
import { spawn } from 'node:child_process';

// SEC-1 (A48-D5): the compiled CLI on a real controlling PTY (stdin and stdout on it), the way a person runs it; nothing is mocked. Each
// answer is typed only after its prompt appeared (a hidden prompt switches the terminal to raw mode first, so the value is never echoed).
// J2e join: a prompt is looked for only in the output after the previous answer, and the answer waits 0.3 s after it, so an arrow-key card
// (L-KIT, drawn before Ink switches stdin to raw mode) is answered once it listens, and the next card is not matched on an earlier frame.
const DRIVER = String.raw`
import fcntl, json, os, pty, re, select, struct, sys, termios, time
spec = json.loads(sys.argv[1])
def snapshot(path):
    with open(path, 'rb') as source:
        return source.read()
before = {a['unchanged']: snapshot(a['unchanged']) for a in spec['answers'] if 'unchanged' in a}
pid, terminal = pty.fork()
if pid == 0:
    fcntl.ioctl(1, termios.TIOCSWINSZ, struct.pack('HHHH', 24, 80, 0, 0))
    os.chdir(spec['cwd'])
    os.execve(spec['argv'][0], spec['argv'], spec['env'])
seen, answers, deadline, mark, sent = b'', list(spec['answers']), time.time() + spec['deadline'], 0, []
read_for = time.sleep
${PERSON_PACE}
while time.time() < deadline:
    ready, _, _ = select.select([terminal], [], [], 0.05)
    if ready:
        try: data = os.read(terminal, 65536)
        except OSError: data = b''
        if not data: break
        seen += data
    pending = seen[mark:]
    if answers and answers[0]['when'].encode() in pending and (not answers[0].get('ready') or answers[0]['ready'].encode() in pending[pending.rfind(answers[0]['when'].encode()):]):
        time.sleep(0.3)
        answer = answers.pop(0)
        if 'unchanged' in answer and snapshot(answer['unchanged']) != before[answer['unchanged']]:
            os.kill(pid, 9)
            os.waitpid(pid, 0)
            sys.exit('file changed before terminal answer')
        if answer.get('review') and answer['send'] in ('y', '\r'):
            # CLI and guided setup counters. Wait for the last page before answering once.
            pages = re.findall(rb'\d+-(\d+)(/| of | / )(\d+)', pending)
            if pages and pages[-1][0] != pages[-1][2]:
                _, separator, total = pages[-1]
                bottom = (b'-' + total + separator + total).decode()
                os.write(terminal, b'\x1b[F')
                answers.insert(0, dict(answer, when=bottom, ready=None, review=False, prompt=answer['when']))
                mark = len(seen)
                continue
        sent.append(answer.get('prompt', answer['when']))
        person_pace(answer['send']); os.write(terminal, answer['send'].encode())
        mark = len(seen)
else:
    os.kill(pid, 9)
_, status = os.waitpid(pid, 0)
sys.stdout.write(json.dumps({ 'code': os.waitstatus_to_exitcode(status), 'output': seen.decode('utf-8', 'replace'), 'answered': sent }))
`;

export interface TerminalAnswer { readonly when: string; readonly send: string; readonly ready?: string; readonly review?: boolean; readonly unchanged?: string }
/** Runs `argv` (argv[0] an absolute executable) on its own PTY; output is stdout and stderr as the terminal showed them, CR LF normalized.
 * `deadlineSeconds`: the hang guard after which the command is killed (exit -9). */
export function runInTerminal(argv: readonly string[], cwd: string, env: NodeJS.ProcessEnv, answers: readonly TerminalAnswer[] = [], deadlineSeconds = 30): Promise<{ code: number; output: string; answered: readonly string[] }> {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', ['-c', DRIVER, JSON.stringify({ argv, cwd, env, answers, deadline: deadlineSeconds })], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', chunk => { out += String(chunk); }); child.stderr.on('data', chunk => { err += String(chunk); });
    child.once('error', reject);
    child.once('close', () => {
      try { const parsed = JSON.parse(out) as { code: number; output: string; answered: readonly string[] }; resolve({ code: parsed.code, output: parsed.output.replace(/\r\n/gu, '\n'), answered: parsed.answered }); }
      catch { reject(new Error(`terminal run: no result (${err || out})`)); }
    });
  });
}
/** Terminal control sequences (CSI: cursor, mode, colour) an Ink card leaves before the next output on the same line. */
const CSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, 'gu');
/** The last line of terminal output that parses as a JSON object (the command's `--json` result), control sequences removed. */
export function lastJson(output: string): unknown {
  for (const line of output.split('\n').reverse()) { const text = line.replace(CSI, '').trim(); if (text.startsWith('{')) { try { return JSON.parse(text); } catch { /* not JSON */ } } }
  return null;
}
