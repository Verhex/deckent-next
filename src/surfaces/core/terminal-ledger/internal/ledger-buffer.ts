import type { WorkLedgerEntry } from './work-ledger.js';

/**
 * Ink `Static` prints each item once and tracks progress by array length, so a trimmed-but-constant-length array
 * stops printing. The buffer only appends; after a commit has printed every pending row, the view compacts by
 * starting a new epoch (a fresh `Static`) that holds only rows appended after that commit.
 */
export type LedgerRow = Readonly<{ seq: number; entry: WorkLedgerEntry }>;
/** `history`: the newest rows of the conversation since the last `/clear`, bounded, for the full-window chat viewport (TERMINAL-SABIT-DUZEN),
 * which draws them itself instead of Ink `Static`; the inline layout ignores it. */
export type LedgerBuffer = Readonly<{ epoch: number; nextSeq: number; pending: readonly LedgerRow[]; tail: readonly WorkLedgerEntry[]; history: readonly LedgerRow[] }>;

export const LEDGER_TAIL_LIMIT = 200;
export const LEDGER_COMPACT_AT = 64;

export const EMPTY_LEDGER: LedgerBuffer = Object.freeze({ epoch: 0, nextSeq: 0, pending: Object.freeze([]), tail: Object.freeze([]), history: Object.freeze([]) });

/** `historyLimit`: rows the full-window viewport can scroll back through (`terminal.viewportRows`); 0 keeps no history (inline layout). */
export function appendLedger(buffer: LedgerBuffer, entries: readonly WorkLedgerEntry[], tailLimit = LEDGER_TAIL_LIMIT, historyLimit = 0): LedgerBuffer {
  if (entries.length === 0) return buffer;
  const rows = entries.map((entry, index) => Object.freeze({ seq: buffer.nextSeq + index, entry }));
  const tail = [...buffer.tail, ...entries], history = historyLimit > 0 ? [...buffer.history, ...rows] : [];
  return Object.freeze({ epoch: buffer.epoch, nextSeq: buffer.nextSeq + entries.length, pending: Object.freeze([...buffer.pending, ...rows]),
    tail: Object.freeze(tail.length > tailLimit ? tail.slice(-tailLimit) : tail),
    history: Object.freeze(history.length > historyLimit ? history.slice(-historyLimit) : history) });
}

/** `printed` is the pending length observed at a commit; rows appended after that commit stay pending. */
export function compactLedger(buffer: LedgerBuffer, printed: number, compactAt = LEDGER_COMPACT_AT): LedgerBuffer {
  if (printed < compactAt || printed > buffer.pending.length) return buffer;
  return Object.freeze({ ...buffer, epoch: buffer.epoch + 1, pending: Object.freeze(buffer.pending.slice(printed)) });
}

import { isAttachmentMessage, type AgentChatMessage, type ChatTurnMessage } from '#surfaces/core/terminal-kit/index.js';
export type { AgentChatMessage, ChatTurnMessage };

/** Keeps the system instruction and the newest messages; `limit` counts every message including the system one. */
export function boundChatHistory(system: ChatTurnMessage, history: readonly ChatTurnMessage[], limit: number): readonly ChatTurnMessage[] {
  const recent = history.filter(message => message.role !== 'system' && (message.role !== 'assistant' || message.content.trim()));
  return Object.freeze([system, ...recent.slice(-Math.max(1, limit - 1))]);
}

/**
 * Agent history window (until token admission, T-L5): the system instruction and the newest whole exchanges. The window always
 * starts at a user message, so a tool result is never kept without the assistant call that asked for it; the newest exchange is
 * kept whole even when it alone exceeds `limit`.
 */
export function boundAgentHistory(system: AgentChatMessage, history: readonly AgentChatMessage[], limit: number): readonly AgentChatMessage[] {
  const recent = history.filter(message => message.role !== 'system' && (message.role !== 'assistant' || message.content.trim() || message.toolCalls.length));
  let start = Math.max(0, recent.length - Math.max(1, limit - 1));
  while (start < recent.length && recent[start]!.role !== 'user') start += 1;
  if (start >= recent.length) {
    start = recent.length;
    while (start > 0 && recent[start - 1]!.role !== 'user') start -= 1;
    start = Math.max(0, start - 1);
  }
  // 267: an exchange that starts with the person's line keeps the `@file` attachment message sent just before it.
  if (isAttachmentMessage(recent[start - 1])) start -= 1;
  return Object.freeze([system, ...recent.slice(start)]);
}

/** The whole agent history behind the system instruction: its lifecycle is the runtime's measurement and compaction, not a count. */
export function agentHistory(system: AgentChatMessage, history: readonly AgentChatMessage[]): readonly AgentChatMessage[] {
  return Object.freeze([system, ...history.filter(message => message.role !== 'system' && (message.role !== 'assistant' || message.content.trim() || message.toolCalls.length))]);
}

/** 267/305: restore marks by position in the retained suffix and the request immediately after the summary.
 * A summarized tool group can separate those two ranges in the original history. Never match the summary itself. */
export function remarkAttachments(before: readonly AgentChatMessage[], after: readonly AgentChatMessage[],
  request: readonly AgentChatMessage[] = before): readonly AgentChatMessage[] {
  const out = [...after];
  let next = out.length - 1;
  const match = (source: readonly AgentChatMessage[], index: number) => {
    for (; next > 0 && index >= 0; next--, index--) {
      const was = source[index]!, now = out[next]!;
      if (was.role !== now.role || was.content !== now.content) break;
      if (isAttachmentMessage(was) && now.role === 'user') out[next] = { ...now, attachment: true as const };
    }
  };
  match(before, before.length - 1);
  // After a gap, only the original request can carry a mark. A later engine note is also a user message.
  if (next > 0 && out.slice(1, next + 1).every(message => message.role === 'user')) {
    let end = request.length - 1;
    while (end >= 0 && request[end]!.role !== 'user') end--;
    // Steers may follow the original run even when tool groups separated them before the cut.
    let start = end;
    while (start > 0 && request[start - 1]!.role === 'user') start--;
    next = Math.min(next, end - start + 1);
    match(request, start + next - 1);
  }
  return Object.freeze(out);
}

/** The plain (tool-less) form of an agent history, for the non-streaming path. */
export function plainChatHistory(history: readonly AgentChatMessage[]): readonly ChatTurnMessage[] {
  return Object.freeze(history.flatMap(message => message.role === 'tool' ? [] : [{ role: message.role, content: message.content }]));
}
