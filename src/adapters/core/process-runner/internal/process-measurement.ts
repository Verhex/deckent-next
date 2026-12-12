import { channel } from 'node:diagnostics_channel';
import { readFileSync } from 'node:fs';
import { opendir } from 'node:fs/promises';
import { prepareProcessCgroup, processUserServiceGroup, readLinuxAccounting } from './process-cgroup.js';
export interface ProcessMeasurementOptions {
  readonly intervalMs: number; readonly toolFirstSampleMs?: number; readonly maxReadBytes: number; readonly maxProcesses: number;
  readonly maxConcurrentReads?: number; readonly timeoutMs?: number; readonly userServiceUnit?: string;
}
export interface ProcessMeasurementReceipt {
  readonly schemaVersion: 1; readonly approximate: true; readonly source: 'proc-tree' | 'cgroup-v2' | null;
  readonly userCpuUsec: number | null; readonly systemCpuUsec: number | null;
  readonly peakMemoryBytes: number | null; readonly peakKind: 'sampled' | 'kernel' | null;
  readonly durationMs: number | null; readonly tailGapMs?: number;
}
interface Ticks { readonly waitedUser: number; readonly waitedSystem: number; readonly ppid: number; readonly group: number; readonly start: number; readonly user: number; readonly system: number }
type Cgroup = NonNullable<Awaited<ReturnType<typeof prepareProcessCgroup>>>;
type GroupCounters = Awaited<ReturnType<Cgroup['sample']>>;
const positive = (text: string) => /^[1-9]\d*$/u.test(text) && Number.isSafeInteger(Number(text));
const toUsec = (ticks: number) => ticks * 10_000; // Linux USER_HZ counts hundredths of a second.
let activeSamples = 0;
function procTicks(raw: string): Ticks | null {
  const end = raw.lastIndexOf(')');
  if (end < 0) return null;
  const fields = raw.slice(end + 2).trimEnd().split(' ');
  const [ppid, group, start, user, system, waitedUser, waitedSystem] = [1, 2, 19, 11, 12, 13, 14].map(index => Number(fields[index]));
  if ([ppid, group, start, user, system, waitedUser, waitedSystem].some(value => !Number.isSafeInteger(value) || value! < 0)) return null;
  return { waitedUser: waitedUser!, waitedSystem: waitedSystem!, ppid: ppid!, group: group!, start: start!, user: user! + waitedUser!, system: system! + waitedSystem! };
}
function rootTicks(pid: number): Ticks | null {
  try { return procTicks(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return null; }
}
/** Read only accounting and ancestry for the runner PID and kernel-listed children. */
async function readTree(root: number, incarnation: number, bounds: ProcessMeasurementOptions, signal: AbortSignal, tool: boolean) {
  let remaining = bounds.maxReadBytes, complete = true;
  const read = async (path: string) => {
    signal.throwIfAborted();
    if (remaining < 1) throw new Error('PROCESS_SAMPLE_BOUND');
    try {
      const file = await readLinuxAccounting(path, remaining);
      if (!file) throw new Error('PROCESS_SAMPLE_BOUND');
      remaining -= file.bytes;
      return file.text;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ESRCH') return null;
      throw error;
    }
  };
  const pending = [{ pid: root, parent: null as number | null }], seen = new Set<number>();
  let userTicks = 0, systemTicks = 0, rss = 0;
  for (const { pid, parent } of pending) {
    if (seen.has(pid)) continue;
    seen.add(pid);
    const directory = `/proc/${pid}`, raw = await read(`${directory}/stat`), before = raw ? procTicks(raw) : null;
    if (!before || (parent === null ? before.start !== incarnation || before.group !== root : before.ppid !== parent)) {
      if (parent === null || (tool && parent === root)) return null;
      complete = false; continue;
    }
    // The waiting Node parent owns the process group, but only its command belongs in the receipt.
    if (tool && parent === null) {
      const child = (await read(`${directory}/task/${pid}/children`))?.trim();
      if (!child || !positive(child)) return null;
      pending.push({ pid: Number(child), parent: pid });
      continue;
    }
    const status = await read(`${directory}/status`);
    const memory = /^VmRSS:\s+(\d+) kB$/mu.exec(status ?? '');
    if (memory) rss += Number(memory[1]) * 1024;
    else complete = false;
    const childIds = new Set<number>();
    const threads = await opendir(`${directory}/task`).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ESRCH') return null;
      throw error;
    });
    if (threads) for await (const thread of threads) {
      if (!positive(thread.name)) continue;
      const children = await read(`${directory}/task/${thread.name}/children`);
      if (children === null) complete = false;
      for (const child of (children ?? '').trim().split(/\s+/u)) if (positive(child)) childIds.add(Number(child));
    }
    const end = await read(`${directory}/stat`), after = end ? procTicks(end) : null;
    if (!after || after.start !== before.start || after.ppid !== before.ppid) return null;
    // Read parents first. Reaped children vanish from the list and contribute through cutime/cstime.
    userTicks += before.user;
    systemTicks += before.system;
    for (const child of childIds) {
      if (pending.length >= bounds.maxProcesses + Number(tool)) throw new Error('PROCESS_SAMPLE_BOUND');
      pending.push({ pid: child, parent: pid });
    }
  }
  const end = await read(`/proc/${root}/stat`), final = end ? procTicks(end) : null;
  return final?.start === incarnation && final.group === root ? { userTicks, systemTicks, rss: complete && Number.isSafeInteger(rss) ? rss : null } : null;
}
// Service counters cover all children. Use a delta only for a sole child, never add it to a sample.
function exclusiveWait(pid: number, maxBytes: number) {
  try {
    const children = readFileSync('/proc/thread-self/children', 'utf8');
    if (children.length > maxBytes || children.trim() !== String(pid)) return;
    const before = rootTicks(process.pid), events = channel('child_process');
    if (!before) return;
    let exclusive = true;
    const overlap = () => { exclusive = false; };
    events.subscribe(overlap);
    return () => {
      events.unsubscribe(overlap);
      const after = exclusive && rootTicks(process.pid);
      if (!after) return;
      return [after.waitedUser - before.waitedUser, after.waitedSystem - before.waitedSystem] as const;
    };
  } catch { return; }
}
/** A single runner's measurement. In-flight reads are cooperative and never delay worker closure. */
export function createProcessMeasurement(bounds: ProcessMeasurementOptions) {
  const stop = new AbortController();
  let waited: ReturnType<typeof exclusiveWait>;
  let terminalCpu = false;
  const settleCpu = (userUsec: number, systemUsec: number, complete = true) => {
    if (joined || ![userUsec, systemUsec].every(n => n >= 0 && Number.isSafeInteger(n))) return;
    // Waited counters can omit descendants left running by the shell.
    if (userUsec < (user ?? 0) || systemUsec < (system ?? 0)) return;
    user = userUsec; system = systemUsec; terminalCpu = complete;
  };
  let lastRead: number | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let started: number | null = null, finished: number | null = null, current: number | null = null, peak: number | null = null;
  let user: number | null = null, system: number | null = null;
  let group: Cgroup | null = null;
  let joined = false, observedAtMs: number | null = null;
  let grouped: GroupCounters = null;
  const sampleGroup = async (terminal: boolean) => group?.sample(terminal).catch(() => null) ?? null;
  const record = (source: ProcessMeasurementReceipt['source']): ProcessMeasurementReceipt => ({
    schemaVersion: 1, approximate: true, source, userCpuUsec: user, systemCpuUsec: system, peakMemoryBytes: peak,
    ...(!terminalCpu && !joined && finished !== null && started !== null ? { tailGapMs: Math.ceil(finished - (lastRead ?? started)) } : {}),
    peakKind: peak === null ? null : 'sampled', durationMs: started === null || finished === null ? null : Math.round(finished - started),
  });
  const result = () => {
    if (!grouped || grouped.userCpuUsec === null && grouped.systemCpuUsec === null && grouped.peakMemoryBytes === null)
      return record(!joined && (user !== null || peak !== null) ? 'proc-tree' : null);
    return { ...record('cgroup-v2'), userCpuUsec: grouped.userCpuUsec, systemCpuUsec: grouped.systemCpuUsec,
      peakMemoryBytes: grouped.peakMemoryBytes, peakKind: grouped.peakMemoryBytes === null ? null : 'kernel' } satisfies ProcessMeasurementReceipt;
  };
  return {
    async prepare() {
      if (!bounds.userServiceUnit) return null;
      const path = await processUserServiceGroup(bounds.userServiceUnit, bounds.maxReadBytes);
      if (path) group = await prepareProcessCgroup(path, bounds.maxReadBytes);
      return group?.membership.fd ?? null;
    },
    joinedCgroup() { joined = true; current = peak = user = system = observedAtMs = lastRead = null; },
    settleCpu,
    exited() {
      const ticks = waited?.(); waited = undefined;
      if (!ticks || !(ticks[0] || ticks[1])) return;
      settleCpu(toUsec(ticks[0]), toUsec(ticks[1]));
    },
    start(pid: number, tool = false) {
      if (started !== null || stop.signal.aborted || process.platform !== 'linux') return;
      started = performance.now();
      const root = rootTicks(pid);
      if (!root || root.group !== pid || root.ppid !== process.pid) return;
      if (!tool) waited = exclusiveWait(pid, bounds.maxReadBytes);
      const tick = async () => {
        const schedule = () => {
          if (!stop.signal.aborted) { timer = setTimeout(() => { void tick(); }, bounds.intervalMs); timer.unref(); }
        };
        if (bounds.maxConcurrentReads !== undefined && activeSamples >= bounds.maxConcurrentReads) { schedule(); return; }
        activeSamples++;
        try {
          if (joined) {
            const sample = await sampleGroup(false);
            if (!stop.signal.aborted && sample) { grouped = sample; observedAtMs = Date.now(); }
            return;
          }
          const reading = bounds.timeoutMs === undefined ? stop.signal : AbortSignal.any([stop.signal, AbortSignal.timeout(bounds.timeoutMs)]);
          const readingAt = performance.now();
          const sample = await readTree(pid, root.start, bounds, reading, tool);
          if (!sample || stop.signal.aborted || joined || terminalCpu) return;
          // Keep only cumulative high-water marks across reaping races. No lifetime PID budget.
          lastRead = readingAt;
          if (Number.isSafeInteger(toUsec(sample.userTicks))) user = Math.max(user ?? 0, toUsec(sample.userTicks));
          if (Number.isSafeInteger(toUsec(sample.systemTicks))) system = Math.max(system ?? 0, toUsec(sample.systemTicks));
          current = sample.rss;
          observedAtMs = Date.now();
          if (current !== null && (peak === null || current > peak)) peak = current;
        } catch { current = null; }
        finally { activeSamples--; schedule(); }
      };
      const delay = tool ? Math.min(bounds.toolFirstSampleMs ?? bounds.intervalMs, bounds.intervalMs) : bounds.intervalMs;
      timer = setTimeout(() => { void tick(); }, delay); timer.unref();
    },
    async finish() {
      waited?.(); waited = undefined;
      stop.abort(); clearTimeout(timer);
      if (started !== null) finished ??= performance.now();
      if (group) {
        let deadline: ReturnType<typeof setTimeout> | undefined;
        const final = (joined ? sampleGroup(true) : Promise.resolve(null)).finally(() => { void group?.close(); });
        try {
          const terminal = await Promise.race([final, new Promise<null>(resolve => {
            deadline = setTimeout(resolve, bounds.timeoutMs ?? bounds.intervalMs, null);
          })]);
          grouped = terminal ?? grouped;
        } finally { clearTimeout(deadline); }
      }
    },
    sample() { return { ...result(), currentMemoryBytes: grouped?.currentMemoryBytes ?? (joined ? null : current), observedAtMs }; },
    result,
  };
}
export type ProcessMeasurement = ReturnType<typeof createProcessMeasurement>;
