import { CodedError, ErrorRegistry } from '#platform/index.js';
import { createHash } from 'node:crypto';
import { encodeEffectBinding, describeOperationInput, effectCommandSchema, effectIntentSchema, effectProducerSchema, effectStatementSchema, encodeCommandProjection, EffectError, settleEffect, markEffectUnknown, resendEffect, refuseEffect, declareEffect, assertCompensation,
  evaluatePolicy, policyResources, isEffectOpen, installationIdSchema, projectIdSchema, type EffectCommand, type EffectDeclaration, type EffectStatement, type EffectTargetAnswer, type EffectIntentApproval, type EffectRecord, type EffectTargetRef, type OperationDescriptor, type OperationRef,
  type OperationInspection, type EffectProducer, type VerifiedPrincipal } from '#domain/index.js';
import type { TrustedClock } from '#platform/index.js';
import { authenticateSession, assertSessionActive, type SessionVerifier, type SessionAuthority } from '#engine/core/authentication/index.js';
import type { AuditStore } from '#engine/core/audit/index.js';
import type { RunBoundDispatchStore } from '#engine/core/dispatch/index.js';
import { PolicyAuthorizationError, type PolicySource } from '#engine/core/policy/index.js';

/** Versioned operation catalog (registry/config data). */
export interface OperationCatalog { resolve(operation: OperationRef): Promise<OperationDescriptor | null> }
/** BeUser (lead 2026-10-28): the approval broker's `describe` for catalog operations: the input's fields under the catalog's labels (presentation only). */
export const operationInputDescriber = (catalog: OperationCatalog, redact: (text: string) => string, sensitive: (key: string) => boolean, more: (count: number) => string) =>
  async (command: EffectCommand, budget: number) => describeOperationInput(command.input, (await catalog.resolve(command.operation))?.inputLabels, redact, sensitive, budget, more);
/** Failure classes a target reports: the precondition no longer holds (412-like), the request was refused before any effect,
 * or the outcome is unknown (transport/timeout/5xx after sending). */
export class EffectTargetError extends CodedError {
  constructor(override readonly code: 'EFFECT_TARGET_PRECONDITION' | 'EFFECT_TARGET_REJECTED' | 'EFFECT_TARGET_UNKNOWN', options?: ErrorOptions & { readonly nothingApplied?: true }) {
    super(code, options); this.name = 'EffectTargetError'; this.nothingApplied = options?.nothingApplied === true;
  }
  /** Stated only by a refusal made before the first change (a new folder included); a refusal code alone never proves it. */
  readonly nothingApplied: boolean;
  static provesNothingApplied(error: unknown): boolean {
    // An earlier unknown attempt of the same command may have applied something: its outcome is not this refusal's to prove.
    return error instanceof EffectError && error.code !== 'EFFECT_OUTCOME_UNKNOWN' && error.cause instanceof EffectTargetError && error.cause.nothingApplied;
  }
  /** The application wraps these failures after saving the refusal or unknown state. */
  static isRecordedFailure(error: unknown): error is EffectError {
    return error instanceof EffectError && error.cause instanceof EffectTargetError
      && ((error.code === 'EFFECT_REJECTED' && error.cause.code === 'EFFECT_TARGET_REJECTED')
        || (error.code === 'EFFECT_OUTCOME_UNKNOWN' && error.cause.code === 'EFFECT_TARGET_UNKNOWN'));
  }
}
export interface EffectApplyRequest {
  readonly target: EffectTargetRef; readonly operation: OperationRef; readonly idempotencyKey: string;
  readonly expectedVersion: string | null; readonly input: unknown;
}
/** One external system addressed through the effect contract (generic HTTP record service, an ERP adapter, ...). */
export interface EffectTarget {
  readonly kind: string;
  /** Stable identity of the physical service this target addresses (e.g. its normalized endpoint). One kind maps to one
   * identity per installation (validated in config); an unsettled intent is only ever resumed against the same identity. */
  identity(): string;
  observe(target: EffectTargetRef): Promise<{ readonly version: string | null }>;
  /** Conditional, idempotent write. Resolves with the record version after the effect, or throws EffectTargetError. */
  apply(request: EffectApplyRequest): Promise<{ readonly version: string | null }>;
  /** False: this target offers no lookup, so `lookup` answers null without asking it. Absent: it is asked. */
  readonly answersLookup?: boolean;
  /** The target's own idempotency record for the key: applied (with version), absent, or null when the target cannot tell. */
  lookup(target: EffectTargetRef, idempotencyKey: string): Promise<{ readonly status: 'applied'; readonly version: string | null } | { readonly status: 'absent' } | null>;
}
/** `requiresInstallationKey` (KC-R4, code-owned: the adapter registry sets it on configured catalog targets): a new effect is keyed by the
 * verified installation + project pair, and a write without that pair is refused before approval or any target I/O. */
export interface EffectTargets { resolve(kind: string): EffectTarget | null; readonly requiresInstallationKey?: true }
/** KC-R4: the verified pair of the context that supplies this application's ledger, policy and principal (trusted composition data, never the
 * command). `admit` runs once the operation policy permitted the request, before any approval or target I/O (project eligibility and its
 * one-time enrollment); `revalidate` runs before the first claim and before the external write (the admitted context still holds). */
export interface EffectInstallation { readonly pair: Readonly<{ installationId: string; projectId: string }> | null; admit?(): Promise<void>; revalidate?(): Promise<void> }
export interface EffectStore {
  loadEffect(scopeId: string, commandId: string): Promise<EffectRecord | null>;
  /** Records the intent before any effect: the scoped idempotency key maps to one command, and a target with a claimed or unknown
   * intent is busy (EFFECT_TARGET_BUSY) — uncertain effects are reconciled before new ones on the same record. */
  claimEffect(intent: EffectRecord['intent']): Promise<EffectRecord>;
  /** Replaces `previous` with `next` only if the stored record still equals `previous` (compare-and-swap). */
  saveEffect(previous: EffectRecord, next: EffectRecord): Promise<EffectRecord>;
  /** `saveEffect` of a person's close and its audit record in one transaction; a store that cannot do both has no declarations. */
  closeDeclared?(previous: EffectRecord, next: EffectRecord, audit: (store: AuditStore) => void): Promise<EffectRecord>;
}
/** Excludes every process that may write to, settle or close an effect on one target record. Waits for a bounded time, then refuses `EFFECT_TARGET_BUSY`;
 * a holder that dies frees it. Mandatory for configured targets: without it a resend could still write after a person closed the command. */
export interface EffectTargetCustody { hold<T>(target: EffectTargetRef, work: () => Promise<T>): Promise<T> }
/** What a person's card is asked about: their statement, the uncertain record it closes and what the target answered (or cannot answer) just now. */
export interface EffectDeclarationAsk { readonly statement: EffectStatement; readonly record: EffectRecord; readonly descriptor: OperationDescriptor; readonly principal: VerifiedPrincipal;
  readonly location: Readonly<{ installationId: string; projectId: string }>; readonly answer: EffectTargetAnswer }
/** Finds or opens the card. An admitted one also names the audit record its close must be stored with. */
export interface EffectDeclarationGate {
  admit(ask: EffectDeclarationAsk): Promise<Readonly<{ pending: EffectApprovalPendingRequest }> | Readonly<{ approvalId: string; closed(record: EffectRecord): (store: AuditStore) => void }>>;
}
type Decision = 'allow' | 'require-approval';
/** Operation-resource authorization that keeps `require-approval` distinct from denial (the approval gate decides what it means). */
export class OperationPolicyAuthorization {
  constructor(private readonly source: PolicySource) {}
  async authorize(action: typeof policyResources.operation.actions[number], scopeId: string, operation: OperationRef, principal: VerifiedPrincipal): Promise<Decision> {
    let decision;
    try { decision = evaluatePolicy(await this.source.load(), { principal, action, scopeId, resource: { kind: policyResources.operation.kind, id: operation.id } }); }
    catch { throw new PolicyAuthorizationError('POLICY_UNAVAILABLE'); }
    if (decision.decision === 'deny') throw new PolicyAuthorizationError('POLICY_DENIED');
    return decision.decision;
  }
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). The open approval request a pending outcome reports: enough for a surface to decide it and resubmit the same command. */
export type EffectApprovalPendingRequest = Readonly<{ approvalId: string; revision: number; expiresAt: number; summary: string }>;
/** What the gate asks against (C12 G2): the command's stored record (null before the first claim), the descriptor + endpoint binding the
 * intent pins, and the canonical input digest the intent records. A terminal record is replayed, never re-approved. */
export interface EffectApprovalContext { readonly record: EffectRecord | null; readonly targetBinding: string; readonly inputDigest: string;
  /** KC-R4, configured targets only: the pair and the exact wire key the claim pins (`stored`: the version of an existing record's key). */
  readonly key?: Readonly<{ installationId: string; projectId: string; wireKey: string; stored: 'v1' | 'v2' | null }> }
export type EffectAdmission = { readonly approval: EffectIntentApproval } | { readonly pending: EffectApprovalPendingRequest };
/**
 * Approval gate. Admits (void, or the approval reference the intent will carry), reports the open request as `pending` (nothing is
 * sent and no intent is claimed), or throws a typed refusal. Catalog operations use the operation broker; agent edits/shell use the
 * durable agent-tool-call record of exactly the executed call (C12 G3) — neither admits from in-memory turn state.
 */
export interface EffectApprovalGate {
  admit(descriptor: OperationDescriptor, decision: Decision, command: EffectCommand, principal: VerifiedPrincipal, context: EffectApprovalContext): Promise<EffectAdmission | void>;
}
/** Gate without any operation approval workflow: a required approval stops before the effect (kept for compositions without a broker). */
export const refuseRequiredApproval: EffectApprovalGate = {
  async admit(descriptor, decision) { if (descriptor.approval === 'required' || decision === 'require-approval') throw new EffectError('EFFECT_APPROVAL_REQUIRED'); },
};
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Settled outcome (contract v1, unchanged byte for byte on every surface). */
export type EffectResult = Readonly<{ schemaVersion: 1; status: 'settled'; commandId: string; scopeId: string; operation: OperationRef; target: EffectTargetRef;
  sequence: number; version: string | null; compensates: string | null; evidence: 'idempotency-record' | 'fence' }>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Pending outcome (contract v2, C12 G2): the command needs a decision on `approval`; nothing was sent and no intent exists for it. The
 * same command (same `commandId`, same input) is resubmitted after an `allow`; a deny or an unused allow is a typed refusal. */
export type EffectApprovalPending = Readonly<{ schemaVersion: 2; status: 'approval-pending'; commandId: string; scopeId: string; operation: OperationRef;
  target: EffectTargetRef; approval: EffectApprovalPendingRequest }>;
/** Declared outcome (contract v3): a person closed this command's unknown effect. Not a success: whether the effect exists is their answer, not evidence. */
export type EffectDeclared = Readonly<{ schemaVersion: 3; status: 'declared'; commandId: string; scopeId: string; operation: OperationRef; target: EffectTargetRef;
  sequence: number; declaration: Readonly<Pick<EffectDeclaration, 'outcome' | 'declaredAt'>> }>;
export type EffectOutcome = EffectResult | EffectApprovalPending | EffectDeclared;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const scopedKeyHash = (command: EffectCommand) => digest(`${command.scopeId}\0${command.idempotencyKey}`);
/** The digest an effect intent pins for its canonical input (`submit` below): a reader can match an audited change to the input that made it. */
export const effectInputDigest = (input: unknown) => digest(encodeCommandProjection('effect-input', input ?? null));
export const effectWireKey = (command: EffectCommand) => digest(['effect-key:1', command.scopeId, command.target.kind, command.target.id,
  `${command.operation.id}@${command.operation.version}`, command.idempotencyKey].join('\0'));
/** KC-R4: a configured catalog effect's first claim adds the installation and project namespace; the caller's deduplication contract and the input stay out. */
const effectWireKeyV2 = (command: EffectCommand, pair: NonNullable<EffectInstallation['pair']>) => digest(['effect-key:2', pair.installationId, pair.projectId, command.scopeId,
  command.target.kind, command.target.id, `${command.operation.id}@${command.operation.version}`, command.idempotencyKey].join('\0'));
const verifiedPair = (pair: EffectInstallation['pair'] | undefined) => {
  if (!pair || !installationIdSchema.safeParse(pair.installationId).success) throw ErrorRegistry.createError('INSTALLATION_IDENTITY_UNAVAILABLE');
  if (!projectIdSchema.safeParse(pair.projectId).success) throw ErrorRegistry.createError('PROJECT_IDENTITY_UNAVAILABLE');
  return Object.freeze({ installationId: pair.installationId, projectId: pair.projectId });
};
/**
 * S6R-4 (lead note on the S6R design re-audit): the one derivation of a task-scoped idempotency key — from the task, the operation and the target
 * only, never the Attempt — for an operation whose catalog entry declares `idempotencyScope: 'task'`. A new Attempt of a continued task produces the
 * same key, so its repeat of settled work maps to the one existing intent (the ledger refuses a second record; the target dedups by the wire key).
 */
export const taskScopedIdempotencyKey = (taskId: string, operation: OperationRef, target: EffectTargetRef) =>
  digest(['effect-task-key:1', taskId, target.kind, target.id, `${operation.id}@${operation.version}`].join('\0'));
/** Unwinds `run` at the gate with the pending outcome (an outcome, never surfaced as an error). */
class PendingSignal { constructor(readonly outcome: EffectApprovalPending) {} }

interface InspectionPorts {
  readonly store: Pick<EffectStore, 'loadEffect'>;
  readonly sessions: SessionVerifier & SessionAuthority;
  readonly authorization: OperationPolicyAuthorization;
  readonly clock: TrustedClock;
}

async function authorizedRecord(ports: InspectionPorts, scopeId: string, commandId: string, credential?: unknown) {
  const verified = await authenticateSession(ports.sessions, ports.sessions, ports.clock, credential, scopeId);
  const record = await ports.store.loadEffect(scopeId, commandId);
  if (!record) return null;
  const command = record.intent.command;
  if (command.scopeId !== scopeId || command.commandId !== commandId) throw new EffectError('EFFECT_CORRUPT');
  // The broker admits execution and compensation only. An earlier approval of the effect never authorizes a read.
  const decision = await ports.authorization.authorize('inspect', scopeId, command.operation, verified.principal);
  if (decision !== 'allow') throw new PolicyAuthorizationError('POLICY_APPROVAL_UNSUPPORTED');
  return { record, session: verified.session };
}

/** Inspection only. An absent command and an unreadable one share the same external refusal. KC-R4: the record is addressed by its stored key, the
 * frozen v1 derivation or v2 for the verified pair of the reading context; `verifyReference` gets that key when it is v2 (approval D2), else none (D1). */
export async function inspectMaskedOperation(ports: InspectionPorts & { readonly store: RunBoundDispatchStore }, scopeId: string, commandId: string,
  pair: EffectInstallation['pair'], verifyReference: (intent: EffectRecord['intent'], key: EffectApprovalContext['key']) => void): Promise<OperationInspection> {
  const found = await authorizedRecord(ports, scopeId, commandId);
  if (!found) throw new EffectError('EFFECT_INVALID');
  const { intent, state, evidence } = found.record;
  const { command, descriptor, producer } = intent, { id, version } = command.operation, verified = verifiedPair(pair);
  const v2 = intent.wireKey !== effectWireKey(command) && intent.wireKey === effectWireKeyV2(command, verified);
  if (!producer || (producer.kind === 'attempt' && producer.identity.scopeId !== scopeId)
    || descriptor.operation.id !== id || descriptor.operation.version !== version || descriptor.targetKind !== command.target.kind
    || intent.inputDigest !== effectInputDigest(command.input) || (intent.wireKey !== effectWireKey(command) && !v2)
    || intent.idempotencyKeyHash !== scopedKeyHash(command)) throw new EffectError('EFFECT_CORRUPT');
  if (producer.kind === 'attempt' && !await ports.store.loadBoundDispatch(producer.identity)) throw new EffectError('EFFECT_CORRUPT');
  verifyReference(intent, v2 ? { ...verified, wireKey: intent.wireKey!, stored: 'v2' } : undefined);
  await assertSessionActive(found.session, ports.sessions, ports.clock);
  return Object.freeze({ schemaVersion: 1, record: Object.freeze({ scopeId, commandId, operation: Object.freeze({ id, version }), state,
    evidence: evidence && Object.freeze({ kind: evidence.kind, observedAt: evidence.observedAt }) }) });
}

/** Executes catalog operations against external targets through one contract: approval before intent, intent before effect, conditional
 * write, idempotency, re-authorization and live session right before the effect, evidence-based settlement, typed unknown without blind
 * retry, and compensation as a new operation. Nothing here is specific to Git or to one ERP. */
export class EffectApplication {
  private readonly producer: EffectProducer;
  constructor(private readonly catalog: OperationCatalog, private readonly targets: EffectTargets, private readonly store: EffectStore,
    private readonly approvals: EffectApprovalGate, private readonly sessions: SessionVerifier & SessionAuthority,
    private readonly authorization: OperationPolicyAuthorization, private readonly clock: TrustedClock,
    /** `surface`: the producer's surface class (POLICY-ADMIN I5-i); absent = a generic producer, which refuses `surface: 'authority'`
     * operations. `producer` (S6R-1, mandatory): the Attempt this composition executes for, or `principal` for a direct command; trusted
     * composition input, never read from the command. */
    private readonly options: { readonly surface?: 'authority'; readonly producer: EffectProducer; readonly installation?: EffectInstallation; readonly custody?: EffectTargetCustody }) {
    if (targets.requiresInstallationKey && !options.custody) throw new EffectError('EFFECT_INVALID');
    this.producer = effectProducerSchema.parse(options.producer);
  }

  /** Runs to settlement or throws; a pending approval is `EFFECT_APPROVAL_REQUIRED` here (callers that handle pending use `submit`). */
  async execute(input: unknown, credential?: unknown): Promise<EffectResult> { return this.settledOnly(await this.submit('execute', input, credential)); }
  async compensate(input: unknown, credential?: unknown): Promise<EffectResult> { return this.settledOnly(await this.submit('compensate', input, credential)); }
  /** Submits the command: settled, or approval-pending with the open request (nothing sent, no intent). */
  async submit(action: 'execute' | 'compensate', input: unknown, credential?: unknown): Promise<EffectOutcome> {
    const command = effectCommandSchema.parse(input);
    if ((command.compensates !== undefined) !== (action === 'compensate')) throw new EffectError('EFFECT_INVALID');
    try { return await this.run(command, action, credential); }
    catch (error) { if (error instanceof PendingSignal) return error.outcome; throw error; }
  }
  /**
   * Closes one uncertain write to a configured target by a person's statement. The target is only asked (`lookup`), never written: its own "applied" settles the
   * record with evidence instead. A claimed record becomes unknown first, so no card ever closes one directly. The card is asked for and used in separate calls;
   * the target is held only during each call. The same statement again returns the stored one; null means that this scope has no such command.
   */
  async declare(input: unknown, approvals: EffectDeclarationGate, credential?: unknown): Promise<EffectOutcome | null> {
    const statement = effectStatementSchema.parse(input), { scopeId, commandId, outcome, reason, artifact } = statement;
    const verified = await authenticateSession(this.sessions, this.sessions, this.clock, credential, scopeId);
    const first = await this.store.loadEffect(scopeId, commandId);
    if (!first) return null;
    const { command, wireKey, targetBinding } = first.intent, policy = () => this.authorization.authorize('declare', scopeId, command.operation, verified.principal);
    await policy();
    const ended = (record: EffectRecord) => {
      const stored = record.declaration;
      if (record.state === 'settled') return this.result(record);
      if (stored && stored.outcome === outcome && stored.reason === reason && stored.artifact.reference === artifact.reference && stored.artifact.digest === artifact.digest) return this.declared(record);
      throw new EffectError('EFFECT_NOT_DECLARABLE');
    };
    if (!isEffectOpen(first.state)) return ended(first);
    const { store } = this, descriptor = await this.catalog.resolve(command.operation), target = descriptor && this.targets.resolve(descriptor.targetKind);
    if (!descriptor || !target) throw new EffectError('EFFECT_OPERATION_UNKNOWN');
    if (!this.targets.requiresInstallationKey || !store.closeDeclared || descriptor.effectClass === 'read' || descriptor.surface === 'authority') throw new EffectError('EFFECT_NOT_DECLARABLE');
    const location = verifiedPair(this.options.installation?.pair);
    if (!wireKey || ![effectWireKey(command), effectWireKeyV2(command, location)].includes(wireKey) || targetBinding !== digest(encodeEffectBinding(descriptor, target.identity()))) throw new EffectError('EFFECT_TARGET_CHANGED');
    await this.options.installation?.admit?.();
    return this.hold(command.target, async () => {
      let record = await this.reload(first);
      if (!isEffectOpen(record.state)) return ended(record);
      const found = await this.lookup(target, record);
      if (found?.status === 'applied') return this.result(await this.save(record, settleEffect(record, this.evidence(found.version))));
      if (record.state === 'claimed') record = await this.save(record, this.unknown(record));
      const admission = await approvals.admit({ statement, record, descriptor, principal: verified.principal, location, answer: found?.status === 'absent' ? 'absent' : target.answersLookup === false ? 'unsupported' : 'unanswered' });
      if ('pending' in admission) return this.pending(command, admission.pending);
      await policy(); await this.options.installation?.revalidate?.(); await assertSessionActive(verified.session, this.sessions, this.clock);
      const closed = declareEffect(record, { schemaVersion: 1, outcome, reason, artifact, principal: verified.session.principalRef, approvalId: admission.approvalId, declaredAt: this.clock.sample().wallMs });
      return this.declared(await store.closeDeclared!(record, closed, admission.closed(closed)));
    });
  }
  async inspect(scopeId: string, commandId: string, credential?: unknown) {
    return (await authorizedRecord({ store: this.store, sessions: this.sessions, authorization: this.authorization, clock: this.clock },
      scopeId, commandId, credential))?.record ?? null;
  }
  private settledOnly(outcome: EffectOutcome): EffectResult {
    if (outcome.status === 'declared') throw new EffectError('EFFECT_OUTCOME_UNKNOWN');
    if (outcome.status !== 'settled') throw new EffectError('EFFECT_APPROVAL_REQUIRED');
    return outcome;
  }

  private async run(command: EffectCommand, action: 'execute' | 'compensate', credential?: unknown): Promise<EffectResult | EffectDeclared> {
    const verified = await authenticateSession(this.sessions, this.sessions, this.clock, credential, command.scopeId);
    const descriptor = await this.catalog.resolve(command.operation);
    // Before the target, policy, approval or ledger is touched: a generic producer never runs an authority operation, even if some
    // registry made a target of its kind reachable (default-closed; only the authority producer passes `surface: 'authority'`).
    if (descriptor?.surface === 'authority' && this.options.surface !== 'authority') throw new EffectError('OPERATION_SURFACE_RESTRICTED');
    const target = descriptor ? this.targets.resolve(descriptor.targetKind) : null;
    if (!descriptor || !target || descriptor.targetKind !== command.target.kind || target.kind !== descriptor.targetKind) throw new EffectError('EFFECT_OPERATION_UNKNOWN');
    const identity = target.identity();
    const current = digest(encodeEffectBinding(descriptor, identity));
    // Policy before any ledger access (no grant → POLICY_DENIED, never a conflict probe); the gate follows once the record is known.
    const policy = () => this.authorization.authorize(action, command.scopeId, command.operation, verified.principal);
    const decision = await policy();
    const keyed = this.targets.requiresInstallationKey === true, pair = keyed ? verifiedPair(this.options.installation?.pair) : null;
    if (keyed) await this.options.installation?.admit?.();
    const previous = await this.store.loadEffect(command.scopeId, command.commandId);
    // A recorded intent resumes only under the producer that claimed it (an older intent without one stays resumable by its actor).
    if (previous && (JSON.stringify(previous.intent.command) !== JSON.stringify(command) || JSON.stringify(previous.intent.actor) !== JSON.stringify(verified.session.principalRef)
      || (previous.intent.producer && JSON.stringify(previous.intent.producer) !== JSON.stringify(this.producer)))) {
      throw new EffectError('EFFECT_CONFLICT');
    }
    // KC-R4: an open record is addressed only by its stored key, which must be the frozen v1 derivation or v2 for this pair; never another version.
    const keys = { v1: effectWireKey(command), v2: pair && effectWireKeyV2(command, pair) }, namespaced = (record: EffectRecord) =>
      !keyed || record.intent.wireKey === effectWireKey(record.intent.command) || record.intent.wireKey === effectWireKeyV2(record.intent.command, pair!);
    if (previous && isEffectOpen(previous.state) && !namespaced(previous)) throw new EffectError('EFFECT_TARGET_CHANGED');
    const wireKey = previous?.intent.wireKey ?? keys.v2 ?? keys.v1;
    const key = pair ? { key: { ...pair, wireKey, stored: !previous ? null : wireKey === keys.v1 ? 'v1' as const : wireKey === keys.v2 ? 'v2' as const : null } } : {};
    // A new command fixes its canonical input before any approval is asked: the subject and the intent bind the same digest, and an input
    // the catalog refuses never opens a request. A recorded command keeps the digest its intent pinned (a terminal record replays as is).
    let inputDigest: string;
    if (previous) inputDigest = previous.intent.inputDigest;
    else {
      let encoded: string;
      try { encoded = encodeCommandProjection('effect-input', command.input ?? null); } catch { throw new EffectError('EFFECT_INVALID'); }
      if (Buffer.byteLength(encoded) > descriptor.inputMaxBytes) throw new EffectError('EFFECT_INVALID');
      inputDigest = digest(encoded); // = effectInputDigest(command.input)
    }
    // The approval gate: a pending approval ends the submission here (or before the effect, see `settle`); nothing is sent.
    const gate = async (decided: Decision, record: EffectRecord | null) => {
      const admission = await this.approvals.admit(descriptor, decided, command, verified.principal, { record, targetBinding: current, inputDigest, ...key });
      if (admission && 'pending' in admission) throw new PendingSignal(this.pending(command, admission.pending));
      return admission?.approval;
    };
    await gate(decision, previous);
    const revalidate = async () => { if (keyed) await this.options.installation?.revalidate?.(); };
    const settle = async (record: EffectRecord) => { await gate(await policy(), record); await revalidate(); await assertSessionActive(verified.session, this.sessions, this.clock); };
    if (action === 'compensate' && (!previous || isEffectOpen(previous.state))) {
      const original = await this.store.loadEffect(command.scopeId, command.compensates!);
      if (!original) throw new EffectError('EFFECT_NOT_COMPENSABLE');
      assertCompensation(original, command);
      // The reverse operation has its own descriptor. Rebind the original's stored descriptor to this endpoint
      // before observing, looking up or writing, including for open compensations claimed by older versions.
      if (original.intent.targetBinding !== digest(encodeEffectBinding(original.intent.descriptor, identity)) || !namespaced(original)) throw new EffectError('EFFECT_TARGET_CHANGED');
    }
    if (previous) return isEffectOpen(previous.state) ? this.hold(command.target, async () => this.resume(await this.reload(previous), target, settle, current)) : this.resume(previous, target, settle, current);
    if (descriptor.precondition === 'record-version') {
      if (command.expectedVersion === null) throw new EffectError('EFFECT_INVALID');
      // A stale decision is refused before any intent: the target changed since the caller read it.
      let observed;
      try { observed = await target.observe(command.target); } catch (error) { throw new EffectError('EFFECT_TARGET_UNAVAILABLE', { cause: error }); }
      if (observed.version !== command.expectedVersion) throw new EffectError('EFFECT_PRECONDITION_CHANGED', { cause: new EffectTargetError('EFFECT_TARGET_PRECONDITION', { nothingApplied: true }) });
    }
    // Approval → intent → effect (owner Q1). The gate is asked again right before the first claim (Astra 2128): the admission window is
    // measured at the claim, after the target observation, so an allow that expired meanwhile claims nothing and sends nothing. The
    // claim carries the approval it consumed; every later pass of this command verifies that record, not a window.
    return this.hold(command.target, async () => {
      const approval = await gate(await policy(), null);
      await revalidate();
      const intent = effectIntentSchema.parse({ schemaVersion: 1, command, descriptor, actor: verified.session.principalRef,
        idempotencyKeyHash: scopedKeyHash(command), inputDigest, wireKey, targetBinding: current,
        ...(approval ? { approval } : {}), producer: this.producer });
      // The claim rule returns an existing exact intent: only a fresh claim applies. One another process recorded meanwhile may already be sent, so it is asked about first.
      const raced = await this.store.loadEffect(command.scopeId, command.commandId);
      const claimed = await this.store.claimEffect(intent).catch(error => this.busy(error, command.scopeId, verified.principal));
      return claimed.state === 'claimed' && !raced ? this.apply(claimed, target, settle) : this.resume(claimed, target, settle, current);
    });
  }
  private hold<T>(target: EffectTargetRef, work: () => Promise<T>): Promise<T> { return this.options.custody ? this.options.custody.hold(target, work) : work(); }
  /** The record as it is once the target is held: another pass may have settled or closed it while this one waited. */
  private async reload(record: EffectRecord): Promise<EffectRecord> {
    const now = await this.store.loadEffect(record.intent.command.scopeId, record.intent.command.commandId);
    if (!now || JSON.stringify(now.intent) !== JSON.stringify(record.intent)) throw new EffectError('EFFECT_CONFLICT');
    return now;
  }

  /** A busy refusal names the earlier command only to someone who may inspect that operation; everyone else gets the refusal alone. */
  private async busy(error: unknown, scopeId: string, principal: VerifiedPrincipal): Promise<never> {
    if (!(error instanceof EffectError) || error.code !== 'EFFECT_TARGET_BUSY' || typeof error.params?.['earlier'] !== 'string') throw error;
    const earlier = await this.store.loadEffect(scopeId, error.params['earlier']).catch(() => null);
    const shown = earlier && await this.authorization.authorize('inspect', scopeId, earlier.intent.command.operation, principal).then(decision => decision === 'allow', () => false);
    throw shown ? error : new EffectError('EFFECT_TARGET_BUSY');
  }

  /** Crash/replay settlement from target evidence: applied → settle; absent → the idempotent write is (re)sent; the target cannot tell →
   * unknown, never a blind retry. Terminal records replay their outcome. */
  private async resume(record: EffectRecord, target: EffectTarget, settle: (record: EffectRecord) => Promise<void>, current: string): Promise<EffectResult | EffectDeclared> {
    if (record.state === 'settled') return this.result(record);
    if (record.state === 'declared') return this.declared(record);
    if (record.state === 'refused') throw new EffectError(record.refusal!);
    // Never redirect an unsettled effect: a changed descriptor/endpoint (or an older intent without a pinned binding and
    // namespaced key) stops before any send or lookup and is left for operator recovery.
    if (!record.intent.wireKey || record.intent.targetBinding !== current) throw new EffectError('EFFECT_TARGET_CHANGED');
    const found = await this.lookup(target, record);
    if (found?.status === 'applied') return this.result(await this.save(record, settleEffect(record, this.evidence(found.version))));
    // Only an explicit absence reaches the ordinary send with the recorded key; anything else (null, malformed) stays unknown.
    if (found?.status !== 'absent') {
      if (record.state !== 'unknown') await this.save(record, this.unknown(record));
      throw new EffectError('EFFECT_OUTCOME_UNKNOWN');
    }
    return this.apply(record, target, settle);
  }

  private async apply(claimed: EffectRecord, target: EffectTarget, settle: (record: EffectRecord) => Promise<void>): Promise<EffectResult> {
    let record = claimed; const { command } = record.intent;
    try { await settle(record); }
    catch (error) {
      // The grant that admitted this claimed command is gone before anything was sent: a terminal refusal, so the claimed intent never
      // keeps its target record busy (an unknown record might already have an effect and is never refused here).
      if (error instanceof PolicyAuthorizationError && error.code === 'POLICY_DENIED' && record.state === 'claimed') await this.save(record, refuseEffect(record, 'EFFECT_REJECTED'));
      throw error;
    }
    // Stored before the send: whatever a person was shown or answered about the earlier uncertainty no longer closes this record.
    // Storing it can wait for the ledger, so the permission and the session are read again: they are the last thing before the write.
    if (record.state === 'unknown') { record = await this.save(record, resendEffect(record)); await settle(record); }
    try {
      const applied = await target.apply({ target: command.target, operation: command.operation, idempotencyKey: record.intent.wireKey!,
        expectedVersion: command.expectedVersion, input: command.input ?? null });
      return this.result(await this.save(record, settleEffect(record, this.evidence(applied.version))));
    } catch (error) {
      if (!(error instanceof EffectTargetError)) throw error;
      if (error.code !== 'EFFECT_TARGET_UNKNOWN' && record.state === 'claimed') {
        const refusal = error.code === 'EFFECT_TARGET_PRECONDITION' ? 'EFFECT_PRECONDITION_CHANGED' : 'EFFECT_REJECTED';
        await this.save(record, refuseEffect(record, refusal));
        throw new EffectError(refusal, { cause: error });
      }
      // Sent but unconfirmed (or refused after an earlier unknown attempt): only the target's idempotency record decides.
      const found = await this.lookup(target, record);
      if (found?.status === 'applied') return this.result(await this.save(record, settleEffect(record, this.evidence(found.version))));
      if (record.state !== 'unknown') await this.save(record, this.unknown(record));
      throw new EffectError('EFFECT_OUTCOME_UNKNOWN', { cause: error });
    }
  }

  private async lookup(target: EffectTarget, record: EffectRecord) {
    try { return await target.lookup(record.intent.command.target, record.intent.wireKey!); } catch { return null; }
  }
  private unknown(record: EffectRecord) { return markEffectUnknown(record, this.clock.sample().wallMs); }
  private evidence(version: string | null) { return { kind: 'idempotency-record' as const, version, observedAt: this.clock.sample().wallMs }; }
  /** Compare-and-swap; a concurrent identical replay that lost the race returns the durable outcome the winner recorded. */
  private async save(previous: EffectRecord, next: EffectRecord) {
    try { return await this.store.saveEffect(previous, next); }
    catch (error) {
      if (!(error instanceof EffectError) || error.code !== 'EFFECT_CONFLICT' || next.state !== 'settled') throw error;
      const current = await this.store.loadEffect(previous.intent.command.scopeId, previous.intent.command.commandId);
      if (current?.state === 'settled' && JSON.stringify(current.intent) === JSON.stringify(previous.intent)) return current;
      throw error;
    }
  }
  private pending(command: EffectCommand, approval: EffectApprovalPendingRequest): EffectApprovalPending {
    return Object.freeze({ schemaVersion: 2, status: 'approval-pending', commandId: command.commandId, scopeId: command.scopeId, operation: command.operation,
      target: command.target, approval: Object.freeze({ ...approval }) });
  }
  private declared(record: EffectRecord): EffectDeclared {
    const { command } = record.intent, { outcome, declaredAt } = record.declaration!;
    return Object.freeze({ schemaVersion: 3, status: 'declared', commandId: command.commandId, scopeId: command.scopeId, operation: command.operation,
      target: command.target, sequence: record.sequence, declaration: Object.freeze({ outcome, declaredAt }) });
  }
  private result(record: EffectRecord): EffectResult {
    const { command } = record.intent;
    return Object.freeze({ schemaVersion: 1, status: 'settled', commandId: command.commandId, scopeId: command.scopeId, operation: command.operation,
      target: command.target, sequence: record.sequence, version: record.evidence!.version, compensates: command.compensates ?? null, evidence: record.evidence!.kind });
  }
}
