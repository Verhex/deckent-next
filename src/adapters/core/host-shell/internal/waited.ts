// One parent per tool. fd 6 carries command stdout, fd 1 is private. After
// wait, Bash reads the same parent's RUSAGE_CHILDREN (preserved across exec).
// Send the actual wait status first so exit 143 and SIGTERM remain distinct.
export const WAIT_FOR_SHELL = `
const write = value => require('node:fs').writeSync(1, value);
const [, setup, file, ...args] = process.argv;
const child = require('node:child_process').spawn(file, args, { stdio: ['ignore', 6, 2, setup === '1' ? 3 : 'ignore'] });
process.on('SIGTERM', () => {});
child.on('error', error => write('error:' + error.code));
child.on('exit', (code, signal) => {
  write((signal || code) + '\\n');
  process.execve('/bin/bash', ['bash', '--noprofile', '--norc', '-c', 'times'], { LC_ALL: 'C' });
});
`;
export function waitedCpu(line = '') {
  const m = /^(\d+)m(\d+)\.(\d{3})s\s+(\d+)m(\d+)\.(\d{3})s$/u.exec(line);
  const usec = (i: number) => ((Number(m![i]) * 60 + Number(m![i + 1])) * 1000 + Number(m![i + 2])) * 1000;
  return m ? [usec(1), usec(4)] as const : null;
}
