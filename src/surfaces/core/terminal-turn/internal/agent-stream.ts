import { randomUUID } from 'node:crypto';
import { interruptedReply, CHAT_STOP_NOTE, type AgentToolClass, type AgentTurnMessage, type AgentTurnStreamEvent, type ChatTurnCancellation, type ChatTurnCommand, type ChatTurnNotice, type ChatTurnResult, type ChatTurnSteer, type ChatTurnSteerResult, type ModelReference } from '#domain/index.js';
import { agentToolArgumentsDigest, turnReasonText, createAgentCompactionGuard, type AgentTurnAdmission } from '#engine/index.js';
import { t, resolveLocale, headlessDiagnosticIdentifier, isCodedError, DeckentError, optionalField, ErrorRegistry, type ConfigLoadOptions } from '#platform/index.js';
import type { PanelTurnBinding, TurnDelta, TurnSteer } from '#surfaces/core/terminal-kit/index.js';
import { terminalCompactionExpected } from './turn-phase.js';

/** Runtime `chatTurn` / `cancelChatTurn` (v12); the shipped executable wires the local runtime client. */
export interface TerminalAgentTurnPorts {
  chatTurn(projectRoot: string, command: ChatTurnCommand, onEvent: (event: AgentTurnStreamEvent) => void, options: ConfigLoadOptions,
    signal?: AbortSignal): Promise<ChatTurnResult>;
  cancelChatTurn(projectRoot: string, command: ChatTurnCancellation, options: ConfigLoadOptions): Promise<unknown>;
  /** Earlier v36 services reject unknown command fields. */
  supportsCardWindows?(root: string, options: ConfigLoadOptions): Promise<boolean>;
  /** Existing governed inspection of this round's settled measurement; failure leaves cache usage unknown. */
  settledUsage?(projectRoot: string, command: ChatTurnCommand, round: number, options: ConfigLoadOptions): Promise<NonNullable<Extract<TurnDelta, { kind: 'usage' }>['cache']> | null>;
  /** Local preflight; returns service admission for the summarizing phase when available. */
  preflight?(projectRoot: string, options: ConfigLoadOptions, reference?: ModelReference, scopeId?: string): Promise<AgentTurnAdmission | void>;
  /** PRE-8: the turn's provider credential decided without reading a value (`.deck`, project vault, main vault only with a grant); a refusal is
   * typed (`SECRET_GRANT_REQUIRED` …) and nothing reaches the service. Absent: the service's own pre-send check stays the only one. */
  credential?(projectRoot: string, options: ConfigLoadOptions, reference: ModelReference | undefined, scopeId: string): Promise<void>;
  /** alpha.59 L6: the declared class of a registered tool by its name (null: not a tool this client knows); presentation only. */
  toolClass?(name: string): AgentToolClass | null;
  /** v30 (owner S5): one person line for this client's running turn, joined at its next model-call boundary; absent: lines only queue. */
  steerChatTurn?(projectRoot: string, input: ChatTurnSteer, options: ConfigLoadOptions): Promise<ChatTurnSteerResult>;
  /** v30 (tema L6): a typed MCP start notice in the person's words (the composition's one renderer); absent: language-neutral kind and server. */
  describeNotice?(notice: ChatTurnNotice): string;
}
export interface TerminalAgentTurnInput {
  readonly projectRoot: string;
  readonly scopeId: string;
  readonly messages: readonly AgentTurnMessage[];
  readonly options: ConfigLoadOptions;
  readonly signal?: AbortSignal;
  /** `/reasoning off` (protocol v16): the turn asks the service to run every round without model thinking; absent otherwise. */
  readonly reasoning?: 'off';
  /** The terminal conversation (protocol v16, SCR-A): the service keeps its scratch area across the conversation's turns. */
  readonly sessionId?: string;
  /** MODES-3 (v17): the terminal was launched in full access; the service admits it only on the company grant. */
  readonly fullAccess?: true;
  /** T4 MODEL-SWITCH (v23): the session's pinned model; the service uses exactly it or refuses typed. */
  readonly reference?: ModelReference;
  /** v32: the session's language (the terminal's `--lang` choice included); the service replies, notices and cards in it. */
  readonly language?: ChatTurnCommand['language'];
  /** v36: this terminal opens windows and cards for the person after the turn; absent, the model is offered no step. */
  readonly personSteps?: true; readonly cardWindows?: ChatTurnCommand['cardWindows'];
  /** The turn's command identity once generated and, with a steer port, the way to add a person line to it (v30). */
  readonly onTurnBound?: (binding: PanelTurnBinding, steer?: TurnSteer) => void;
}
type Outcome = { readonly result: ChatTurnResult } | { readonly error: unknown };

/** Streams the service-owned turn/history and one final done; abort or early exit cancels the same command exactly once. */
export async function* streamTerminalAgentTurn(input: TerminalAgentTurnInput, ports: TerminalAgentTurnPorts): AsyncGenerator<TurnDelta> {
  input.signal?.throwIfAborted();
  const admission = await ports.preflight?.(input.projectRoot, input.options, input.reference, input.scopeId) ?? null;
  input.signal?.throwIfAborted();
  await ports.credential?.(input.projectRoot, input.options, input.reference, input.scopeId);
  input.signal?.throwIfAborted();
  const cardWindows = input.cardWindows && await ports.supportsCardWindows?.(input.projectRoot, input.options) ? input.cardWindows : undefined;
  input.signal?.throwIfAborted();
  const command: ChatTurnCommand = { schemaVersion: 1, scopeId: input.scopeId, turnId: randomUUID(), messages: [...input.messages],
    ...(input.reasoning === 'off' ? { reasoning: 'off' as const } : {}), ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    ...(input.fullAccess === true ? { fullAccess: true as const } : {}), ...(input.reference ? { reference: { ...input.reference } } : {}),
    ...optionalField('language', input.language), ...optionalField('cardWindows', cardWindows), ...(input.personSteps ? { personSteps: true as const } : {}) };
  let cancellation: Promise<unknown> | undefined;
  const cancel = () => cancellation ??= ports.cancelChatTurn(input.projectRoot, { schemaVersion: 1, scopeId: command.scopeId, turnId: command.turnId }, input.options)
    .catch(() => undefined);
  const local = new AbortController(), signal = input.signal ? AbortSignal.any([input.signal, local.signal]) : local.signal;
  // Preserve engine targets; the renderer derives display targets from message events.
  const queue: Array<{ delta: TurnDelta; usageRound: number | null }> = [], targets = new Map<string, string | null>(), names = new Map<string, string>();
  let outcome: Outcome | null = null, wake: (() => void) | null = null, roundText = '', turnText = '';
  // Follow measured history and mark at most one compaction per round using the service admission.
  const history: AgentTurnMessage[] = [...input.messages];
  let round = 0, compactedRound = 0;
  const compactionGuard = createAgentCompactionGuard(history);
  const notify = () => { const resume = wake; wake = null; resume?.(); };
  // A native round can interleave text and tools. Keep text until its own assistant message confirms it.
  let pendingText = '';
  const calls = new Map<string, string>(), unknown = new Set<string>();
  const missing = new Map<string, string>(), running = new Set<string>(), blocked = new Set<string>();
  const markUnknown = (id: string, name: string) => {
    if (ports.toolClass?.(name) === 'read') return;
    const raw = calls.get(id);
    if (raw === undefined) { unknown.add(name); return; }
    try { unknown.add(name + '#' + agentToolArgumentsDigest(name, JSON.parse(raw || '{}'))); }
    catch { unknown.add(name); }
  };
  const onEvent = (event: AgentTurnStreamEvent) => {
    // An active tool owns its output even if it chose the same id as the turn.
    if (event.kind === 'tool.output' && event.stream === 'stderr' && event.callId === command.turnId && !running.has(event.callId)) {
      const full = event.text === headlessDiagnosticIdentifier('HEADLESS_LOGIN_BUSY', { holder: 'slots' });
      queue.push({ delta: { kind: 'capacity', wait: full ? null : event.text }, usageRound: null }); notify(); return;
    }
    if (event.kind === 'text') { pendingText += event.text; roundText += event.text; turnText += event.text; }
    if (event.kind === 'message') {
      const message = event.message;
      if (message.role === 'assistant') {
        if (message.content) pendingText = '';
        for (const call of message.toolCalls) {
          blocked.add(call.id); // A model can announce a batch whose later calls never start.
          missing.set(call.id, call.name);
          calls.set(call.id, call.argumentsJson);
        }
      } else if (message.role === 'tool') {
        missing.delete(message.toolCallId);
        if (message.content === `[deckent] ${message.name}: error=cancelled`) blocked.add(message.toolCallId);
        if (!running.has(message.toolCallId)) calls.delete(message.toolCallId);
      }
    }
    // A card for showing the result comes after the call ran: that call is not blocked.
    if (event.kind === 'approval.requested') { if (event.purpose) blocked.delete(event.callId); else blocked.add(event.callId); }
    if (event.kind === 'approval.settled' && event.outcome === 'allow') blocked.delete(event.callId);
    if (event.kind === 'tool.finished') {
      const started = running.delete(event.callId);
      if (event.cleanup === 'unverified' || (started && event.status === 'cancelled' && !blocked.has(event.callId))) markUnknown(event.callId, event.name);
      // A disconnect can fall between the finish event and the result message. Keep the arguments until both arrive.
      if (!missing.has(event.callId)) calls.delete(event.callId);
    }
    if (event.kind === 'tool.started') { blocked.delete(event.callId); running.add(event.callId); roundText = ''; targets.set(event.callId, event.target); names.set(event.callId, event.name); }
    if (event.kind === 'message') { history.push(event.message); if (event.steerId) compactionGuard.steered(event.message); }
    if (event.kind === 'compacted') {
      const next = [...(history[0]?.role === 'system' ? [history[0]] : []), ...event.messages];
      compactionGuard.applied(history, next); history.splice(0, history.length, ...next); compactedRound = round;
    }
    if (event.kind === 'context') round = event.round;
    const compacting = event.kind === 'context' && admission !== null && event.round !== compactedRound && terminalCompactionExpected(history, event, admission, compactionGuard);
    const delta = toDelta(event, targets, compacting, names, admission?.compactionThresholdTokens), toolClass = delta.kind === 'tool' ? ports.toolClass?.(delta.name) ?? null : null;
    queue.push({ delta: delta.kind === 'tool' && toolClass ? { ...delta, toolClass } : delta, usageRound: event.kind === 'usage' ? event.round : null }); notify();
  };
  // Cancel at once when the caller aborts; the transport disconnect alone is only seen at the service's next write.
  const onAbort = () => { void cancel(); };
  const steer: TurnSteer | undefined = ports.steerChatTurn ? async (steerId, content) => (await ports.steerChatTurn!(input.projectRoot,
    { schemaVersion: 1, scopeId: command.scopeId, turnId: command.turnId, steerId, content }, input.options)).state : undefined;
  input.onTurnBound?.({ scopeId: command.scopeId, sessionId: command.sessionId ?? null, turnId: command.turnId, phase: 'command-generated' }, steer);
  signal.throwIfAborted();
  signal.addEventListener('abort', onAbort, { once: true });
  let finished = false;
  try {
    void ports.chatTurn(input.projectRoot, command, onEvent, input.options, signal)
      .then(result => { outcome = { result }; }, (error: unknown) => { outcome = { error }; }).finally(notify);
    for (;;) {
      while (queue.length > 0) {
        const { delta, usageRound } = queue.shift()!;
        const cache = usageRound !== null && ports.settledUsage && !signal.aborted
          ? await ports.settledUsage(input.projectRoot, command, usageRound, input.options).catch(() => null) : null;
        yield delta.kind === 'usage' && cache?.promptTokens === delta.promptTokens ? { ...delta, cache } : delta;
      }
      if (outcome) break;
      await new Promise<void>(resolve => { wake = resolve; if (queue.length > 0 || outcome) notify(); });
    }
    const settled = outcome as Outcome;
    finished = true;
    if ('result' in settled && settled.result.turnId !== command.turnId) throw ErrorRegistry.createError('AGENT_TURN_INVALID');
    const lost = 'error' in settled && (isCodedError(settled.error, 'LOCAL_RUNTIME_TRANSPORT') || isCodedError(settled.error, 'RUNTIME_SERVICE_TRANSPORT'));
    const stopped = 'result' in settled && settled.result.finish === 'error' && settled.result.note?.startsWith(CHAT_STOP_NOTE);
    if (!signal.aborted && (lost || stopped)) {
      // Keep call/result pairs without turning an unstarted call into an uncertain effect.
      const locale = resolveLocale(input.language);
      for (const [toolCallId, name] of missing) yield { kind: 'message', message: { role: 'tool', name, toolCallId,
        content: blocked.has(toolCallId) ? t('terminal.turn.notStarted', {}, locale) : t('terminal.turn.missingResult', {}, locale) } };
      if (pendingText.trim()) yield { kind: 'message', message: { role: 'assistant', content: pendingText, toolCalls: [] } };
      for (const [id, name] of missing) if (!blocked.has(id)) markUnknown(id, name);
      for (const id of running) if (!blocked.has(id) && !calls.has(id)) markUnknown(id, names.get(id)!);
      yield { kind: 'message', message: interruptedReply(stopped ? 'stopped' : 'disconnected', unknown) };
      if ('error' in settled) {
        const note = settled.error instanceof DeckentError && settled.error.params?.['workCommand']
          ? settled.error.localize?.(resolveLocale(input.language)).message ?? settled.error.message : t('terminal.turn.disconnected', {}, resolveLocale(input.language));
        yield { kind: 'done', finish: 'error', note, interruption: { cause: 'disconnected', uncertain: unknown.size > 0 } };
        return;
      }
    }
    // The cancel closed the stream before these calls' own finish: the person still learns that a running call may have changed its target.
    if (signal.aborted) for (const id of running) {
      const name = names.get(id)!, toolClass = ports.toolClass?.(name) ?? null;
      if (toolClass !== 'read' && !blocked.has(id)) yield { kind: 'tool', phase: 'finished', callId: id, name, target: targets.get(id) ?? null, status: 'cancelled', ms: null, effect: 'unknown', ...(toolClass ? { toolClass } : {}) };
    }
    if ('error' in settled) {
      if (!signal.aborted) throw settled.error;
      yield { kind: 'done', finish: 'cancelled', note: null }; return;
    }
    const { result } = settled;
    // The answer came as text events; a replay or a lost tail is completed from the bounded result, never merged when it differs.
    // A subscription turn's answer is the text of the whole turn, also when its last event was a tool; other answers are the last round's.
    const shown = turnText && result.answer?.startsWith(turnText) ? turnText : roundText;
    if (result.answer !== null && result.answer.startsWith(shown) && result.answer.length > shown.length) {
      yield { kind: 'text', text: result.answer.slice(shown.length) };
    }
    const { notices, steer: lines } = result;
    // Human note projection strips the diagnostic code before the footer is rendered.
    const windowRefused = result.finish === 'error' && result.note?.startsWith('[deckent] AGENT_CONTEXT_WINDOW_EXCEEDED:');
    const reason = result.reason === 'unknown' && result.note?.trim() ? undefined : result.reason;
    const label = reason && turnReasonText(reason, input.language);
    const note = label && !result.note?.includes(label) ? [label, result.note?.trim() ? result.note : null].filter(Boolean).join('\n') : result.note;
    yield { kind: 'done', finish: result.finish, note, ...(stopped && !signal.aborted ? { interruption: { cause: 'stopped' as const, uncertain: unknown.size > 0 } } : {}), ...(windowRefused ? { windowRefused } : {}),
      ...(lines.joined.length || lines.returned.length ? { steer: lines } : {}),
      ...(notices.length ? { notices: notices.map(notice => ({ key: noticeKey(notice), text: ports.describeNotice?.(notice) ?? `${notice.name}: ${notice.kind}` })) } : {}) };
  } finally {
    signal.removeEventListener('abort', onAbort);
    if (!finished && !outcome) { local.abort(); await cancel(); }
  }
}

/** Tema L6: what makes an MCP notice new for the person — its kind, server and code (not its free detail), so a repeat is shown once. */
function noticeKey(notice: ChatTurnNotice): string {
  const code = notice.kind === 'start-failed' ? `${notice.failure.phase}:${notice.failure.code}` : notice.kind === 'not-decided' ? notice.code
    : notice.kind === 'grant-refused' ? notice.reason : notice.kind === 'secret-refused' ? `${notice.code}:${notice.key}` : notice.kind === 'tools-changed' ? String(notice.count) : '';
  return JSON.stringify([notice.kind, notice.name, code]);
}

function toDelta(event: AgentTurnStreamEvent, targets: ReadonlyMap<string, string | null>, compacting: boolean, names: ReadonlyMap<string, string> = new Map(), compactionThresholdTokens?: number): TurnDelta {
  switch (event.kind) {
    case 'text': case 'reasoning': return { kind: event.kind, text: event.text };
    case 'usage': return { kind: 'usage', promptTokens: event.promptTokens, completionTokens: event.completionTokens, reasoningTokens: null };
    case 'message': return { kind: 'message', message: event.message, ...(event.steerId ? { steerId: event.steerId } : {}) };
    case 'context': return { kind: 'context', promptTokens: event.promptTokens, windowTokens: event.windowTokens, quality: event.quality,
      ...(compacting ? { compacting } : {}), ...optionalField('compactionThresholdTokens', compactionThresholdTokens) };
    case 'compacted': return { kind: 'compacted', messages: event.messages, replacedMessages: event.replacedMessages };
    case 'approval.requested': return { kind: 'approval', phase: 'requested', callId: event.callId, approvalId: event.approvalId, revision: event.revision, summary: event.summary, preview: event.preview,
      expiresAt: event.expiresAt, ...(event.standing ? { standing: event.standing } : {}), ...(event.decisionCapability ? { decisionCapability: event.decisionCapability } : {}), ...(event.risk !== undefined ? { risk: event.risk } : {}), ...(event.requiredAssurance ? { requiredAssurance: event.requiredAssurance } : {}),
      ...(event.undo ? { undo: event.undo } : {}), ...(event.posture ? { posture: event.posture } : {}), ...(event.call ? { call: event.call } : {}),
      ...(event.previewCut ? { previewCut: event.previewCut } : {}), ...(event.rule ? { rule: event.rule } : {}), ...(event.purpose ? { purpose: event.purpose } : {}),
      // T-APPROVAL-WINDOW: the same call's `tool.started` came first; its name and target name the window (presentation only).
      ...(names.has(event.callId) ? { tool: names.get(event.callId)!, target: targets.get(event.callId) ?? null } : {}) };
    case 'approval.settled': return { kind: 'approval', phase: 'settled', callId: event.callId, approvalId: event.approvalId, outcome: event.outcome };
    case 'tool.output': return { kind: 'output', callId: event.callId, stream: event.stream, text: event.text };
    case 'person-step': return { kind: 'person-step', callId: event.callId, named: event.named, step: event.step };
    case 'work': return { kind: 'work', callId: event.callId, phase: event.phase, ...(event.runId === undefined ? {} : { runId: event.runId }), ...(event.untilMs === undefined ? {} : { untilMs: event.untilMs }),
      ...(event.attempt === undefined ? {} : { attempt: event.attempt }), ...(event.maxAttempts === undefined ? {} : { maxAttempts: event.maxAttempts }) };
    case 'tool.started': return { kind: 'tool', phase: 'started', callId: event.callId, name: event.name, target: event.target, status: null, ms: null };
    case 'tool.finished': return { kind: 'tool', phase: 'finished', callId: event.callId, name: event.name, target: targets.get(event.callId) ?? null,
      status: event.status, ms: event.ms, ...(event.cleanup !== undefined ? { cleanup: event.cleanup } : {}), ...(event.effect ? { effect: event.effect } : {}) };
  }
}
