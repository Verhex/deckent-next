import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { PERSON_PACE } from './person-pace.js';

export const execute = promisify(execFile);
export const cli = resolve('dist/composition/core/cli/internal/entry.js');
export const ROWS = 40, COLUMNS = 100;
/** python3 `pty` driver: each step waits for its text in the output written after the previous step's keys, then sends its keys one per write. */
export const DRIVER = String.raw`
import fcntl, hashlib, json, os, pty, select, struct, sys, termios, time
steps, argv, cwd = json.loads(sys.argv[1]), json.loads(sys.argv[2]), sys.argv[3]
pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    os.execvp(argv[0], argv)
size = json.loads(sys.argv[4]) if len(sys.argv) > 4 else [${ROWS}, ${COLUMNS}]
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', size[0], size[1], 0, 0))
out = b''
snapshots = []
marks = []
def snapshot():
    result = {}
    root = os.path.join(cwd, '.deckent')
    for directory, dirs, files in os.walk(root):
        for name in dirs:
            result[os.path.relpath(os.path.join(directory, name), root) + '/'] = None
        for name in files:
            path = os.path.join(directory, name)
            with open(path, 'rb') as source:
                result[os.path.relpath(path, root)] = hashlib.sha256(source.read()).hexdigest()
    return result
def read_for(seconds):
    global out
    end = time.time() + seconds
    while time.time() < end:
        ready, _, _ = select.select([fd], [], [], 0.05)
        if ready:
            try: chunk = os.read(fd, 65536)
            except OSError: return False
            if not chunk: return False
            out += chunk
    return True
${PERSON_PACE}
since = 0
for step in steps:
    wait, send = step[:2]
    deadline = time.time() + 25
    while wait.encode() not in out[since:]:
        alive = read_for(0.1)
        if wait.encode() in out[since:]: break
        if time.time() > deadline or not alive:
            os.kill(pid, 9); sys.stdout.write(json.dumps({'timeout': wait, 'output': out.decode('utf8', 'replace')})); sys.exit(3)
    read_for(step[2] if len(step) > 2 else 0.4)
    marks.append(len(out.decode('utf8', 'replace')))
    since = len(out)
    if send == 'SNAPSHOT':
        snapshots.append(snapshot())
    elif send.startswith('RESIZE:'):
        rows, columns = json.loads(send[7:])
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, columns, 0, 0))
        os.kill(pid, 28)
    elif send.startswith('SIGNAL:'):
        os.kill(pid, int(send[7:]))
    elif send.startswith('RAW:'):
        os.write(fd, send[4:].encode())
    elif send.startswith('\x1b['):
        os.write(fd, send.encode()); time.sleep(0.15)
    else:
        for char in send:
            person_pace(char); os.write(fd, char.encode()); time.sleep(0.15)
deadline = time.time() + 25
status = None
while status is None and time.time() < deadline:
    read_for(0.1)
    finished, code = os.waitpid(pid, os.WNOHANG)
    if finished: status = os.waitstatus_to_exitcode(code)
if status is None:
    os.kill(pid, 9); status = 'killed'
read_for(0.2)
sys.stdout.write(json.dumps({'status': status, 'output': out.decode('utf8', 'replace'), 'marks': marks, 'snapshots': snapshots}))
`;
