import { storedToolCalls } from './tool-error.js';
import { createHash } from 'node:crypto';
import { toolSessionSchema, nativeAgentCorrelationSchema, withToolErrorClass, toolErrorClass, type ToolErrorClass, type ToolSession, type NativeAgentToolResult, type SameTurnPlanningPort, type SameTurnPlanningRefusal, type SameTurnToolSessionPort, sameTurnRefusalText } from '#capabilities/index.js';
import { AGENT_COMPACTION_HIGH_WATER, renderAgentCompaction, type AgentCompactionSummary } from './compaction.js';
import { createAgentContextCarry } from './carry.js';
import { agentSpendFailureNote, agentContextFailureNote, agentHistoryBytes, createAgentCompactionGuard, type AgentContextFailure } from './pressure.js';
import { projectModelIngressField, type ModelIngressProjection } from './model-ingress-project.js';
import { checkModelIngressArguments, projectModelIngressSchema } from './model-ingress-json.js';
import { agentTurnApproverNote, type AgentToolOwnerAnswer } from './approver-note.js';
import { createInlineReasoningRouter, splitInlineReasoning } from '#engine/core/inline-reasoning/index.js';
import { optionalField, resolveLocale, LOCALES, t, ErrorRegistry, type Locale } from '#platform/index.js';
import { chatTurnResultSchema, agentToolCallSchema, type AgentContextQuality, type AgentToolCall, type AgentToolCleanup, type AgentToolDiagnostic, type AgentToolOutcome, type AgentToolSpec, type AgentToolCallStatus, type ApprovalSubject, type AgentTurnEvent, type AgentTurnFinish,
  type AgentTurnMessage, type AgentMessageContinuation, type AgentProviderStop, type ChatTurnResult, type ChatTurnSteerOutcome } from '#domain/index.js';

const providerStopWords = (language: Locale | undefined) => ({ 'content-filter': t('agent.turn.outcome.contentFilter', {}, language), 'context-window': t('agent.turn.outcome.providerContext', {}, language),
  'network-error': t('agent.turn.outcome.providerNetwork', {}, language), 'resource-exhausted': t('agent.turn.outcome.providerResource', {}, language), 'aborted': t('agent.turn.outcome.providerAborted', {}, language) });

type PersonDenial = { approvalId: string; actionDigest: string; subject: ApprovalSubject };

/** One governed model round as the loop sees it: the provider-neutral answer, or why there is none. */
export type AgentRoundOutcome =
  | { readonly status: 'responded'; readonly content: string; readonly reasoning: string; readonly toolCalls: readonly AgentToolCall[];
    readonly finish: string; readonly continuation?: AgentMessageContinuation; readonly providerStop?: AgentProviderStop; readonly reason?: TurnReason; readonly usage: { readonly promptTokens: number; readonly completionTokens: number } | null }
  | { readonly status: 'failed'; readonly state: string; readonly reason?: TurnReason; readonly diagnosis?: string };

/**
 * The loop's only ways to act. Rounds are governed invocations (policy, activation, allocation, spending, receipts) whose command
 * id the composition derives from the turn id and round, so a replay never bills twice; tools are authorized per call before they
 * run. The loop itself holds no authority and no provider or storage knowledge.
 */
export interface AgentTurnPorts {
  /** Private preparation custody; the host wires the same K1 owner into the native driver and durable turn. */
  readonly planning?: SameTurnPlanningPort;
  /** Calls that owner's ONE finalizer after native close/drain and retained invocation, then awaits the person card with the parent signal.
   * Returns a rendered catalog result only. It never creates a second coordinator or calls a model. */
  finishPlanning?(signal: AbortSignal): Promise<string>;
  /** Delivery failure reported by the host, retained in the same durable outcome rather than mislabeled as user cancellation. */
  contextFailure?(): AgentContextFailure | null;
  /** BeUser M-10: true when the runtime service itself is stopping (not the person's cancel); such a turn ends as an error that says so. */
  serviceStopping?(): boolean;
  /** A host fact for the closure note (e.g. unrecognised CLI notices the turn went on through); null when none. */
  hostNote?(): string | null;
  invokeRound(input: { readonly round: number; readonly messages: readonly AgentTurnMessage[]; readonly tools: readonly AgentToolSpec[] },
    onDelta: (delta: { readonly kind: 'text' | 'reasoning'; readonly text: string }) => void, signal: AbortSignal): Promise<AgentRoundOutcome>;
  /** Native driver owns model transport only; every proposal goes through this turn's single call coordinator. */
  invokeAgent?(input: { readonly round: number; readonly messages: readonly AgentTurnMessage[]; readonly tools: readonly AgentToolSpec[];
    readonly session: SameTurnToolSessionPort; markToolLimitReached(): void }, onDelta: (delta: { readonly kind: 'text' | 'reasoning'; readonly text: string }) => void,
    signal: AbortSignal): Promise<AgentRoundOutcome>;
  /** Per call, with its checked arguments so a resource floor (e.g. writes to CI or hooks) can raise `allow` to `require-approval`, and the
   * call's position in the turn (the identity the turn's decision record names; never used for authority). */
  authorize(tool: AgentToolSpec, args?: Record<string, unknown>, call?: { readonly round: number; readonly index: number; readonly callId: string }): Promise<'allow' | 'deny' | 'require-approval'>;
  /** Host observation of a coordinator decision after its position is allocated. */
  refusal?(decision: 'AGENT_TOOL_NOT_OFFERED' | 'AGENT_TOOL_ARGUMENT_QUARANTINED' | 'AGENT_TOOL_APPROVAL_UNAVAILABLE' | 'AGENT_TOOL_APPROVAL_DECLINED' | 'AGENT_TOOL_APPROVAL_EXPIRED',
    tool: AgentToolSpec | undefined, args: Record<string, unknown> | undefined, position: { round: number; index: number; callId: string }): void;
  /** Optional validation before authority is asked (an edit that cannot apply is an error, never an approval prompt). */
  prepare?(tool: AgentToolSpec, args: Record<string, unknown>, signal: AbortSignal): Promise<{ readonly ok: true; readonly requireApproval?: boolean } | { readonly ok: false; readonly text: string }>;
  /** Short display target of a call (a workspace path or pattern), never used for authority. */
  describe(tool: AgentToolSpec, args: Record<string, unknown>): string | null;
  /**
   * `callId` correlates streamed output (e.g. a shell command's) with the call; the result stays the only history. `execution` is the
   * call's position in the turn (model round, index in its response): the identity of an effect it applies, unique within the turn and
   * the same on a replay of that call; the provider's call id is not (providers reuse ids across responses; Astra 2113).
   */
  execute(tool: AgentToolSpec, args: Record<string, unknown>, signal: AbortSignal, callId: string, execution: AgentToolExecution): Promise<AgentToolOutcome>;
  now(): number;
  /**
   * The prompt of a round as the provider will see it (T-L5): its own token count, or a tagged conservative upper bound, and the
   * served window when known. One measurement per round drives admission, the surface's context line and (T-L5b) compaction.
   */
  measure?(input: { readonly round: number; readonly messages: readonly AgentTurnMessage[]; readonly tools: readonly AgentToolSpec[] },
    signal: AbortSignal): Promise<{ readonly promptTokens: number; readonly windowTokens: number | null; readonly quality: AgentContextQuality }>;
  /**
   * The model's summary of older messages for compaction (T-L5b): a governed, tools-off invocation whose command id derives from the
   * turn and `sequence`. A diagnosed failure or null keeps the history and closes the turn without another round.
   * `unreadable` when it answered with no usable summary (TERM-FEEDBACK-1): the loop compacts with Deckent's labelled mechanical
   * excerpt instead, and the turn's note says so.
   */
  summarize?(input: { readonly sequence: number; readonly messages: readonly AgentTurnMessage[] }, signal: AbortSignal):
    Promise<AgentCompactionSummary | { readonly diagnosis: string } | { readonly cancelled: true } | 'unreadable' | null>;
  /**
   * The owner's decision on one approval-gated call (T-L4, C12): opens a single-use approval bound to exactly this call and waits.
   * `allow` means approved and re-authorized just now (policy re-evaluated); anything else never runs the call. APPROVER-NOTE: a decision
   * the owner explained in their own words comes as `{ outcome, note }`; the note reaches the model with the call's result or refusal.
   * `policy-deny`: the owner allowed, but policy denies the call now (re-evaluated after the approval) — a policy refusal, not the owner's.
   */
  requestApproval?(input: { readonly round: number; readonly index: number; readonly call: AgentToolCall; readonly tool: AgentToolSpec;
    readonly args: Record<string, unknown>; readonly argsDigest: string; readonly target: string | null; readonly personDenied?: (proof: PersonDenial) => void }, signal: AbortSignal):
    Promise<'allow' | 'deny' | 'expired' | 'cancelled' | 'policy-deny' | AgentToolOwnerAnswer>;
  /** Durable projection of every settled call (optional for pure tests; the runtime composition always records). */
  settled?(call: { readonly round: number; readonly index: number; readonly call: AgentToolCall; readonly tool: AgentToolSpec | null;
    readonly argsDigest: string | null; readonly target: string | null; readonly status: AgentToolCallStatus; readonly content: string;
    /** B4: where a workspace path failed (step, errno), when the tool said so; kept on the durable tool-call record. */
    readonly diagnostic?: AgentToolDiagnostic }): Promise<void>;
  /** Sealed digests of a marked field. A failure withholds the field; the decoded payload is not an argument. */
  recordIngress?(notice: ModelIngressProjection): Promise<void>;
  /** v30 steer (owner S5): the person's lines waiting for this turn (a snapshot, in order) and `join`, which takes one exactly once (false: it
   * no longer waits). The loop reads them only at the model-call boundary; `close` (the durable turn, once the loop ended) refuses later lines
   * and names every accepted one as joined or returned. */
  readonly steer?: { pending(): readonly { readonly steerId: string; readonly content: string }[]; join(steerId: string): boolean;
    close(): ChatTurnSteerOutcome };
}

/**
 * Engine note after the second consecutive round that made no progress (TL-C D7): every call of the round was a duplicate, had
 * invalid arguments or failed, and the model wrote no text. Once per such streak; the turn goes on (no counter, no limit). In the turn's
 * language (the service-resolved locale), like the context notes: the user reads it in the conversation too.
 */
export const agentTurnNoProgressNote = (language: Locale = LOCALES[0]): string => `[deckent] ${t('agent.turn.noProgress', {}, language)}`;
/** The English note (the catalog's default locale); the loop sends the turn's own language (owner terminal test 2026-10-07). */
export const AGENT_TURN_NO_PROGRESS_NOTE = agentTurnNoProgressNote();
/**
 * Closure-note sentence of a turn that compacted without a model summary (TERM-FEEDBACK-1): the model answered the summary call with
 * nothing readable, so the older messages became Deckent's labelled mechanical excerpt.
 */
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
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17).
 * What the model is told about a call of a round that reached its output limit (TRUNCATED-TOOLCALL, live 2026-09-30: large write_file / run_shell
 * arguments cut at exactly 8192 completion tokens, streamed by vLLM v0.30.0 as finish_reason "tool_calls"). Protocol text like every `[deckent]`
 * result: English, in code; the call is labelled `invalid-arguments` (its arguments are incomplete; Jev 6192a348, safest reversible option).
 */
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
  /**
   * Tokens a round must leave free in the window: the completion limit it asks for and a safety margin (T-L5). `requestMaxBytes`: the
   * bound of the client's next request (the service input bound); past the high-water mark of it the history is compacted too, so a
   * long conversation keeps fitting even when the window is unknown (Astra 2091 R1).
   */
  readonly admission?: { readonly outputReserveTokens: number; readonly safetyReserveTokens: number; readonly requestMaxBytes?: number;
    /** Bytes the client's next request adds after this round: the longest answer and one user message (owner 2026-09-26, Astra 2106 R2). */
    readonly requestReserveBytes?: number;
    /**
     * The completion limit every round requests (TRUNCATED-TOOLCALL). A round whose reported completion count reaches it, or whose finish is
     * `length`, is truncated: none of its tool calls runs (a provider may report such a round as `tool_calls`, vLLM v0.30.0 does). Absent: only
     * `length` marks a round.
     */
    readonly completionLimitTokens?: number; readonly compactionThresholdTokens?: number };
  /** MODES-3: a quarantined tool result does not wait. The model still receives only the withheld sentence. */
  readonly fullAccess?: boolean;
  /** APPROVER-NOTE: the most code points of an approver's note the model receives (`approvals.approverNoteMaxChars`). Absent: no note is sent. */
  readonly approverNoteMaxChars?: number;
}

type TurnReason = NonNullable<ChatTurnResult['reason']>;
/** Render only the governed final reason. A replay has no stored provider classification. */
export function turnReasonText(reason: TurnReason, language?: string) {
  const locale = resolveLocale(language);
  switch (reason) {
    case 'offline': return t('agent.turn.reason.offline', {}, locale);
    case 'provider-error': return t('agent.turn.reason.provider-error', {}, locale);
    case 'provider-quota': return t('agent.turn.reason.provider-quota', {}, locale);
    case 'login-required': return t('agent.turn.reason.login-required', {}, locale);
    case 'unknown': return t('agent.turn.reason.unknown', {}, locale);
  }
}
export interface AgentTurnResult {
  readonly reason?: TurnReason;
  readonly finish: AgentTurnFinish;
  /**
   * The appended messages are streamed as `message` events (the caller's history); the result keeps only their count, the digest of
   * their canonical JSON array and the final answer, so a long turn holds no copy of earlier tool results (Astra 2091 R2).
   */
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
  readonly matchesDenial: (proof: PersonDenial) => boolean;
  readonly blocked: (kind: 'uncertain' | 'cancelled') => void };
/** The model and the approval card share this text. Decode stays on the projection and is not returned here. */
async function presentModelIngress(content: string, pause: IngressPause | null, input: AgentTurnInput, ports: AgentTurnPorts, round: number): Promise<string> {
  const projected = projectModelIngressField(content);
  if (projected.disposition === 'unchanged') return content;
  try { await ports.recordIngress?.(projected); } catch { return projected.withheld; }
  if (projected.disposition === 'note') return projected.modelText;
  if (!pause || input.fullAccess) return projected.withheld;
  if (!ports.requestApproval) { pause.blocked('uncertain'); return projected.withheld; }
  let answer: 'allow' | 'deny' | 'expired' | 'cancelled' | 'policy-deny' | null;
  let personDenied = false;
  try { answer = ownerOutcome(await ports.requestApproval({ round, index: pause.index, call: pause.call, tool: pause.tool, args: pause.args,
    argsDigest: pause.argsDigest, target: pause.target, personDenied: proof => { personDenied = pause.matchesDenial(proof); } }, input.signal)).outcome; }
  catch { answer = null; }
  if (answer === 'allow') return projected.modelText;
  if (answer !== 'deny' || !personDenied) pause.blocked(answer === 'cancelled' ? 'cancelled' : 'uncertain');
  return projected.withheld;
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
    const matchesDenial = ({ subject }: PersonDenial) => subject.kind === 'agent-tool-call'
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
    const result = async (status: AgentToolCallStatus, content: string, cleanup?: AgentToolCleanup, diagnostic?: AgentToolDiagnostic, kind: ToolErrorClass = 'uncertain') => {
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
        ...optionalField('cleanup', cleanup) });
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
    if (tool.toolClass === 'read' && seenReads.has(digest)) {
      return result('duplicate', `[deckent] ${call.name}: same call as ${seenReads.get(digest)!.callId} earlier in this turn; its result is above. Change the arguments to read something else.`);
    }
    // Policy first: a denied call learns nothing from the target (a plan error would reveal content).
    let decision = await ports.authorize(tool, checked.args, { round, index, callId: call.id });
    if (decision === 'deny') { return result('denied', `[deckent] ${call.name}: error=denied-by-policy`); }
    if (ports.prepare) {
      let prepared: Awaited<ReturnType<NonNullable<AgentTurnPorts['prepare']>>>;
      try { prepared = await ports.prepare(tool, checked.args, signal); } catch { prepared = { ok: false, text: `[deckent] ${call.name}: error=failed` }; }
      if (!prepared.ok) { return result('error', prepared.text, undefined, undefined, toolErrorClass(prepared)); }
      if (prepared.requireApproval && decision === 'allow') decision = 'require-approval';
    }
    if (tool.toolClass === 'read') readDecision?.(decision);
    if (decision === 'require-approval') {
      // No bypass: without an approval port the call stays blocked; with one it runs only on an explicit, call-exact allow.
      if (!ports.requestApproval) { observe('AGENT_TOOL_APPROVAL_UNAVAILABLE'); return result('approval-required', `[deckent] ${call.name}: error=approval-required (tool approvals are not available here)`, undefined, undefined, 'ordinary'); }
      let answer: 'allow' | 'deny' | 'expired' | 'cancelled' | 'policy-deny' | null;
      try { const owner = ownerOutcome(await ports.requestApproval({ round, index, call, tool, args: checked.args, argsDigest: digest, target: targetOf,
          personDenied: proof => { if (matchesDenial(proof)) personDecision = proof; } }, signal));
        answer = owner.outcome; noteOf = owner.note; }
      catch { answer = null; }
      if (answer === null && !signal.aborted) { observe('AGENT_TOOL_APPROVAL_UNAVAILABLE'); return result('approval-required', `[deckent] ${call.name}: error=approval-unavailable (nothing ran)`); }
      if (signal.aborted || answer === 'cancelled') { return result('cancelled', `[deckent] ${call.name}: error=cancelled`, undefined, undefined, 'cancelled'); }
      if (answer === 'deny') { if (personDecision) observe('AGENT_TOOL_APPROVAL_DECLINED'); return result('denied', `[deckent] ${call.name}: error=denied-by-owner${await approverNoteLine(noteOf, input, presentationPorts)}`, undefined, undefined, personDecision ? 'ordinary' : 'uncertain'); }
      if (answer === 'policy-deny') { return result('denied', `[deckent] ${call.name}: error=denied-by-policy (approved, but policy denies it now; nothing ran)`); }
      if (answer === 'expired') { observe('AGENT_TOOL_APPROVAL_EXPIRED'); return result('approval-expired', `[deckent] ${call.name}: error=approval-expired (nothing ran)`); }
    }
    if (signal.aborted) return result('cancelled', `[deckent] ${call.name}: error=cancelled`, undefined, undefined, 'cancelled');
    toolCalls++;
    invoked = true;
    let outcomeText: AgentToolOutcome;
    try { outcomeText = await ports.execute(tool, checked.args, signal, call.id, { round, index }); } catch { outcomeText = { status: 'error', text: `[deckent] ${call.name}: error=failed` }; }
    if ((tool.toolClass !== 'read' && outcomeText.status !== 'ok') || outcomeText.cleanup === 'unverified') effectsUnknown = true;
    // An executed non-read call may have changed files even when it ended in error (e.g. a non-zero exit after `sed -i`): earlier reads run again.
    if (tool.toolClass !== 'read') seenReads.clear();
    // APPROVER-NOTE: an allowed call's note follows its result (bound to this call, never a separate instruction message).
    const completed = await result(signal.aborted ? 'cancelled' : outcomeText.status, `${outcomeText.text}${await approverNoteLine(noteOf, input, presentationPorts)}`,
      tool.toolClass === 'shell' ? outcomeText.cleanup : undefined, outcomeText.diagnostic, signal.aborted ? 'cancelled' : toolErrorClass(outcomeText));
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
  const finish = (value: AgentTurnFinish, closure: string | null, diagnosis?: string, reason?: TurnReason): AgentTurnResult => {
    const cancelledEnding = value === 'cancelled';
    if (value === 'cancelled' && ports.serviceStopping?.()) { value = 'error'; closure = t('agent.turn.outcome.serviceStopped', { summary: summary() }, input.language); }
    const deliveryFailure = ports.contextFailure?.();
    if (deliveryFailure) { value = 'error'; closure = agentContextFailureNote(deliveryFailure, input.language); }
    if ((value === 'stop' || value === 'length') && input.admission?.requestMaxBytes !== undefined
      && agentHistoryBytes(messages) > input.admission.requestMaxBytes) {
      value = 'error'; closure = agentContextFailureNote('AGENT_CONTEXT_REQUEST_TOO_LARGE', input.language);
    }
    // A mechanical compaction and refused truncated calls are never silent: the turn's note says what happened and what to do.
    const host = ports.hostNote?.() ?? null;
    const extra = [...(diagnosis && (cancelledEnding || deliveryFailure) ? [diagnosis] : []),
      ...(coordinator.cut ? [agentTurnTruncatedCallsNote(coordinator.cut, limitTokens, input.language)] : []), ...(mechanical ? [`[deckent] ${t('agent.turn.outcome.mechanical', {}, input.language)}`] : []), ...(host ? [host] : [])];
    const joined = extra.length ? [closure, ...extra].filter(Boolean).join(' ') : closure;
    // Keep closure diagnostics first and the joined host observations inside the existing durable note budget.
    const noteLimit = chatTurnResultSchema.unwrap().shape.note.unwrap().maxLength!;
    const note = joined && joined.length > noteLimit ? `${joined.slice(0, noteLimit - 1).replace(/\p{Surrogate}$/u, '')}…` : joined;
    emit({ kind: 'done', finish: value, note });
    const final = last as AgentTurnMessage | null;
    const answer = final?.role === 'assistant' && final.toolCalls.length === 0 && final.content ? final.content : null;
    return Object.freeze({ finish: value, ...(value === 'error' && !deliveryFailure && reason ? { reason } : {}), answer, appendedCount, appendedDigest: appendedCount ? appendedHash.update(']').digest('hex') : null,
      rounds, toolCalls: coordinator.toolCalls, note });
  };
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
    // One measurement per round (when a counter port exists) drives the context line, compaction and admission.
    let measured: Awaited<ReturnType<NonNullable<AgentTurnPorts['measure']>>> | null = null;
    const measure = async () => {
      if (!ports.measure) return;
      try { measured = await ports.measure({ round: rounds, messages, tools }, signal); } catch { measured = null; }
      if (measured && !signal.aborted) emit({ kind: 'context', round: rounds, ...measured });
    };
    await measure();
    if (signal.aborted) return finish('cancelled', cancelled());
    const reserve = (input.admission?.outputReserveTokens ?? 0) + (input.admission?.safetyReserveTokens ?? 0);
    // Compaction (T-L5b) past the high-water mark of the measured window, or of the request byte bound (exact bytes of the history
    // the client will send next; needs no measurement): older messages become one labelled summary.
    const current = measured as Awaited<ReturnType<NonNullable<AgentTurnPorts['measure']>>> | null;
    const tokenPressure = current !== null && ((current.windowTokens !== null && current.promptTokens + reserve > current.windowTokens * AGENT_COMPACTION_HIGH_WATER)
      || (input.admission?.compactionThresholdTokens !== undefined && current.promptTokens >= input.admission.compactionThresholdTokens));
    const byteBound = input.admission?.requestMaxBytes;
    const historyBytes = byteBound === undefined ? 0 : agentHistoryBytes(messages);
    // Past the high-water mark, or when this round's longest answer plus the next user message would not fit the next request.
    const bytePressure = byteBound !== undefined && (historyBytes > byteBound * AGENT_COMPACTION_HIGH_WATER
      || historyBytes + (input.admission?.requestReserveBytes ?? 0) > byteBound);
    const plan = ports.summarize && (tokenPressure || bytePressure) ? compactionGuard.plan(messages, current, input.admission) : null;
    if (plan && ports.summarize) {
      const canonical = carry.fold(plan.older, byteBound);
      if (!canonical) return finish('error', agentContextFailureNote('AGENT_CONTEXT_CARRY_TOO_LARGE', input.language));
      compactions++;
      let summaryOf: Awaited<ReturnType<NonNullable<AgentTurnPorts['summarize']>>>;
      try { summaryOf = await ports.summarize({ sequence: compactions, messages: plan.older }, signal); } catch { summaryOf = null; }
      const diagnosis = summaryOf && summaryOf !== 'unreadable' && 'diagnosis' in summaryOf ? summaryOf.diagnosis : undefined;
      if (signal.aborted) return finish('cancelled', cancelled(), diagnosis);
      if (summaryOf && summaryOf !== 'unreadable' && 'cancelled' in summaryOf)
        return finish('cancelled', t('agent.turn.outcome.compactionCancelled', { summary: summary() }, input.language));
      if (!summaryOf || summaryOf !== 'unreadable' && 'diagnosis' in summaryOf) {
        const reached = tokenPressure && current ? t('agent.turn.outcome.contextLimit', { prompt: current.promptTokens, window: current.windowTokens ?? '?' }, input.language)
          : t('agent.turn.outcome.requestLimit', { bytes: byteBound ?? '?' }, input.language);
        return finish('error', diagnosis
          ? t('agent.turn.outcome.compactionFailedDiagnosis', { reached, diagnosis, summary: summary() }, input.language)
          : t('agent.turn.outcome.compactionFailed', { reached, summary: summary() }, input.language), diagnosis);
      }
      if (summaryOf === 'unreadable') mechanical++;
      const next = [...(plan.system ? [plan.system] : []), renderAgentCompaction(plan, summaryOf === 'unreadable' ? null : summaryOf, canonical), ...plan.request, ...plan.tail];
      if (byteBound !== undefined && agentHistoryBytes(next) > byteBound) return finish('error',
        agentContextFailureNote('AGENT_CONTEXT_CARRY_TOO_LARGE', input.language));
      compactionGuard.applied(messages, next);
      messages.splice(0, messages.length, ...next);
      const visible = new Set<AgentTurnMessage>(plan.tail);
      coordinator.retain(visible);
      emit({ kind: 'compacted', messages: next.filter(message => message.role !== 'system'), replacedMessages: plan.older.length });
      await measure();
      if (signal.aborted) return finish('cancelled', cancelled());
    }
    const admitted = measured as Awaited<ReturnType<NonNullable<AgentTurnPorts['measure']>>> | null;
    // Admission before any send: a prompt that cannot fit is never sent (the provider would reject it after a billed attempt).
    if (admitted && admitted.windowTokens !== null && admitted.promptTokens + reserve > admitted.windowTokens) {
      return finish('error', agentContextFailureNote('AGENT_CONTEXT_WINDOW_EXCEEDED', input.language, {
        prompt: admitted.promptTokens, reserve, window: admitted.windowTokens, quality: admitted.quality }));
    }
    if (byteBound !== undefined && agentHistoryBytes(messages) > byteBound) {
      return finish('error', agentContextFailureNote('AGENT_CONTEXT_REQUEST_TOO_LARGE', input.language));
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
              // Admission may already have committed: preserve the typed unknown rather than saying no work started.
              const { code, params } = (error as { code?: unknown; params?: { reason?: unknown; commandId?: unknown } } | null) ?? {};
              if (code === 'BRAIN_SAME_TURN_REFUSED' && params?.reason === 'read-refused')
                return finish('error', t('brain.sameTurn.readRefused', {}, input.language));
              const reason = ports.planning?.refusal ?? (typeof params?.reason === 'string' ? params.reason as SameTurnPlanningRefusal : null), rendered = code === 'BRAIN_SAME_TURN_REFUSED' ? sameTurnRefusalText(reason ?? 'not-admitted', input.language) : typeof code === 'string' ? ErrorRegistry.get(code, input.language)?.message : undefined; // B6: the cause in words
              const note = rendered ?? t('error.RUN_PROPOSAL_OUTCOME_UNKNOWN', {}, input.language);
              if (code === 'RUN_PROPOSAL_OUTCOME_UNKNOWN' && typeof params?.commandId === 'string')
                return finish('error', `${note} ${t('cli.do.command', { command: params.commandId }, input.language)}`);
              return finish('error', note);
            }
          }
        }
      } else outcome = await ports.invokeRound({ round: rounds, messages, tools }, onDelta, signal);
    } catch { outcome = { status: 'failed', state: native?.failedSettlement ? 'unknown' : signal.aborted || native?.interrupted ? 'cancelled' : 'unavailable' }; }
    // After draining proposals, preserve interruption, planning, uncertain effects and verified provider quota stops.
    if (toolLimitReached && native && !signal.aborted && !native.interrupted && !native.planningRefused && !ports.planning?.active) {
      // An unknown outcome already set above keeps its settlement diagnosis.
      if (native.failedSettlement || coordinator.effectsUnknown) outcome = outcome.status === 'failed' && outcome.state === 'unknown' ? outcome : { status: 'failed', state: 'unknown' };
      else if (outcome.status !== 'failed' || outcome.reason !== 'provider-quota') return finish('error', t('agent.turn.outcome.toolCallLimit', {}, input.language));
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
        return finish(signal.aborted ? 'cancelled' : 'error', sameTurnRefusalText(ports.planning.refusal ?? (signal.aborted ? 'cancelled' : 'native-failed'), input.language)); // B6: the first refusal in words
      }
      const diagnosis = roundFailureDiagnosis(outcome, input.language);
      if (signal.aborted || outcome.state === 'cancelled') {
        // The user already saw the streamed text: keep it in the history so the next turn sees it too.
        if (streamed) push({ role: 'assistant', content: `${streamed}\n${ports.serviceStopping?.() ? `[deckent] ${t('agent.turn.outcome.serviceStoppedMidAnswer', {}, input.language)}` : cancelledMidAnswer(input.language)}`, toolCalls: [] });
        return finish('cancelled', cancelled(), diagnosis);
      }
      return finish('error', failedRoundNote(outcome, summary(), input.language), diagnosis, outcome.reason);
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
        : t('agent.turn.outcome.empty', { summary: summary() }, input.language));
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
