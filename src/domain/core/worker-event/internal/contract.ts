import { persistedString } from '#domain/core/primitives/index.js';
import { z } from 'zod';
import { nativeCallObservationSchema } from '#domain/core/model-invocation/index.js';
import { quotaExhaustedSchema } from './quota.js';
import { nativeCliIdSchema, modelUsageEvidenceSchema, type ModelUsageEvidence } from '#domain/core/provider-catalog/index.js';

/** Worker Event Contract. One current version; provider normalizers map native streams onto it. Events are reported by the
 * worker container (untrusted evidence): they never grant authority, acceptance or terminal truth. */
export const WORKER_EVENT_SCHEMA_VERSION = 1;
/** The widest serialized `cli.observation` row with count-only plugins, newline included (6-byte escapes, full-width counters, the longest fact
 * kind): a format bound of worker event schema v1 and observation schema v1, proven by the seal test's widest-row case. */
export const WORKER_OBSERVATION_ROW_MAX_BYTES = 727;
const count = z.number().refine(Number.isInteger, { params: { legacyCode: 'invalid_type' } }).meta({ type: 'integer' }).nonnegative().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
const text = (max: number) => persistedString(z.string().max(max));
const MAX_MODELS = 16;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const workerToolClassSchema = z.enum(['read', 'edit', 'write', 'shell', 'search', 'network', 'agent', 'other']);
export type WorkerToolClass = z.infer<typeof workerToolClassSchema>;
export const workerProviderSchema = nativeCliIdSchema;
const tokens = z.strictObject({ input: count, output: count, cacheRead: count, cacheWrite: count, get thinking() { return count.nullable(); } }).readonly();
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type WorkerTokens = z.infer<typeof tokens>;
const base = { schemaVersion: z.literal(WORKER_EVENT_SCHEMA_VERSION), sequence: z.number().refine(Number.isInteger, { params: { legacyCode: 'invalid_type' } }).meta({ type: 'integer' }).positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), atMs: count };
const recordedWorkerEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...base, kind: z.literal('cli.error'), reason: text(200) }),
  z.strictObject({ ...base, kind: z.literal('bridge.gateway'), requests: count, refused: count }),
  z.strictObject({ ...base, kind: z.literal('bridge.call'), name: text(64), callId: text(36), phase: z.enum(['received', 'started', 'settled']),
    durationMs: count.optional(), outcome: z.enum(['ok', 'error', 'timeout', 'cancelled']).optional() }),
  z.strictObject({ ...base, kind: z.literal('cli.observation'), observation: nativeCallObservationSchema }),
  z.strictObject({ ...base, get kind() { return z.literal('session.started'); }, provider: workerProviderSchema, get model() { return text(128).nullable(); }, get cliVersion() { return text(64).nullable(); } }),
  z.strictObject({ ...base, get kind() { return z.literal('message'); }, get role() { return z.enum(['assistant']); }, textBytes: count, get thinking() { return z.boolean(); }, get excerpt() { return text(240); } }),
  z.strictObject({ ...base, get kind() { return z.literal('tool.call'); }, get toolId() { return text(96); }, get name() { return text(64); }, toolClass: workerToolClassSchema,
    get target() { return text(256).nullable(); }, get detail() { return text(240).nullable(); } }),
  z.strictObject({ ...base, get kind() { return z.literal('tool.result'); }, get toolId() { return text(96); }, get status() { return z.enum(['ok', 'error']); }, bytes: count }),
  z.strictObject({ ...base, get kind() { return z.literal('usage'); }, tokens }),
  quotaExhaustedSchema.unwrap().extend({ ...base, kind: z.literal('quota-exhausted') }).strict(),
  z.strictObject({ ...base, get kind() { return z.literal('quota'); }, get window() { return text(32); }, get utilization() { return z.number().min(0).max(1); }, get resetsAtMs() { return count.nullable(); }, get status() { return text(32); } }),
  z.strictObject({ ...base, get kind() { return z.literal('limit'); }, get limit() { return z.enum(['max-turns', 'budget', 'duration', 'structured-output']); }, get detail() { return text(120); } }),
  z.strictObject({ ...base, get kind() { return z.literal('session.ended'); }, get outcome() { return z.enum(['success', 'error', 'limit']); }, turns: count, durationMs: count,
    get apiDurationMs() { return count.nullable(); }, get costUsd() { return z.number().nonnegative().finite().nullable(); }, get costBasis() { return text(32).nullable(); }, get tokens() { return tokens.nullable(); },
    permissionDenials: count, get models() { return z.array(text(128)).max(MAX_MODELS).readonly().optional(); } }),
  z.strictObject({ ...base, get kind() { return z.literal('unmapped'); }, get nativeType() { return text(64); }, get count() { return z.number().refine(Number.isInteger, { params: { legacyCode: 'invalid_type' } }).meta({ type: 'integer' }).positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER); } }),
  /** Host-generated after the gateway closed (WORKER-CURRENCY-1): the admitted exact model compared with the models the worker reported.
   * `substituted` lists every unexpected model; `unverified` means the provider reports no per-model evidence. Never accepted from a worker. */
  z.strictObject({ ...base, get kind() { return z.literal('model.verification'); }, get status() { return z.enum(['verified', 'substituted', 'unverified']); }, get admitted() { return text(256).nullable(); },
    get observed() { return z.array(text(128)).max(MAX_MODELS + 1).readonly(); }, get unexpected() { return z.array(text(128)).max(MAX_MODELS + 1).readonly(); } }),
  /** Host-generated when caps drop events; never produced by a worker. */
  z.strictObject({ ...base, get kind() { return z.literal('dropped'); }, get reason() { return z.enum(['event-cap', 'byte-cap', 'invalid', 'order']); }, get count() { return z.number().refine(Number.isInteger, { params: { legacyCode: 'invalid_type' } }).meta({ type: 'integer' }).positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER); } }),
]);
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). The host model-verification evidence advances (v2-v4); of the worker-reported events only a failed tool result's reason does (v5). Recorded v1 verdicts stay readable. */
export const WORKER_MODEL_VERIFICATION_SCHEMA_VERSION = 2;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). v3 (owner K1/K2 2026-10-22) carries only the two session-start-name verdicts, so every verdict a v2 reader knows is still written as v2. */
export const WORKER_MODEL_VERIFICATION_START_NAME_SCHEMA_VERSION = 3;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). v4 (owner Q4 2026-10-23) carries only the two client-reported verdicts, by the same rule. */
export const WORKER_MODEL_VERIFICATION_CLIENT_REPORTED_SCHEMA_VERSION = 4;
/** REVISE 4019 e: v5 is a `tool.result` that carries the reason the CLI gave for a failed call (B5 item 2: redacted, bounded). Written only when
 * there is a reason, so every other tool result stays v1 byte for byte; a v1 tool result never carries one. */
export const WORKER_TOOL_RESULT_REASON_SCHEMA_VERSION = 5;
/** v6 is `worker.end`: why the host ended or failed the worker and whether its process is proven stopped. Host-only, like the model verdict: every
 * worker ingress refuses it, and a worker's own words stay in `cli.error`, which is never read as a cause. Older rows keep their versions. */
export const WORKER_END_SCHEMA_VERSION = 6;
const LEGACY_VERIFICATION_STATUSES = ['verified', 'substituted', 'unverified'] as const;
const START_NAME_VERIFICATION_STATUSES = ['start-name-matched', 'provider-chosen'] as const;
const CLIENT_REPORTED_VERIFICATION_STATUSES = ['client-reported', 'client-reported-mismatch'] as const;
export type WorkerModelVerificationStatus = typeof LEGACY_VERIFICATION_STATUSES[number] | typeof START_NAME_VERIFICATION_STATUSES[number]
  | typeof CLIENT_REPORTED_VERIFICATION_STATUSES[number];
const verificationFields = { ...base, kind: z.literal('model.verification'), evidenceCapability: modelUsageEvidenceSchema,
  admitted: text(256).nullable(), observed: z.array(text(128)).max(MAX_MODELS + 1).readonly(), unexpected: z.array(text(128)).max(MAX_MODELS + 1).readonly() };
export const workerEventSchema = z.union([recordedWorkerEventSchema,
  z.strictObject({ ...verificationFields, get schemaVersion() { return z.literal(WORKER_MODEL_VERIFICATION_SCHEMA_VERSION); }, get status() { return z.enum(LEGACY_VERIFICATION_STATUSES); } }),
  z.strictObject({ ...verificationFields, get schemaVersion() { return z.literal(WORKER_MODEL_VERIFICATION_START_NAME_SCHEMA_VERSION); },
    get evidenceCapability() { return z.literal('session-start-name'); }, get status() { return z.enum(START_NAME_VERIFICATION_STATUSES); } }),
  z.strictObject({ ...verificationFields, get schemaVersion() { return z.literal(WORKER_MODEL_VERIFICATION_CLIENT_REPORTED_SCHEMA_VERSION); },
    get evidenceCapability() { return z.literal('client-reported'); }, get status() { return z.enum(CLIENT_REPORTED_VERIFICATION_STATUSES); } }),
  z.strictObject({ ...base, get schemaVersion() { return z.literal(WORKER_TOOL_RESULT_REASON_SCHEMA_VERSION); }, get kind() { return z.literal('tool.result'); }, get toolId() { return text(96); },
    get status() { return z.enum(['ok', 'error']); }, bytes: count, get reason() { return text(200); } }),
  z.strictObject({ ...base, get schemaVersion() { return z.literal(WORKER_END_SCHEMA_VERSION); }, get kind() { return z.literal('worker.end'); },
    get code() { return z.string().regex(/^[A-Z][A-Za-z0-9_.-]{0,199}$/); }, limitMs: count.optional(), get termination() { return z.enum(['confirmed', 'unverified']); } })]);
export type WorkerEvent = z.infer<typeof workerEventSchema>;

/** Deterministic, human-readable phase of a worker from its latest meaningful event (no model call, no scoring). */
export type WorkerPhase = 'starting' | 'thinking' | 'reading' | 'editing' | 'running' | 'searching' | 'fetching' | 'delegating' | 'finished' | 'failed';
const phaseOf: Readonly<Record<WorkerToolClass, WorkerPhase>> = { read: 'reading', edit: 'editing', write: 'editing', shell: 'running',
  search: 'searching', network: 'fetching', agent: 'delegating', other: 'running' };
export interface WorkerActivityPhase { readonly phase: WorkerPhase; readonly detail: string | null; readonly target: string | null; readonly atMs: number }
export function workerActivityPhase(events: readonly WorkerEvent[]): WorkerActivityPhase | null {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    if (event.kind === 'session.ended') return { phase: event.outcome === 'success' ? 'finished' : 'failed', detail: null, target: null, atMs: event.atMs };
    if (event.kind === 'tool.call') return { phase: phaseOf[event.toolClass], detail: event.detail, target: event.target, atMs: event.atMs };
    if (event.kind === 'message') return { phase: 'thinking', detail: null, target: null, atMs: event.atMs };
    if (event.kind === 'session.started') return { phase: 'starting', detail: event.model, target: null, atMs: event.atMs };
  }
  return null;
}

/** The host's `worker.end` record: its failure code, the time limit when that ended the worker, and whether the process is proven stopped. */
export type WorkerEndCause = Readonly<{ code: string; limitMs?: number | undefined; termination: 'confirmed' | 'unverified' }>;
export interface WorkerEventSummary {
  readonly provider: string | null; readonly model: string | null; readonly outcome: 'success' | 'error' | 'limit' | 'running';
  readonly turns: number | null; readonly durationMs: number | null; readonly apiDurationMs: number | null;
  /** True only when an event reported tokens, including explicit zero; absent on older projections. */
  readonly tokenUsageRecorded?: boolean;
  readonly tokens: WorkerTokens; readonly cacheReadRatio: number | null; readonly costUsd: number | null; readonly costBasis: string | null;
  readonly toolCalls: Readonly<Record<WorkerToolClass, number>>; readonly toolErrors: number;
  /** B5 item 2: the first reasons the CLI gave for failed calls (at most 3); fewer than `toolErrors` when some gave none. */ readonly toolErrorReasons?: readonly string[]; readonly filesTouched: readonly string[];
  readonly messages: number; readonly quota: readonly { readonly window: string; readonly utilization: number }[];
  readonly unmapped: number; readonly dropped: number; readonly events: number;
  /** Why the host ended or failed the worker; absent when it recorded no cause. */ readonly endCause?: WorkerEndCause;
  /** Models the provider reported for the session (session model-usage keys) and the host verdict, when present. */
  readonly models: readonly string[] | null;
  readonly modelVerification: Readonly<{ status: WorkerModelVerificationStatus; unexpected: readonly string[] }> | null;
}
const MAX_FILES = 100;
/** Pure summary for interpretation: what the worker did, how long, how many tokens and how well the cache served it. */
export function summarizeWorkerEvents(events: readonly WorkerEvent[]): WorkerEventSummary {
  const toolCalls: Record<WorkerToolClass, number> = { read: 0, edit: 0, write: 0, shell: 0, search: 0, network: 0, agent: 0, other: 0 };
  const running = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: null as number | null };
  const files = new Set<string>(), quota = new Map<string, number>();
  let provider: string | null = null, model: string | null = null, ended: Extract<WorkerEvent, { kind: 'session.ended' }> | null = null;
  let toolErrors = 0, messages = 0, unmapped = 0, dropped = 0, tokenUsageRecorded = false, endCause: WorkerEndCause | null = null; const reasons: string[] = [];
  let verification: WorkerEventSummary['modelVerification'] = null;
  for (const event of events) {
    if (event.kind === 'session.started') { provider = event.provider; model = event.model; }
    else if (event.kind === 'tool.call') { toolCalls[event.toolClass]++; if (event.target && (event.toolClass === 'edit' || event.toolClass === 'write') && files.size < MAX_FILES) files.add(event.target); }
    else if (event.kind === 'tool.result' && event.status === 'error') { toolErrors++; if ('reason' in event && reasons.length < 3) reasons.push(event.reason); }
    else if (event.kind === 'message') messages++;
    else if (event.kind === 'usage') {
      tokenUsageRecorded = true;
      running.input += event.tokens.input; running.output += event.tokens.output; running.cacheRead += event.tokens.cacheRead; running.cacheWrite += event.tokens.cacheWrite;
      if (event.tokens.thinking !== null) running.thinking = (running.thinking ?? 0) + event.tokens.thinking;
    }
    else if (event.kind === 'quota') quota.set(event.window, event.utilization);
    else if (event.kind === 'worker.end') endCause = Object.freeze({ code: event.code, ...(event.limitMs === undefined ? {} : { limitMs: event.limitMs }), termination: event.termination });
    else if (event.kind === 'unmapped') unmapped += event.count;
    else if (event.kind === 'dropped') dropped += event.count;
    else if (event.kind === 'session.ended') { ended = event; tokenUsageRecorded ||= event.tokens !== null; }
    else if (event.kind === 'model.verification') verification = Object.freeze({ status: event.status, unexpected: event.unexpected });
  }
  // The provider's final totals are authoritative over the running sum of per-message usage.
  const total = ended?.tokens ?? running;
  const prompt = total.input + total.cacheRead + total.cacheWrite;
  return Object.freeze({ provider, model, outcome: ended?.outcome ?? 'running', turns: ended?.turns ?? null, durationMs: ended?.durationMs ?? null,
    apiDurationMs: ended?.apiDurationMs ?? null, tokenUsageRecorded, tokens: Object.freeze({ ...total }), cacheReadRatio: prompt > 0 ? total.cacheRead / prompt : null,
    costUsd: ended?.costUsd ?? null, costBasis: ended?.costBasis ?? null, toolCalls: Object.freeze(toolCalls), toolErrors, ...(reasons.length ? { toolErrorReasons: Object.freeze(reasons) } : {}),
    filesTouched: Object.freeze([...files].sort()), messages, quota: Object.freeze([...quota].map(([window, utilization]) => Object.freeze({ window, utilization }))),
    unmapped, dropped, events: events.length, ...(endCause ? { endCause } : {}), models: ended?.models ?? null, modelVerification: verification });
}

export type WorkerModelVerification = Readonly<{ status: WorkerModelVerificationStatus; admitted: string | null;
  observed: readonly string[]; unexpected: readonly string[] }>;
/** Recorded schema version of a host verdict: v1 without capability (legacy), v3 for the two session-start-name verdicts, v4 for the two
 * client-reported verdicts, v2 otherwise. */
export function modelVerificationSchemaVersion(verification: WorkerModelVerification | SealedWorkerModelVerification): 1 | 2 | 3 | 4 {
  if (!('evidenceCapability' in verification)) return 1;
  if ((START_NAME_VERIFICATION_STATUSES as readonly string[]).includes(verification.status)) return WORKER_MODEL_VERIFICATION_START_NAME_SCHEMA_VERSION;
  return (CLIENT_REPORTED_VERIFICATION_STATUSES as readonly string[]).includes(verification.status) ? WORKER_MODEL_VERIFICATION_CLIENT_REPORTED_SCHEMA_VERSION
    : WORKER_MODEL_VERIFICATION_SCHEMA_VERSION;
}
/**
 * Pure host verdict (WORKER-CURRENCY-1, Jev f49cb4f6): a session with per-model evidence is `verified` only when it started on the admitted exact model,
 * reported usage for it, and every other reported model is one the profile declared as auxiliary. Anything else the worker used is
 * `substituted` (listed). Providers without per-model evidence, profiles without an admitted model, or a session without usage are `unverified`.
 *
 * `session-start-name` (owner K1/K2 2026-10-22; the CLI reports only a model name at session start, no per-model usage) never yields `verified`:
 * a pin whose catalog entry leaves the choice to the provider is `provider-chosen` (the reported name is information, never compared); a name
 * the catalog records for the admitted model is `start-name-matched`; a name the catalog records for another model of the channel is
 * `substituted` (the name listed); no start name, or a name the catalog does not record, is `unverified`.
 *
 * `client-reported` (owner Q4 2026-10-23; the model name the client resolved, read from the client's own log, which the worker can rewrite) never
 * yields `verified` or `substituted`: the admitted exact id or a catalog name of the admitted model is `client-reported`; any other name is
 * `client-reported-mismatch` (listed; held for a human); no name is `unverified`.
 */
export type SealedWorkerModelVerification = WorkerModelVerification & Readonly<{ evidenceCapability: ModelUsageEvidence }>;
export function verifyWorkerModels(input: Readonly<{ provider?: z.infer<typeof workerProviderSchema>; evidenceCapability: ModelUsageEvidence;
  admitted: Readonly<{ modelId: string; auxiliaryModelIds: readonly string[]; reportedNames?: readonly string[] | undefined; otherReportedNames?: readonly string[] | undefined;
    providerChosen?: true | undefined }> | null; startedModel: string | null; usedModels: readonly string[] | null }>): WorkerModelVerification {
  const observed = Object.freeze([...new Set([...(input.startedModel === null ? [] : [input.startedModel]), ...(input.usedModels ?? [])])].sort());
  const admitted = input.admitted?.modelId ?? null, none = Object.freeze([]) as readonly string[];
  if (input.evidenceCapability === 'session-start-name' && input.admitted !== null) return verifyStartName(input.admitted, input.startedModel, admitted, observed);
  if (input.evidenceCapability === 'client-reported' && input.admitted !== null && input.startedModel !== null) {
    const own = input.startedModel === input.admitted.modelId || (input.admitted.reportedNames ?? []).includes(input.startedModel);
    return Object.freeze({ status: own ? 'client-reported' : 'client-reported-mismatch', admitted, observed, unexpected: own ? none : Object.freeze([input.startedModel]) });
  }
  if (input.admitted === null || (input.evidenceCapability !== 'session-events' && input.evidenceCapability !== 'optional-session-events')) return Object.freeze({ status: 'unverified', admitted, observed, unexpected: none });
  const allowed = new Set([input.admitted.modelId, ...input.admitted.auxiliaryModelIds]);
  const unexpected = new Set(observed.filter(model => !allowed.has(model)));
  if (input.startedModel !== null && input.startedModel !== input.admitted.modelId) unexpected.add(input.startedModel);
  const list = Object.freeze([...unexpected].sort());
  if (list.length > 0) return Object.freeze({ status: 'substituted', admitted, observed, unexpected: list });
  const complete = input.startedModel === input.admitted.modelId && (input.usedModels ?? []).includes(input.admitted.modelId);
  return Object.freeze({ status: complete ? 'verified' : 'unverified', admitted, observed, unexpected: list });
}
function verifyStartName(pin: Readonly<{ reportedNames?: readonly string[] | undefined; otherReportedNames?: readonly string[] | undefined; providerChosen?: true | undefined }>,
  name: string | null, admitted: string | null, observed: readonly string[]): WorkerModelVerification {
  const none = Object.freeze([]) as readonly string[];
  const status: WorkerModelVerificationStatus = pin.providerChosen ? 'provider-chosen' : name === null ? 'unverified'
    : pin.reportedNames?.includes(name) ? 'start-name-matched' : pin.otherReportedNames?.includes(name) ? 'substituted' : 'unverified';
  return Object.freeze({ status, admitted, observed, unexpected: status === 'substituted' ? Object.freeze([name!]) : none });
}
