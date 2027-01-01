import { RUN_BLOCKER_CODES, RUN_STATES } from '#engine/core/runs/index.js';
import { CodedError, isRecord, redactForRecord } from '#platform/index.js';
import { counterSchema, persistedString, persistedInteger, agentTurnStreamEventSchema, effectCommandSchema, effectDeclarationOutcomeSchema, effectRecordSchema, effectTargetRefSchema, identitySchema, modelInvocationDeltaSchema, operationRefSchema, parseChatTurnCancellation, parseChatTurnCommand, parseChatTurnSteer, parseModelInvocationCancellationCommand, parseModelInvocationCommand, parseModelInvocationQuery, parseModelInvocationPurgeCommand, parsePermissionModeCommand, parsePermissionModeQuery, parseProviderSpendAccountQuery, parseProviderSpendAuditCommand, parseProviderSpendManagementCommand, parseScratchQuery, parseWorkspaceAttachmentRequest, parseWorkspaceFileQuery } from '#domain/index.js';
import { queueRollbackSchema, queueEnqueueSchema, queueQuerySchema, queueListSchema, queueChallengeRequestSchema, queueAnswerSchema, queueExecuteSchema } from '#engine/core/effect/index.js';
import { z } from 'zod';
import { clearSessionStandingSchema } from '#engine/core/approval/index.js';
import { secretDeleteCommandSchema, secretSetCommandSchema, secretStoreSwitchCommandSchema } from '#engine/core/secret-store/index.js';
import { isRuntimeServiceGlobalFolderOperation, splitRuntimeGlobalFolder } from './global-folder.js';
import { followSurfaceEventsInputSchema, surfaceSubscriptionEventSchema } from './surface-subscription.js';

export const RUNTIME_SERVICE_SCHEMA_VERSION = 37 as const;
const RUNTIME_SERVICE_ERROR_PARAMS = 8;
const RUNTIME_SERVICE_ERROR_PARAM_CHARS = 512;
/** Bounded, serializable message parameters for a typed error response (strings redacted, then truncated; other values dropped). */
export function runtimeServiceErrorParams(params: Readonly<Record<string, unknown>> | undefined): Record<string, string | number> | undefined {
  if (!params) return undefined;
  const entries = Object.entries(params).filter((entry): entry is [string, string | number] => typeof entry[1] === 'string'
    || (typeof entry[1] === 'number' && Number.isFinite(entry[1]))).slice(0, RUNTIME_SERVICE_ERROR_PARAMS)
    .map(([key, value]) => [key.slice(0, 64), typeof value === 'string' ? redactForRecord(value).slice(0, RUNTIME_SERVICE_ERROR_PARAM_CHARS) : value] as const);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

export const runtimeServiceOperationSchema = z.enum(['renewApproval', 'listApprovals', 'inspectApproval', 'decideApproval', 'createRun', 'proposeRun', 'inspectRunProposal', 'reserveRunTasks', 'executeTask', 'evaluateTask', 'inspectRun',
  'inspectInventory', 'requestRunCancellation', 'deliverRunCancellation', 'reconcileAttempt', 'recoverCancellations', 'describeService', 'shutdownService',
  'invokeModel', 'inspectModelInvocation', 'purgeModelInvocationContent', 'cancelModelInvocation', 'inspectProviderSpendAccount', 'auditProviderSpendAccount', 'manageProviderSpend',
  'invokeModelStream', 'chatTurn', 'cancelChatTurn', 'steerChatTurn', 'findWorkspaceFiles', 'attachWorkspaceFile', 'executeOperation', 'compensateOperation', 'inspectOperation',
  'inspectPermissionMode', 'setPermissionMode', 'inspectScratch', 'clearScratch', 'clearSessionStanding', 'setSecret', 'deleteSecret', 'switchSecretStore', 'enqueueTargetQueueRollback', 'enqueueTargetQueue', 'inspectTargetQueue', 'listTargetQueue', 'challengeTargetQueue', 'answerTargetQueue', 'executeTargetQueue',
  'listProjects', 'inspectWorkers', 'followSurfaceEvents', 'listRuns', 'checkGlobalFolder']);
/** v34: the closed allow list of the `desktop` channel label. The actor stays the person's own host actor (the label is no actor and no
 * person witness); every operation outside this list, and every one added later, is refused on that channel before dispatch. */
export const RUNTIME_SERVICE_DESKTOP_OPERATIONS: readonly RuntimeServiceOperation[] = Object.freeze(['describeService', 'listProjects', 'chatTurn', 'cancelChatTurn', 'steerChatTurn',
  'listApprovals', 'inspectApproval', 'inspectRun', 'inspectInventory', 'inspectRunProposal', 'inspectWorkers', 'followSurfaceEvents', 'inspectTargetQueue', 'listTargetQueue',
  'findWorkspaceFiles', 'attachWorkspaceFile', 'requestRunCancellation', 'inspectOperation', 'listRuns']);
export const isRuntimeServiceDesktopOperation = (operation: RuntimeServiceOperation): boolean => RUNTIME_SERVICE_DESKTOP_OPERATIONS.includes(operation);
/** v29: source-free queue commands; batch consent is a separately witnessed terminal operation. */
export function isRuntimeServiceQueueOperation(operation: RuntimeServiceOperation): boolean {
  return ['enqueueTargetQueueRollback', 'enqueueTargetQueue', 'inspectTargetQueue', 'listTargetQueue', 'challengeTargetQueue', 'answerTargetQueue', 'executeTargetQueue'].includes(operation);
}
export const runtimeServiceDescriptionInputSchema = z.strictObject({}).readonly();
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const runtimeServiceDeliverySchema = z.strictObject({ get maxResultBytes() { return persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER); } }).readonly();
const invocationOperation = (operation: RuntimeServiceOperation): boolean => operation === 'invokeModel' || operation === 'invokeModelStream' || operation === 'inspectModelInvocation'
  || operation === 'purgeModelInvocationContent' || operation === 'cancelModelInvocation';
/** Operations whose request carries a `delivery` result bound (the server requires it; the client always sends one). */
export const isRuntimeServiceBoundedResultOperation = (operation: RuntimeServiceOperation): boolean => invocationOperation(operation)
  || operation === 'renewApproval' || operation === 'listApprovals' || operation === 'inspectApproval' || operation === 'decideApproval'
  || operation === 'inspectProviderSpendAccount' || operation === 'auditProviderSpendAccount' || operation === 'manageProviderSpend' || operation === 'chatTurn' || operation === 'cancelChatTurn' || operation === 'steerChatTurn'
  || isRuntimeServiceWorkspaceFileOperation(operation) || isRuntimeServiceEffectOperation(operation) || isRuntimeServicePermissionModeOperation(operation)
  || isRuntimeServiceQueueOperation(operation) || operation === 'clearSessionStanding' || isRuntimeServiceScratchOperation(operation) || isRuntimeServiceSecretOperation(operation)
  || operation === 'listRuns' || operation === 'listProjects' || operation === 'inspectWorkers' || operation === 'followSurfaceEvents';
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). v15 (T-L5 `@file`): candidate files and one file's bounded content for the composer, through the service's scoped read port. */
export function isRuntimeServiceWorkspaceFileOperation(operation: RuntimeServiceOperation): operation is 'findWorkspaceFiles' | 'attachWorkspaceFile' {
  return operation === 'findWorkspaceFiles' || operation === 'attachWorkspaceFile';
}
/** v15 (C12 G4): catalog operations on the service. Command input is the effect command (no actor field: the socket peer is the principal);
 * results are bounded (an inspected record carries the command input). Current version only, like every non-lifecycle operation. */
export function isRuntimeServiceEffectOperation(operation: RuntimeServiceOperation): operation is 'executeOperation' | 'compensateOperation' | 'inspectOperation' {
  return operation === 'executeOperation' || operation === 'compensateOperation' || operation === 'inspectOperation';
}
/** v15 (T-L4 slice 4c): the caller's own terminal permission mode — read, and set conditionally on the revision read. No actor field:
 * the socket peer is the principal; single bounded answers; current version only. v17 (MODES-3): the modes are `standart | full-auto |
 * full-access`, the view carries `askEdits` and `fullAccess`, the command an optional `askEdits`; `chatTurn` gains `fullAccess?: true`. v21 (T2
 * T-MODE-CYCLE; v20 was pushed and the view is strict, so a v20 client would reject the new field): the view carries `fullAuto` (whether the
 * company's set grant allows full-auto). Every v21 service sends it; the field stays optional in the schema, and a view without it reads as
 * "let the service answer the set". */
export function isRuntimeServicePermissionModeOperation(operation: RuntimeServiceOperation): operation is 'inspectPermissionMode' | 'setPermissionMode' {
  return operation === 'inspectPermissionMode' || operation === 'setPermissionMode';
}
/** v16 (SCR-A `/scratch`): the caller's own scratch area of one conversation — its path and files, or emptied. No actor field: the
 * socket peer is the owner; single bounded answers; current version only (a v15 client can neither send nor read them). */
export function isRuntimeServiceScratchOperation(operation: RuntimeServiceOperation): operation is 'inspectScratch' | 'clearScratch' {
  return operation === 'inspectScratch' || operation === 'clearScratch';
}
/** v22 (T3, 2026-10-07): approval records whose subject is `config-change` (T3 L2 CONFIG-APPROVAL) reach clients (`listApprovals`, `inspectApproval`,
 * `decideApproval`); below v22 they stay hidden (`approvalSubjectsHiddenFromProtocol`). No other wire field changed in T3 (MCP trust and proposal
 * windows use the existing `approval.requested` fields; the read tools' `diagnostic` stays inside the service). */
/** v20 (S02): conditional session approval answers and own-conversation clear. Stored approval/receipt/ledger formats stay unchanged. */
/** v19 (B1 APPROVAL-ASSURANCE; v18 was pushed): `decideApproval` takes the declared `channel` and the turn's one-time `decisionCapability`, and a
 * turn's `approval.requested` carries that capability (only on the stream of the connection that started the turn) with the card's risk and
 * required assurance. A v18 client is outside the window: its decision is closed unanswered, never silently recorded as peer-session. */
/** v18 (SECRET-WRITE; v17 was already pushed, so the operations start a new version): a change of one stored secret of the installation's store. No actor field: the
 * socket peer is the principal; the `secret`/`set|delete` policy cell decides; single bounded answers; current version only. */
/** SECRET-STORE-SWITCH (owner 2026-10-08): `switchSecretStore` (v24, after T4-A's v23; a v23 client cannot reach it) moves every secret into
 * another registered store and selects it under the `secret`/`switch` cell, audited as `secret-store-switch`; a single bounded answer of store ids and counts; current version only. */
export function isRuntimeServiceSecretOperation(operation: RuntimeServiceOperation): operation is 'setSecret' | 'deleteSecret' | 'switchSecretStore' {
  return operation === 'setSecret' || operation === 'deleteSecret' || operation === 'switchSecretStore';
}
const runListFilter = z.enum(['all', 'attention']);
const runListCursor = z.strictObject({ scopeId: identitySchema, filter: runListFilter, section: z.enum(['open', 'terminal']), runId: identitySchema, openSet: z.string().regex(/^[a-f0-9]{64}$/), tag: z.string().regex(/^[a-f0-9]{64}$/) }).readonly();
export const runtimeRunListSchema = z.strictObject({ schemaVersion: z.literal(1), scopeId: identitySchema, filter: runListFilter,
  limit: persistedInteger().positive().max(Number.MAX_SAFE_INTEGER), after: runListCursor.nullable() })
  .refine(({ after, scopeId, filter }) => !after || (after.scopeId === scopeId && after.filter === filter)).readonly();
const runListCount = persistedInteger().nonnegative().max(Number.MAX_SAFE_INTEGER);
const runListRow = z.strictObject({ runId: identitySchema, revision: runListCount, state: z.enum([...RUN_STATES, 'unknown']),
  blocker: z.enum(RUN_BLOCKER_CODES).nullable(), unresolvedEffects: z.boolean(), attention: z.boolean() }).readonly();
export const runtimeRunListResultSchema = z.strictObject({ schemaVersion: z.literal(1), scopeId: identitySchema, filter: runListFilter,
  workers: z.enum(['complete', 'truncated', 'unavailable']), unreadable: z.strictObject({ runs: runListCount, approvals: runListCount, dispatches: runListCount }).readonly(),
  runs: z.array(runListRow).readonly(), total: runListCount, truncated: z.boolean(), nextAfter: runListCursor.nullable() })
  .refine(({ runs, total, filter, scopeId, truncated, nextAfter }) => total >= runs.length && new Set(runs.map(row => row.runId)).size === runs.length
    && (filter !== 'attention' || runs.every(row => row.attention)) && truncated === !!nextAfter
    && (!nextAfter || (total > runs.length && nextAfter.runId === runs.at(-1)?.runId && nextAfter.scopeId === scopeId && nextAfter.filter === filter))).readonly();
export type RuntimeRunListQuery = z.infer<typeof runtimeRunListSchema>;
export const runtimeOperationQuerySchema = z.strictObject({ get schemaVersion() { return z.literal(1); }, scopeId: identitySchema, commandId: identitySchema }).readonly();
export type RuntimeOperationQuery = z.infer<typeof runtimeOperationQuerySchema>;
/** Wire shapes of the effect outcomes (settled v1 unchanged; approval-pending v2; declared v3, protocol v37) and of an inspection; the client validates and correlates. */
const operationOutcomeBase = { commandId: identitySchema, scopeId: identitySchema, operation: operationRefSchema, target: effectTargetRefSchema };
export const runtimeOperationOutcomeSchema = z.discriminatedUnion('status', [
  z.strictObject({ get schemaVersion() { return z.literal(1); }, get status() { return z.literal('settled'); }, ...operationOutcomeBase, get sequence() { return persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER); },
    get version() { return persistedString(z.string().min(1).max(256)).nullable(); }, get compensates() { return identitySchema.nullable(); }, get evidence() { return z.enum(['idempotency-record', 'fence']); } }),
  z.strictObject({ get schemaVersion() { return z.literal(2); }, get status() { return z.literal('approval-pending'); }, ...operationOutcomeBase, get approval() { return z.strictObject({ approvalId: identitySchema,
    revision: persistedInteger().nonnegative().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), expiresAt: persistedInteger().nonnegative().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), summary: persistedString(z.string().min(1).max(2048)) }); } }),
  z.strictObject({ get schemaVersion() { return z.literal(3); }, get status() { return z.literal('declared'); }, ...operationOutcomeBase, sequence: counterSchema.positive(), get declaration() { return z.strictObject({ outcome: effectDeclarationOutcomeSchema, declaredAt: counterSchema }); } }),
]).readonly();
export const runtimeOperationInspectionSchema = z.strictObject({ get schemaVersion() { return z.literal(1); }, get record() { return effectRecordSchema.nullable(); } }).readonly();
// v26 (W3-AUTHORITY): `channel: mcp` selects the distinct MCP actor; it never claims another OS user. v33: `channel: desktop` is a label on the host actor.
// Current local transport is same-OS-UID only. Requests never provide an actor; current peer policy supplies scope.
// Invocation results carry an advisory replay flag; it is not independent evidence of spend or permission to retry.
const runtimeServiceChannelSchema = z.enum(['mcp', 'desktop']);
export const runtimeServiceRequestSchema = z.strictObject({ get schemaVersion() { return z.literal(RUNTIME_SERVICE_SCHEMA_VERSION); }, requestId: identitySchema, get channel() { return runtimeServiceChannelSchema.optional(); },
  operation: runtimeServiceOperationSchema, get input() { return z.unknown().optional(); }, get delivery() { return runtimeServiceDeliverySchema.optional(); },
}).refine(value => Object.hasOwn(value, 'input'), { path: ['input'], message: 'RUNTIME_SERVICE_INPUT_REQUIRED' }).superRefine((value, context) => {
  if (isRuntimeServiceBoundedResultOperation(value.operation)) {
    if (!Object.hasOwn(value, 'delivery') || value.delivery === undefined) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['delivery'], message: 'RUNTIME_SERVICE_DELIVERY_REQUIRED' });
    }
    // v35: the caller's global folder is judged by the service's own check, never by the operation.
    const input = isRuntimeServiceGlobalFolderOperation(value.operation) ? splitRuntimeGlobalFolder(value.input).input : value.input;
    try {
      if (value.operation === 'enqueueTargetQueueRollback') queueRollbackSchema.parse(input);
      else if (value.operation === 'enqueueTargetQueue') queueEnqueueSchema.parse(input);
      else if (value.operation === 'inspectTargetQueue') queueQuerySchema.parse(input);
      else if (value.operation === 'listTargetQueue') queueListSchema.parse(input);
      else if (value.operation === 'challengeTargetQueue') queueChallengeRequestSchema.parse(input);
      else if (value.operation === 'answerTargetQueue') queueAnswerSchema.parse(input);
      else if (value.operation === 'executeTargetQueue') queueExecuteSchema.parse(input);
      else if (value.operation === 'clearSessionStanding') clearSessionStandingSchema.parse(input);
      else if (value.operation === 'inspectProviderSpendAccount') parseProviderSpendAccountQuery(input);
      else if (value.operation === 'manageProviderSpend') parseProviderSpendManagementCommand(input);
      else if (value.operation === 'auditProviderSpendAccount') parseProviderSpendAuditCommand(input);
      else if (value.operation === 'invokeModel' || value.operation === 'invokeModelStream') parseModelInvocationCommand(input);
      else if (value.operation === 'inspectModelInvocation') parseModelInvocationQuery(input);
      else if (value.operation === 'purgeModelInvocationContent') parseModelInvocationPurgeCommand(input);
      else if (value.operation === 'cancelModelInvocation') parseModelInvocationCancellationCommand(input);
      else if (value.operation === 'chatTurn') parseChatTurnCommand(input);
      else if (value.operation === 'cancelChatTurn') parseChatTurnCancellation(input);
      else if (value.operation === 'steerChatTurn') parseChatTurnSteer(input);
      else if (value.operation === 'findWorkspaceFiles') parseWorkspaceFileQuery(input);
      else if (value.operation === 'attachWorkspaceFile') parseWorkspaceAttachmentRequest(input);
      else if (value.operation === 'executeOperation' || value.operation === 'compensateOperation') effectCommandSchema.parse(input);
      else if (value.operation === 'inspectOperation') runtimeOperationQuerySchema.parse(input);
      else if (value.operation === 'inspectPermissionMode') parsePermissionModeQuery(input);
      else if (value.operation === 'setPermissionMode') parsePermissionModeCommand(input);
      else if (value.operation === 'inspectScratch' || value.operation === 'clearScratch') parseScratchQuery(input);
      else if (value.operation === 'setSecret') secretSetCommandSchema.parse(input);
      else if (value.operation === 'deleteSecret') secretDeleteCommandSchema.parse(input);
      else if (value.operation === 'switchSecretStore') secretStoreSwitchCommandSchema.parse(input);
      else if (value.operation === 'listRuns') runtimeRunListSchema.parse(input);
      else if (value.operation === 'listProjects') runtimeServiceDescriptionInputSchema.parse(input);
      else if (value.operation === 'followSurfaceEvents') followSurfaceEventsInputSchema.parse(input);
      // Approval and worker-observation input is validated by its shared application before I/O, like the existing Run operations.
    } catch { context.addIssue({ code: z.ZodIssueCode.custom, path: ['input'], message: 'RUNTIME_SERVICE_INPUT_INVALID' }); }
  } else if (Object.hasOwn(value, 'delivery')) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['delivery'], message: 'RUNTIME_SERVICE_DELIVERY_FORBIDDEN' });
  }
}).readonly();
const success = z.strictObject({ get schemaVersion() { return z.literal(RUNTIME_SERVICE_SCHEMA_VERSION); }, requestId: identitySchema, get ok() { return z.literal(true); }, get result() { return z.unknown().optional(); } }).refine(value => Object.hasOwn(value, 'result'), { path: ['result'], message: 'RUNTIME_SERVICE_RESULT_REQUIRED' }).readonly();
const failure = z.strictObject({ get schemaVersion() { return z.literal(RUNTIME_SERVICE_SCHEMA_VERSION); }, requestId: identitySchema, get ok() { return z.literal(false); },
  get error() { return z.strictObject({ code: identitySchema, category: z.enum(['error', 'usage', 'config']),
    /** Message parameters of the typed error (same text the caller would see locally); bounded, never raw causes. */
    params: z.record(persistedString(z.string().max(64)), z.union([persistedString(z.string().max(RUNTIME_SERVICE_ERROR_PARAM_CHARS)), z.number().finite()]))
      .refine(value => Object.keys(value).length <= RUNTIME_SERVICE_ERROR_PARAMS).optional() }).readonly(); },
}).readonly();
export const runtimeServiceResponseSchema = z.union([success, failure]).readonly();
/** Largest number of deltas one stream frame carries; the producer coalesces and splits within it. */
export const RUNTIME_SERVICE_STREAM_FRAME_DELTAS = 256;
/**
 * v11 streamed operations (`invokeModelStream`) answer with zero or more ordered delta frames, then exactly one
 * ordinary response frame carrying the same result as the non-streamed operation. Delta frames are presentation data;
 * a replayed command sends none. Every other operation keeps exactly one response frame.
 */
export const runtimeServiceStreamFrameSchema = z.strictObject({ get schemaVersion() { return z.literal(RUNTIME_SERVICE_SCHEMA_VERSION); }, requestId: identitySchema,
  get kind() { return z.literal('delta'); }, get sequence() { return persistedInteger().nonnegative().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER); },
  get deltas() { return z.array(modelInvocationDeltaSchema).min(1).max(RUNTIME_SERVICE_STREAM_FRAME_DELTAS); } }).readonly();
export type RuntimeServiceStreamFrame = z.infer<typeof runtimeServiceStreamFrameSchema>;
export function isRuntimeServiceStreamingOperation(operation: RuntimeServiceOperation): boolean { return operation === 'invokeModelStream'; }
/** Largest number of turn events one event frame carries. */
export const RUNTIME_SERVICE_EVENT_FRAME_EVENTS = 256;
/**
 * v30 (tema L6 + owner S5, one bump): the `chatTurn` result carries typed MCP `notices` (no MCP text in `note`) and `steer`; `steerChatTurn` queues
 * a person line for the caller's own running turn, joined only at the engine's model-call boundary. Both current-only; window [30, 29].
 * v31 (alpha.64 B, /do parity): the `work` event (a `propose_work` call's planning, quota wait and admitted Run); window [31, 30].
 * v32 (beta.2.2): `chatTurn.language`, the person's session language (reply instruction, notices, proposal cards), and `approval.requested`'s
 * optional `rule` (the policy rule that asked, when the producer holds it); window [32, 31].
 * `chatTurn` (v12; v13 adds `context` and `compacted`; v14 adds `approval.requested`, `approval.settled` and `tool.output`; v15
 * adds `tool.finished`'s optional `cleanup`, host shell calls only, added within v15 without a further version bump — CLEANUP-MARK)
 * answers with zero or more ordered event frames, then exactly one response frame carrying the turn result. Unlike
 * delta frames, event frames carry required data (the turn's `message` events are the client's history): each frame is bounded,
 * the stream as a whole is not (a turn has no budget), and the producer waits for the peer to drain instead of dropping. A peer
 * that disconnects before the response cancels the turn. A replayed turn sends at most its stored answer as a text event.
 */
export const runtimeServiceEventFrameSchema = z.strictObject({ get schemaVersion() { return z.literal(RUNTIME_SERVICE_SCHEMA_VERSION); }, requestId: identitySchema,
  get kind() { return z.literal('event'); }, get sequence() { return persistedInteger().nonnegative().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER); },
  get events() { return z.array(agentTurnStreamEventSchema).min(1).max(RUNTIME_SERVICE_EVENT_FRAME_EVENTS); } }).readonly();
export type RuntimeServiceEventFrame = z.infer<typeof runtimeServiceEventFrameSchema>;
export function isRuntimeServiceTurnOperation(operation: RuntimeServiceOperation): boolean { return operation === 'chatTurn'; }
/** v33 `followSurfaceEvents`: a long-lived subscription answers with ordered `surface` frames, then one response frame (its end) and EOF. */
export const runtimeServiceSurfaceFrameSchema = z.strictObject({ get schemaVersion() { return z.literal(RUNTIME_SERVICE_SCHEMA_VERSION); }, requestId: identitySchema,
  get kind() { return z.literal('surface'); }, get sequence() { return persistedInteger().nonnegative().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER); },
  get events() { return z.array(surfaceSubscriptionEventSchema).min(1).max(RUNTIME_SERVICE_EVENT_FRAME_EVENTS); } }).readonly();
export type RuntimeServiceSurfaceFrame = z.infer<typeof runtimeServiceSurfaceFrameSchema>;
/** Since v34 the same operations are bounded, so an envelope from there to today is judged by today's delivery rule before it is answered; v33 and older differ. */
const SAME_DELIVERY_RULES_SINCE = 34;
/** v33: a well-formed envelope of another protocol version is answered, never closed: the typed refusal in the request's own envelope version
 * (the failure shape is the same in every version), so an older or newer client reads it. Anything else stays closed unanswered. */
export function runtimeServiceVersionRefusal(raw: unknown): Record<string, unknown> | null {
  const envelope = z.strictObject({ schemaVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), requestId: identitySchema,
    channel: runtimeServiceChannelSchema.optional(), operation: identitySchema, input: z.unknown(), delivery: runtimeServiceDeliverySchema.optional() })
    .refine(value => Object.hasOwn(value, 'input')).safeParse(raw);
  if (!envelope.success || envelope.data.schemaVersion === RUNTIME_SERVICE_SCHEMA_VERSION) return null;
  if (envelope.data.schemaVersion >= SAME_DELIVERY_RULES_SINCE && envelope.data.schemaVersion < RUNTIME_SERVICE_SCHEMA_VERSION) {
    const operation = runtimeServiceOperationSchema.safeParse(envelope.data.operation);
    if (!operation.success || isRuntimeServiceBoundedResultOperation(operation.data) !== !!envelope.data.delivery) return null;
  }
  return { schemaVersion: envelope.data.schemaVersion, requestId: envelope.data.requestId, ok: false, error: { code: 'RUNTIME_SERVICE_VERSION_UNSUPPORTED', category: 'error',
    params: { service: RUNTIME_SERVICE_SCHEMA_VERSION, client: envelope.data.schemaVersion } } };
}
export class RuntimeServiceProtocolError extends CodedError {
  constructor(override readonly code: 'RUNTIME_SERVICE_CORRELATION' | 'RUNTIME_SERVICE_RESPONSE_LIMIT' | 'RUNTIME_SERVICE_DELIVERY_INVALID') {
    super(code);
    this.name = 'RuntimeServiceProtocolError';
  }
}
/**
 * Lifecycle compatibility window (Jev 898c8af3): `describeService` and `shutdownService` stay reachable across protocol
 * bumps so an upgraded terminal can see (build skew) and stop (governed shutdown) a service started from an older build.
 * The server accepts them in these versions and answers in the request's version; every other operation is current-only.
 * v37 (operation outcome v3 `declared`; approval cards that carry a purpose) keeps [37, 36, 35]: v36 ran in unreleased builds, whose strict client cannot read either and could answer such a card by its id alone. v36 (`chatTurn.personSteps`, `person-step`) kept [36, 35]: v35 is published (beta.2.3). v35 (the caller's global folder inside the input of the operations `global-folder.ts` names; `checkGlobalFolder`) keeps [35, 34, 33, 32]: earlier versions kept only
 * their predecessor (v34 [34, 33], v32 [32, 31]); the window now reaches back to the last PUBLISHED release, whose service is the one a person upgrades from, and every protocol between. Since v33 any other
 * well-formed version gets the typed RUNTIME_SERVICE_VERSION_UNSUPPORTED in its own envelope instead of a closed connection
 * (`runtimeServiceVersionRefusal`); a v32 service closes a newer envelope unanswered.
 */
/** The newest published release that speaks another protocol than this source: the service a person upgrades from, and the one constant the window below and
 * Desktop follow. A contract test derives the same pair from CHANGELOG.md, so raising the protocol after a release fails until that release is named here. */
export const RUNTIME_SERVICE_LAST_PUBLISHED = Object.freeze({ release: '1.0.0-beta.2.3', protocol: 35 } as const);
export const RUNTIME_SERVICE_LIFECYCLE_VERSIONS = Object.freeze([RUNTIME_SERVICE_SCHEMA_VERSION, 36, RUNTIME_SERVICE_LAST_PUBLISHED.protocol] as const);
export type RuntimeServiceLifecycleVersion = typeof RUNTIME_SERVICE_LIFECYCLE_VERSIONS[number];
const lifecycleVersionSchema = z.literal(RUNTIME_SERVICE_LIFECYCLE_VERSIONS);
/** First protocol whose service answers a foreign envelope with the typed refusal (an older one closes it) and describes `startedAt` and `limits`. */
const TYPED_REFUSAL_SINCE = 33;
/** The older window versions a lifecycle request may still be answered in after a current-version one failed: exactly the version a typed refusal names, or,
 * for a connection closed unanswered, only those from before the typed refusal. One request more at most today, inside the caller's one time budget. */
export function runtimeServiceOlderVersions(error: { readonly code: string; readonly params?: Readonly<Record<string, unknown>> | undefined }): readonly RuntimeServiceLifecycleVersion[] {
  const older = RUNTIME_SERVICE_LIFECYCLE_VERSIONS.slice(1);
  return error.code === 'RUNTIME_SERVICE_VERSION_UNSUPPORTED' ? older.filter(version => version === error.params?.['service'])
    : error.code === 'LOCAL_RUNTIME_TRANSPORT' ? older.filter(version => version < TYPED_REFUSAL_SINCE) : [];
}
/** A lifecycle answer as the requester's protocol reads it: descriptors before v33 are strict and know neither `startedAt` nor `limits`. */
export function runtimeServiceLifecycleAnswer(version: number, operation: RuntimeServiceOperation, response: RuntimeServiceResponse): RuntimeServiceResponse {
  if (version === RUNTIME_SERVICE_SCHEMA_VERSION) return response;
  if (version >= TYPED_REFUSAL_SINCE || operation !== 'describeService' || !response.ok || !isRecord(response.result)) return { ...response, schemaVersion: version } as unknown as RuntimeServiceResponse;
  const result = Object.fromEntries(Object.entries(response.result).filter(([key]) => key !== 'startedAt' && key !== 'limits'));
  return { ...response, schemaVersion: version, result } as unknown as RuntimeServiceResponse;
}
export const runtimeServiceLifecycleRequestSchema = z.strictObject({ schemaVersion: lifecycleVersionSchema, requestId: identitySchema, get channel() { return runtimeServiceChannelSchema.optional(); },
  get operation() { return z.enum(['describeService', 'shutdownService']); }, get input() { return z.unknown().optional(); } })
  .refine(value => Object.hasOwn(value, 'input'), { path: ['input'], message: 'RUNTIME_SERVICE_INPUT_REQUIRED' }).readonly();
export type RuntimeServiceLifecycleRequest = z.infer<typeof runtimeServiceLifecycleRequestSchema>;
/** Client side only: the window, or a describe in the protocol before the last published one. A service since v33 refuses that by name and v32 answers it: the proof of an older service. */
export const runtimeServiceOlderRequestSchema = z.union([runtimeServiceLifecycleRequestSchema,
  z.strictObject({ schemaVersion: z.literal(RUNTIME_SERVICE_LAST_PUBLISHED.protocol - 1), requestId: identitySchema, operation: z.literal('describeService'), input: z.strictObject({}) }).readonly()]);
/** Parses a lifecycle answer from a service speaking `version`; the envelope is otherwise identical across the window. */
export function parseRuntimeServiceLifecycleResponse(requestId: string, version: number, value: unknown): RuntimeServiceResponse {
  const envelope = z.looseObject({ schemaVersion: z.literal(version) }).parse(value);
  return parseRuntimeServiceResponse(requestId, { ...envelope, schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION });
}
export function parseRuntimeServiceResponse(requestId: string, value: unknown): RuntimeServiceResponse {
  const expected = identitySchema.parse(requestId);
  const response = runtimeServiceResponseSchema.parse(value);
  if (response.requestId !== expected) throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_CORRELATION');
  return response;
}
/** Maximum serialized result bytes that still fit the current success envelope and an optional caller cap. */
export function runtimeServiceResultCapacity(requestId: string, responseMaxBytes: number, requestedMaxResultBytes?: number): number {
  let id: string;
  try { id = identitySchema.parse(requestId); }
  catch { throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_DELIVERY_INVALID'); }
  if (!Number.isSafeInteger(responseMaxBytes) || responseMaxBytes <= 0) {
    throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_RESPONSE_LIMIT');
  }
  if (requestedMaxResultBytes !== undefined && (!Number.isSafeInteger(requestedMaxResultBytes) || requestedMaxResultBytes <= 0)) {
    throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_DELIVERY_INVALID');
  }
  const nullBytes = BigInt(Buffer.byteLength('null', 'utf8'));
  const envelopeBytes = BigInt(Buffer.byteLength(JSON.stringify({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: id, ok: true, result: null }), 'utf8'));
  const wireCapacity = BigInt(responseMaxBytes) - envelopeBytes + nullBytes;
  if (wireCapacity <= 0n) throw new RuntimeServiceProtocolError('RUNTIME_SERVICE_RESPONSE_LIMIT');
  const capacity = requestedMaxResultBytes === undefined ? wireCapacity : wireCapacity < BigInt(requestedMaxResultBytes)
    ? wireCapacity : BigInt(requestedMaxResultBytes);
  return Number(capacity);
}
export type RuntimeServiceOperation = z.infer<typeof runtimeServiceOperationSchema>;
export type RuntimeServiceDelivery = z.infer<typeof runtimeServiceDeliverySchema>;
export function classifyRuntimeServiceOperation(operation: RuntimeServiceOperation): 'execution' | 'control' {
  return operation === 'executeTask' || operation === 'invokeModel' || operation === 'invokeModelStream' || operation === 'chatTurn' ? 'execution' : 'control';
}
export type RuntimeServiceRequest = z.infer<typeof runtimeServiceRequestSchema>;
export type RuntimeServiceResponse = z.infer<typeof runtimeServiceResponseSchema>;
