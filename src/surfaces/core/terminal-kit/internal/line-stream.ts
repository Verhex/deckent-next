import { toolGuidance } from './tool-line.js';
import { decisionText, redactForRecord, terminalLineEnd, terminalSafeText, EMPTY_KNOWN_SECRETS, recordTextField, type KnownSecretSnapshot } from '#platform/index.js';
import type { AgentChatMessage, TurnDelta } from './turn-stream.js';

type Sink = { write(text: string): unknown };
type Finish = Extract<TurnDelta, { kind: 'done' }>['finish'];
export type LineTurnOutcome = Readonly<{
  /** Messages the turn appended (assistant and tool); the caller continues its history from exactly these. */
  appended: readonly AgentChatMessage[];
  /** Set when the turn compacted the history: it replaces every non-system message of the caller's history. */
  compacted: readonly AgentChatMessage[] | null;
  finish: Finish | null;
  answer: string;
  /** An approval card was raised: line mode has nobody to decide it, so the turn was cancelled. */
  approvalRefused: boolean;
}>;

/**
 * Line mode (pipe, no terminal) writes the answer as it arrives, one complete line at a time: plain text on `out`, no ANSI, the last line
 * ended. Tool results and approval cards are one plain line each on `err`, so a pipe carries the answer alone. Line mode cannot decide an
 * approval card (no owner is at the other end): the first card cancels the turn through `cancel`, and nothing is allowed. A pipe cannot take
 * back what it wrote, so unresolved secret prefixes are held before complete visible lines are projected. Secrets may include newlines;
 * the record stream's bounded lookback prevents a prefix being committed on the preceding line. Split escapes stay whole. A newline inside an escape
 * ends no line, so a value around an OSC that swallows its newline is never split between two writes. The held tail is never larger than
 * the turn's own answer text, which the outcome already carries.
 */
export type LineTurnIo = Readonly<{ out: Sink; err: Sink; cancel: () => void;
  /** `out` and `err` are the same terminal screen: only then is the line break around a note drawn. A pipe carries the answer verbatim. */
  sameScreen?: boolean;
  knownSecrets?: KnownSecretSnapshot;
  /** The caller's human-surface projection of untrusted text (record redaction, escapes/controls removed, hidden characters marked):
   * `prose` for the answer, `exact` for tool targets and approval summaries. */
  project: (text: string, context: 'exact' | 'prose') => string;
  /** The caller's catalog lines for a finished tool call and for a refused approval card. */
  toolLine: (call: Readonly<{ name: string; target: string | null; status: string | null; ms: number | null; effect?: 'unknown' }>) => string;
  /** `ran`: the card asked only to show the result of a call that already ran. */
  approvalLine: (summary: string, ran: boolean, unshown: boolean) => string }>;
export async function streamLineTurn(stream: AsyncIterable<TurnDelta>, io: LineTurnIo): Promise<LineTurnOutcome> {
  const appended: AgentChatMessage[] = [];
  let change: { readonly callId: string; text: string } | null = null; // owner 379: the finished edit's change, held until its line is written
  let compacted: readonly AgentChatMessage[] | null = null, finish: Finish | null = null, answer = '', held = '', lineOpen = false, approvalRefused = false;
  let broken = false;
  const write = (text: string) => {
    if (text.length === 0) return;
    // On one screen, the line a note already ended is not ended a second time by the answer's own newline.
    io.out.write(broken && text.startsWith('\n') ? text.slice(1) : text); lineOpen = !text.endsWith('\n'); broken = false;
  };
  const feed = (text: string) => {
    // Only complete visible lines are written; an open OSC holds its line (it shows nothing until BEL, ST or the next ESC anyway).
    const buffer = held + text, cut = terminalLineEnd(buffer);
    held = buffer.slice(cut);
    write(io.project(buffer.slice(0, cut), 'prose'));
  };
  const field = recordTextField(io.knownSecrets ?? EMPTY_KNOWN_SECRETS, feed, terminalSafeText, terminalLineEnd);
  const flush = () => { if (held) { write(io.project(held, 'prose')); held = ''; } };
  /** The sentence before a note is written whole first, unless its end may still become a secret. */
  const note = (line: string) => {
    if (field.settle()) flush();
    if (io.sameScreen && lineOpen && !broken) { io.err.write('\n'); broken = true; }
    io.err.write(`${io.project(line, 'exact').replace(/\s+/gu, ' ').trim()}\n`);
  };
  const finishText = () => { field.finish(); flush(); };
  for await (const delta of stream) {
    if (delta.kind === 'text') {
      answer += delta.text; field.push(delta.text);
    }
    else if (delta.kind === 'capacity' && delta.wait) note(delta.wait);
    else if (delta.kind === 'message') appended.push(delta.message);
    else if (delta.kind === 'compacted') { compacted = delta.messages; appended.length = 0; }
    else if (delta.kind === 'tool' && delta.phase === 'started') change = delta.toolClass === 'edit' ? { callId: delta.callId, text: '' } : null;
    else if (delta.kind === 'output') { if (change?.callId === delta.callId && delta.stream === 'stdout') change.text += delta.text; }
    else if (delta.kind === 'tool' && delta.phase === 'finished') {
      const last = appended.at(-1);
      const hint = last?.role === 'tool' && last.toolCallId === delta.callId && last.name === delta.name ? toolGuidance(last.name, last.content) : null;
      note(hint ? `${io.toolLine(delta)} · ${hint}` : io.toolLine(delta));
      const shown = change?.callId === delta.callId && delta.status === 'ok' ? io.project(change.text, 'exact').trimEnd() : ''; change = null;
      if (shown) io.err.write(`${shown}\n`);
    } else if (delta.kind === 'approval' && delta.phase === 'requested' && !approvalRefused) {
      approvalRefused = true;
      note(io.approvalLine(decisionText(delta.summary, text => redactForRecord(text, io.knownSecrets), { known: io.knownSecrets }), delta.purpose === 'show-result', delta.preview === ''));
      io.cancel();
    } else if (delta.kind === 'done') {
      finish = delta.finish;
      finishText();
      if (answer.length === 0 && delta.note) { write(io.project(delta.note, 'prose')); answer = delta.note; }
    }
  }
  finishText();
  if (lineOpen && !broken) write('\n');
  return Object.freeze({ appended, compacted, finish, answer, approvalRefused });
}
