import { shellCommand } from '#platform/index.js';
import { readNativeCliWorkerParameters } from './worker-profile.js';

type Login = Readonly<{ configDir: string; stateDir: string; resourceKey: string; family: string; ledger: string }>;
/** Read-only worker and task projections share the same policy, recovery command and occupancy source. */
export function nativeWorkerLoginViews(ports: {
  agent(family: string): { id: string } | null;
  login(use: Login): { state: 'ready' | 'conflict' | 'stopped'; path: string; limit: number; external?: boolean; unobservable?: boolean } | null;
  capacity(profile: { adapter: { id: string; definition: unknown }; protocol: { family: string } }): { definition: Pick<Login, 'configDir' | 'stateDir'> } | null;
  occupancy(path: string): { pending: boolean; exclusive: boolean; execution: number; terminationUnconfirmed: boolean };
  waiting(path: string): boolean;
}) {
  function loginCommand(family: string, configDir: string) {
    const entry = ports.agent(family);
    if (!entry || /[\p{Cc}\p{Cf}]/u.test(configDir)) return undefined;
    return shellCommand(['deckent', 'models', 'login', '--connection', entry.id, '--config-dir', configDir]);
  }
  function loginTaskWaits(tasks: readonly { taskId: string; profile: Parameters<typeof readNativeCliWorkerParameters>[0] }[]) {
    const waits: { taskId: string; loginCommand?: string | undefined; stopped: boolean }[] = [];
    const observed = new Map<string, boolean>();
    for (const task of tasks) {
      const binding = readNativeCliWorkerParameters(task.profile)?.binding;
      if (!binding) continue;
      const { configDir, stateDir } = binding.definition;
      const policy = ports.login({ configDir, stateDir, resourceKey: binding.resourceKey, ledger: '', family: binding.protocolFamily });
      if (!policy || policy.state === 'conflict') continue;
      if (policy.state === 'stopped') waits.push({ taskId: task.taskId, stopped: true, loginCommand: loginCommand(binding.protocolFamily, configDir) });
      else {
        if (!observed.has(policy.path)) {
          const occupied = ports.occupancy(policy.path);
          observed.set(policy.path, occupied.exclusive || occupied.pending || occupied.execution >= policy.limit || ports.waiting(policy.path));
        }
        if (observed.get(policy.path)) waits.push({ taskId: task.taskId, stopped: false });
      }
    }
    return waits;
  }
  function workerLoginNotices(config: Readonly<Record<string, unknown>>, scopeId: string) {
    const section = config['provider_invocation_profiles'] as { profiles?: readonly (Parameters<typeof ports.capacity>[0] & { scopeId: string })[] } | undefined;
    const commands = new Set<string>();
    let serial = false, unobservable = false, stopped = false, terminationUnconfirmed = false;
    const observed = new Set<string>();
    for (const profile of section?.profiles ?? []) {
      if (profile.scopeId !== scopeId) continue;
      const login = ports.capacity(profile);
      if (!login) continue;
      const policy = ports.login({ ...login.definition, resourceKey: '', ledger: '', family: profile.protocol.family });
      if (policy?.unobservable) unobservable = true;
      if (policy?.external) serial = true;
      if (policy && policy.state !== 'conflict' && !policy.unobservable && !observed.has(policy.path)) {
        observed.add(policy.path);
        if (ports.occupancy(policy.path).terminationUnconfirmed) terminationUnconfirmed = true;
      }
      if (policy?.state !== 'stopped') continue;
      stopped = true;
      const command = loginCommand(profile.protocol.family, login.definition.configDir);
      if (command) commands.add(command);
    }
    return { ...(unobservable ? { loginLocksUnavailable: true as const } : {}), ...(serial ? { serialLogin: true as const } : {}),
      ...(terminationUnconfirmed ? { loginTerminationUnconfirmed: true as const } : {}), ...(stopped ? { loginStopped: true as const, loginCommands: [...commands] } : {}) };
  }
  return { loginCommand, loginTaskWaits, workerLoginNotices };
}
