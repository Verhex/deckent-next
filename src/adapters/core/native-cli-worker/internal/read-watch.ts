import { nativeReadTimeoutMs, type ToolSessionPort } from '#capabilities/index.js';

// Allow a local HTTP round trip and JSONL delivery after the bridge's own read deadline.
const DELIVERY_GRACE_MS = 5_000 as const;
export function watchCodexReads(port: ToolSessionPort, deadlineMs: number, stop: (id: string, received: boolean) => void) {
  // All reads share one bound. Insertion order is deadline order, even for parallel, out-of-order results.
  const pending = new Map<string, { due: number; reservation(): string | undefined }>();
  const received = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  function arm() {
    const first = pending.entries().next().value;
    if (!first) return;
    const [id, read] = first;
    timer = setTimeout(() => {
      timer = undefined;
      pending.delete(id);
      const host = read.reservation();
      if (host && port.readApprovalStarted?.(host)) arm();
      else stop(id, !!host && received.has(host));
    }, Math.max(1, Math.ceil(read.due - performance.now())));
  }
  return {
    received(id: string) { received.add(id); },
    start(id: string, name: string, reservation: () => string | undefined) {
      const ms = nativeReadTimeoutMs(port.session, name);
      // The process runner already enforces the earlier deadline and bounds it to a valid Node timer.
      if (!ms || ms + DELIVERY_GRACE_MS >= deadlineMs) return;
      pending.set(id, { due: performance.now() + ms + DELIVERY_GRACE_MS, reservation });
      if (!timer) arm();
    },
    finish(id: string) {
      const first = pending.keys().next().value === id;
      if (pending.delete(id) && first) { clearTimeout(timer); timer = undefined; arm(); }
    },
    close() { clearTimeout(timer); pending.clear(); received.clear(); },
  };
}
