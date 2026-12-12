import { readFileSync } from 'node:fs';
import { opendir } from 'node:fs/promises';
import { prepareProcessCgroup, processUserServiceGroup, readLinuxAccounting } from './process-cgroup.js';

export interface ProcessMeasurementOptions {
  readonly intervalMs: number;
  readonly maxReadBytes: number;
  readonly maxProcesses: number;
  readonly maxConcurrentReads?: number;
  readonly timeoutMs?: number;
  readonly userServiceUnit?: string;
}

export interface ProcessMeasurementReceipt {
  readonly schemaVersion: 1;
  readonly approximate: true;
  readonly source: 'proc-tree' | 'cgroup-v2' | null;
  readonly userCpuUsec: number | null;
  readonly systemCpuUsec: number | null;
  readonly peakMemoryBytes: number | null;
  readonly peakKind: 'sampled' | 'kernel' | null;
  readonly durationMs: number | null;
}

interface Ticks { readonly ppid: number; readonly group: number; readonly start: number; readonly user: number; readonly system: number }
type Cgroup = NonNullable<Awaited<ReturnType<typeof prepareProcessCgroup>>>;
type GroupCounters = Awaited<ReturnType<Cgroup['sample']>>;
const positive = (text: string) => /^[1-9]\d*$/u.test(text) && Number.isSafeInteger(Number(text));
const toUsec = (ticks: number) => ticks * 10_000; // Linux USER_HZ counts hundredths of a second.
let activeSamples = 0;
function procTicks(raw: string): Ticks | null {
  const end = raw.lastIndexOf(')');
  if (end < 0) return null;
  const fields = raw.slice(end + 2).trimEnd().split(' ');
  const [ppid, group, start, user, system] = [1, 2, 19, 11, 12].map(index => Number(fields[index]));
  if ([ppid, group, start, user, system].some(value => !Number.isSafeInteger(value) || value! < 0)) return null;
  return { ppid: ppid!, group: group!, start: start!, user: user!, system: system! };
}
function rootTicks(pid: number): Ticks | null {
  try { return procTicks(readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return null; }
}

/** Linux process IDs originate from the runner or the selected parent's kernel children list.
 * The sampler reads accounting and ancestry only and never enumerates unrelated processes. */
async function readTree(root: number, incarnation: number, bounds: ProcessMeasurementOptions, signal: AbortSignal) {
  let remaining = bounds.maxReadBytes, complete = true, tasks = bounds.maxProcesses;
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
  const processes = new Map<string, Ticks>(); let rss = 0;
  for (const { pid, parent } of pending) {
    if (seen.has(pid)) continue;
    seen.add(pid);
    const directory = `/proc/${pid}`, raw = await read(`${directory}/stat`), before = raw ? procTicks(raw) : null;
    if (!before || (parent === null ? before.start !== incarnation || before.group !== root : before.ppid !== parent)) {
      if (parent === null) return null;
      complete = false;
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
      if (--tasks < 0) throw new Error('PROCESS_SAMPLE_BOUND');
      const children = await read(`${directory}/task/${thread.name}/children`);
      if (children === null) complete = false;
      for (const child of (children ?? '').trim().split(/\s+/u)) if (positive(child)) childIds.add(Number(child));
    }
    const end = await read(`${directory}/stat`), after = end ? procTicks(end) : null;
    if (!after || after.start !== before.start || after.ppid !== before.ppid) return null;
    processes.set(`${pid}:${before.start}`, after);
    for (const child of childIds) {
      if (pending.length >= bounds.maxProcesses) throw new Error('PROCESS_SAMPLE_BOUND');
      pending.push({ pid: child, parent: pid });
    }
  }
  const end = await read(`/proc/${root}/stat`), final = end ? procTicks(end) : null;
  return final?.start === incarnation && final.group === root ? { processes, rss: complete && Number.isSafeInteger(rss) ? rss : null } : null;
}

/** A single runner's measurement. In-flight reads are cooperative and never delay worker closure. */
export function createProcessMeasurement(bounds: ProcessMeasurementOptions) {
  const stop = new AbortController(), tracked = new Map<string, Ticks>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let started: number | null = null, finished: number | null = null, current: number | null = null, peak: number | null = null;
  let user: number | null = null, system: number | null = null;
  let group: Cgroup | null = null;
  let joined = false, observedAtMs: number | null = null;
  let grouped: GroupCounters = null;
  const sampleGroup = async (terminal: boolean) => {
    try { return await group?.sample(terminal) ?? null; } catch { return null; }
  };
  const record = (source: ProcessMeasurementReceipt['source']): ProcessMeasurementReceipt => ({
    schemaVersion: 1, approximate: true, source, userCpuUsec: user, systemCpuUsec: system, peakMemoryBytes: peak,
    peakKind: peak === null ? null : 'sampled', durationMs: started === null || finished === null ? null : Math.round(finished - started),
  });
  const result = () => {
    if (!grouped || grouped.userCpuUsec === null && grouped.systemCpuUsec === null && grouped.peakMemoryBytes === null)
      return record(user !== null || peak !== null ? 'proc-tree' : null);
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
    joinedCgroup() { joined = true; },
    start(pid: number) {
      if (started !== null || stop.signal.aborted || process.platform !== 'linux') return;
      started = performance.now();
      const root = rootTicks(pid);
      if (!root || root.group !== pid || root.ppid !== process.pid) return;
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
          const sample = await readTree(pid, root.start, bounds, reading);
          if (!sample || stop.signal.aborted) return;
          for (const [key, value] of sample.processes) {
            const previous = tracked.get(key);
            if (previous ? previous.user > value.user || previous.system > value.system : tracked.size >= bounds.maxProcesses) continue;
            tracked.set(key, value);
          }
          let userTicks = 0, systemTicks = 0;
          for (const value of tracked.values()) { userTicks += value.user; systemTicks += value.system; }
          user = Number.isSafeInteger(toUsec(userTicks)) ? toUsec(userTicks) : null;
          system = Number.isSafeInteger(toUsec(systemTicks)) ? toUsec(systemTicks) : null;
          current = sample.rss;
          observedAtMs = Date.now();
          if (current !== null && (peak === null || current > peak)) peak = current;
        } catch { current = null; }
        finally { activeSamples--; schedule(); }
      };
      void tick();
    },
    async finish() {
      stop.abort();
      clearTimeout(timer);
      if (started !== null) finished ??= performance.now();
      if (group) {
        let deadline: ReturnType<typeof setTimeout> | undefined;
        const final = (joined ? sampleGroup(true) : Promise.resolve(null)).finally(() => { void group?.close(); });
        try {
          grouped = await Promise.race([final, new Promise<null>(resolve => {
            deadline = setTimeout(resolve, bounds.timeoutMs ?? bounds.intervalMs, null);
          })]);
        } finally { clearTimeout(deadline); }
      }
    },
    sample() {
      return { ...result(), currentMemoryBytes: grouped?.currentMemoryBytes ?? (joined ? null : current), observedAtMs };
    },
    result,
  };
}
export type ProcessMeasurement = ReturnType<typeof createProcessMeasurement>;
