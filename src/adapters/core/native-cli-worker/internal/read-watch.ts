import { nativeReadTimeoutMs, type ToolSessionPort } from '#capabilities/index.js';

// Allow a local HTTP round trip and JSONL delivery after the bridge's own read deadline.
const DELIVERY_GRACE_MS = 5_000 as const;
export function watchCodexReads(port: ToolSessionPort, deadlineMs: number, stop: (id: string, received: boolean) => void) {
  type Read = { due: number; budget: number; reservation(): string | undefined };
  const pending = new Map<string, Read>();
  // Receipt precedes reservation. Resolve the host ID lazily, after the stream guard has matched the arguments.
  const hosts = new Map<string, number | 'queued' | 'approval'>();
  let timer: NodeJS.Timeout | undefined;
  function arm() {
    clearTimeout(timer);
    let earliest = Infinity;
    for (const [id, read] of pending) {
      const host = read.reservation(), state = host && hosts.get(host);
      if (state === 'queued' || state === 'approval') continue;
      const due = typeof state === 'number' ? state + read.budget : read.due;
      if (due <= performance.now()) { pending.delete(id); stop(id, !!host && hosts.has(host)); return; }
      earliest = Math.min(earliest, due);
    }
    if (Number.isFinite(earliest)) timer = setTimeout(arm, Math.max(1, Math.ceil(earliest - performance.now())));
  }
  return {
    received(id: string) { hosts.set(id, port.observeReadDecision ? 'queued' : performance.now()); },
    decided(id: string, decision: 'allow' | 'require-approval') {
      hosts.set(id, decision === 'allow' ? performance.now() : 'approval');
      arm();
    },
    settled(id: string) {
      // Denial, duplicate or validation failure can settle without an execution decision.
      if (hosts.get(id) === 'queued') { hosts.set(id, performance.now()); arm(); }
    },
    start(id: string, name: string, reservation: () => string | undefined) {
      const ms = nativeReadTimeoutMs(port.session, name);
      if (!ms || ms + DELIVERY_GRACE_MS >= deadlineMs) return;
      const budget = ms + DELIVERY_GRACE_MS;
      pending.set(id, { due: performance.now() + budget, budget, reservation });
      arm();
    },
    finish(id: string) { if (pending.delete(id)) arm(); },
    close() { clearTimeout(timer); pending.clear(); hosts.clear(); },
  };
}
