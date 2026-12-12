type Measurements = Readonly<{ tailGapMs?: number | undefined; userCpuUsec: number | null; systemCpuUsec: number | null; durationMs: number | null; peakMemoryBytes: number | null }>;
export type ResourceUse = Measurements & Readonly<{ conflicted?: true; source: string | null;
  breakdown?: Readonly<{ model: Measurements; tools: Measurements & Readonly<{ commands: number; edits: number; unmeasured: number; pending: number }> }> | undefined }>;

/** An authorized receipt-page subtotal. Missing receipt history cannot be reconstructed from acceptance rows. */
function subtotal(receipts: readonly Measurements[]) {
  const totals = { cpuUsec: null as number | null, durationMs: null as number | null, peakMemoryBytes: null as number | null };
  const count = { cpu: 0, duration: 0, memory: 0 };
  for (const row of receipts) {
    if (row.userCpuUsec !== null && row.systemCpuUsec !== null) {
      totals.cpuUsec = (totals.cpuUsec ?? 0) + row.userCpuUsec + row.systemCpuUsec;
      count.cpu++;
    }
    if (row.durationMs !== null) { totals.durationMs = (totals.durationMs ?? 0) + row.durationMs; count.duration++; }
    if (row.peakMemoryBytes !== null) { totals.peakMemoryBytes = Math.max(totals.peakMemoryBytes ?? 0, row.peakMemoryBytes); count.memory++; }
  }
  const bounded = (value: number | null) => Number.isSafeInteger(value) ? value : null;
  return Object.freeze({ measuredAttempts: Object.freeze(count),
    cpuUsec: bounded(totals.cpuUsec), durationMs: bounded(totals.durationMs), peakMemoryBytes: bounded(totals.peakMemoryBytes) });
}
export function agentResourceTotals(receipts: readonly ResourceUse[], sinceMs: number, throughMs: number, revision: number, incomplete: boolean) {
  const accepted = receipts.filter(row => !row.conflicted);
  const parts = accepted.flatMap(row => row.breakdown ? [row.breakdown] : []);
  const tools = parts.map(row => row.tools);
  return Object.freeze({ schemaVersion: 1 as const, approximate: true as const, partial: true as const, revision, incomplete, sinceMs, throughMs,
    tailGapMs: accepted.reduce<number | null>((gap, row) => row.tailGapMs === undefined ? gap : (gap ?? 0) + row.tailGapMs, null),
    missingModelCpu: parts.filter(({ model }) => model.userCpuUsec === null || model.systemCpuUsec === null).length,
    attemptsWithReceipt: receipts.length, conflicted: receipts.length - accepted.length, ...subtotal(accepted),
    cgroup: accepted.some(row => row.source === 'cgroup-v2' || row.source === 'mixed'),
    ...(parts.length ? { breakdown: { model: subtotal(parts.map(row => row.model)), tools: { ...subtotal(tools),
      commands: tools.reduce((n, row) => n + row.commands, 0), edits: tools.reduce((n, row) => n + row.edits, 0),
      unmeasured: tools.reduce((n, row) => n + row.unmeasured + row.pending, 0) } } } : {}) });
}
export type AgentResourceTotals = ReturnType<typeof agentResourceTotals>;
