import { describeAgentToolCallTarget, summarizeAgentToolResult, trackedChangesOfToolResult, type AgentChatMessage, type ToolResultSummary, type ToolTrackedChanges,
  type TurnDelta } from '#surfaces/core/terminal-kit/index.js';
import { EMPTY_KNOWN_SECRETS, EMPTY_RECORD_STREAM, feedRecordStream, finishRecordStream, previewRecordStream, type RecordStreamState, type KnownSecretSnapshot, terminalLineEnd, terminalSafeText } from '#platform/index.js';
import { EMPTY_SEGMENTER, feedSegmenter, flushSegmenter, segmenterTail, type LiveTail, type Segment, type SegmenterState } from './stream-segmenter.js';

/**
 * Pure assistant-turn presentation state machine: (state, delta, now) → finished units for `Static`, the live tail, the
 * reasoning narration and, on `done`, the turn footer. Reasoning text is only counted, never shown as the answer; the
 * narration collapses into one summary unit when the answer starts (legacy 7108 collapsed reasoning fact). The clock is
 * injected so the machine stays deterministic.
 */
type TurnFinish = Extract<TurnDelta, { kind: 'done' }>['finish'];
type AnswerUnit = Segment & Readonly<{ lead: boolean }>;
type ReasoningUnit = Readonly<{ kind: 'reasoning'; tokens: number; approximate: boolean; elapsedMs: number }>;
type ContextView = Readonly<{ promptTokens: number; windowTokens: number | null; quality: Extract<TurnDelta, { kind: 'context' }>['quality'] }>;
/** The part of a turn that was running (TL-A): summarizing older messages, the model's answer, or a tool call. */
export type TurnStage = 'compaction' | 'model' | 'tool';
/** `cancelledDuring` (TL-A D5): only a cancelled turn carries it, derived here because the engine's note never reaches the surface on Esc. */
export type FooterUnit = Readonly<{ kind: 'footer'; elapsedMs: number; promptTokens: number | null; completionTokens: number | null;
  reasoningTokens: number | null; finish: TurnFinish; note?: string | null; context?: ContextView; cancelledDuring?: TurnStage;
  /** B7 F3: an error ending that is a plan's refusal (the note names the cause and the /do step); the footer then adds no stream-error words. */
  planRefused?: true; windowRefused?: true }>;
type ToolDelta = Extract<TurnDelta, { kind: 'tool' }>;
/** One finished agent tool call: a single visible line (legacy defect: silent tool rounds). `cleanup` (Astra 2124) only ever
 * arrives on a host shell call; the row shows a suffix for `group-ended`/`unverified` and nothing for `clean` or absent.
 * `summary` (TL-B D2) is set only for a finished read-class call whose own result text matched a known shape. */
export type ToolUnit = Readonly<{ kind: 'tool'; name: string; target: string | null; status: NonNullable<ToolDelta['status']>; ms: number;
  cleanup?: ToolDelta['cleanup']; effect?: ToolDelta['effect']; summary?: ToolResultSummary;
  /** FA-TRACKED-WARN: a full-access shell call deleted or overwrote git-tracked files (counts from its result's trusted leading metadata;
   * the result text names them). */
  trackedChanges?: ToolTrackedChanges;
  /** DENY-WORDING (T2-FOLLOWUP): a `denied` call whose approval the owner declined on the card (`approval.settled` deny for this call), not a
   * policy rule's refusal. */
  declined?: true;
  /** Owner 379: the change a finished edit reported on its output stream (unified diff, sanitized and masked as live output is; bounded by its producer). */
  diff?: string }>;
/** alpha.59 L6 (owner 2026-10-30, the Claude Code collapsed read group): two or more consecutive finished read-class calls (the tool's declared
 * class `read`, status ok, no approval card, no tracked or cleanup mark) and the thinking between them, settled as ONE row. Presentation only:
 * `steps` keeps every call's own unit, in order, for the expanded view; the history and the audit are untouched. */
export type ToolGroupStep = ToolUnit | ReasoningUnit;
type ToolGroupUnit = Readonly<{ kind: 'tool-group'; steps: readonly ToolGroupStep[] }>;
/** The running call; `output` is the sanitized tail of its streamed output (T-L4 slice 3c-ii), shown live and never printed after. `groupable`:
 * a read-class call without an approval card, shown inside the open read group's live line. */
export type ActiveTool = Readonly<{ callId: string; name: string; target: string | null; startedAtMs: number; output: string; groupable?: boolean }>;
/** Characters of a running call's streamed output kept for the live region. */
export const LIVE_OUTPUT_TAIL_CHARS = 2_048;

/** The one terminal sanitizer (platform output): untrusted text loses every escape sequence and control character but newline/tab. */
export { terminalSafeText };
/** The history was compacted during the turn (T-L5b): one visible line, never a silent change. */
type CompactionUnit = Readonly<{ kind: 'compaction'; replacedMessages: number }>;
export type AssistantUnit = AnswerUnit | ReasoningUnit | ToolUnit | ToolGroupUnit | CompactionUnit | FooterUnit;
export type Narration = Readonly<{ tokens: number; approximate: boolean; startedAtMs: number }>;
/** A silent wait of the turn (TL-A D1): the model preparing its answer (measurement, prompt processing) or the service summarizing. */
export type WaitingView = Readonly<{ kind: 'model' | 'compaction'; sinceMs: number }>;
/** Raw reasoning kept for the preview (TL-A D6); it is sanitized only when shown, so a sequence split across deltas is still removed. */
const REASONING_PREVIEW_CHARS = 2_048;
/** Lines of the reasoning preview under the narration. */
const REASONING_PREVIEW_LINES = 2;

const EMPTY_TOOL_RECORD = Object.freeze({ stdout: EMPTY_RECORD_STREAM, stderr: EMPTY_RECORD_STREAM });

type Usage = Readonly<{ promptTokens: number; completionTokens: number; reasoningTokens: number | null }>;
export type AssistantStreamState = Readonly<{
  startedAtMs: number;
  known: KnownSecretSnapshot;
  answerRecord: RecordStreamState;
  reasoningRecord: RecordStreamState;
  outputRecord: Readonly<Record<'stdout' | 'stderr', RecordStreamState>>;
  phase: 'waiting' | 'reasoning' | 'answering' | 'done';
  segmenter: SegmenterState;
  reasoningChars: number;
  reasoningStartedAtMs: number | null;
  answered: boolean;
  /** B7 F3: a `propose_work` plan is being made in this turn (planning or a quota wait, not yet admitted); an error ending is then that plan's refusal, explained by the turn's note. */
  planning?: boolean;
  usage: Usage | null;
  /** Completion tokens of earlier rounds of the same turn (a tool round starts a new model round). */
  earlierCompletionTokens: number;
  activeTool: ActiveTool | null;
  /** The last call ended as cancelled and nothing followed it yet: a cancel then still names the tool as the stopped part. */
  toolCancelled?: boolean;
  /** The latest round's measured prompt against the window (T-L5). */
  context: ContextView | null;
  /** What a `waiting` phase waits for, and since when (TL-A D1). */
  waitingFor: WaitingView['kind'];
  waitingSinceMs: number;
  /** The current round's reasoning tail, unsanitized and bounded (TL-A D6). */
  reasoningTail: string;
  /** Tool-line display derived from the turn's `message` deltas (TL-B D2), by call id until the call's line is printed: a grep/glob
   * call's pattern-first target, a call's result summary (null when its text matched no known shape). Only these small values are kept. */
  toolLineTargets: ReadonlyMap<string, string>;
  toolLineSummaries: ReadonlyMap<string, ToolResultSummary | null>;
  /** FA-TRACKED-WARN: a finished shell call's tracked-file counts, read from the same result message (only calls that have them). */
  toolLineTracked: ReadonlyMap<string, ToolTrackedChanges>;
  /** Calls whose approval the owner declined this turn (settled `deny`), until their line is printed. */
  toolLineDeclined: ReadonlySet<string>;
  /** Calls that raised an approval card this turn: never grouped (alpha.59 L6), until their line is printed. */
  toolLineApproval: ReadonlySet<string>;
  /** The open read group (alpha.59 L6): finished grouped calls and the thinking between them, not printed yet. */
  toolGroup: readonly ToolGroupStep[];
}>;
export type AssistantStreamStep = Readonly<{
  state: AssistantStreamState;
  /** Units finished by this delta only (never cumulative), in print order. */
  staticUnits: readonly AssistantUnit[];
  liveTail: LiveTail;
  narration: Narration | null;
  footer: FooterUnit | null;
  /** The tool call running now, for the live region; null otherwise. */
  activeTool: ActiveTool | null;
  /** The silent wait shown in the live region, when nothing else is running (TL-A D1). */
  waiting: WaitingView | null;
  /** Last lines of the reasoning while it streams, sanitized; empty once the answer or a tool call starts (TL-A D6). */
  reasoningPreview: readonly string[];
  /** The open read group, for its one live line (alpha.59 L6); empty when none is open. */
  toolGroup: readonly ToolGroupStep[];
}>;

/** Roughly four characters per token until the provider reports reasoning usage. */
const approxTokens = (chars: number): number => Math.ceil(chars / 4);

export function startAssistantStream(nowMs: number, known: KnownSecretSnapshot = EMPTY_KNOWN_SECRETS): AssistantStreamState {
  return Object.freeze({ startedAtMs: nowMs, known, answerRecord: EMPTY_RECORD_STREAM, reasoningRecord: EMPTY_RECORD_STREAM, outputRecord: EMPTY_TOOL_RECORD, phase: 'waiting', segmenter: EMPTY_SEGMENTER, reasoningChars: 0, reasoningStartedAtMs: null, answered: false, usage: null,
    earlierCompletionTokens: 0, activeTool: null, context: null, waitingFor: 'model', waitingSinceMs: nowMs, reasoningTail: '', toolLineTargets: new Map(),
    toolLineSummaries: new Map(), toolLineTracked: new Map(), toolLineDeclined: new Set<string>(), toolLineApproval: new Set<string>(), toolGroup: [] });
}

/** The first step of a turn, before any delta: the model is being prepared (TL-A D1). */
export function openAssistantStream(nowMs: number, known?: KnownSecretSnapshot): AssistantStreamStep {
  return step(startAssistantStream(nowMs, known), []);
}

/** The last non-empty lines of reasoning text, sanitized like any untrusted output (TL-A D6). */
export function reasoningPreviewLines(raw: string, lines = REASONING_PREVIEW_LINES): string[] {
  return terminalSafeText(raw).split('\n').map(line => line.replace(/\s+/gu, ' ').trim()).filter(line => line.length > 0).slice(-lines);
}

function waitingOf(state: AssistantStreamState): WaitingView | null {
  return state.phase === 'waiting' && state.activeTool === null ? Object.freeze({ kind: state.waitingFor, sinceMs: state.waitingSinceMs }) : null;
}

/** The part of the turn running now (TL-A D5): a tool call, a summary still being written, or else the model. */
function stageOf(state: AssistantStreamState): TurnStage {
  if (state.activeTool || (state.phase === 'waiting' && state.toolCancelled)) return 'tool';
  return state.phase === 'waiting' && state.waitingFor === 'compaction' ? 'compaction' : 'model';
}

function reasoningSummary(state: AssistantStreamState, nowMs: number): ReasoningUnit {
  const reported = state.usage?.reasoningTokens ?? null;
  return Object.freeze({ kind: 'reasoning', tokens: reported ?? approxTokens(state.reasoningChars), approximate: reported === null,
    elapsedMs: Math.max(0, nowMs - (state.reasoningStartedAtMs ?? nowMs)) });
}

function answerUnits(segments: readonly Segment[], answered: boolean): AnswerUnit[] {
  return segments.map((segment, index) => Object.freeze({ ...segment, lead: !answered && index === 0 }));
}

export function narrationOf(state: AssistantStreamState): Narration | null {
  if (state.phase !== 'reasoning') return null;
  const reported = state.usage?.reasoningTokens ?? null;
  return Object.freeze({ tokens: reported ?? approxTokens(state.reasoningChars), approximate: reported === null, startedAtMs: state.reasoningStartedAtMs ?? state.startedAtMs });
}

function step(state: AssistantStreamState, staticUnits: readonly AssistantUnit[], footer: FooterUnit | null = null): AssistantStreamStep {
  const pending = previewRecordStream(state.answerRecord, state.known, terminalSafeText);
  const liveTail = segmenterTail({ ...state.segmenter, partial: state.segmenter.partial + pending });
  const activeTool = state.activeTool ? { ...state.activeTool, output: (state.activeTool.output + previewRecordStream(state.outputRecord.stdout, state.known, terminalSafeText) + previewRecordStream(state.outputRecord.stderr, state.known, terminalSafeText)).slice(-LIVE_OUTPUT_TAIL_CHARS) } : null;
  return Object.freeze({ state, staticUnits: Object.freeze([...staticUnits]), liveTail, narration: narrationOf(state), footer,
    activeTool, waiting: waitingOf(state), toolGroup: state.toolGroup,
    reasoningPreview: Object.freeze(state.phase === 'reasoning' ? reasoningPreviewLines(state.reasoningTail + previewRecordStream(state.reasoningRecord, state.known, terminalSafeText)) : []) });
}

/** A tool call's display target comes from the model's arguments (a path, pattern or command line): shown sanitized, on one line. */
const safeTarget = (target: string | null) => target === null ? null : terminalSafeText(target).replace(/\s*\n\s*/gu, ' ');

/**
 * TL-B D2 from what the turn already streams (never a wire field, never the C12 approval resource, which stays the engine's target):
 * the assistant message's own call arguments give grep/glob their pattern-first target, the call's result message (always right before
 * `tool.finished`) its summary.
 */
function noteToolLine(state: AssistantStreamState, message: AgentChatMessage): AssistantStreamState {
  if (message.role === 'tool') {
    const tracked = trackedChangesOfToolResult(message.name, message.content);
    return Object.freeze({ ...state, toolLineSummaries: new Map(state.toolLineSummaries).set(message.toolCallId, summarizeAgentToolResult(message.name, message.content)),
      ...(tracked ? { toolLineTracked: new Map(state.toolLineTracked).set(message.toolCallId, tracked) } : {}) });
  }
  if (message.role !== 'assistant' || message.toolCalls.length === 0) return state;
  const targets = new Map(state.toolLineTargets);
  for (const call of message.toolCalls) { const target = describeAgentToolCallTarget(call.name, call.argumentsJson); if (target !== null) targets.set(call.id, target); }
  return Object.freeze({ ...state, toolLineTargets: targets });
}

/** Answer text that shows something; blank text between grouped calls never breaks the group and is not printed inside it. */
const visible = (units: readonly AnswerUnit[]) => units.some(unit => unit.markdown.trim() !== '');
const toolCount = (steps: readonly ToolGroupStep[]) => steps.filter(step => step.kind === 'tool').length;
/** A call that may join the read group: its declared class is `read` and it raised no approval card (alpha.59 L6). */
const groupable = (state: AssistantStreamState, delta: ToolDelta) => delta.toolClass === 'read' && !state.toolLineApproval.has(delta.callId);
/** A settled read group: one group row for two or more calls, a lone call's own line(s) otherwise (nothing to collapse). */
const groupUnits = (steps: readonly ToolGroupStep[]): readonly AssistantUnit[] => toolCount(steps) > 1 ? [Object.freeze({ kind: 'tool-group' as const, steps })] : steps;
function closeGroup(state: AssistantStreamState): Readonly<{ state: AssistantStreamState; units: readonly AssistantUnit[] }> {
  return state.toolGroup.length === 0 ? { state, units: [] } : { state: Object.freeze({ ...state, toolGroup: [] }), units: groupUnits(state.toolGroup) };
}

export function renderAssistantStream(state: AssistantStreamState, delta: TurnDelta, nowMs: number): AssistantStreamStep {
  if (state.phase === 'done') return step(state, []);
  if (delta.kind === 'output') {
    const active = state.activeTool;
    if (!active || active.callId !== delta.callId) return step(state, []);
    const fed = feedRecordStream(state.outputRecord[delta.stream], delta.text, state.known, terminalSafeText, terminalLineEnd);
    const output = `${active.output}${fed.text}`.slice(-LIVE_OUTPUT_TAIL_CHARS);
    return step(Object.freeze({ ...state, outputRecord: Object.freeze({ ...state.outputRecord, [delta.stream]: fed.state }), activeTool: Object.freeze({ ...active, output }) }), []);
  }
  if (delta.kind === 'message') return step(noteToolLine(state, delta.message), []);
  if (delta.kind === 'person-step' || delta.kind === 'capacity') return step(state, []); // Handled by the workline.
  // v31: a `propose_work` plan's progress is the workline's /do wait and /tasks handoff, never a scrollback row here.
  if (delta.kind === 'work') return step((delta.phase !== 'admitted') === !!state.planning ? state : Object.freeze({ ...state, planning: delta.phase !== 'admitted' }), []);
  // DENY-WORDING: the card's settlement says who refused a call; the line then says "you declined", not a policy refusal.
  // alpha.59 L6: a call that asks for approval is never grouped; the open group settles before its card.
  if (delta.kind === 'approval' && delta.phase === 'requested') {
    const closed = closeGroup(state), active = closed.state.activeTool;
    return step(Object.freeze({ ...closed.state, toolLineApproval: new Set(state.toolLineApproval).add(delta.callId),
      activeTool: active?.callId === delta.callId ? Object.freeze({ ...active, groupable: false }) : active }), closed.units);
  }
  if (delta.kind === 'approval') return step(delta.phase === 'settled' && delta.outcome === 'deny'
    ? Object.freeze({ ...state, toolLineDeclined: new Set(state.toolLineDeclined).add(delta.callId) }) : state, []);
  // The summary landed: the round is prepared again, counted from now.
  if (delta.kind === 'compacted') {
    const closed = closeGroup(state);
    return step(Object.freeze({ ...closed.state, waitingFor: 'model' as const, waitingSinceMs: nowMs }), [...closed.units, Object.freeze({ kind: 'compaction' as const, replacedMessages: delta.replacedMessages })]);
  }
  if (delta.kind === 'context') {
    const view = Object.freeze({ promptTokens: delta.promptTokens, windowTokens: delta.windowTokens, quality: delta.quality });
    // A measurement after which the service summarizes starts that wait; a plain one is part of preparing the round.
    return step(Object.freeze({ ...state, context: view, toolCancelled: false, ...(delta.compacting ? { waitingFor: 'compaction' as const, waitingSinceMs: nowMs } : {}) }), []);
  }
  if (delta.kind === 'usage') {
    // Each round reports its own usage: the prompt is the latest context, completions add up over the turn.
    const earlier = state.earlierCompletionTokens + (state.usage?.completionTokens ?? 0);
    return step(Object.freeze({ ...state, earlierCompletionTokens: state.usage ? earlier : state.earlierCompletionTokens,
      usage: Object.freeze({ promptTokens: delta.promptTokens, completionTokens: delta.completionTokens, reasoningTokens: delta.reasoningTokens }) }), []);
  }
  if (delta.kind === 'tool') {
    // Text before a tool call is printed first; the call is one line; the next round starts a fresh reasoning narration.
    const pending = state.phase === 'reasoning' ? [reasoningSummary(state, nowMs)] : [];
    const settled = feedSegmenter(state.segmenter, finishRecordStream(state.answerRecord, state.known, terminalSafeText));
    const flushed = flushSegmenter(settled.state);
    const segments = [...settled.segments, ...flushed.segments];
    const text = answerUnits(segments, state.answered);
    const base = { ...state, phase: 'waiting' as const, segmenter: flushed.state, answerRecord: EMPTY_RECORD_STREAM, reasoningRecord: EMPTY_RECORD_STREAM, outputRecord: EMPTY_TOOL_RECORD, reasoningChars: 0, reasoningStartedAtMs: null, reasoningTail: '',
      answered: state.answered || text.length > 0, waitingFor: 'model' as const, waitingSinceMs: nowMs };
    const target = safeTarget(state.toolLineTargets.get(delta.callId) ?? delta.target), joins = groupable(state, delta);
    // alpha.59 L6: answer text or a call outside the group settles the open group first; the thinking before a grouped call joins it.
    const keep = !visible(text) && joins && state.toolGroup.length > 0;
    // Blank text dropped inside the group never takes the answer's lead label.
    const grouped = keep ? [...state.toolGroup, ...pending] : [], printed = keep ? [] : [...groupUnits(state.toolGroup), ...pending, ...text], answered = keep ? state.answered : base.answered;
    if (delta.phase === 'started') {
      return step(Object.freeze({ ...base, answered, toolGroup: grouped, activeTool: Object.freeze({ callId: delta.callId, name: delta.name, target, startedAtMs: nowMs, output: '', groupable: joins }) }),
        printed);
    }
    // The engine sends every call's result message before `tool.finished`; without one there is nothing to summarize.
    const summary = state.toolLineSummaries.get(delta.callId) ?? null, tracked = state.toolLineTracked.get(delta.callId);
    const active = state.activeTool, change = delta.toolClass === 'edit' && delta.status === 'ok' && active?.callId === delta.callId
      ? `${active.output}${finishRecordStream(state.outputRecord.stdout, state.known, terminalSafeText)}`.trimEnd() : '';
    const unit: ToolUnit = Object.freeze({ kind: 'tool', name: delta.name, target, status: delta.status ?? 'error',
      ms: delta.ms ?? Math.max(0, nowMs - (state.activeTool?.startedAtMs ?? nowMs)),
      ...(delta.cleanup !== undefined ? { cleanup: delta.cleanup } : {}), ...(delta.effect ? { effect: delta.effect } : {}), ...(summary !== null ? { summary } : {}),
      ...(change ? { diff: change } : {}), ...(tracked ? { trackedChanges: tracked } : {}), ...(delta.status === 'denied' && state.toolLineDeclined.has(delta.callId) ? { declined: true as const } : {}) });
    const targets = new Map(state.toolLineTargets), summaries = new Map(state.toolLineSummaries), trackedLines = new Map(state.toolLineTracked), declined = new Set(state.toolLineDeclined);
    const approvals = new Set(state.toolLineApproval);
    targets.delete(delta.callId); summaries.delete(delta.callId); trackedLines.delete(delta.callId); declined.delete(delta.callId); approvals.delete(delta.callId);
    // Only a clean success stays in the group: an error, a refusal or a durable mark (tracked files, cleanup) keeps its own visible line.
    const quiet = joins && unit.status === 'ok' && !unit.trackedChanges && (unit.cleanup === undefined || unit.cleanup === 'clean');
    return step(Object.freeze({ ...base, answered, toolGroup: quiet ? [...grouped, unit] : [], activeTool: null, toolCancelled: delta.status === 'cancelled', toolLineTargets: targets, toolLineSummaries: summaries, toolLineTracked: trackedLines,
      toolLineDeclined: declined, toolLineApproval: approvals }), quiet ? printed : [...printed, ...groupUnits(grouped), unit]);
  }
  if (delta.kind === 'reasoning') {
    const reasoning = state.phase === 'answering' ? {} : { phase: 'reasoning' as const, reasoningStartedAtMs: state.reasoningStartedAtMs ?? nowMs };
    const fed = feedRecordStream(state.reasoningRecord, delta.text, state.known, terminalSafeText, terminalLineEnd);
    return step(Object.freeze({ ...state, ...reasoning, reasoningRecord: fed.state, reasoningChars: state.reasoningChars + delta.text.length,
      reasoningTail: `${state.reasoningTail}${fed.text}`.slice(-REASONING_PREVIEW_CHARS) }), []);
  }
  const summary = state.phase === 'reasoning' ? [reasoningSummary(state, nowMs)] : [];
  if (delta.kind === 'text') {
    // Model text is untrusted too (it may quote files or command output): it is sanitized before it reaches the renderer.
    const record = feedRecordStream(state.answerRecord, delta.text, state.known, terminalSafeText, terminalLineEnd);
    const fed = feedSegmenter(state.segmenter, record.text);
    const units = answerUnits(fed.segments, state.answered);
    // alpha.59 L6: visible answer text settles the open read group; blank text between calls (and the thinking before it) keeps it open.
    const open = state.toolGroup.length > 0, closes = open && (delta.text.trim() !== '' || visible(units));
    return step(Object.freeze({ ...state, phase: 'answering', answerRecord: record.state, reasoningRecord: EMPTY_RECORD_STREAM, segmenter: fed.state,
      answered: state.answered || (units.length > 0 && (closes || !open)),
      toolGroup: closes ? [] : open ? [...state.toolGroup, ...summary] : state.toolGroup }), closes ? [...groupUnits(state.toolGroup), ...summary, ...units] : open ? [] : [...summary, ...units]);
  }
  const settled = feedSegmenter(state.segmenter, finishRecordStream(state.answerRecord, state.known, terminalSafeText));
  const flushed = flushSegmenter(settled.state);
  const usage = state.usage;
  const footer: FooterUnit = Object.freeze({ kind: 'footer', elapsedMs: Math.max(0, nowMs - state.startedAtMs), promptTokens: usage?.promptTokens ?? null,
    completionTokens: usage ? state.earlierCompletionTokens + usage.completionTokens : null, reasoningTokens: usage?.reasoningTokens ?? null, finish: delta.finish,
    ...(delta.note ? { note: delta.note } : {}), ...(state.context ? { context: state.context } : {}),
    ...(delta.windowRefused ? { windowRefused: delta.windowRefused } : {}),
    ...(delta.finish === 'cancelled' ? { cancelledDuring: stageOf(state) } : {}), ...(delta.finish === 'error' && state.planning && delta.note ? { planRefused: true as const } : {}) });
  const done = Object.freeze({ ...state, phase: 'done' as const, answerRecord: EMPTY_RECORD_STREAM, reasoningRecord: EMPTY_RECORD_STREAM, outputRecord: EMPTY_TOOL_RECORD, segmenter: flushed.state, answered: true, activeTool: null,
    toolGroup: [] });
  return step(done, [...groupUnits(state.toolGroup), ...summary, ...answerUnits([...settled.segments, ...flushed.segments], state.answered)], footer);
}

/** Non-streaming adapter: a complete reply is the text deltas of one turn followed by `done`. */
export function renderCompleteReply(reply: string, startedAtMs: number, nowMs: number, finish: TurnFinish = 'stop'): readonly AssistantUnit[] {
  let state = startAssistantStream(startedAtMs);
  const out: AssistantUnit[] = [];
  for (const delta of [{ kind: 'text', text: reply }, { kind: 'done', finish }] as const) {
    const next = renderAssistantStream(state, delta, nowMs);
    out.push(...next.staticUnits, ...(next.footer ? [next.footer] : []));
    state = next.state;
  }
  return Object.freeze(out);
}
