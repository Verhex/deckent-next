import { storedToolCalls } from './tool-error.js';
import { createHash } from 'node:crypto';
import { toolSessionSchema, nativeAgentCorrelationSchema, withToolErrorClass, toolErrorClass, toolEffectSettled, type ToolErrorClass, type ToolSession, type NativeAgentToolResult, type SameTurnPlanningPort, type SameTurnPlanningRefusal, type SameTurnToolSessionPort, sameTurnRefusalText } from '#capabilities/index.js';
import type { AgentTurnAdmission } from './admission.js';
import { renderAgentCompaction, type AgentCompactionPlan, type AgentCompactionSummary } from './compaction.js';
import { createAgentContextCarry } from './carry.js';
import { agentPressure, agentSpendFailureNote, agentContextFailureNote, agentHistoryBytes, createAgentCompactionGuard, type AgentContextFailure } from './pressure.js';
import { projectModelIngressField, shownModelIngress, type ModelIngressProjection } from './model-ingress-project.js';
import { checkModelIngressArguments, projectModelIngressSchema } from './model-ingress-json.js';
import { agentTurnApproverNote, type AgentToolOwnerAnswer } from './approver-note.js';
import { createInlineReasoningRouter, splitInlineReasoning } from '#engine/core/inline-reasoning/index.js';
import { optionalField, resolveLocale, LOCALES, t, turnCauseText, workTurnNote, ErrorRegistry, type Locale } from '#platform/index.js';
import { chatTurnResultSchema, agentToolCallSchema, type AgentContextQuality, type AgentToolCall, type AgentToolCleanup, type AgentToolDiagnostic, type AgentToolOutcome, type AgentToolSpec, type AgentToolCallStatus, type ApprovalSubject, type AgentToolApprovalPurpose, type AgentTurnEvent, type AgentTurnFinish,
  agentCompactionTail, withoutFileTokens, type AgentTurnMessage, type AgentMessageContinuation, type AgentProviderStop, type ChatTurnResult, type ChatTurnSteerOutcome } from '#domain/index.js';

const providerStopWords = (language: Locale | undefined) => ({ 'content-filter': t('agent.turn.outcome.contentFilter', {}, language), 'context-window': t('agent.turn.outcome.providerContext', {}, language),
  'network-error': t('agent.turn.outcome.providerNetwork', {}, language), 'resource-exhausted': t('agent.turn.outcome.providerResource', {}, language), 'aborted': t('agent.turn.outcome.providerAborted', {}, language) });

type PersonDenial = { approvalId: string; actionDigest: string; subject: ApprovalSubject };

/** One governed model round as the loop sees it: the provider-neutral answer, or why there is none. */
export type AgentRoundOutcome =
  | { readonly status: 'responded'; readonly content: string; readonly reasoning: string; readonly toolCalls: readonly AgentToolCall[];
    readonly finish: string; readonly continuation?: AgentMessageContinuation; readonly providerStop?: AgentProviderStop; readonly reason?: TurnReason; readonly usage: { readonly promptTokens: number; readonly completionTokens: number } | null }
  | { readonly status: 'failed'; readonly state: string; readonly unreached?: boolean; readonly reason?: TurnReason; readonly diagnosis?: string };

/** Composition keys each governed invocation by turn and round. Tools require per-call authorization. */
export interface AgentTurnPorts {
  /** Private preparation custody; the host wires the same K1 owner into the native driver and durable turn. */
  readonly planning?: SameTurnPlanningPort;
  /** Finalize after native close and drain, awaiting the person's decision with the parent signal. */
  finishPlanning?(signal: AbortSignal): Promise<string>;
  /** Delivery failure reported by the host, retained in the same durable outcome rather than mislabeled as user cancellation. */
  contextFailure?(): AgentContextFailure | null;
  /** BeUser M-10: true when the runtime service itself is stopping (not the person's cancel); such a turn ends as an error that says so. */
  serviceStopping?(): boolean;
  /** A host fact for the closure note (e.g. unrecognised CLI notices the turn went on through); null when none. */
  hostNote?(): string | null;
  /** Set before publishing a confirmed or uncertain admission, independently of tool settlement. */
  workCommand?(): { readonly commandId: string; readonly uncertain: boolean; readonly recovered?: true } | null;
  invokeRound(input: { readonly round: number; readonly messages: readonly AgentTurnMessage[]; readonly tools: readonly AgentToolSpec[] },
    onDelta: (delta: { readonly kind: 'text' | 'reasoning'; readonly text: string }) => void, signal: AbortSignal): Promise<AgentRoundOutcome>;
  /** Native driver owns model transport only; every proposal goes through this turn's single call coordinator. */
  invokeAgent?(input: { readonly round: number; readonly messages: readonly AgentTurnMessage[]; readonly tools: readonly AgentToolSpec[];
    readonly session: SameTurnToolSessionPort; markToolLimitReached(): void }, onDelta: (delta: { readonly kind: 'text' | 'reasoning'; readonly text: string }) => void,
    signal: AbortSignal): Promise<AgentRoundOutcome>;
  /** Per call, with its checked arguments so a resource floor (e.g. writes to CI or hooks) can raise `allow` to `require-approval`, and the
   * call's position in the turn (the identity the turn's decision record names; never used for authority). */
  authorize(tool: AgentToolSpec, args?: Record<string, unknown>, call?: { readonly round: number; readonly index: number; readonly callId: string }): Promise<'allow' | 'deny' | 'require-approval'>; /** Why a call was denied and what the model can do instead, in one sentence. */ denied?(tool: AgentToolSpec, args: Record<string, unknown>): string | null;
  /** Host observation of a coordinator decision after its position is allocated. */
  refusal?(decision: 'AGENT_TOOL_NOT_OFFERED' | 'AGENT_TOOL_ARGUMENT_QUARANTINED' | 'AGENT_TOOL_APPROVAL_UNAVAILABLE' | 'AGENT_TOOL_APPROVAL_DECLINED' | 'AGENT_TOOL_APPROVAL_EXPIRED',
    tool: AgentToolSpec | undefined, args: Record<string, unknown> | undefined, position: { round: number; index: number; callId: string }): void;
  /** Optional validation before authority is asked (an edit that cannot apply is an error, never an approval prompt). */
  prepare?(tool: AgentToolSpec, args: Record<string, unknown>, signal: AbortSignal): Promise<{ readonly ok: true; readonly requireApproval?: boolean } | { readonly ok: false; readonly text: string }>;
  /** Short display target of a call (a workspace path or pattern), never used for authority. */
  describe(tool: AgentToolSpec, args: Record<string, unknown>): string | null;
  /** Stream by callId. Bind effects by round and index because providers can reuse call IDs. */
  execute(tool: AgentToolSpec, args: Record<string, unknown>, signal: AbortSignal, callId: string, execution: AgentToolExecution): Promise<AgentToolOutcome>;
  now(): number;
  /** Each prompt uses the provider count or a labelled upper bound and the served window when known (T-L5). */
  measure?(input: { readonly round: number; readonly messages: readonly AgentTurnMessage[]; readonly tools: readonly AgentToolSpec[] },
    signal: AbortSignal): Promise<{ readonly promptTokens: number; readonly windowTokens: number | null; readonly quality: AgentContextQuality }>;
  /** Governed tools-off call keyed by turn and sequence (T-L5b). Failure keeps history and ends the turn.
   * An unreadable answer uses a labelled mechanical excerpt with a closure note (TERM-FEEDBACK-1). */
  summarize?(input: { readonly sequence: number; readonly messages: readonly AgentTurnMessage[] }, signal: AbortSignal):
    Promise<AgentCompactionSummary | { readonly diagnosis: string } | { readonly cancelled: true } | 'unreadable' | null>;
  /** A single-use approval requires fresh authorization. A policy denial after approval is distinct
   * from the person's refusal. An optional owner note accompanies the result or refusal. */
  requestApproval?(input: { readonly round: number; readonly index: number; readonly call: AgentToolCall; readonly tool: AgentToolSpec;
    readonly args: Record<string, unknown>; readonly argsDigest: string; readonly target: string | null; readonly purpose: AgentToolApprovalPurpose; readonly personDenied?: (proof: PersonDenial) => void }, signal: AbortSignal):
    Promise<'allow' | 'deny' | 'expired' | 'cancelled' | 'policy-deny' | AgentToolOwnerAnswer>;
  /** Why nobody can be asked in this turn: with it and no `requestApproval`, a call that would ask is refused at once with these words and the work goes on. */
  readonly unattended?: string;
  /** Durable projection of every settled call (optional for pure tests; the runtime composition always records). */
  settled?(call: { readonly round: number; readonly index: number; readonly call: AgentToolCall; readonly tool: AgentToolSpec | null;
    readonly argsDigest: string | null; readonly target: string | null; readonly status: AgentToolCallStatus; readonly content: string;
    /** B4: where a workspace path failed (step, errno), when the tool said so; kept on the durable tool-call record. */
    readonly diagnostic?: AgentToolDiagnostic }): Promise<void>;
  /** Sealed digests of a marked field. A failure withholds the field; the decoded payload is not an argument. */
  recordIngress?(notice: ModelIngressProjection): Promise<void>;
  /** Join pending lines once at model boundaries. Close refuses new lines and accounts for every ID. */
  readonly steer?: { pending(): readonly { readonly steerId: string; readonly content: string }[]; join(steerId: string): boolean;
    close(): ChatTurnSteerOutcome };
}

/** One localized note per streak of two or more rounds without progress. */
export const agentTurnNoProgressNote = (language: Locale = LOCALES[0]): string => `[deckent] ${t('agent.turn.noProgress', {}, language)}`;
/** Catalog default for callers without a turn locale. */
export const AGENT_TURN_NO_PROGRESS_NOTE = agentTurnNoProgressNote();
/** A mechanical excerpt replaced an unreadable model summary. */
export const AGENT_TURN_MECHANICAL_COMPACTION_NOTE = `[deckent] ${t('agent.turn.outcome.mechanical', {}, LOCALES[0])}`;
/** Final line of the partial assistant text kept in the history when a round is cancelled after text had streamed. */
const cancelledMidAnswer = (language?: Locale) => `[deckent] ${t('agent.turn.outcome.cancelledMidAnswer', {}, language)}`;
/** Keep diagnostic codes/classification tokens intact; the human state name follows the turn's language. */
function outcomeState(state: string, language: Locale = LOCALES[0]): string {
  if (state === 'unknown: interrupted') return `${t('agent.turn.outcome.unknown', {}, language)}: ${t('monitor.cause.interrupted', {}, language)}`;
  const [name] = state.split(':', 1);
  const labels: Readonly<Record<string, string>> = {
    rejected: t('agent.turn.outcome.rejected', {}, language), unknown: t('agent.turn.outcome.unknown', {}, language),
    prevented: t('agent.turn.outcome.prevented', {}, language),
    // BeUser KER-15: a switched-off model says how to switch it on or pick another (never a silent substitute).
    MODEL_NOT_ACTIVATED: t('agent.turn.outcome.notActivated', {}, language),
    NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED: t('headless.agent.reason.NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED', {}, language),
  };
  return name && labels[name] ? labels[name] + state.slice(name.length) : state;
}
function failedRoundNote(outcome: Extract<AgentRoundOutcome, { status: 'failed' }>, summary: string, language?: Locale): string {
  if (outcome.diagnosis) return t('agent.turn.outcome.failedDiagnosis', { diagnosis: outcome.diagnosis, summary }, language);
  return agentSpendFailureNote(outcome.state, language)
    ?? t('agent.turn.outcome.failed', { state: outcomeState(outcome.state, language), summary }, language);
}
function roundFailureDiagnosis(failure: Extract<AgentRoundOutcome, { status: 'failed' }>, language?: Locale): string | undefined {
  return failure.diagnosis ?? (!['cancelled', 'unknown', 'rejected', 'pending', 'unavailable'].includes(failure.state)
    ? outcomeState(failure.state, language) : undefined);
}
const NO_PROGRESS_STATUSES: ReadonlySet<AgentToolCallStatus> = new Set(['duplicate', 'invalid-arguments', 'error']);
/** @deprecated Kept for one release. A token limit can cut arguments even with a tool_calls finish. */
export function agentTurnTruncatedCallResult(name: string, limitTokens: number | null): string {
  return `[deckent] ${name}: error=output-limit (this answer reached the output limit${limitTokens === null ? '' : ` of ${limitTokens} tokens`} while writing the call,`
    + ' so its arguments are incomplete; nothing ran). Do not send the same call again. Write large content in parts: create the file with its first'
    + ' part, then add each next part with edit_file (old_string = the current last lines), or write the parts with scratch_write and join them with'
    + ' one run_shell command. Keep each call well below the limit.';
}
/** Closure-note sentence of a turn in which calls were refused because their round reached the output limit (TRUNCATED-TOOLCALL). */
export function agentTurnTruncatedCallsNote(count: number, limitTokens: number | null, language: Locale = LOCALES[0]): string {
  const params = { count, limit: limitTokens === null ? '' : t('agent.turn.outcome.limit', { tokens: limitTokens }, language) };
  return `[deckent] ${count === 1 ? t('agent.turn.outcome.truncatedCall', params, language) : t('agent.turn.outcome.truncatedCalls', params, language)}`;
}

/** A tool call's position in its turn: the model round and its index in that round's response. */
interface AgentToolExecution { readonly round: number; readonly index: number }

export interface AgentTurnInput {
  /** Explicit push mode; pinned by admission, never inferred from a provider identity. */
  readonly nativeSession?: ToolSession;
  /** Service-resolved locale; the existing wire carries the resulting note. */
  readonly language?: Locale;
  readonly messages: readonly AgentTurnMessage[];
  readonly tools: readonly AgentToolSpec[];
  readonly signal: AbortSignal;
  readonly emit: (event: AgentTurnEvent) => void;
  /** Without a completion limit only the provider's length finish marks truncated calls. */
  readonly admission?: Pick<AgentTurnAdmission, 'outputReserveTokens' | 'safetyReserveTokens'> & Partial<AgentTurnAdmission>;
  /** MODES-3: a quarantined tool result does not wait. The model still receives only the withheld sentence. */
  readonly fullAccess?: boolean;
  /** APPROVER-NOTE: the most code points of an approver's note the model receives (`approvals.approverNoteMaxChars`). Absent: no note is sent. */
  readonly approverNoteMaxChars?: number;
}

type TurnReason = NonNullable<ChatTurnResult['reason']>;
/** Render only the governed final reason. A replay has no stored provider classification. */
export function turnReasonText(reason: TurnReason, language?: string) {
  return turnCauseText(reason, resolveLocale(language));
}
export interface AgentTurnResult {
  readonly reason?: TurnReason;
  readonly finish: AgentTurnFinish;
  /** Messages stream to the caller. Keep only the final answer, count and digest. */
  readonly answer: string | null;
  readonly appendedCount: number;
  readonly appendedDigest: string | null;
  readonly rounds: number;
  readonly toolCalls: number;
  readonly note: string | null;
}

/** Canonical JSON (sorted keys) so equal arguments have one digest regardless of the model's key order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
export const agentToolArgumentsDigest = (name: string, args: Record<string, unknown>) => createHash('sha256').update(`agent-tool-args:1\0${name}\0${canonical(args)}`).digest('hex');

/** Arguments against the tool's declared JSON schema subset: an object, required keys present, declared primitive types. */
async function checkArguments(tool: AgentToolSpec, raw: string, ports: AgentTurnPorts, quarantine: () => void): Promise<{ ok: true; args: Record<string, unknown> } | { ok: false; detail: string; kind: ToolErrorClass }> {
  let parsed: unknown;
  try { parsed = JSON.parse(raw === '' ? '{}' : raw); } catch { return { ok: false, kind: 'session', detail: 'arguments are not valid JSON' }; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, kind: 'session', detail: 'arguments must be a JSON object' };
  let quarantined = false;
  const ingress = await checkModelIngressArguments(parsed, async notice => {
    quarantined ||= notice.disposition === 'quarantine';
    await ports.recordIngress?.(notice);
  });
  if (!ingress.ok) {
    if (quarantined) quarantine();
    return { ok: false, kind: ports.recordIngress ? toolErrorClass(ingress) : 'uncertain', detail: ingress.text };
  }
  const args = parsed as Record<string, unknown>, properties = tool.inputSchema.properties as Record<string, { type?: unknown }>;
  for (const key of tool.inputSchema.required ?? []) if (args[key] === undefined) return { ok: false, kind: 'ordinary', detail: `missing required argument "${key}"` };
  for (const [key, value] of Object.entries(args)) {
    const type = Object.hasOwn(properties, key) ? properties[key]?.type : undefined;
    // Owner terminal test 2026-10-07: grep got `maxMatches` twice; the refusal names the arguments the tool takes, so the next call can be right.
    if (type === undefined) return { ok: false, kind: 'ordinary', detail: `unknown argument "${key}"; valid arguments: ${Object.keys(properties).join(', ') || 'none'}` };
    const matches = type === 'string' ? typeof value === 'string' : type === 'integer' ? Number.isSafeInteger(value) : type === 'boolean' ? typeof value === 'boolean'
      : type === 'number' ? typeof value === 'number' && Number.isFinite(value) : true;
    if (!matches) return { ok: false, kind: 'ordinary', detail: `argument "${key}" must be ${String(type)}` };
  }
  return { ok: true, args };
}

type IngressPause = { readonly call: AgentToolCall; readonly tool: AgentToolSpec; readonly index: number;
  readonly args: Record<string, unknown>; readonly argsDigest: string; readonly target: string | null;
  readonly matchesDenial: (proof: PersonDenial, shown: ReturnType<typeof shownModelIngress>) => boolean;
  readonly blocked: (kind: 'uncertain' | 'cancelled') => void };
/** The model and the approval card share this text. Decode stays on the projection and is not returned here. */
async function presentModelIngress(content: string, pause: IngressPause | null, input: AgentTurnInput, ports: AgentTurnPorts, round: number): Promise<string> {
  const projected = projectModelIngressField(content);
  if (projected.disposition === 'unchanged') return content;
  try { await ports.recordIngress?.(projected); } catch { return projected.withheld; }
  const text = withoutFileTokens(projected.modelText); // the model does not get the file as it is
  if (projected.disposition === 'note') return text;
  if (!pause || input.fullAccess) return projected.withheld;
  if (!ports.requestApproval) { if (!ports.unattended) pause.blocked('uncertain'); return projected.withheld; }
  // The answer that ran the call says nothing about its result: this one names the result and the exact text the model would get.
  const shown = shownModelIngress(projected, text); let answer: ReturnType<typeof ownerOutcome> | null, personDenied = false;
  try { answer = ownerOutcome(await ports.requestApproval({ round, index: pause.index, call: pause.call, tool: pause.tool, args: pause.args, argsDigest: pause.argsDigest, target: pause.target,
    purpose: { kind: 'show-result', text, ...shown }, personDenied: proof => { personDenied = pause.matchesDenial(proof, shown); } }, input.signal)); } catch { answer = null; }
  if (answer?.outcome !== 'allow' && !(answer?.outcome === 'deny' && personDenied)) pause.blocked(answer?.outcome === 'cancelled' ? 'cancelled' : 'uncertain');
  return `${answer?.outcome === 'allow' ? text : projected.withheld}${await approverNoteLine(answer?.note ?? null, input, ports)}`;
}

type ApprovalAnswer = Awaited<ReturnType<NonNullable<AgentTurnPorts['requestApproval']>>>;
const ownerOutcome = (answer: ApprovalAnswer) => typeof answer === 'string' ? { outcome: answer, note: null } : answer;
/** The approver's note line (empty without one or without a bound), its ingress recorded like any marked field; an unrecordable mark withholds it. */
async function approverNoteLine(note: string | null, input: AgentTurnInput, ports: AgentTurnPorts): Promise<string> {
  if (note === null || input.approverNoteMaxChars === undefined) return '';
  const { text, ingress } = agentTurnApproverNote(note, input.approverNoteMaxChars);
  if (ingress.disposition !== 'unchanged') {
    try { await ports.recordIngress?.(ingress); } catch { return `\n${ingress.withheld}`; }
  }
  return `\n${text}`;
}

/** One call owner for pull responses and native proposals. Transport never authorizes or executes a tool. */
function createAgentToolCoordinator(input: AgentTurnInput, ports: AgentTurnPorts, push: (message: AgentTurnMessage) => AgentTurnMessage,
  carry: ReturnType<typeof createAgentContextCarry>) {
  const { emit } = input, byName = new Map(input.tools.map(tool => [tool.name, tool]));
  const seenReads = new Map<string, { readonly callId: string; readonly message: AgentTurnMessage }>();
  let toolCalls = 0, cut = 0, effectsUnknown = false;
  const limitTokens = input.admission?.completionLimitTokens ?? null;
  const run = async (call: AgentToolCall, { round, index }: AgentToolExecution, signal: AbortSignal, truncated = false, readDecision?: (decision: 'allow' | 'require-approval') => void) => {
    const tool = byName.get(call.name), started = ports.now();
    let progressed = false;
    let digestOf: string | null = null, targetOf: string | null = null, invoked = false, pauseArgs: Record<string, unknown> = {}, noteOf: string | null = null;
    // `cleanup` (Astra 2124): only the host shell tool's outcome ever carries it; the event omits the field otherwise.
    let personDecision: PersonDenial | undefined;
    const matchesDenial = ({ subject }: PersonDenial, shown?: ReturnType<typeof shownModelIngress>) => subject.kind === 'agent-tool-call'
      && ('purpose' in subject ? !!shown && subject.resultDigest === shown.resultDigest && subject.shownDigest === shown.shownDigest && subject.displayRule === shown.displayRule : !shown)
      && (!input.nativeSession || subject.turnId === input.nativeSession.turnId)
      && subject.round === round && subject.index === index && subject.argsDigest === digestOf && subject.tool === call.name
      && subject.toolVersion === tool?.version && subject.resource === (targetOf ?? '(no target)');
    let auditMissing = false, approvalBlock: 'uncertain' | 'cancelled' | undefined;
    const presentationPorts: AgentTurnPorts = { ...ports, recordIngress: async notice => {
      try {
        if (!ports.recordIngress) throw new Error('AUDIT_UNAVAILABLE');
        await ports.recordIngress(notice);
      } catch (error) { auditMissing = true; throw error; }
    } };
    const result = async (status: AgentToolCallStatus, content: string, cleanup?: AgentToolCleanup, diagnostic?: AgentToolDiagnostic, kind: ToolErrorClass = 'uncertain', effect?: 'unknown') => {
      const shown = tool && digestOf !== null ? await presentModelIngress(content, { call, tool, index, args: pauseArgs, argsDigest: digestOf,
        target: targetOf, matchesDenial, blocked: kind => { approvalBlock = kind; } }, { ...input, signal }, presentationPorts, round) : content;
      if ((auditMissing || approvalBlock) && (status === 'ok' || status === 'duplicate')) status = 'error';
      if (!NO_PROGRESS_STATUSES.has(status)) progressed = true;
      const privateResult = ports.planning?.privateResult(call.id, shown);
      const settled = Object.freeze({ round, index, call, tool: tool ?? null, argsDigest: digestOf, target: targetOf, status,
        content: privateResult?.content ?? shown, ...(diagnostic ? { diagnostic } : {}) });
      // The facade cannot resolve until the exact private P is durably recorded. History/carry/events see only the public projection.
      if (privateResult) {
        if (!ports.settled) throw new Error('TOOL_SETTLEMENT_UNAVAILABLE');
        await ports.settled(settled);
      }
      const message = push({ role: 'tool', toolCallId: call.id, name: call.name, content: privateResult?.publicText ?? shown });
      carry.observed(message, call, round, index, invoked, status, cleanup);
      emit({ kind: 'tool.finished', callId: call.id, name: call.name, status, ms: Math.max(0, ports.now() - started), bytes: Buffer.byteLength(shown, 'utf8'),
        ...optionalField('cleanup', cleanup), ...optionalField('effect', effect) });
      if (!privateResult) await ports.settled?.(settled);
      const receipt = storedToolCalls.get(settled);
      return { message, progressed, proof: receipt ? { receipt, kind: auditMissing ? 'uncertain' as const : approvalBlock ?? kind, personDecision } : undefined, outcome: { status: status === 'ok' || status === 'duplicate' ? 'ok' : 'error', text: shown,
        ...optionalField('cleanup', cleanup), ...(diagnostic ? { diagnostic } : {}) } as AgentToolOutcome };
    };
    if (signal.aborted) { emit({ kind: 'tool.started', callId: call.id, name: call.name, target: null }); return result('cancelled', `[deckent] ${call.name}: error=cancelled`, undefined, undefined, 'cancelled'); }
    // Never run a cut call (no partial effect): no argument check, no policy question, no approval, no execution.
    if (truncated) { cut++; emit({ kind: 'tool.started', callId: call.id, name: call.name, target: null }); return result('invalid-arguments', agentTurnTruncatedCallResult(call.name, limitTokens), undefined, undefined, 'limit'); }
    const observe = (decision: Parameters<NonNullable<AgentTurnPorts['refusal']>>[0]) => {
      try { ports.refusal?.(decision, tool, pauseArgs, { round, index, callId: call.id }); } catch { /* the refusal takes precedence */ }
    };
    if (!tool) { observe('AGENT_TOOL_NOT_OFFERED'); emit({ kind: 'tool.started', callId: call.id, name: call.name, target: null }); return result('error', `[deckent] ${call.name}: error=unknown-tool`, undefined, undefined, 'session'); }
    const checked = await checkArguments(tool, call.argumentsJson, ports, () => observe('AGENT_TOOL_ARGUMENT_QUARANTINED'));
    targetOf = checked.ok ? ports.describe(tool, checked.args) : null;
    emit({ kind: 'tool.started', callId: call.id, name: call.name, target: targetOf });
    if (!checked.ok) { return result('invalid-arguments', `[deckent] ${call.name}: error=invalid-arguments (${checked.detail})`, undefined, undefined, checked.kind); }
    const digest = agentToolArgumentsDigest(tool.name, checked.args); digestOf = digest; pauseArgs = checked.args;
    ports.planning?.beforeTool(call.id, digest);
    // Policy first: a denied call learns nothing from the target (a plan error would reveal content).
    let decision = await ports.authorize(tool, checked.args, { round, index, callId: call.id });
    if (decision === 'deny') { const why = ports.denied?.(tool, checked.args); return result('denied', `[deckent] ${call.name}: error=denied-by-policy${why ? `; ${why}` : ''}`); }
    // A repeat is answered from the earlier result only while policy still allows the read.
    if (tool.toolClass === 'read' && seenReads.has(digest)) {
      return result('duplicate', `[deckent] ${call.name}: same call as ${seenReads.get(digest)!.callId} earlier in this turn; its result is above. Change the arguments to read something else.`);
    }
    if (ports.prepare) {
      let prepared: Awaited<ReturnType<NonNullable<AgentTurnPorts['prepare']>>>;
      try { prepared = await ports.prepare(tool, checked.args, signal); } catch { prepared = { ok: false, text: `[deckent] ${call.name}: error=failed` }; }
      if (!prepared.ok) { if (tool.toolClass !== 'read') seenReads.clear(); /* it may ask for a fresh read: run that, never point at the old result */ return result('error', prepared.text, undefined, undefined, toolErrorClass(prepared)); }
      if (prepared.requireApproval && decision === 'allow') decision = 'require-approval';
    }
    if (tool.toolClass === 'read') readDecision?.(decision);
    if (decision === 'require-approval') {
      // No bypass: without an approval port the call stays blocked; with one it runs only on an explicit, call-exact allow.
      if (!ports.requestApproval) { observe('AGENT_TOOL_APPROVAL_UNAVAILABLE'); return result('approval-required', `[deckent] ${call.name}: error=approval-required (${ports.unattended ?? 'tool approvals are not available here'})`, undefined, undefined, 'ordinary'); }
      let answer: 'allow' | 'deny' | 'expired' | 'cancelled' | 'policy-deny' | null;
      try { const owner = ownerOutcome(await ports.requestApproval({ round, index, call, tool, args: checked.args, argsDigest: digest, target: targetOf, purpose: { kind: 'execute' },
          personDenied: proof => { if (matchesDenial(proof)) personDecision = proof; } }, signal));
        answer = owner.outcome; noteOf = owner.note; } catch { answer = null; }
      if (answer === null && !signal.aborted) { observe('AGENT_TOOL_APPROVAL_UNAVAILABLE'); return result('approval-required', `[deckent] ${call.name}: error=approval-unavailable (nothing ran)`); }
      if (signal.aborted || answer === 'cancelled') { return result('cancelled', `[deckent] ${call.name}: error=cancelled`, undefined, undefined, 'cancelled'); }
      if (answer === 'deny') { if (personDecision) observe('AGENT_TOOL_APPROVAL_DECLINED'); return result('denied', `[deckent] ${call.name}: error=denied-by-owner${await approverNoteLine(noteOf, input, presentationPorts)}`, undefined, undefined, personDecision ? 'ordinary' : 'uncertain'); }
      if (answer === 'policy-deny') { return result('denied', `[deckent] ${call.name}: error=denied-by-policy (approved, but policy denies it now; nothing ran)`); } if (answer === 'expired') { observe('AGENT_TOOL_APPROVAL_EXPIRED'); return result('approval-expired', `[deckent] ${call.name}: error=approval-expired (nothing ran)`); }
    }
    if (signal.aborted) return result('cancelled', `[deckent] ${call.name}: error=cancelled`, undefined, undefined, 'cancelled');
    toolCalls++; invoked = true;
    let outcomeText: AgentToolOutcome;
    try { outcomeText = await ports.execute(tool, checked.args, signal, call.id, { round, index }); } catch { outcomeText = { status: 'error', text: `[deckent] ${call.name}: error=failed` }; }
    // A failed call is not an unknown effect: only the producer's proof (e.g. a command that exited non-zero, its effect recorded) keeps it settled.
    if ((tool.toolClass !== 'read' && outcomeText.status !== 'ok' && !toolEffectSettled(outcomeText)) || outcomeText.cleanup === 'unverified') effectsUnknown = true;
    // An executed non-read call may have changed files even when it ended in error (e.g. a non-zero exit after `sed -i`): earlier reads run again.
    if (tool.toolClass !== 'read') seenReads.clear();
    // Finished before the cancel: told as done. Stopped by it: cancelled, and an unproven effect is named (for the person as `effect`; a shell call's own text says so). APPROVER-NOTE: an allowed call's note follows its result.
    const stopped = signal.aborted && outcomeText.status !== 'ok', unsettled = stopped && tool.toolClass !== 'read' && tool.toolClass !== 'shell' && !toolEffectSettled(outcomeText)
      ? `\n[deckent] ${call.name}: stopped by the cancel; it may already have changed its target. Check the target before running it again.` : '';
    const completed = await result(stopped ? 'cancelled' : outcomeText.status, `${outcomeText.text}${unsettled}${await approverNoteLine(noteOf, input, presentationPorts)}`,
      tool.toolClass === 'shell' ? outcomeText.cleanup : undefined, outcomeText.diagnostic, stopped ? 'cancelled' : toolErrorClass(outcomeText), unsettled ? 'unknown' : undefined);
    if (tool.toolClass === 'read' && completed.outcome.status === 'ok' && !signal.aborted) seenReads.set(digest, { callId: call.id, message: completed.message });
    // Preserve the completed handler outcome on cancellation once its presentation has cleared the evidence checks.
    return signal.aborted && !auditMissing && !approvalBlock ? { ...completed, outcome: { ...completed.outcome, status: outcomeText.status } } : completed;
  };
  return { run, planning: ports.planning, get toolCalls() { return toolCalls; }, get cut() { return cut; }, get effectsUnknown() { return effectsUnknown; },
    retain(visible: ReadonlySet<AgentTurnMessage>) { for (const [digest, seen] of seenReads) if (!visible.has(seen.message)) seenReads.delete(digest); } };
}

/** A generation-local replay fence. Durable turn replay remains owned by runDurableAgentTurn. */
function createNativeToolSession(session: ToolSession, input: AgentTurnInput, coordinator: ReturnType<typeof createAgentToolCoordinator>,
  push: (message: AgentTurnMessage) => AgentTurnMessage, historyBytes: () => number) {
  const controller = new AbortController(), records = new Map<string, { call: AgentToolCall; fingerprint: string; result: Promise<NativeAgentToolResult>;
    evidence?: { result: NativeAgentToolResult; proof: NonNullable<Awaited<ReturnType<typeof coordinator.run>>['proof']>; signal: AbortSignal } }>();
  const pending = new Set<string>();
  let pendingBytes = 0, closed = false, interrupted = false, queue: Promise<unknown> = Promise.resolve(), nextIndex = 0, failedSettlement = false, planningRefused = false;
  const envelope = (deckentCallId: string, outcome: AgentToolOutcome): NativeAgentToolResult => Object.freeze({ schemaVersion: 1,
    turnId: session.turnId, generation: session.generation, deckentCallId, outcome: Object.freeze({ ...outcome }) });
  const refusal = (id: string, reason: string, kind: ToolErrorClass) => Object.freeze(withToolErrorClass(envelope(id, { status: 'error', text: `[deckent] error=${reason}` }), kind));
  const close = () => {
    closed = true; controller.abort();
    return { turnId: session.turnId, generation: session.generation, pendingCallIds: [...pending], termination: 'unverified' as const,
      effects: pending.size || coordinator.effectsUnknown || failedSettlement ? 'unknown' as const : 'settled' as const };
  };
  const abandon = (reason: 'cancelled' | 'preparation-unsettled') => {
    if (coordinator.planning?.pin && coordinator.planning.active) coordinator.planning.abandon(coordinator.planning.pin, reason);
  };
  const refusePlanning = () => { planningRefused = true; close(); abandon('preparation-unsettled'); };
  const checkPlanning = (call: AgentToolCall): boolean => {
    if (!coordinator.planning?.active) return true;
    try {
      coordinator.planning.beforeTool(call.id, agentToolArgumentsDigest(call.name, JSON.parse(call.argumentsJson || '{}') as Record<string, unknown>));
      return true;
    } catch {
      refusePlanning();
      return false;
    }
  };
  const observers = new Map<string, (decision: 'allow' | 'require-approval') => void>();
  const port: SameTurnToolSessionPort = { session, ...(coordinator.planning ? { planning: coordinator.planning, checkResultDelivery: checkPlanning } : {}),
    observeReadDecision(id, notify) {
      observers.set(id, notify);
      return () => { observers.delete(id); };
    },
    recordedError(call, result) {
      const entry = records.get(call.id), proof = entry?.evidence;
      return !closed && !input.signal.aborted && proof && !proof.signal.aborted && proof.result === result
        && entry.call.name === call.name && entry.call.argumentsJson === call.argumentsJson ? proof.proof.kind : undefined;
    },
    async propose(rawCall, rawCorrelation, signal) {
      const parsed = nativeAgentCorrelationSchema.safeParse(rawCorrelation), checked = agentToolCallSchema.safeParse(rawCall);
      const callId = parsed.success ? parsed.data.deckentCallId : checked.success ? checked.data.id : 'invalid-call';
      if (!parsed.success || !checked.success || parsed.data.deckentCallId !== checked.data.id) {
        if (coordinator.planning?.active) refusePlanning();
        return refusal(callId, 'tool-correlation-invalid', 'session');
      }
      const call = Object.freeze(checked.data), correlation = parsed.data;
      if (closed || input.signal.aborted) return refusal(correlation.deckentCallId, 'tool-session-closed', input.signal.aborted ? 'cancelled' : 'session');
      if (!checkPlanning(call)) return refusal(call.id, 'BRAIN_SAME_TURN_REFUSED', 'session');
      const fingerprint = createHash('sha256').update(canonical({ call, correlation })).digest('hex'), prior = records.get(call.id);
      if (prior) {
        if (prior.fingerprint === fingerprint) return prior.result;
        if (input.nativeSession && coordinator.planning?.pin) coordinator.planning.abandon(coordinator.planning.pin, 'stale-terminal');
        return refusal(call.id, 'tool-call-conflict', 'session');
      }
      const bound = input.admission?.requestMaxBytes;
      const bytes = Buffer.byteLength(JSON.stringify(call), 'utf8');
      if (bound !== undefined && historyBytes() + pendingBytes + bytes > bound) return refusal(call.id, 'AGENT_CONTEXT_REQUEST_TOO_LARGE', 'limit');
      const combined = AbortSignal.any([input.signal, controller.signal, signal]), index = nextIndex++;
      pending.add(call.id); pendingBytes += bytes;
      const result = queue.then(async () => {
        pendingBytes -= bytes;
        try {
          // A request queued before preparation must pass the same fence before any history, event or target publication.
          if (!checkPlanning(call)) return refusal(call.id, 'BRAIN_SAME_TURN_REFUSED', 'session');
          push({ role: 'assistant', content: '', toolCalls: [call] });
          const completed = await coordinator.run(call, { round: 1, index }, combined, false, decision => observers.get(call.id)?.(decision)), value = envelope(call.id, completed.outcome);
          if (completed.proof && completed.proof.receipt.turnId === session.turnId && value.outcome.status === 'error')
            records.get(call.id)!.evidence = { result: value, proof: completed.proof, signal: combined };
          return value;
        }
        catch { failedSettlement = true; closed = true; controller.abort(); abandon('preparation-unsettled'); return refusal(call.id, 'tool-settlement-unknown', 'uncertain'); }
        finally { pending.delete(call.id); }
      });
      records.set(call.id, { call, fingerprint, result }); queue = result;
      return result;
    },
    async cancel() { interrupted = true; abandon('cancelled'); return { kind: 'cancelled', ...close() }; },
    async revoke() { interrupted = true; abandon('cancelled'); return { kind: 'revoked', ...close() }; },
  };
  return { port, close, signal: AbortSignal.any([input.signal, controller.signal]), get interrupted() { return interrupted; },
    get planningRefused() { return planningRefused; }, get failedSettlement() { return failedSettlement; }, drain: async () => { await queue; } };
}

/** One turn runs authorized calls serially until answer, cancellation or failure, bounded by policy and call resources.
 * Only identical reads can reuse results. Every call emits events and a missing answer gets a closure note. */
export async function runAgentTurn(input: AgentTurnInput, ports: AgentTurnPorts): Promise<AgentTurnResult> {
  const close = await prepareAgentTurn(input, ports);
  return close(true);
}

// Leave the decision to the caller's synchronous write boundary, after all async work.
export async function prepareAgentTurn(input: AgentTurnInput, ports: AgentTurnPorts): Promise<(delivered?: boolean) => AgentTurnResult> {
  const { signal, emit } = input;
  const messages: AgentTurnMessage[] = [];
  for (const message of input.messages) {
    if (message.role === 'user' || message.role === 'tool') messages.push({ ...message, content: await presentModelIngress(message.content, null, input, ports, 0) });
    else if (message.role !== 'assistant' || message.content.trim() || message.toolCalls.length) messages.push(message);
  }
  // The carry is built from the projected request, so a hidden payload never enters the carried context.
  const carry = createAgentContextCarry(messages);
  const tools: AgentToolSpec[] = [];
  for (const tool of input.tools) tools.push({ ...tool, description: await presentModelIngress(tool.description, null, input, ports, 0),
    inputSchema: await projectModelIngressSchema(tool.inputSchema, ports.recordIngress?.bind(ports)) });
  const compactionGuard = createAgentCompactionGuard(messages);
  let rounds = 0, compactions = 0, mechanical = 0, appendedCount = 0, stalled = 0, last: AgentTurnMessage | null = null;
  const limitTokens = input.admission?.completionLimitTokens ?? null;
  // Same value as sha256('agent-turn-appended:1\0' + JSON.stringify(appended)), built incrementally.
  const appendedHash = createHash('sha256').update('agent-turn-appended:1\0[');
  const push = (message: AgentTurnMessage, steerId?: string) => {
    messages.push(message); appendedHash.update(`${appendedCount++ ? ',' : ''}${JSON.stringify(message)}`); last = message;
    emit({ kind: 'message', message, ...(steerId ? { steerId } : {}) });
    return message;
  };
  const coordinator = createAgentToolCoordinator(input, ports, push, carry);
  const session = input.nativeSession ? toolSessionSchema.parse(input.nativeSession) : null;
  if (session && canonical(session.tools) !== canonical(input.tools)) throw new Error('TOOL_SESSION_TOOLS_CONFLICT');
  const native = session ? createNativeToolSession(Object.freeze({ ...session, tools: Object.freeze(tools) }), input, coordinator, push, () => agentHistoryBytes(messages)) : null;
  const finish = (value: AgentTurnFinish, closure: string | null, diagnosis?: string, reason?: TurnReason,
    cause?: Parameters<typeof workTurnNote>[0]) => (delivered?: boolean, publish = true): AgentTurnResult => {
    const host = ports.hostNote?.(), work = ports.workCommand?.(), deliveryFailure = ports.contextFailure?.();
    if (value === 'stop' || value === 'length') {
      if (signal.aborted) { value = 'cancelled'; closure = cancelled(); }
      // Local turns have no transport. Admitted work requires a confirmed final stream write.
      else if (delivered === false || (work && !delivered)) { value = 'error'; cause = 'delivery'; closure = turnCauseText(cause, input.language); }
    }
    const cancelledEnding = value === 'cancelled';
    if (value === 'cancelled' && ports.serviceStopping?.()) { value = 'error'; cause = 'stopped'; closure = t('agent.turn.outcome.serviceStopped', { summary: summary() }, input.language); }
    if (deliveryFailure) { value = 'error'; cause = 'delivery'; closure = agentContextFailureNote(deliveryFailure, input.language); }
    if ((value === 'stop' || value === 'length') && input.admission?.requestMaxBytes !== undefined
      && agentHistoryBytes(messages) > input.admission.requestMaxBytes) {
      value = 'error'; cause = 'context'; closure = agentContextFailureNote('AGENT_CONTEXT_REQUEST_TOO_LARGE', input.language);
    }
    // A mechanical compaction and refused truncated calls are never silent: the turn's note says what happened and what to do.
    const extra = [...(diagnosis && (cancelledEnding || deliveryFailure) ? [diagnosis] : []),
      ...(coordinator.cut ? [agentTurnTruncatedCallsNote(coordinator.cut, limitTokens, input.language)] : []), ...(mechanical ? [`[deckent] ${t('agent.turn.outcome.mechanical', {}, input.language)}`] : []), ...(host ? [host] : [])];
    const fallback = value === 'cancelled' ? 'cancelled' : value === 'length' || coordinator.cut ? 'output'
      : mechanical ? 'excerpt' : value === 'error' ? 'interrupted' : 'notice';
    const joined = work && !work.uncertain && !work.recovered && !closure && !extra.length
      ? value === 'stop' ? `${turnCauseText('accepted', input.language)} ${t('cli.do.command', { command: work.commandId }, input.language)}` : t('agent.work.check', { command: work.commandId }, input.language)
      : work
      ? workTurnNote(cause ?? (native?.failedSettlement ? 'settlement' : reason) ?? ((work.uncertain || work.recovered) && !closure ? 'admission' : fallback),
        work.commandId, input.language, work.uncertain, work.recovered)
      : extra.length ? [closure, ...extra].filter(Boolean).join(' ') : closure;
    // Keep closure diagnostics first and the joined host observations inside the existing durable note budget.
    const noteLimit = chatTurnResultSchema.unwrap().shape.note.unwrap().maxLength!;
    const note = joined && joined.length > noteLimit ? `${joined.slice(0, noteLimit - 1).replace(/\p{Surrogate}$/u, '')}…` : joined;
    if (publish) {
      emit({ kind: 'done', finish: value, note });
      // A synchronous sink can signal disconnection during this last callback. Never publish twice.
      if (signal.aborted && (value === 'stop' || value === 'length')) return finish('cancelled', cancelled())(delivered, false);
    }
    const final = last as AgentTurnMessage | null;
    const answer = final?.role === 'assistant' && final.toolCalls.length === 0 && final.content ? final.content : null;
    return Object.freeze({ finish: value, ...(value === 'error' && !deliveryFailure && reason ? { reason } : {}), answer, appendedCount, appendedDigest: appendedCount ? appendedHash.update(']').digest('hex') : null,
      rounds, toolCalls: coordinator.toolCalls, note });
  };
  const contextError = (note: string) => finish('error', note, undefined, undefined, 'context');
  const summary = () => coordinator.toolCalls === 0 ? t('agent.turn.outcome.noTools', {}, input.language) : t('agent.turn.outcome.tools', { calls: coordinator.toolCalls, rounds }, input.language);
  const cancelled = () => t('agent.turn.outcome.cancelled', { summary: summary() }, input.language);

  for (;;) {
    // v30 steer — the model-call boundary: after every tool result of the previous round (approval and witness waits exist only inside its
    // calls, so a line never reaches a card), before this round is measured and sent. Each line joins once, as the person's own message;
    // none joins after a cancel (an unjoined line stays the person's: the result returns it).
    for (const line of signal.aborted ? [] : ports.steer?.pending() ?? []) {
      const content = await presentModelIngress(line.content, null, input, ports, rounds);
      if (signal.aborted || !ports.steer!.join(line.steerId)) break;
      compactionGuard.steered(push({ role: 'user', content }, line.steerId));
    }
    if (signal.aborted) return finish('cancelled', cancelled());
    rounds++;
    const measure = async (candidate: readonly AgentTurnMessage[]) => {
      if (!ports.measure) return null;
      try { return await ports.measure({ round: rounds, messages: candidate, tools }, signal); } catch { return null; }
    };
    const current = await measure(messages);
    if (current && !signal.aborted) emit({ kind: 'context', round: rounds, ...current });
    if (signal.aborted) return finish('cancelled', cancelled());
    let admitted = current;
    const { reserve, tokenPressure, pressure } = agentPressure(messages, current, input.admission);
    const exceedsWindow = (count: typeof current) => count?.windowTokens != null && count.promptTokens + reserve > count.windowTokens;
    const byteBound = input.admission?.requestMaxBytes;
    const initial = ports.summarize && pressure ? compactionGuard.plan(messages, current, input.admission) : null;
    const compact = async (plan: AgentCompactionPlan) => {
      const canonical = carry.fold(plan.older, byteBound);
      if (!canonical) return contextError(agentContextFailureNote('AGENT_CONTEXT_CARRY_TOO_LARGE', input.language));
      let summaryOf: Awaited<ReturnType<NonNullable<AgentTurnPorts['summarize']>>>;
      try { summaryOf = await ports.summarize!({ sequence: ++compactions, messages: plan.older }, signal); } catch { summaryOf = null; }
      const diagnosis = summaryOf && summaryOf !== 'unreadable' && 'diagnosis' in summaryOf ? summaryOf.diagnosis : undefined;
      if (signal.aborted) return finish('cancelled', cancelled(), diagnosis);
      if (summaryOf && summaryOf !== 'unreadable' && 'cancelled' in summaryOf)
        return finish('cancelled', t('agent.turn.outcome.compactionCancelled', { summary: summary() }, input.language));
      if (!summaryOf || summaryOf !== 'unreadable' && 'diagnosis' in summaryOf) {
        const reached = tokenPressure && current ? t('agent.turn.outcome.contextLimit', { prompt: current.promptTokens, window: current.windowTokens ?? '?' }, input.language)
          : t('agent.turn.outcome.requestLimit', { bytes: byteBound ?? '?' }, input.language);
        return finish('error', diagnosis
          ? t('agent.turn.outcome.compactionFailedDiagnosis', { reached, diagnosis, summary: summary() }, input.language)
          : t('agent.turn.outcome.compactionFailed', { reached, summary: summary() }, input.language), diagnosis, undefined, 'summary');
      }
      const next = [...(plan.system ? [plan.system] : []), renderAgentCompaction(plan, summaryOf === 'unreadable' ? null : summaryOf, canonical), ...plan.request, ...agentCompactionTail(plan.tail)];
      const tooLarge = byteBound !== undefined && agentHistoryBytes(next) > byteBound;
      const count = tooLarge ? null : await measure(next);
      if (signal.aborted) return finish('cancelled', cancelled());
      return { plan, next, tooLarge, count, excerpt: summaryOf === 'unreadable' };
    };
    if (initial) {
      let candidate = await compact(initial);
      if (typeof candidate === 'function') return candidate;
      // G04(b): widen once on hard overflow. Publish only the final cut, never an oversized intermediate history.
      if (candidate.tooLarge || exceedsWindow(candidate.count)) {
        const wider = compactionGuard.widen(messages, initial.older.length);
        if (wider) {
          candidate = await compact(wider);
          if (typeof candidate === 'function') return candidate;
        }
      }
      const { plan, next, tooLarge, count } = candidate;
      if (tooLarge) return contextError(agentContextFailureNote('AGENT_CONTEXT_CARRY_TOO_LARGE', input.language));
      if (candidate.excerpt) mechanical++;
      compactionGuard.applied(messages, next);
      messages.splice(0, messages.length, ...next);
      coordinator.retain(new Set(plan.tail));
      emit({ kind: 'compacted', messages: next.filter(message => message.role !== 'system'), replacedMessages: plan.older.length });
      admitted = count;
      if (admitted && !signal.aborted) emit({ kind: 'context', round: rounds, ...admitted });
      if (signal.aborted) return finish('cancelled', cancelled());
    }
    // Admission before any send: a prompt that cannot fit is never sent (the provider would reject it after a billed attempt).
    if (admitted?.windowTokens != null && exceedsWindow(admitted)) {
      return contextError(agentContextFailureNote('AGENT_CONTEXT_WINDOW_EXCEEDED', input.language, {
        prompt: admitted.promptTokens, reserve, window: admitted.windowTokens, quality: admitted.quality }));
    }
    if (byteBound !== undefined && agentHistoryBytes(messages) > byteBound) {
      return contextError(agentContextFailureNote('AGENT_CONTEXT_REQUEST_TOO_LARGE', input.language));
    }
    let outcome: AgentRoundOutcome;
    let toolLimitReached = false;
    let streamed = '';
    // NATIVE-BAGLAM: a leading inline `<think>` block in the answer text goes to the reasoning channel, streamed and settled alike.
    const routed = createInlineReasoningRouter(), show = (delta: { readonly kind: 'text' | 'reasoning'; readonly text: string }) => { if (delta.kind === 'text') streamed += delta.text; emit(delta); };
    const onDelta = (delta: { readonly kind: 'text' | 'reasoning'; readonly text: string }) => {
      if (ports.planning?.active) return;
      for (const part of delta.kind === 'text' ? routed.push(delta.text) : [delta]) show(part);
    };
    try {
      if (native) {
        let primary: AgentRoundOutcome;
        let joinFailure: { error: unknown } | undefined;
        try { primary = ports.invokeAgent ? await ports.invokeAgent({ round: rounds, messages, tools, session: native.port,
          markToolLimitReached: () => { toolLimitReached = true; } }, onDelta, native.signal)
          : { status: 'failed', state: 'NATIVE_AGENT_BRIDGE_UNAVAILABLE' }; }
        finally {
          try { native.close(); await native.drain(); }
          catch (error) { joinFailure = { error }; }
        }
        if (joinFailure && primary.status !== 'failed') throw joinFailure.error;
        outcome = primary;
        const diagnosis = outcome.status === 'failed' ? roundFailureDiagnosis(outcome, input.language) : undefined;
        if (native.failedSettlement) outcome = { status: 'failed', state: 'unknown',
          ...(diagnosis && { diagnosis: `${t('agent.turn.failure.toolSettlementUnknown', {}, input.language)} ${diagnosis}` }) };
        else if (native.planningRefused) outcome = { status: 'failed', state: 'BRAIN_SAME_TURN_REFUSED' };
        else if (native.interrupted) outcome = { status: 'failed', state: 'cancelled', ...(diagnosis && { diagnosis }) };
        // Native transport already submitted proposals. Returned calls must never become a second execution path.
        if (outcome.status === 'responded' && outcome.toolCalls.length) outcome = { status: 'failed', state: 'NATIVE_AGENT_TOOL_SURFACE_UNEXPECTED' };
        if (ports.planning?.active && outcome.status === 'responded') {
          // Reaching the chat's token threshold does not prove that a tool-less answer was cut short.
          const truncated = outcome.finish === 'length';
          if (signal.aborted || toolLimitReached || outcome.providerStop || outcome.finish !== 'stop' || truncated || !ports.planning.normalClosed) {
            if (ports.planning.pin) ports.planning.abandon(ports.planning.pin, signal.aborted ? 'cancelled'
              : truncated ? 'output-truncated' : toolLimitReached || outcome.providerStop ? 'native-failed' : 'completion-unknown');
            outcome = { status: 'failed', state: 'BRAIN_SAME_TURN_REFUSED' };
          } else if (!ports.finishPlanning) outcome = { status: 'failed', state: 'BRAIN_SAME_TURN_REFUSED' };
          else {
            try {
              outcome = { ...outcome, content: await ports.finishPlanning(signal), reasoning: '' };
              show({ kind: 'text', text: outcome.content });
            }
            catch (error) {
              // Only the turn's ledger outcome determines whether work was admitted.
              const { code, params } = (error as { code?: unknown; params?: { reason?: unknown } } | null) ?? {};
              if (code === 'BRAIN_SAME_TURN_REFUSED' && params?.reason === 'read-refused')
                return finish('error', t('brain.sameTurn.readRefused', {}, input.language), undefined, undefined, 'readRefused');
              const reason = ports.planning?.refusal ?? (typeof params?.reason === 'string' ? params.reason as SameTurnPlanningRefusal : null), rendered = code === 'BRAIN_SAME_TURN_REFUSED' ? sameTurnRefusalText(reason ?? 'not-admitted', input.language) : typeof code === 'string' ? ErrorRegistry.describe(error, input.language)?.message : undefined; // B6: the cause in words
              return finish('error', rendered ?? t('error.RUN_PROPOSAL_OUTCOME_UNKNOWN', {}, input.language), undefined, undefined, reason === 'cancelled' || signal.aborted ? 'cancelled' : 'admission');
            }
          }
        }
      } else outcome = await ports.invokeRound({ round: rounds, messages, tools }, onDelta, signal);
    } catch { outcome = { status: 'failed', state: native?.failedSettlement ? 'unknown' : signal.aborted || native?.interrupted ? 'cancelled' : 'unavailable' }; }
    // After draining proposals, preserve interruption, planning, uncertain effects and verified provider quota stops.
    if (toolLimitReached && native && !signal.aborted && !native.interrupted && !native.planningRefused && !ports.planning?.active) {
      // An unknown outcome already set above keeps its settlement diagnosis.
      if (native.failedSettlement || coordinator.effectsUnknown) outcome = outcome.status === 'failed' && outcome.state === 'unknown' ? outcome : { status: 'failed', state: 'unknown' };
      else if (outcome.status !== 'failed' || outcome.reason !== 'provider-quota') return finish('error', t('agent.turn.outcome.toolCallLimit', {}, input.language), undefined, undefined, 'limit');
    }
    if (outcome.status === 'responded') {
      if (outcome.providerStop) outcome = { ...outcome, reason: outcome.providerStop === 'network-error' ? 'offline' : 'provider-error' };
      for (const part of routed.finish()) show(part);
      const split = splitInlineReasoning(outcome.content);
      if (split.reasoning) outcome = { ...outcome, content: split.content, reasoning: `${outcome.reasoning}${split.reasoning}` };
    }
    if (outcome.status === 'failed') {
      if (ports.planning?.active && ports.planning.pin) {
        ports.planning.abandon(ports.planning.pin, signal.aborted ? 'cancelled' : 'native-failed');
        return finish(signal.aborted ? 'cancelled' : 'error', (!signal.aborted ? ErrorRegistry.describe(ports.planning.workTextRefusal, input.language)?.message : undefined) ?? sameTurnRefusalText(ports.planning.refusal ?? (signal.aborted ? 'cancelled' : 'native-failed'), input.language)); // B6: the first refusal in words
      }
      const diagnosis = roundFailureDiagnosis(outcome, input.language);
      if (signal.aborted || outcome.state === 'cancelled') {
        // The user already saw the streamed text: keep it in the history so the next turn sees it too.
        if (streamed) push({ role: 'assistant', content: `${streamed}\n${ports.serviceStopping?.() ? `[deckent] ${t('agent.turn.outcome.serviceStoppedMidAnswer', {}, input.language)}` : cancelledMidAnswer(input.language)}`, toolCalls: [] });
        return finish('cancelled', cancelled(), diagnosis);
      }
      return finish('error', failedRoundNote(outcome, summary(), input.language), diagnosis, outcome.reason, outcome.unreached ? 'unreachable' : undefined);
    }
    if (outcome.usage) emit({ kind: 'usage', round: rounds, ...outcome.usage });
    if (outcome.content.trim() || outcome.toolCalls.length) push({ role: 'assistant', content: outcome.content, toolCalls: outcome.toolCalls,
      ...(outcome.continuation ? { continuation: outcome.continuation } : {}) });
    if (outcome.providerStop) return finish('error', t('agent.turn.outcome.providerStop', {
      reason: providerStopWords(input.language)[outcome.providerStop], summary: summary() }, input.language), undefined, outcome.reason);
    if (outcome.toolCalls.length === 0) {
      if (outcome.content.trim()) return finish(outcome.finish === 'length' ? 'length' : 'stop', null);
      // Legacy RC1: reasoning spent the whole completion budget and left no answer. Close deterministically, no extra round.
      return finish(outcome.finish === 'length' ? 'length' : 'error', outcome.finish === 'length'
        ? t('agent.turn.outcome.outputLimit', { summary: summary() }, input.language)
        : t('agent.turn.outcome.empty', { summary: summary() }, input.language), undefined, undefined, outcome.finish === 'length' ? 'output' : 'empty');
    }
    let progressed = outcome.content.trim() !== '';
    // A round that reached its output limit carries incomplete calls, whatever its finish says and whether or not the arguments parse.
    const truncated = outcome.finish === 'length' || (limitTokens !== null && outcome.usage !== null && outcome.usage.completionTokens >= limitTokens);
    for (const [index, call] of outcome.toolCalls.entries()) {
      const completed = await coordinator.run(call, { round: rounds, index }, signal, truncated);
      if (completed.progressed) progressed = true;
    }
    stalled = progressed ? 0 : stalled + 1;
    if (stalled === 2 && !signal.aborted) push({ role: 'user', content: agentTurnNoProgressNote(input.language) });
  }
}
