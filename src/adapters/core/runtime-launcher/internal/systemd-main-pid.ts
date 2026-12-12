import { execFile } from 'node:child_process';
import { userBusEnvironment } from '#platform/index.js';

/** One bounded command without a shell; resolves with its stdout, rejects on a failed, absent, over-bound or timed-out run. */
export type SystemdQueryExec = (file: string, args: readonly string[], options: Readonly<{ env: Readonly<Record<string, string>>; timeout: number;
  maxBuffer: number }>) => Promise<string>;
const execBounded: SystemdQueryExec = (file, args, options) => new Promise((resolve, reject) => {
  execFile(file, [...args], { ...options, encoding: 'utf8', shell: false }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
});
const UNIT = /^[^\s-]\S*\.service$/;
const PID = /^[1-9][0-9]*$/;
/**
 * CI-108: the unit's main process as systemd itself reports it (`systemctl [--user] show -p MainPID --value -- <unit>`), within the caller's
 * time and output bounds. Null when there is none (`0`), the answer is not one positive process id, or the manager is absent, unreachable or slow.
 */
export async function querySystemdMainPid(unit: Readonly<{ scope: 'user' | 'system'; unit: string }>, bounds: Readonly<{ timeoutMs: number; outputBytes: number }>,
  env: Readonly<Record<string, string | undefined>> = process.env, exec: SystemdQueryExec = execBounded): Promise<number | null> {
  return queryMainPid(unit, bounds, env, exec, false);
}

/** Resource observation may create children only inside an explicitly delegated user unit. */
export async function queryDelegatedUserServiceMainPid(unit: Parameters<typeof querySystemdMainPid>[0], bounds: Parameters<typeof querySystemdMainPid>[1],
  env: Readonly<Record<string, string | undefined>> = process.env, exec: SystemdQueryExec = execBounded) {
  return unit.scope === 'user' ? queryMainPid(unit, bounds, env, exec, true) : null;
}

async function queryMainPid(unit: Parameters<typeof querySystemdMainPid>[0], bounds: Parameters<typeof querySystemdMainPid>[1],
  env: Readonly<Record<string, string | undefined>>, exec: SystemdQueryExec, delegated: boolean) {
  if (!UNIT.test(unit.unit)) return null;
  const busEnv = userBusEnvironment(env, ['PATH']); // only what reaches the manager's bus: the caller's other variables can hold credentials
  // alpha.56.1: a launcher that clears the environment (`env -i`) drops the user bus path; the user manager's standard runtime directory stands in.
  const uid = process.getuid?.();
  if (unit.scope === 'user' && busEnv['XDG_RUNTIME_DIR'] === undefined && uid !== undefined) busEnv['XDG_RUNTIME_DIR'] = `/run/user/${uid}`;
  const properties = delegated ? ['-p', 'MainPID', '-p', 'Delegate'] : ['-p', 'MainPID', '--value'];
  const answer = await exec('systemctl', [...(unit.scope === 'user' ? ['--user'] : []), 'show', ...properties, '--', unit.unit],
    { env: busEnv, timeout: bounds.timeoutMs, maxBuffer: bounds.outputBytes }).catch(() => null);
  const lines = answer?.trim().split('\n') ?? [];
  if (delegated && (lines.length !== 2 || !lines.includes('Delegate=yes'))) return null;
  const text = delegated ? lines.find(line => line.startsWith('MainPID='))?.slice('MainPID='.length) ?? '' : answer?.trim() ?? '';
  const pid = PID.test(text) ? Number(text) : 0;
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}
