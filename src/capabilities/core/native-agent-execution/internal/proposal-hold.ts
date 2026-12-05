/**
 * Codex tool calls reach the bridge over HTTP while the stdout line that proposes them travels on another channel, so a call can
 * arrive before its proposal is read (the CLI publishes the item before it calls, but nothing orders the two channels). A held call
 * waits for its own decision (`decide`: true accept, false refuse, null not yet), re-evaluated after every stdout line; it is refused
 * when the turn's output ends, its signal aborts or the decision refuses. No time bound of its own: the turn's existing timeout ends the
 * output. Bounded in count by the calls in flight, each of which holds one open bridge request (the bridge's own connection cap).
 */
export function proposalHolds() {
  const waiting = new Set<() => void>();
  let closed = false;
  return Object.freeze({
    hold(decide: () => boolean | null, signal: AbortSignal): Promise<boolean> {
      const first = closed || signal.aborted ? false : decide();
      if (first !== null) return Promise.resolve(first);
      return new Promise<boolean>(resolve => {
        const settle = () => {
          const decision = closed || signal.aborted ? false : decide();
          if (decision === null) return;
          waiting.delete(settle); signal.removeEventListener('abort', settle); resolve(decision);
        };
        waiting.add(settle); signal.addEventListener('abort', settle, { once: true });
      });
    },
    /** After a stdout line was read: a held call whose proposal arrived is decided. */
    settle() { for (const settle of [...waiting]) settle(); },
    /** The turn's output ended (exit, refusal, cancellation or its timeout): every call still held is refused. */
    close() { closed = true; for (const settle of [...waiting]) settle(); },
  });
}
