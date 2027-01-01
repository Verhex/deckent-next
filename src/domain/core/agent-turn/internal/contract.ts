import { counterSchema, persistedString, persistedInteger, identitySchema } from '#domain/core/primitives/index.js';
import { z } from 'zod';
import { agentMessageContinuationSchema } from './continuation.js';
import { agentToolCallSchema, agentToolCleanupSchema, type AgentToolCleanup } from '#domain/core/agent-tool/index.js';
import { modelReferenceSchema } from '#domain/core/provider-catalog/index.js';
import { agentShellPostureSchema, agentToolCardCallSchema, agentToolUndoSchema, approvalPreviewCutSchema, type AgentShellPosture, type AgentToolCardCall, type AgentToolUndo,
  type ApprovalPreviewCutFacts } from './card-facts.js';

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). v30 steer line id: identifier-shaped and short (a UUID fits), so every accepted id fits the turn's bounded result whole (Astra 2882). */
export const chatTurnSteerIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** What an asked answer allows. `show-result`: the call already ran; an allow gives the model exactly `text` and never runs, repeats or undoes the call. */
export type AgentToolApprovalPurpose = { readonly kind: 'execute' }
  | { readonly kind: 'show-result'; readonly text: string; readonly resultDigest: string; readonly shownDigest: string; readonly displayRule: 1 };

export const AGENT_CONTEXT_HEADERS = Object.freeze({
  render: '[Deckent context render v', summary: '[Deckent context summary:', excerpt: '[Deckent context excerpt:',
});
const contextPrefixes = Object.values(AGENT_CONTEXT_HEADERS);
/** Current and historical compaction headers in user-role messages. */
export const isAgentContextSummary = (content: string) => contextPrefixes.some(prefix => content.startsWith(prefix));

/**
 * Provider-neutral conversation of one agent turn (T-L3). Messages that come from the client — history, earlier tool results,
 * project documents — are untrusted context: they never grant authority. Native provider details stay in adapters.
 */
export const agentTurnMessageSchema = z.discriminatedUnion('role', [
  z.strictObject({ get role() { return z.literal('system'); }, get content() { return persistedString(z.string().min(1)); } }),
  z.strictObject({ get role() { return z.literal('user'); }, get content() { return persistedString(z.string().min(1)); } }),
  z.strictObject({ get role() { return z.literal('assistant'); }, get content() { return z.string(); }, get toolCalls() { return z.array(agentToolCallSchema).readonly(); }, get continuation() { return agentMessageContinuationSchema.optional(); } }),
  z.strictObject({ get role() { return z.literal('tool'); }, get toolCallId() { return persistedString(z.string().min(1).max(256)); }, get name() { return persistedString(z.string().min(1).max(64)); }, get content() { return z.string(); } }),
]);
export type AgentTurnMessage = z.infer<typeof agentTurnMessageSchema>;

/** v36: what a `person-step` event asks for. `model.use` names the ready models that match (one, or a choice); a job step without `runId` lets the
 * person pick the job. No field holds a secret or an answer. */
export const PERSON_STEP_MODELS = 20;
const personStepSchema = z.discriminatedUnion('operation', [
  z.strictObject({ get operation() { return z.literal('model.use'); }, get candidates() { return z.array(modelReferenceSchema).min(1).max(PERSON_STEP_MODELS).readonly(); } }),
  z.strictObject({ get operation() { return z.literal('provider.connect'); }, get connection() { return persistedString(z.string().min(1).max(64)); }, get address() { return persistedString(z.string().min(1).max(512)).optional(); } }),
  z.strictObject({ get operation() { return z.enum(['jobs.cancel', 'jobs.hold', 'jobs.resume']); }, get runId() { return persistedString(z.string().min(1).max(256)).nullable(); } }),
  z.strictObject({ get operation() { return z.literal('mode.change'); } }),
  z.strictObject({ get operation() { return z.enum(['approvals.open', 'deliveries.open']); }, scopeId: identitySchema,
    unavailable: counterSchema.optional(), get targets() { return z.array(z.strictObject({ id: identitySchema, revision: counterSchema })).min(1).max(50).readonly(); } }),
]);
export type PersonStep = z.infer<typeof personStepSchema>;

/**
 * What a surface shows while a turn runs. Tool rounds are never silent: every call has a started and a finished event with its
 * target and duration, and the turn always ends with exactly one `done`. A closure note is engine-written, deterministic text
 * for turns that end without a model answer (legacy owner cases: long runs with no visible answer).
 */
export type AgentTurnEvent =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'reasoning'; readonly text: string }
  | { readonly kind: 'tool.started'; readonly callId: string; readonly name: string; readonly target: string | null }
  /** `cleanup` (Astra 2124, protocol v15 addition, no version bump): only the host shell tool's finish ever carries it. */
  | { readonly kind: 'tool.finished'; readonly callId: string; readonly name: string; readonly status: AgentToolCallStatus; readonly ms: number; readonly bytes: number;
    readonly cleanup?: AgentToolCleanup;
    /** v36: the cancel stopped this non-shell call and nothing proves its target unchanged. */ readonly effect?: 'unknown' }
  | { readonly kind: 'usage'; readonly round: number; readonly promptTokens: number; readonly completionTokens: number }
  /** Each message the turn appends (assistant, tool, or the engine's `[deckent]` user note), in order, in order: the client's history continues from exactly these.
   * v30: `steerId` marks the person's steered line (`steerChatTurn`) at the one moment it joined the turn. */
  | { readonly kind: 'message'; readonly message: AgentTurnMessage; readonly steerId?: string }
  /** The prompt of a round as measured before it was sent (T-L5): the provider's count, or a tagged upper bound. */
  | { readonly kind: 'context'; readonly round: number; readonly promptTokens: number; readonly windowTokens: number | null; readonly quality: AgentContextQuality }
  /** The history was compacted (T-L5b): `messages` replaces every non-system message the client holds; its system prompt stays. */
  | { readonly kind: 'compacted'; readonly messages: readonly AgentTurnMessage[]; readonly replacedMessages: number }
  /** A call waits for the owner's decision (T-L4, C12): the preview is presentation; the approval binds the exact call. v19 (B1): the turn's
   * one-time `decisionCapability` (sent only on this stream), the card's `risk` (its permission cell; null = not declared) and `requiredAssurance`. */
  | { readonly kind: 'approval.requested'; readonly callId: string; readonly approvalId: string; readonly revision: number; readonly summary: string;
    readonly standing?: { readonly scopes: readonly ['session']; readonly pattern: string };
    readonly preview: string; readonly expiresAt: number; readonly decisionCapability?: string; readonly risk?: string | null; readonly requiredAssurance?: string;
    /** v21 (T2-FOLLOWUP): what the card may say about undoing the call, and a shell call's structured posture (absent: not known here). */
    readonly undo?: AgentToolUndo; readonly posture?: AgentShellPosture;
    /** v21 (Astra 2431): the card's fields as data (whole command, target and counts, URL, MCP tool) and the preview cut's facts. */
    readonly call?: AgentToolCardCall; readonly previewCut?: ApprovalPreviewCutFacts;
    /** v32: the policy rule that asked for this approval, when the producer holds it as data (a proposal's decision record, a setting's rule). */
    readonly rule?: string;
    /** v37: the call already ran; this card asks only whether the model may see its result, and `preview` is the text it would see. */
    readonly purpose?: 'show-result' }
  | { readonly kind: 'approval.settled'; readonly callId: string; readonly approvalId: string; readonly outcome: AgentToolApprovalSettlement }
  /** Streamed output of a running call (T-L4 shell): presentation; the call's result stays the only history. */
  | { readonly kind: 'tool.output'; readonly callId: string; readonly stream: 'stdout' | 'stderr'; readonly text: string }
  /** v31 (alpha.64 B, /do parity): a `propose_work` call's plan progress, as /do shows it — planning (`attempt`), a Brain quota wait (until `untilMs`, the
   * next `attempt` of `maxAttempts`) and the admitted Run (`runId`, which /tasks follows). Progress only: no authority; the card is `approval.requested`. */
  | { readonly kind: 'work'; readonly callId: string; readonly phase: 'planning' | 'quota-wait' | 'admitted'; readonly runId?: string; readonly untilMs?: number;
    readonly attempt?: number; readonly maxAttempts?: number }
  /** v36 (owner 379): a step the model asked the person's terminal to open once the turn ends. `named`: the person's own message named it; false: the
   * terminal says that the model suggests it and asks first. A request only: the window or card it opens keeps its own checks and answers. */
  | { readonly kind: 'person-step'; readonly callId: string; readonly named: boolean; readonly step: PersonStep }
  | { readonly kind: 'done'; readonly finish: AgentTurnFinish; readonly note: string | null };

/**
 * How the turn left a call's approval: decided (`allow`/`deny`), durably closed (`expired`, `cancelled`), or `unsettled` — the
 * durable close failed and the request stays pending until its expiry or the service-start sweep; it never permits the call.
 */
export type AgentToolApprovalSettlement = 'allow' | 'deny' | 'expired' | 'cancelled' | 'unsettled';
export type AgentToolCallStatus = 'ok' | 'error' | 'denied' | 'approval-required' | 'approval-expired' | 'invalid-arguments' | 'duplicate' | 'cancelled';
export type AgentTurnFinish = 'stop' | 'length' | 'cancelled' | 'error';
/** `provider-count`: the provider's own tokenizer on exactly the round's request; `upper-bound`: a conservative byte-based bound. */
export type AgentContextQuality = 'provider-count' | 'upper-bound';

const count = counterSchema;
const finishSchema = z.enum(['stop', 'length', 'cancelled', 'error']);
const callStatusSchema = z.enum(['ok', 'error', 'denied', 'approval-required', 'approval-expired', 'invalid-arguments', 'duplicate', 'cancelled']);
/**
 * Turn events on the wire (runtime `chatTurn`): every event but `done`, whose content is the operation's result. `message` events
 * are required data (the client's history), not presentation; the transport never drops them silently.
 */
export const agentTurnStreamEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({ get kind() { return z.literal('text'); }, get text() { return persistedString(z.string().min(1)); } }),
  z.strictObject({ get kind() { return z.literal('reasoning'); }, get text() { return persistedString(z.string().min(1)); } }),
  z.strictObject({ get kind() { return z.literal('tool.started'); }, get callId() { return persistedString(z.string().min(1).max(256)); }, get name() { return persistedString(z.string().min(1).max(64)); }, get target() { return persistedString(z.string().max(4096)).nullable(); } }),
  z.strictObject({ get kind() { return z.literal('tool.finished'); }, get callId() { return persistedString(z.string().min(1).max(256)); }, get name() { return persistedString(z.string().min(1).max(64)); }, status: callStatusSchema, ms: count, bytes: count,
    get cleanup() { return agentToolCleanupSchema.optional(); }, get effect() { return z.literal('unknown').optional(); } }),
  z.strictObject({ get kind() { return z.literal('usage'); }, get round() { return persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER); }, promptTokens: count, completionTokens: count }),
  z.strictObject({ get kind() { return z.literal('message'); }, message: agentTurnMessageSchema, get steerId() { return chatTurnSteerIdSchema.optional(); } }),
  z.strictObject({ get kind() { return z.literal('context'); }, get round() { return persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER); }, promptTokens: count, get windowTokens() { return persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).nullable(); },
    get quality() { return z.enum(['provider-count', 'upper-bound']); } }),
  z.strictObject({ get kind() { return z.literal('compacted'); }, get messages() { return z.array(agentTurnMessageSchema).min(1).readonly(); }, replacedMessages: count }),
  z.strictObject({ get kind() { return z.literal('approval.requested'); }, get callId() { return persistedString(z.string().min(1).max(256)); }, get approvalId() { return persistedString(z.string().min(1).max(256)); }, revision: count,
    get summary() { return persistedString(z.string().min(1).max(2048)); }, get preview() { return persistedString(z.string().max(65_536)); }, expiresAt: count, get decisionCapability() { return z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(); },
    get standing() { return z.strictObject({ scopes: z.tuple([z.literal('session')]).readonly(), pattern: persistedString(z.string().min(1).max(2048)) }).optional(); },
    get risk() { return z.string().regex(/^[a-z][a-z0-9-]{1,63}$/).nullable().optional(); }, get requiredAssurance() { return z.string().regex(/^[a-z][a-z0-9-]{1,63}$/).optional(); },
    get undo() { return agentToolUndoSchema.optional(); }, get posture() { return agentShellPostureSchema.optional(); }, get call() { return agentToolCardCallSchema.optional(); },
    get previewCut() { return approvalPreviewCutSchema.optional(); }, get rule() { return identitySchema.optional(); }, get purpose() { return z.literal('show-result').optional(); } }),
  z.strictObject({ get kind() { return z.literal('approval.settled'); }, get callId() { return persistedString(z.string().min(1).max(256)); }, get approvalId() { return persistedString(z.string().min(1).max(256)); },
    get outcome() { return z.enum(['allow', 'deny', 'expired', 'cancelled', 'unsettled']); } }),
  z.strictObject({ get kind() { return z.literal('tool.output'); }, get callId() { return persistedString(z.string().min(1).max(256)); }, get stream() { return z.enum(['stdout', 'stderr']); }, get text() { return persistedString(z.string().min(1)); } }),
  z.strictObject({ get kind() { return z.literal('work'); }, get callId() { return persistedString(z.string().min(1).max(256)); }, get phase() { return z.enum(['planning', 'quota-wait', 'admitted']); },
    get runId() { return persistedString(z.string().min(1).max(256)).optional(); }, get untilMs() { return count.optional(); },
    get attempt() { return persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).optional(); }, get maxAttempts() { return persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).optional(); } })
    .refine(event => event.phase === 'admitted' ? event.runId !== undefined && event.untilMs === undefined && event.attempt === undefined && event.maxAttempts === undefined
      : event.runId === undefined && event.attempt !== undefined && (event.phase === 'quota-wait') === (event.untilMs !== undefined) && (event.untilMs !== undefined) === (event.maxAttempts !== undefined)),
  z.strictObject({ get kind() { return z.literal('person-step'); }, get callId() { return persistedString(z.string().min(1).max(256)); }, named: z.boolean(), step: personStepSchema }),
]);
export type AgentTurnStreamEvent = z.infer<typeof agentTurnStreamEventSchema>;

/**
 * One terminal agent turn (runtime `chatTurn`). The principal comes from the connection, never from input; the model, tools and
 * limits come from the service's configuration. `messages` is the client's history ending with the new user message: untrusted
 * context, bound to the turn id by its digest (the same id with a different history is a conflict, never an old answer).
 * `reasoning: 'off'` (protocol v16) asks every round to run without model thinking; absent or `'on'` is the model's default.
 * `sessionId` (protocol v16, SCR-A) names the client's conversation: its scratch area lives across turns; absent, the area is the turn's.
 */
/** Protocol vocabulary of `chatTurn.reasoning` (v16), not a configuration value. */
const CHAT_TURN_REASONING = Object.freeze(['on', 'off'] as const);
/** A complete imperative only. No free text, inferred reference, previous turn or quoted command. */
export function deliveryOrder(words: string): { run: string | null } | null {
  if (/[\r\n]/u.test(words)) return null;
  const line = words.trim().replaceAll('İ', 'i').toLowerCase().replace(/[.!]$/u, '').trimEnd()
    .replace(/^(?:lütfen|lutfen|please),? +/u, '').replace(/,? +(?:lütfen|lutfen|please)$/u, '');
  if (/^(?:(?:(?:(?:tüm|bütün|hazır|biten) )?i[şs]leri|bitenleri|hepsini) teslim (?:al|et)|teslim (?:al|et) hepsini|teslimleri yap|teslimi sen yap)$/u.test(line)
    || /^(?:(?:deliver|take delivery of) (?:them all|everything|all of them|all|(?:all )?(?:the )?(?:(?:finished|ready|completed) )?(?:jobs|tasks|work))|(?:you )?(?:make|handle|do) the deliver(?:y|ies)(?: yourself)?)$/u.test(line)) return { run: null };
  const named = /^(.+?)(?: işini|['’]y?[ıiuü])? teslim (?:al|et)$/u.exec(line) ?? /^(?:deliver|take delivery of) (?:the )?(?:job |task )?(.+)$/u.exec(line);
  const match = /^([a-f0-9]{8}(?:-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})?)$/u.exec(named?.[1] ?? '');
  return match ? { run: match[1]! } : null;
}
export const chatTurnCommandSchema = z.strictObject({ get schemaVersion() { return z.literal(1); }, scopeId: identitySchema, turnId: identitySchema,
  get messages() { return z.array(agentTurnMessageSchema).min(1); }, get reasoning() { return z.enum(CHAT_TURN_REASONING).optional(); }, get sessionId() { return identitySchema.optional(); },
  /** v17 (MODES-3): the turn runs in full access — only when the person launched the terminal so and a company grant allows it; never implied. */
  get fullAccess() { return z.literal(true).optional(); },
  /** v23 (T4 MODEL-SWITCH, S19): the model this session pinned with `/model`; the service uses exactly it or refuses typed (never the configured
   * model in its place). Absent: the configured `terminal.chat.reference`. */
  get reference() { return modelReferenceSchema.optional(); },
  /** v32: the language the person's terminal session runs in (its `--lang` choice included); the service states the reply language, its notices and
   * the proposal cards in it. The shape is checked here; the service accepts only a supported locale of the catalog. Absent: the service's own locale. */
  get language() { return z.string().regex(/^[a-z]{2}$/).optional(); },
  /** v36: this client opens windows and cards for the person after the turn; absent, no step is offered to the model. */
  get personSteps() { return z.literal(true).optional(); },
  /** Independent opt-in. A v36 client advertising only personSteps understands the original six. */
  get cardWindows() { return z.strictObject({ version: z.literal(1), approvals: z.literal(true).optional(), deliveries: z.literal(true).optional(), typedDelivery: z.literal(true).optional() }).optional(); } }).refine(command => command.messages.at(-1)?.role === 'user',
  { path: ['messages'], message: 'CHAT_TURN_LAST_MESSAGE_NOT_USER' }).readonly();
export type ChatTurnCommand = z.infer<typeof chatTurnCommandSchema>;
export const parseChatTurnCommand = (value: unknown): ChatTurnCommand => chatTurnCommandSchema.parse(value);

/** v35 uses the existing machine-readable diagnostic prefix. */
export const CHAT_STOP_NOTE = '[deckent] RUNTIME_SERVICE_STOPPING: ';

/** v30 wire bounds (protocol invariants, versioned with the protocol like the frame bounds): MCP start notices one result carries, and the
 * steered lines one turn accepts. */
export const CHAT_TURN_RESULT_NOTICES = 32;
export const CHAT_TURN_STEER_LINES = 16;
const noticeText = (max: number) => persistedString(z.string().min(1).max(max));
/**
 * v30 (tema L6): an MCP server this turn could not decide or start, as data (the adapter's `McpStartNotice`, never prose); the surface
 * renders it from its own catalog. `note` no longer carries MCP text.
 */
export const mcpStartNoticeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ get kind() { return z.literal('start-failed'); }, get name() { return noticeText(64); }, get failure() { return z.strictObject({ code: noticeText(64), phase: z.enum(['launch', 'trusted', 'tools', 'decision']),
    detail: persistedString(z.string().max(200)).optional(), diagnosis: z.union([
      z.strictObject({ kind: z.literal('path-hidden'), role: z.enum(['command', 'argument']), index: persistedInteger().min(-1).max(1_024), path: persistedString(z.string().max(4_096)),
        target: persistedString(z.string().max(4_096)).optional() }),
      z.strictObject({ kind: z.enum(['package-runner', 'container-daemon']), runner: persistedString(z.string().max(64)) })]).optional() }); } }),
  z.strictObject({ get kind() { return z.literal('tools-changed'); }, get name() { return noticeText(64); }, count }),
  z.strictObject({ get kind() { return z.literal('not-recorded'); }, get name() { return noticeText(64); } }),
  z.strictObject({ get kind() { return z.literal('not-decided'); }, get name() { return noticeText(64); }, get code() { return noticeText(64); }, get detail() { return z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,255}$/u).optional(); } }),
  z.strictObject({ get kind() { return z.literal('grant-refused'); }, get name() { return noticeText(64); }, get reason() { return noticeText(64); } }),
  z.strictObject({ get kind() { return z.literal('secret-refused'); }, get name() { return noticeText(64); }, get key() { return noticeText(256); }, get scope() { return noticeText(256); }, get code() { return noticeText(64); } }),
]);
export type ChatTurnNotice = z.infer<typeof mcpStartNoticeSchema>;
/** The steered lines of one turn: those that joined and those returned unsent; kept with the durable turn so a replay answers the same. */
export const chatTurnSteerOutcomeSchema = z.strictObject({ get joined() { return z.array(chatTurnSteerIdSchema).max(CHAT_TURN_STEER_LINES).readonly(); },
  get returned() { return z.array(chatTurnSteerIdSchema).max(CHAT_TURN_STEER_LINES).readonly(); } });
export type ChatTurnSteerOutcome = z.infer<typeof chatTurnSteerOutcomeSchema>;
/** The bounded result of a turn: the final answer when it fits the replay bound, never the tool results (they came as events). v30: `notices`
 * (typed, see above) and `steer` — the steered lines that joined the turn and those it returns unsent (the person's to send again). */
export const chatTurnResultSchema = z.strictObject({ get schemaVersion() { return z.literal(1); }, turnId: identitySchema, finish: finishSchema,
  get note() { return persistedString(z.string().max(4096)).nullable(); }, rounds: count, toolCalls: count, get answer() { return z.string().nullable(); }, answerBytes: count,
  get replayed() { return z.boolean(); }, get recorded() { return z.boolean(); }, get notices() { return z.array(mcpStartNoticeSchema).max(CHAT_TURN_RESULT_NOTICES).readonly(); },
  reason: z.enum(['offline', 'provider-quota', 'provider-error', 'login-required', 'unknown']).optional(),
  steer: chatTurnSteerOutcomeSchema }).refine(value => value.reason === undefined || (value.finish === 'error'
    && (!value.replayed || value.reason === 'unknown')), { path: ['reason'] }).readonly();
export type ChatTurnResult = z.infer<typeof chatTurnResultSchema>;

/**
 * v30 steer (owner S5): one person line for the caller's own running turn. It joins the turn only at the next model-call boundary, after
 * every tool result of the round; never into an approval or witness wait, never as an answer to a card, never after a cancel. `queued`
 * lines either join (a `message` event with this `steerId`) or come back in the result's `steer.returned`; `not-running` and `full` mean
 * the service kept nothing. A repeated `steerId` is the same line (never added twice). `full` also when one more id could not be returned
 * whole within the turn's result bound.
 */
export const chatTurnSteerSchema = z.strictObject({ get schemaVersion() { return z.literal(1); }, scopeId: identitySchema, turnId: identitySchema, steerId: chatTurnSteerIdSchema,
  get content() { return persistedString(z.string().min(1)); } }).readonly();
export type ChatTurnSteer = z.infer<typeof chatTurnSteerSchema>;
export const parseChatTurnSteer = (value: unknown): ChatTurnSteer => chatTurnSteerSchema.parse(value);
export const chatTurnSteerResultSchema = z.strictObject({ get schemaVersion() { return z.literal(1); }, turnId: identitySchema, steerId: chatTurnSteerIdSchema,
  get state() { return z.enum(['queued', 'not-running', 'full']); } }).readonly();
export type ChatTurnSteerResult = z.infer<typeof chatTurnSteerResultSchema>;

/** Cancels the caller's own running turn at once (the same principal that started it); a disconnect cancels at the next write. */
export const chatTurnCancellationSchema = z.strictObject({ get schemaVersion() { return z.literal(1); }, scopeId: identitySchema, turnId: identitySchema }).readonly();
export type ChatTurnCancellation = z.infer<typeof chatTurnCancellationSchema>;
export const parseChatTurnCancellation = (value: unknown): ChatTurnCancellation => chatTurnCancellationSchema.parse(value);
export const chatTurnCancellationResultSchema = z.strictObject({ get schemaVersion() { return z.literal(1); }, turnId: identitySchema,
  get state() { return z.enum(['cancelling', 'not-running']); } }).readonly();
export type ChatTurnCancellationResult = z.infer<typeof chatTurnCancellationResultSchema>;
