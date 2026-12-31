import { encodeCommandProjection } from '#domain/core/command/index.js';
import { CodedError, persistedString, persistedInteger, clientCommandIdSchema, identitySchema, counterSchema } from '#domain/core/primitives/index.js';
import { z } from 'zod';
import { attemptIdentitySchema } from '#domain/core/attempt/index.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Effect class of a catalog operation. `read` never changes the target; `write` is a conditional, compensable-or-not change;
 * `irreversible` cannot be undone even by compensation (it must be approval-gated by catalog data). */
export const effectClassSchema = z.enum(['read', 'write', 'irreversible']);
export const operationRefSchema = z.strictObject({ id: identitySchema, get version() { return persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER); } }).readonly();
export type OperationRef = z.infer<typeof operationRefSchema>;
/** Catalog data (registry/config), not code: what an operation does and which guarantees its target must offer. */
export const operationDescriptorSchema = z.strictObject({
  get schemaVersion() { return z.literal(1); }, operation: operationRefSchema, targetKind: identitySchema, effectClass: effectClassSchema,
  get approval() { return z.enum(['policy', 'required']); },
  get precondition() { return z.enum(['record-version', 'none']); },
  get compensation() { return operationRefSchema.nullable(); },
  get inputMaxBytes() { return persistedInteger().positive().max(1_048_576); },
  /** C12: how long an `allow` decision admits the approved command (from its decision time) before it is refused as expired; absent →
   * the installation's `approvals.requestTtlMs`. No schema default: a stored descriptor must re-parse byte for byte (intent CAS). */
  get admitWithinMs() { return persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).optional(); },
  /** POLICY-ADMIN I5-i: an `authority` operation changes who may do what. Every generic producer (CLI `deckent operation`, SDK, the
   * runtime service behind MCP `execute_operation`, agent tools) refuses it before any policy, ledger or target access
   * (`OPERATION_SURFACE_RESTRICTED`); only the authority producer runs it. Versioned code class, not a grant; absent = generic. */
  get surface() { return z.literal('authority').optional(); },
  /** S6R (owner 2026-10-23): `task` declares that a repeat of this operation for the same task and target is deduplicated by the target
   * (the key never derives from the Attempt), so a settled effect of a lost Attempt need not block a new one. Absent or `command` = not
   * declared (a settled intent then hands the task to a human). No default, like `admitWithinMs`. */
  get idempotencyScope() { return z.enum(['task', 'command']).optional(); },
  /** BeUser (lead 2026-10-28): how the approval card names each top-level input field (`field → label`, the catalog author's words). Absent:
   * the field's own name. No default (byte-for-byte re-parse); presentation only, never authority. */
  get inputLabels() { return z.record(persistedString(z.string().min(1).max(128)), persistedString(z.string().min(1).max(128))).refine(value => Object.keys(value).length <= 64).optional(); },
}).superRefine((value, context) => {
  if (value.effectClass === 'irreversible' && value.approval !== 'required') context.addIssue({ code: 'custom', message: 'EFFECT_IRREVERSIBLE_REQUIRES_APPROVAL' });
  if (value.effectClass === 'irreversible' && value.compensation) context.addIssue({ code: 'custom', message: 'EFFECT_IRREVERSIBLE_NOT_COMPENSABLE' });
  if (value.effectClass === 'read' && value.compensation) context.addIssue({ code: 'custom', message: 'EFFECT_READ_NOT_COMPENSABLE' });
}).readonly();
export type OperationDescriptor = z.infer<typeof operationDescriptorSchema>;
export const encodeEffectBinding = (descriptor: OperationDescriptor, identity: string) =>
  `effect-binding:1\0${encodeCommandProjection('effect-descriptor', descriptor)}\0${identity}`;
/** Opaque, adapter-interpreted record address (ERP entity key, Git ref, ...). Never a URL or credential, and never a host path: the one
 * path-shaped address is the Core `workspace-file` target's workspace-relative path, resolved only through its workspace scope. */
export const effectTargetRefSchema = z.strictObject({ kind: identitySchema, get id() { return persistedString(z.string().min(1).max(512))
  .refine(value => ![...value].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)); } }).readonly();
export type EffectTargetRef = z.infer<typeof effectTargetRefSchema>;
export const effectCommandSchema = z.strictObject({
  get schemaVersion() { return z.literal(1); }, commandId: clientCommandIdSchema, scopeId: identitySchema, operation: operationRefSchema,
  target: effectTargetRefSchema, idempotencyKey: identitySchema, get input() { return z.unknown().optional(); },
  /** The record version the caller based its decision on; required when the catalog demands a record-version precondition. */
  get expectedVersion() { return persistedString(z.string().min(1).max(256)).nullable(); },
  /** Set only by a compensation command: the settled command it compensates. */
  get compensates() { return identitySchema.optional(); },
}).readonly();
export type EffectCommand = z.infer<typeof effectCommandSchema>;
const actorSchema = z.strictObject({ id: identitySchema, issuer: identitySchema, subject: identitySchema }).readonly();
/** S6R-1: which execution produced an intent — the Attempt that ran it, or `principal`: the actor's own direct command (CLI, SDK, runtime peer,
 * chat turn) with no Attempt. Set by the trusted composition that builds the effect application, never by the wire. */
export const effectProducerSchema = z.discriminatedUnion('kind', [
  z.strictObject({ get kind() { return z.literal('attempt'); }, identity: attemptIdentitySchema }),
  z.strictObject({ get kind() { return z.literal('principal'); } }),
]).readonly();
export type EffectProducer = z.infer<typeof effectProducerSchema>;
/** The producer of every direct command (no Attempt): CLI/SDK/runtime-peer operations, chat-turn tools, policy and instruction writers. */
export const PRINCIPAL_EFFECT_PRODUCER: EffectProducer = Object.freeze({ kind: 'principal' as const });
/** claimed: intent recorded, effect may be pending; settled: target evidence of the effect; unknown: outcome cannot be
 * established from the target (never retried blindly); refused: the target refused before any effect (terminal, no effect); declared: a person
 * closed an unknown effect with their own answer (terminal; frees the target, never evidence of the effect). */
export const effectStateSchema = z.enum(['claimed', 'settled', 'unknown', 'refused', 'declared']);
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). The one open-state set: an effect that may still exist or happen. Stores and every `effect_intents` reader take it from here (KG10 F1). */
export const EFFECT_OPEN_STATES = Object.freeze(['claimed', 'unknown'] as const);
export const isEffectOpen = (state: string | null | undefined) => (EFFECT_OPEN_STATES as readonly unknown[]).includes(state);
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const effectRefusalSchema = z.enum(['EFFECT_PRECONDITION_CHANGED', 'EFFECT_REJECTED']);
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type EffectState = z.infer<typeof effectStateSchema>;
/** Durable intent recorded before any effect; `inputDigest` binds the canonical payload and `idempotencyKeyHash` the scoped key. */
export const effectIntentSchema = z.strictObject({
  get schemaVersion() { return z.literal(1); }, command: effectCommandSchema, descriptor: operationDescriptorSchema, actor: actorSchema,
  idempotencyKeyHash: digest, inputDigest: digest,
  /** The only idempotency key the target ever sees: namespaced by scope, target and operation, so two scopes (or two
   * operations) reusing a caller key can never settle each other's records (Astra 2041). Absent only on older intents. */
  get wireKey() { return digest.optional(); },
  /** Descriptor + target endpoint identity at claim time; a resume against a changed binding never sends or looks up. */
  get targetBinding() { return digest.optional(); },
  /** The operation approval this intent consumed (C12 G2): the claim is the single use of that approval; every later gate pass of this
   * command verifies the referenced record instead of the admission window. Absent when policy allowed the command outright. */
  get approval() { return z.strictObject({ approvalId: identitySchema, actionDigest: digest }).readonly().optional(); },
  /** Mandatory for every intent claimed from S6R-1 on (the store refuses a new intent without it); absent only on older intents, which
   * recovery treats by the fail-closed window rule, never as a match. */
  get producer() { return effectProducerSchema.optional(); },
}).readonly();
export type EffectIntent = z.infer<typeof effectIntentSchema>;
export type EffectIntentApproval = NonNullable<EffectIntent['approval']>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Target evidence that this intent's effect happened (idempotency record, fence). `version` is the record version after it. */
export const effectEvidenceSchema = z.strictObject({ get kind() { return z.enum(['idempotency-record', 'fence']); }, get version() { return persistedString(z.string().min(1).max(256)).nullable(); },
  observedAt: counterSchema }).readonly();
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type EffectEvidence = z.infer<typeof effectEvidenceSchema>;
/** What a person says happened to an effect whose result the target cannot tell. */
export const effectDeclarationOutcomeSchema = z.enum(['applied', 'not-applied', 'undetermined']);
/** What the target said when a person's card was made: no record of the command, no usable answer, or (`unsupported`) it offers no way to be asked. */
export const effectTargetAnswerSchema = z.enum(['absent', 'unanswered', 'unsupported']);
export type EffectTargetAnswer = z.infer<typeof effectTargetAnswerSchema>;
/** A person's answer about an unknown effect, bound to the approval that carried it. It closes the record; it proves nothing about the target. */
export const effectDeclarationSchema = z.strictObject({ get schemaVersion() { return z.literal(1); }, outcome: effectDeclarationOutcomeSchema,
  get reason() { return persistedString(z.string().trim().min(1).max(1024)); },
  /** The checked supporting file: its name as the person gave it and the digest of the bytes that were read. */
  get artifact() { return z.strictObject({ reference: persistedString(z.string().min(1).max(512)), digest }).readonly(); },
  principal: actorSchema, approvalId: identitySchema, declaredAt: counterSchema }).readonly();
export type EffectDeclaration = z.infer<typeof effectDeclarationSchema>;
/** What a person may state about one recorded command: one line of reason and a bare file name, so a card shows all of it. */
export const effectStatementSchema = z.strictObject({ scopeId: identitySchema, commandId: identitySchema, outcome: effectDeclarationOutcomeSchema,
  reason: z.string().transform(value => value.replace(/\s+/gu, ' ').trim()).pipe(z.string().min(1).max(500).refine(value => !/\p{Cc}/u.test(value))),
  artifact: z.strictObject({ reference: z.string().min(1).max(255).refine(value => !/[\p{Cc}/\\]/u.test(value)), digest }).readonly() }).readonly();
export type EffectStatement = z.infer<typeof effectStatementSchema>;
export const effectRecordSchema = z.strictObject({ intent: effectIntentSchema, get sequence() { return persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER); }, state: effectStateSchema,
  get evidence() { return effectEvidenceSchema.nullable(); }, get refusal() { return effectRefusalSchema.nullable(); },
  /** When the result first became unknown. Absent on a record that never was unknown and on one written before it was kept. */
  get unknownAt() { return counterSchema.optional(); },
  /** How often the write was sent again after its result became unknown; counted before each send, so a card shown earlier is about another record. */
  get resends() { return counterSchema.positive().optional(); },
  get declaration() { return effectDeclarationSchema.optional(); } }).readonly()
  .refine(record => (record.state === 'settled') === (record.evidence !== null) && (record.state === 'refused') === (record.refusal !== null)
    && (record.state === 'declared') === (record.declaration !== undefined)
    && ((record.unknownAt === undefined && record.resends === undefined) || (record.state !== 'claimed' && record.state !== 'refused')));
export type EffectRecord = z.infer<typeof effectRecordSchema>;

export type OperationInspection = Readonly<{
  schemaVersion: 1;
  record: Readonly<{
    scopeId: string;
    commandId: string;
    operation: OperationRef;
    state: EffectRecord['state'];
    evidence: Readonly<Pick<EffectEvidence, 'kind' | 'observedAt'>> | null;
  }>;
}>;

export class EffectError extends CodedError {
  constructor(override readonly code: 'EFFECT_INVALID' | 'EFFECT_OPERATION_UNKNOWN' | 'EFFECT_APPROVAL_REQUIRED' | 'EFFECT_PRECONDITION_CHANGED'
    | 'EFFECT_TARGET_BUSY' | 'EFFECT_CONFLICT' | 'EFFECT_OUTCOME_UNKNOWN' | 'EFFECT_NOT_COMPENSABLE' | 'EFFECT_NOT_DECLARABLE' | 'EFFECT_REJECTED' | 'EFFECT_CORRUPT' | 'EFFECT_TARGET_UNAVAILABLE'
    | 'EFFECT_TARGET_CHANGED' | 'OPERATION_SURFACE_RESTRICTED',
    options?: ErrorOptions & { readonly params?: Readonly<{ earlier: string }> }) { super(code, options); this.name = 'EffectError'; }
}

type TransitionSide = Pick<EffectRecord, 'intent' | 'sequence' | 'state'>;
/** The one effect transition rule, for the pure transitions and every `EffectStore.saveEffect`: same intent and sequence, terminal records never
 * change, nothing returns to claimed, an unknown effect is never refused (it might already exist), and only an unknown one is declared. */
export function assertEffectTransition(previous: TransitionSide, next: TransitionSide) {
  if (!isEffectOpen(previous.state) || next.state === 'claimed' || (previous.state === 'unknown' && next.state === 'refused')
    || (next.state === 'declared' && previous.state !== 'unknown') || previous.sequence !== next.sequence
    || (previous.intent !== next.intent && JSON.stringify(previous.intent) !== JSON.stringify(next.intent))) throw new EffectError('EFFECT_CONFLICT');
}
/** The one claim rule for every `EffectStore.claimEffect`, inside the store's writer: an exact replay returns the stored record; S6R-1 a new
 * intent names its producer (only older rows read without one); the scoped idempotency key maps to one command; an open intent keeps its target busy.
 * The refusal carries that intent's command (`earlier`) inside the same scope only: a target is shared across scopes, its commands are not. */
export function claimEffectRecord(intent: EffectIntent, existing: EffectRecord | null, target: Readonly<{ keyTaken(): boolean; open(): Readonly<{ scopeId: string; commandId: string }> | null; lastSequence(): number }>): EffectRecord {
  if (existing) { if (JSON.stringify(existing.intent) !== JSON.stringify(intent)) throw new EffectError('EFFECT_CONFLICT'); return existing; }
  if (!intent.producer) throw new EffectError('EFFECT_INVALID');
  if (target.keyTaken()) throw new EffectError('EFFECT_CONFLICT');
  const open = target.open();
  if (open) throw new EffectError('EFFECT_TARGET_BUSY', open.scopeId === intent.command.scopeId ? { params: { earlier: open.commandId } } : undefined);
  const sequence = target.lastSequence() + 1;
  if (!Number.isSafeInteger(sequence)) throw new EffectError('EFFECT_CORRUPT');
  return effectRecordSchema.parse({ intent, sequence, state: 'claimed', evidence: null, refusal: null });
}
/** Pure settlement of a claimed/unknown record from target evidence. */
export function settleEffect(record: EffectRecord, evidence: EffectEvidence): EffectRecord {
  assertEffectTransition(record, { ...record, state: 'settled' }); return effectRecordSchema.parse({ ...record, state: 'settled', evidence, refusal: null });
}
/** Pure transition to unknown: the effect may or may not have happened and the target offers no evidence either way. `at` is kept as the first unknown time. */
export function markEffectUnknown(record: EffectRecord, at: number): EffectRecord {
  assertEffectTransition(record, { ...record, state: 'unknown' }); return effectRecordSchema.parse({ ...record, state: 'unknown', evidence: null, refusal: null, unknownAt: record.unknownAt ?? at });
}
/** Pure count of one more send of an unknown effect, stored before it leaves. */
export function resendEffect(record: EffectRecord): EffectRecord {
  if (record.state !== 'unknown') throw new EffectError('EFFECT_CONFLICT');
  return effectRecordSchema.parse({ ...record, resends: (record.resends ?? 0) + 1 });
}
/** Pure terminal refusal: the target refused before any effect (changed precondition or rejected request). */
export function refuseEffect(record: EffectRecord, refusal: z.infer<typeof effectRefusalSchema>): EffectRecord {
  assertEffectTransition(record, { ...record, state: 'refused' }); return effectRecordSchema.parse({ ...record, state: 'refused', evidence: null, refusal });
}
/** Pure close of an unknown record by a person's answer. No target evidence is recorded: the effect may or may not exist. */
export function declareEffect(record: EffectRecord, declaration: EffectDeclaration): EffectRecord {
  assertEffectTransition(record, { ...record, state: 'declared' }); return effectRecordSchema.parse({ ...record, state: 'declared', evidence: null, refusal: null, declaration });
}
/** A compensation command must name a settled, compensable original on the same target with the catalog's compensation operation. */
export function assertCompensation(original: EffectRecord, command: EffectCommand) {
  const compensation = original.intent.descriptor.compensation;
  if (original.state !== 'settled' || !compensation) throw new EffectError('EFFECT_NOT_COMPENSABLE');
  if (command.compensates !== original.intent.command.commandId || command.scopeId !== original.intent.command.scopeId
    || compensation.id !== command.operation.id || compensation.version !== command.operation.version
    || JSON.stringify(command.target) !== JSON.stringify(original.intent.command.target)) throw new EffectError('EFFECT_NOT_COMPENSABLE');
}

/** Target kind of the installation's authority documents (policy.json + bindings.json as one record, id `installation`). */
export const AUTHORITY_DOCUMENT_TARGET_KIND = 'authority-document';
/**
 * `policy.administer@1` (POLICY-ADMIN P3, lead decision A1): the one Core operation that changes company policy grants, profile roles and role
 * bindings. Every change asks (`approval: 'required'`, owner M3: never silent in any mode), is conditional on the effective
 * `policy+bindings` revision the caller read, has no compensation (a revert is a new change) and runs only on the authority surface.
 */
export const POLICY_ADMINISTER_OPERATION = Object.freeze({ schemaVersion: 1 as const, operation: Object.freeze({ id: 'policy.administer', version: 1 }),
  targetKind: AUTHORITY_DOCUMENT_TARGET_KIND, effectClass: 'write' as const, approval: 'required' as const, precondition: 'record-version' as const,
  compensation: null, inputMaxBytes: 65_536, surface: 'authority' as const });
