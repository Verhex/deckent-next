import type { AgentTurnMessage } from './contract.js';

export const ACTIVE_WORK_NOTE_MARK = '\n\n--- deckent session note: active work ';
const interrupted = ACTIVE_WORK_NOTE_MARK + '(written by the terminal) ---\nThe reply was interrupted ';
const unknown = 'Outcome unknown: ';

/** Model-facing context only. A call fingerprint can raise the approval floor, never lower it. */
export function interruptedReply(cause: 'stopped' | 'disconnected', calls: ReadonlySet<string>): AgentTurnMessage {
  const when = cause === 'stopped' ? 'during service shutdown' : 'when the service connection was lost';
  return { role: 'user', content: interrupted + when + '. Completed tool results are above.'
    + (calls.size ? '\n' + unknown + [...calls].join(', ') : '') };
}

export function interruptedCalls(message: AgentTurnMessage | undefined): string[] | null {
  if (message?.role !== 'user' || !message.content.startsWith(interrupted)) return null;
  const line = message.content.split('\n').find(row => row.startsWith(unknown));
  return line ? line.slice(unknown.length).split(', ').filter(call => /^[a-z][a-z0-9_]{1,63}(?:#[a-f0-9]{64})?$/u.test(call)) : [];
}
