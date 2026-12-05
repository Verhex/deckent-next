/**
 * Codex tool calls reach the bridge over HTTP while the stdout line that proposes them travels on another channel, so a call can
 * arrive before its proposal is read (the CLI publishes the item before it calls, but nothing orders the two channels). A held call
 * waits for its own decision (`decide`: true accept, false refuse, null not yet), decided again after every stdout line, and keeps
 * apart why it did not run: `refused` (the decision refused), `ended` (the process's output ended without its proposal; in the sandbox: the tree exited) or `cancelled`
 * (its signal aborted: the call, the turn or the bridge's approval deadline). No time bound of its own. Count bound: every held call
 * is a new call the bridge has already reserved a replay entry and frame for (`replayMaxEntries` and `replayMaxBytes` per turn).
 */
export type ProposalHoldOutcome = 'accepted' | 'refused' | 'ended' | 'cancelled';
export function proposalHolds() {
  const waiting = new Set<() => void>();
  let closed = false;
  const outcome = (decide: () => boolean | null, signal: AbortSignal): ProposalHoldOutcome | null => {
    if (signal.aborted) return 'cancelled';
    const decision = decide();
    return decision === true ? 'accepted' : decision === false ? 'refused' : closed ? 'ended' : null;
  };
  return Object.freeze({
    hold(decide: () => boolean | null, signal: AbortSignal): Promise<ProposalHoldOutcome> {
      const first = outcome(decide, signal);
      if (first !== null) return Promise.resolve(first);
      return new Promise<ProposalHoldOutcome>(resolve => {
        const settle = () => {
          const decided = outcome(decide, signal);
          if (decided === null) return;
          waiting.delete(settle); signal.removeEventListener('abort', settle); resolve(decided);
        };
        waiting.add(settle); signal.addEventListener('abort', settle, { once: true });
      });
    },
    /** After a stdout line was read: a held call whose proposal arrived is decided. */
    settle() { for (const settle of [...waiting]) settle(); },
    /** The process's output ended (in the sandbox: the tree exited) after its last line: a call still without its proposal ends `ended`. */
    close() { closed = true; for (const settle of [...waiting]) settle(); },
  });
}
