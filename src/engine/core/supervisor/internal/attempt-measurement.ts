import type { AttemptResourceReceipt } from '#domain/index.js';

type Part = Omit<AttemptResourceReceipt, 'breakdown'>;
interface Meter {
  prepare(): Promise<number | null>;
  joinedCgroup(): void;
  start(pid: number, tool?: boolean): void;
  settleCpu(userUsec: number, systemUsec: number, complete?: boolean): void;
  finish(): Promise<void>;
  result(): Part;
  sample(): Part & { currentMemoryBytes: number | null; observedAtMs: number | null };
}
const sum = (a: number | null, b: number | null) => a === null ? b : b === null ? a : a + b;
function combine(a: Part, b: Part): Part {
  const peak = (a.peakMemoryBytes ?? -1) >= (b.peakMemoryBytes ?? -1) ? a : b;
  const gap = sum(a.tailGapMs ?? null, b.tailGapMs ?? null);
  return {
    schemaVersion: 1, approximate: true,
    source: a.source && b.source && a.source !== b.source ? 'mixed' : a.source ?? b.source,
    userCpuUsec: sum(a.userCpuUsec, b.userCpuUsec), systemCpuUsec: sum(a.systemCpuUsec, b.systemCpuUsec),
    peakMemoryBytes: peak.peakMemoryBytes, peakKind: peak.peakKind, durationMs: sum(a.durationMs, b.durationMs),
    ...(gap === null ? {} : { tailGapMs: gap }),
  };
}

/** Per-attempt, bounded accumulator. The service is shared, so in-process edits own elapsed time only. */
export function createAttemptMeasurement<M extends Meter>(make: () => M, monotonicMs: () => number) {
  const model = make();
  let tools: Part = model.result(), commands = 0, edits = 0, unmeasured = 0;
  const active = new Set<M>();
  const observe = {
    shell() {
      const meter = make();
      return {
        settleCpu: meter.settleCpu, prepare: meter.prepare, joinedCgroup: meter.joinedCgroup,
        start(pid: number) { active.add(meter); meter.start(pid, true); },
        async finish() {
          await meter.finish();
          if (!active.delete(meter)) return;
          const result = meter.result();
          commands++;
          if (!result.source) unmeasured++;
          tools = combine(tools, result);
        },
      };
    },
    async edit<T>(apply: () => Promise<T>): Promise<T> {
      const start = monotonicMs();
      try { return await apply(); }
      finally {
        edits++;
        tools = { ...tools, durationMs: (tools.durationMs ?? 0) + Math.round(monotonicMs() - start) };
      }
    },
  };
  return {
    model, observe,
    sample() {
      const current = model.sample();
      let total = combine(current, tools), memory = current.currentMemoryBytes, at = current.observedAtMs;
      for (const meter of active) {
        const sample = meter.sample();
        total = combine(total, sample);
        memory = sum(memory, sample.currentMemoryBytes);
        if (sample.observedAtMs !== null) at = Math.max(at ?? 0, sample.observedAtMs);
      }
      return { ...total, currentMemoryBytes: memory, observedAtMs: at };
    },
    result() {
      const cli = model.result();
      return { ...combine(cli, tools), durationMs: cli.durationMs,
        breakdown: { model: cli, tools: { ...tools, commands, edits, unmeasured, pending: active.size } } };
    },
  };
}
