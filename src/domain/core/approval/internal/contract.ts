import { CodedError, persistedString, persistedInteger, identitySchema, counterSchema } from '#domain/core/primitives/index.js';
import { z } from 'zod';
import { approvalPreviewCutSchema } from '#domain/core/agent-turn/index.js';
import { attemptIdentitySchema } from '#domain/core/attempt/index.js';
import { effectDeclarationOutcomeSchema, effectTargetAnswerSchema } from '#domain/core/effect/index.js';
const digest = z.string().regex(/^[a-f0-9]{64}$/);
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const approvalActorSchema = z.strictObject({ id: identitySchema, issuer: identitySchema, subject: identitySchema }).readonly();
const renewalSchema = z.strictObject({ previousApprovalId: identitySchema, commandId: identitySchema, commandDigest: digest, actor: approvalActorSchema,
  get reason() { return persistedString(z.string().min(1).max(2048)); } }).readonly();
/** Task-admission approval (v1): unchanged, so every sealed v1 record keeps verifying byte for byte. */
const taskApprovalRequestSchema = z.strictObject({ get schemaVersion() { return z.literal(1); }, approvalId: identitySchema,
  scopeId: identitySchema, runId: identitySchema, taskId: identitySchema, requester: approvalActorSchema,
  actionDigest: digest, policyRevision: identitySchema, get summary() { return persistedString(z.string().min(1).max(2048)); },
  createdAt: counterSchema, expiresAt: counterSchema, get renewal() { return renewalSchema.optional(); },
}).refine(r => r.expiresAt > r.createdAt).readonly();
/** A bounded display copy of a config value on a card: the redacted JSON text (never a secret value); the exact value is bound by `valueDigest`. */
const configDisplay = persistedString(z.string().max(256));
export const CONFIG_CHANGE_DISPLAY_MAX = configDisplay.maxLength!;
/**
 * One config write a policy `require-approval` holds (T3 L2 CONFIG-APPROVAL, Jev 9181d2be): this command, layer and key, the value before
 * (effective, redacted) and after (redacted; null for `unset`), the layer digest the change was previewed against (`expectDigest`, null: the
 * layer file was absent), the exact value's digest (null for `unset`) and why (the policy rule that asked). Apply re-checks the digest and the policy.
 */
const configChangeSubjectSchema = z.strictObject({ get kind() { return z.literal('config-change'); }, commandId: identitySchema, get action() { return z.enum(['set', 'unset']); },
  get layer() { return z.enum(['project', 'global']); }, get keyPath() { return persistedString(z.string().min(1).max(512)); }, before: configDisplay, get after() { return configDisplay.nullable(); },
  get expectDigest() { return digest.nullable(); }, get valueDigest() { return digest.nullable(); }, ruleId: identitySchema });
/** The `unset` ⇔ no value invariant of a config-change subject (a discriminated union member cannot carry a refinement). */
export const configChangeSubjectConsistent = (subject: z.infer<typeof configChangeSubjectSchema>) =>
  (subject.action === 'unset') === (subject.after === null && subject.valueDigest === null);
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17).
 * What an approval authorizes (C12, operation-keyed): a task admission; one agent tool call — exactly this turn, round, call index,
 * tool version, canonical resource and argument digest (T-L4); or one catalog operation command — exactly this command id, operation
 * id@version, target record, canonical input digest, descriptor + endpoint binding, expected version and compensation reference (G1).
 * The action digest binds the same fields (plus scope and requester), so an approval is call-exact and command-exact: another command,
 * another input or a changed catalog/endpoint is another subject, never covered by an earlier allow. A config change (T3 L2) binds its command,
 * layer, key, value digest and previewed layer digest the same way.
 */
const restartSubject = z.strictObject({ kind: z.literal('worker-restart'), source: attemptIdentitySchema, generation: counterSchema.positive(),
  approvalId: identitySchema, proofDigest: digest, operationKey: digest.nullable(), revision: counterSchema, deadline: counterSchema,
  planDigest: digest, inputDigest: digest, policyDigest: digest, effectsDigest: digest, companyId: identitySchema, locationDigest: digest }).readonly();
const legacySubjects = z.discriminatedUnion('kind', [
  z.strictObject({ get kind() { return z.literal('run-create'); }, commandId: identitySchema, runId: identitySchema,
    inputDigest: digest, admissionDigest: digest, decisionRecordId: identitySchema }),
  z.strictObject({ get kind() { return z.literal('task'); }, runId: identitySchema, taskId: identitySchema }),
  z.strictObject({ get kind() { return z.literal('agent-tool-call'); }, turnId: identitySchema, get round() { return counterSchema.positive(); }, index: counterSchema,
    get tool() { return z.string().regex(/^[a-z][a-z0-9_]{1,63}$/); }, get toolVersion() { return counterSchema.positive(); }, get resource() { return persistedString(z.string().min(1).max(4096)); },
    argsDigest: digest }),
  z.strictObject({ get kind() { return z.literal('operation'); }, get operation() { return z.strictObject({ id: identitySchema, version: persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER) }); },
    get target() { return z.strictObject({ kind: identitySchema, id: persistedString(z.string().min(1).max(512)) }); }, commandId: identitySchema, inputDigest: digest,
    targetBinding: digest, get expectedVersion() { return persistedString(z.string().min(1).max(256)).nullable(); }, get compensates() { return identitySchema.nullable(); } }),
  configChangeSubjectSchema,
]);
/**
 * B1 (owner 2026-10-01 `attested_assurance`): how strongly the service attests that a decision passed a human ceremony — never what a client
 * says. `peer-session`: a session-verified peer of the owner's OS user; `turn-bound`: the one-time capability the agent turn sent only to the
 * connection that started it. A level is an id, not a closed list: Enterprise producers (IdP step-up, WebAuthn) register further levels.
 */
/** What a decision allows besides running (request v5). A subject without `purpose` always means running and never answers one of these. */
const toolResultSubject = z.strictObject({ kind: z.literal('agent-tool-call'), purpose: z.literal('show-result'), turnId: identitySchema, round: counterSchema.positive(),
  index: counterSchema, tool: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/), toolVersion: counterSchema.positive(), resource: persistedString(z.string().min(1).max(4096)), argsDigest: digest,
  /** The finished call's raw result fields, the exact text the model would get, and the version of the rule that made that text. */
  resultDigest: digest, shownDigest: digest, displayRule: counterSchema.positive() }).readonly();
const operationReference = z.strictObject({ id: identitySchema, version: counterSchema.positive() });
/** A person's statement of how one uncertain operation ended: the exact recorded effect (`sequence`, `recordDigest`) and everything they state about it. */
const effectDeclarationSubject = z.strictObject({ kind: z.literal('operation'), purpose: z.literal('declare'), operation: operationReference,
  target: z.strictObject({ kind: identitySchema, id: persistedString(z.string().min(1).max(512)) }), commandId: identitySchema, sequence: counterSchema.positive(), recordDigest: digest,
  /** The installation and project of a configured target; null for a target without them. */
  location: z.strictObject({ installationId: identitySchema, projectId: identitySchema }).nullable(),
  /** What the target answered when the card was made; another answer at the close needs another card. */ answer: effectTargetAnswerSchema,
  outcome: effectDeclarationOutcomeSchema, reasonDigest: digest, artifactDigest: digest }).readonly();
export const approvalSubjectSchema = z.union([legacySubjects, restartSubject, toolResultSubject, effectDeclarationSubject]);
export const APPROVAL_ASSURANCE = Object.freeze({ peerSession: 'peer-session', turnBound: 'turn-bound' } as const);
export const approvalAssuranceSchema = z.string().regex(/^[a-z][a-z0-9-]{1,63}$/);
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17).
 * What a card must show besides the binding line (request v3, filled by the producer, never derived by a surface): the risk from the existing
 * vocabularies (`cell`: the tool call's permission cell; `effect-class`: the operation descriptor's class and authority surface; null = not
 * declared), how it is undone (null = not declared), what happens on expiry (nothing runs) and the required assurance at request time
 * (information; `decide` evaluates the authoritative minimum again).
 */
const factsObject = z.strictObject({
  get risk() { return z.discriminatedUnion('source', [z.strictObject({ source: z.literal('cell'), cell: z.string().regex(/^[a-z][a-z0-9-]{1,63}$/) }),
    z.strictObject({ source: z.literal('effect-class'), effectClass: z.enum(['read', 'write', 'irreversible']), authority: z.boolean() })]).nullable(); },
  get reversibility() { return z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('compensation'), operation: z.strictObject({ id: identitySchema,
    version: persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER) }) }), z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.literal('irreversible') })]).nullable(); },
  get onExpiry() { return z.literal('nothing-runs'); }, requiredAssurance: approvalAssuranceSchema,
});
export const approvalFactsSchema = factsObject.readonly();
/** The card of a finished tool's result: the tool already ran, so an unanswered card keeps the result from the model; nothing is undone. */
const toolResultFactsSchema = factsObject.extend({ onExpiry: z.literal('result-not-shown') }).readonly();
/** The card summary a v2/v3 request stores; a producer that must fit a structured summary checks it against this schema. */
export const approvalSummarySchema = persistedString(z.string().min(1).max(2048));
const requestShape = { approvalId: identitySchema, scopeId: identitySchema, subject: legacySubjects, requester: approvalActorSchema, actionDigest: digest,
  policyRevision: identitySchema, summary: approvalSummarySchema, createdAt: counterSchema, expiresAt: counterSchema, renewal: renewalSchema.optional() };
/** Operation-keyed approval request (v2, C12): agent tool calls and catalog operation commands; task admission keeps v1. */
const operationApprovalRequestSchema = z.strictObject({ get schemaVersion() { return z.literal(2); }, ...requestShape }).refine(r => r.expiresAt > r.createdAt).readonly();
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Versioned display expansion: sealed with the request and bound to the exact tool arguments. Older v3 records retain their bytes. */
export const approvalPreviewSchema = z.strictObject({ schemaVersion: z.literal(1), argsDigest: digest,
  text: persistedString(z.string().max(16_384)), cut: approvalPreviewCutSchema.nullable() }).readonly();
/** KG4 F3: sealed worker origin; alpha.64 writes it (owner 2026-11-09: no alpha.63.3 rollback). Older v3 records keep their bytes. */
const workerOriginSchema = z.strictObject({ kind: z.literal('worker-tool-call'), identity: attemptIdentitySchema, turnId: identitySchema, resourceDigest: digest, argsDigest: digest }).readonly();
/** Card-facts approval request (v3, B1/APPROVAL-SURFACE): the v2 shape plus the producer's `facts`; v1/v2 records stay readable as written. */
const factualApprovalRequestSchema = z.strictObject({ get schemaVersion() { return z.literal(3); }, ...requestShape, facts: approvalFactsSchema,
  previousWork: z.strictObject({ schemaVersion: z.literal(1), digest, shown: z.array(digest).max(32).readonly() }).readonly().optional(),
  preview: approvalPreviewSchema.optional(), origin: workerOriginSchema.optional() }).refine(r => r.expiresAt > r.createdAt).readonly();
export const approvalRequestSchema = z.union([taskApprovalRequestSchema, operationApprovalRequestSchema, factualApprovalRequestSchema,
  z.strictObject({ schemaVersion: z.literal(4), ...requestShape, subject: restartSubject, facts: approvalFactsSchema, renewal: z.never().optional() })
    .refine(r => r.expiresAt > r.createdAt && r.expiresAt <= r.subject.deadline && r.subject.generation === r.subject.source.generation + 1
      && r.subject.source.scopeId === r.scopeId).readonly(),
  // v5: a decision with a purpose other than running. Never renewed, and it carries neither a call preview nor a worker origin (both describe a call to run).
  z.strictObject({ schemaVersion: z.literal(5), ...requestShape, subject: toolResultSubject, facts: toolResultFactsSchema, renewal: z.never().optional() })
    .refine(r => r.expiresAt > r.createdAt).readonly(),
  z.strictObject({ schemaVersion: z.literal(5), ...requestShape, subject: effectDeclarationSubject, facts: approvalFactsSchema, renewal: z.never().optional() })
    .refine(r => r.expiresAt > r.createdAt).readonly()]);
export type ApprovalSubject = z.infer<typeof approvalSubjectSchema>;
export type ToolResultApprovalSubject = z.infer<typeof toolResultSubject>;
export type EffectDeclarationApprovalSubject = z.infer<typeof effectDeclarationSubject>;
/** A subject whose allow lets something run: every subject written before purposes existed. A result subject has all fields of a call subject, so
 * `purpose?: never` is what makes the compiler refuse one where a call is meant. */
export type ExecutionApprovalSubject = Exclude<ApprovalSubject, { readonly purpose: string }> & { readonly purpose?: never };
type ApprovalPurpose = 'execute' | Extract<ApprovalSubject, { readonly purpose: string }>['purpose'];
/** What an allow of this subject permits. Every reader that turns an allow into a permission asks this first; `kind` alone does not say it. */
export const approvalPurpose = (subject: ApprovalSubject): ApprovalPurpose => 'purpose' in subject ? subject.purpose : 'execute';
export type ApprovalFacts = z.infer<typeof approvalFactsSchema> | z.infer<typeof toolResultFactsSchema>;
/** The subject of any request version (a v1 request is a task subject). */
export function approvalSubject(request: z.infer<typeof approvalRequestSchema>): ApprovalSubject {
  return request.schemaVersion === 1 ? Object.freeze({ kind: 'task' as const, runId: request.runId, taskId: request.taskId }) : request.subject;
}
/** The producer's facts of a v3 or later request; null for v1/v2 records (a card says "not declared"). */
export const approvalFacts = (request: z.infer<typeof approvalRequestSchema>): ApprovalFacts | null => request.schemaVersion === 1 || request.schemaVersion === 2 ? null : request.facts;
const decisionShape = { commandId: identitySchema, decision: z.enum(['allow', 'deny']), actor: approvalActorSchema, sessionId: identitySchema,
  /** The surface the client declared (a registered channel id): recorded, never an input of any authorization. */
  channel: identitySchema, reason: persistedString(z.string().min(1).max(2048)).refine(v => v.trim() === v), decidedAt: counterSchema,
  requestDigest: digest, commandDigest: digest, idempotencyKeyHash: digest };
/** A decision sealed before B1 (unversioned, no assurance): read as `peer-session`, never rewritten (the MAC covers it as stored). */
const sessionDecisionSchema = z.strictObject(decisionShape).readonly();
/** Decision v2 (B1): the service-derived `assurance` is part of the sealed record. */
const attestedDecisionSchema = z.strictObject({ get schemaVersion() { return z.literal(2); }, ...decisionShape, assurance: approvalAssuranceSchema }).readonly();
/**
 * Decision v3 (APPROVER-NOTE, owner 2026-10-07; lead decision 2026-10-07): a v2 decision whose `reason` is the decider's own words (typed on the
 * card), so a tool-call turn gives it to the model as the approver's note. Only a noted decision is written as v3 — every other decision stays
 * v2, readable by earlier builds; an earlier build refuses a v3 record with its typed `APPROVAL_INTEGRITY` (strict schema, store decode).
 */
const notedDecisionSchema = z.strictObject({ get schemaVersion() { return z.literal(3); }, ...decisionShape, assurance: approvalAssuranceSchema, get approverNote() { return z.literal(true); } }).readonly();
export const deciderClassSchema = z.enum(['human-tty', 'ai-policy', 'system']);
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type DeciderClass = z.infer<typeof deciderClassSchema>;
/** D0 v4 seals the producer-derived decider class. Older MAC payloads remain byte-identical. */
const classifiedDecisionSchema = z.strictObject({ get schemaVersion() { return z.literal(4); }, ...decisionShape, assurance: approvalAssuranceSchema,
  deciderClass: deciderClassSchema, get approverNote() { return z.literal(true).optional(); } }).readonly();
/** Who decides a start made under a standing permit: this system, never a principal of the installation. */
export const STANDING_PERMIT_ACTOR = Object.freeze({ id: 'deckent', issuer: 'system', subject: 'standing-permit' } as const);
export const standingApprovalPrefix = (permitId: string): string => `standing-permit:${permitId}:`;
/** Decision v5 (owner 375): the limit a person drew once allows this one job. It is sealed before the Run is written, so it never says that the job started. No person was asked for it, so it carries no decider class or assurance
 * and is refused wherever a person's answer is required; it is valid for `run-create` only and always an allow. `grantedBy` drew the limit. */
const standingDecisionSchema = z.strictObject({ schemaVersion: z.literal(5), ...decisionShape, decision: z.literal('allow'), basis: z.literal('standing-permit'),
  actor: z.strictObject({ id: z.literal(STANDING_PERMIT_ACTOR.id), issuer: z.literal(STANDING_PERMIT_ACTOR.issuer), subject: z.literal(STANDING_PERMIT_ACTOR.subject) }).readonly(),
  grantedBy: approvalActorSchema, permitId: digest, permitDigest: digest }).readonly();
export type StandingDecision = z.infer<typeof standingDecisionSchema>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const approvalDecisionSchema = z.union([standingDecisionSchema, classifiedDecisionSchema, notedDecisionSchema, attestedDecisionSchema, sessionDecisionSchema]);
/** The dual reader: a decision's assurance, `peer-session` for a decision sealed before B1. */
export const approvalDecisionAssurance = (decision: z.infer<typeof approvalDecisionSchema>): string =>
  'assurance' in decision ? decision.assurance : 'basis' in decision ? decision.basis : APPROVAL_ASSURANCE.peerSession;
/** The start decision of a standing permit, or null for every decision someone made. */
export const standingDecision = (decision: z.infer<typeof approvalDecisionSchema> | null | undefined): StandingDecision | null => decision && 'basis' in decision ? decision : null;
/** Legacy custody cannot prove the decision class; do not reinterpret it as a human decision. */
export const approvalDecisionClass = (decision: z.infer<typeof approvalDecisionSchema>): DeciderClass | 'unknown' =>
  'deciderClass' in decision ? decision.deciderClass : 'unknown';
export const approvalRecordSchema = z.strictObject({ request: approvalRequestSchema, revision: counterSchema,
  get status() { return z.enum(['pending', 'decided', 'expired']); }, get decision() { return approvalDecisionSchema.nullable(); },
  keyId: identitySchema, mac: digest,
}).superRefine((v, c) => {
  if ((v.status === 'pending' && (v.revision !== 0 || v.decision !== null))
    || (v.status !== 'pending' && v.revision !== 1)
    || (v.status === 'expired' && v.decision !== null)
    || (v.status === 'decided' && (!v.decision || v.decision.decidedAt < v.request.createdAt || (approvalSubject(v.request).kind !== 'agent-tool-call' && v.decision.decidedAt >= v.request.expiresAt)))
    || (v.request.schemaVersion !== 1 && v.request.subject.kind === 'config-change' && !configChangeSubjectConsistent(v.request.subject))
    // A standing start is one plain `run-create`: nothing the person had to see or decide (earlier work, a package list) may be behind it.
    || (v.decision && 'basis' in v.decision && (v.request.schemaVersion !== 3 || v.request.subject.kind !== 'run-create' || v.request.previousWork || v.request.preview || v.request.renewal
      || !v.request.approvalId.startsWith(standingApprovalPrefix(v.decision.permitId))))) {
    c.addIssue({ code: z.ZodIssueCode.custom, message: 'APPROVAL_CORRUPT' });
  }
}).readonly();
export type ApprovalRequest = z.infer<typeof approvalRequestSchema>;
/** S1-D5, owner B1-16: expired, denied or admission-window-aged task approvals renew into a bound pending request.
 * Tool-call and operation approvals stay single use. Engine and store both enforce this; the successor TTL is the configured admission window. */
export function approvalRenewalRefusal(previous: ApprovalRecord, next: ApprovalRecord): 'APPROVAL_INVALID' | 'APPROVAL_CONFLICT' | null {
  if (approvalSubject(previous.request).kind !== 'task' || approvalSubject(next.request).kind !== 'task') return 'APPROVAL_INVALID';
  return next.status !== 'pending' || next.request.renewal?.previousApprovalId !== previous.request.approvalId || next.request.scopeId !== previous.request.scopeId
    || next.request.actionDigest !== previous.request.actionDigest || !(previous.status === 'expired' || previous.status === 'decided' && (previous.decision?.decision === 'deny' || previous.decision?.decision === 'allow' && next.request.createdAt > previous.decision.decidedAt + next.request.expiresAt - next.request.createdAt)) ? 'APPROVAL_CONFLICT' : null;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type ApprovalDecision = z.infer<typeof approvalDecisionSchema>;
export type ApprovalRecord = z.infer<typeof approvalRecordSchema>;
export type ApprovalActor = z.infer<typeof approvalActorSchema>;
export class ApprovalError extends CodedError {
  constructor(override readonly code: 'APPROVAL_INVALID' | 'APPROVAL_DENIED' | 'APPROVAL_MISSING' | 'APPROVAL_CONFLICT'
    | 'APPROVAL_EXPIRED' | 'APPROVAL_INTEGRITY' | 'APPROVAL_STALE' | 'APPROVAL_REQUIRED' | 'APPROVAL_UNSETTLED' | 'APPROVAL_SURFACE_RESTRICTED'
    | 'AI_AUTHORITY_NON_DELEGABLE' | 'APPROVAL_ATTENDED_REQUIRED' | 'APPROVAL_ASSURANCE_INSUFFICIENT') { super(code); this.name = 'ApprovalError'; }
}
