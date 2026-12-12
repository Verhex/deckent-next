// fd 6 carries stdout. Private fd 1 gets exit code or signal, then Bash reads RUSAGE_CHILDREN preserved across exec.
export const WAIT_FOR_SHELL = `
const write = value => require('node:fs').writeSync(1, value);
const [, setup, grouped, bash, file, ...args] = process.argv;
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.startsWith('D_')).map(([key, value]) => [key.slice(2), value]));
const child = require('node:child_process').spawn(file, args, { env,
  stdio: ['ignore', 6, 2, setup === '1' ? 3 : 'ignore', ...(grouped === '1' ? [4, 5] : [])] });
process.on('SIGTERM', () => {});
child.on('error', error => write('error:' + error.code));
child.on('exit', (code, signal) => {
  write((signal || code) + '\\n');
  // Resolve the configured shell name on the system search path, never a sandbox command's PATH.
  try { process.execve('/bin/sh', ['sh', '-c', 'exec "$@" 2>/dev/null', 'sh', bash, '--noprofile', '--norc', '-c', 'times'], { LC_ALL: 'C' }); }
  catch { /* The wait status stands even if accounting is unavailable. */ }
});
`;
export function waitedCpu(line = '') {
  const m = /^(\d+)m(\d+)\.(\d{3})s\s+(\d+)m(\d+)\.(\d{3})s$/u.exec(line);
  const usec = (i: number) => ((Number(m![i]) * 60 + Number(m![i + 1])) * 1000 + Number(m![i + 2])) * 1000;
  return m ? [usec(1), usec(4)] as const : null;
}
