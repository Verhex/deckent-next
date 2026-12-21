import { type Policy, usablePolicyAdmins, auditSummaryVersion, encodeCommandProjection, POLICY_CHANGE_SUMMARY_MAX, AUTHORITY_DOCUMENT_TARGET_KIND, POLICY_ADMINISTER_OPERATION, POLICY_RECOVERY_CHANGE_KIND, STANDING_GRANT_KIND, STANDING_GRANTS_MAX, authorityDocuments, delegationWithin, isStandingGrantId,
  planPolicyChange, standingGrantChange, sessionPattern, standingGrantId, standingRevokeChange, type AuditEvent, type EffectCommand, type PolicyChange, type SessionCell, type StandingPattern,
  EffectError, type DelegationOptions, type VerifiedPrincipal } from '#domain/index.js';
import { CodedError, isCodedError, hasSecret, sha256, type KnownSecretSnapshot } from '#platform/index.js';
import type { AgentToolCallDecision, PolicySource } from '#engine/core/policy/index.js';
import type { EffectOutcome } from '#engine/core/effect/index.js';

/**
 * The standing-approval key of one agent call and whether this conversation already stands for it (`memory`), or null when the call's cell
 * or target cannot stand (static write floor, destructive shell, fetch, a secret-bearing command, an unsafe or oversized target). Self-source permits a session
 * answer only, through a separate key. The application service composition asks.
 */
export function standingCallKey(call: { readonly tool: string; readonly cell: string; readonly path: string | null; readonly command: string | null },
  memory?: { readonly sessions: SessionStanding; readonly session: string }, knownSecrets?: KnownSecretSnapshot): { readonly key: string; readonly cell: StandingCellName; readonly session: boolean; readonly pattern: string } | null {
  if (call.command !== null && hasSecret(call.command, knownSecrets)) return null;
  const found = sessionPattern(call);
  return found.ok ? { key: found.pattern.key, cell: found.pattern.cell, pattern: found.pattern.text, session: memory?.sessions.has(memory.session, found.pattern.key) ?? false } : null;
}

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Cells a session answer may lower; persisted grants remain restricted to the domain's StandingCell. */
export type StandingCellName = SessionCell;
/** Typed refusals of the standing-approval application (never a silent no-op: the card tells the person what was not saved). */
export class StandingApprovalError extends CodedError {
  constructor(override readonly code: 'STANDING_UNSUPPORTED' | 'STANDING_LIMIT' | 'STANDING_DELEGATION' | 'STANDING_NOT_FOUND' | 'STANDING_FINGERPRINT_MISMATCH' | 'STANDING_NOT_SETTLED', readonly detail: string | null = null) {
    super(code); this.name = 'StandingApprovalError';
  }
}

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). Opaque process-local custody for one pending remembered audit; only its SessionStanding owner can commit it. */
export interface SessionStandingBinding { valid(): boolean; close(): void }

/**
 * "This session" memory (owner 2026-09-28): one service-process map, never a file — a restarted service starts empty. The key names the
 * scope, the person and the client's conversation (`sessionId`; a turn without one is its own session), so a standing approval never
 * crosses persons, scopes or conversations. Bounded per session; the oldest pattern leaves first.
 */
export class SessionStanding {
  private readonly sessions = new Map<string, Set<string>>();
  private readonly pending = new Map<string, Set<SessionStandingBinding>>();
  private readonly bindings = new WeakMap<SessionStandingBinding, { readonly session: string; valid: boolean }>();
  constructor(private readonly perSession = STANDING_GRANTS_MAX, private readonly maxSessions = 256) {}
  static sessionKey(scopeId: string, principal: { readonly issuer: string; readonly subject: string }, conversation: string) {
    return sha256(`standing-session:1\0${scopeId}\0${principal.issuer}\0${principal.subject}\0${conversation}`);
  }
  remember(session: string, key: string) {
    let keys = this.sessions.get(session);
    if (!keys) {
      keys = new Set();
      this.sessions.set(session, keys);
      for (const oldest of this.sessions.keys()) { if (this.sessions.size <= this.maxSessions) break; this.forget(oldest); }
    }
    keys.delete(key); keys.add(key);
    for (const oldest of keys) { if (keys.size <= this.perSession) break; keys.delete(oldest); }
  }
  has(session: string, key: string) { return this.sessions.get(session)?.has(key) ?? false; }
  /** Active callbacks use the existing per-session/session-count bounds too; no historical generations or tombstones are retained. */
  bind(session: string): SessionStandingBinding | null {
    let pending = this.pending.get(session);
    if (!pending && this.pending.size >= this.maxSessions || pending && pending.size >= this.perSession) return null;
    if (!pending) { pending = new Set(); this.pending.set(session, pending); }
    const state = { session, valid: true }, bucket = pending;
    const binding: SessionStandingBinding = Object.freeze({ valid: () => state.valid, close: () => {
      state.valid = false; bucket.delete(binding);
      if (!bucket.size && this.pending.get(session) === bucket) this.pending.delete(session);
    } });
    this.bindings.set(binding, state); bucket.add(binding);
    return binding;
  }
  /** Final check + write is synchronous: forget/clear cannot interleave after validation. Foreign, closed and forged handles refuse. */
  rememberBound(binding: SessionStandingBinding, key: string): boolean {
    const state = this.bindings.get(binding);
    if (!state?.valid) return false;
    this.remember(state.session, key);
    return this.has(state.session, key);
  }
  forget(session: string) {
    for (const binding of this.pending.get(session) ?? []) binding.close();
    this.sessions.delete(session);
  }
  clear() { for (const session of this.pending.keys()) this.forget(session); this.sessions.clear(); }
}

/** One remembered audit, fenced by its active producer and the memory owner; a durable audit alone never confirms membership. */
export async function rememberSessionStanding(input: { readonly memory: SessionStanding; readonly session: string; readonly key: string;
  readonly cell: StandingCellName; readonly decision: AgentToolCallDecision; readonly valid: () => boolean;
  readonly revalidate: () => Promise<{ readonly cell: string | null; readonly key: string | null; readonly decision: AgentToolCallDecision | null }>;
  readonly audit: () => Promise<unknown>; readonly refused?: (reason: 'audit-unavailable' | 'policy-changed' | 'evicted') => void }): Promise<boolean> {
  if (!input.valid()) return false;
  const binding = input.memory.bind(input.session);
  if (!binding) { input.refused?.('evicted'); return false; }
  const current = async () => {
    const fresh = await input.revalidate();
    return binding.valid() && input.valid() && fresh.cell === input.cell && fresh.key === input.key && fresh.decision !== null
      && fresh.decision.decision !== 'deny' && JSON.stringify(fresh.decision) === JSON.stringify(input.decision);
  };
  try {
    if (!await current()) { input.refused?.('policy-changed'); return false; }
    try { await input.audit(); } catch { input.refused?.('audit-unavailable'); return false; }
    if (!await current()) { input.refused?.('policy-changed'); return false; }
    // Last await is over: the producer check and owner check + map write share one synchronous section.
    return input.valid() && input.memory.rememberBound(binding, input.key);
  } catch { input.refused?.('policy-changed'); return false; }
  finally { binding.close(); }
}

type Grant = Extract<Policy, { schemaVersion: 2 }>['grants'][number];
/** Only a size limit can be lifted by review. Check raw fields before quoting and never offer a partial view. */
export interface StandingGrantView { readonly reviewable?: true; readonly rule: Grant | null; readonly id: string; readonly key: string; readonly tool: string; readonly kind: 'command' | 'directory' | 'unknown'; readonly text: string }
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). What the card may offer for "in this project always": the person's own persisted grant, or why not. */
export type StandingOffer = { readonly available: true } | { readonly available: false; readonly reason: 'unsupported' | 'limit' | 'delegation' };

export interface PersistentStandingDependencies {
  /** The authority producer of `policy.administer@1` (`PolicyAdministrationApplication.submit`). */
  readonly administration: { submit(input: EffectCommand, credential?: unknown, options?: DelegationOptions): Promise<EffectOutcome> };
  /** Decides one pending operation approval `allow` as the person the card belongs to (the same session and channel as the card's decision). */
  readonly approve: (approval: { readonly approvalId: string; readonly revision: number }, commandId: string, reason: string) => Promise<unknown>;
  readonly policy: PolicySource;
  /** Snapshot of values already resolved for this operation; never a new backend lookup. */
  readonly knownSecrets?: KnownSecretSnapshot;
}
const inScope = (grant: Grant, scopeId: string) => grant.scopes === 'all' || grant.scopes.includes(scopeId);
const unsafe = (value: string, known?: KnownSecretSnapshot) => /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) || hasSecret(value, known);
function grantView(grant: Grant, known?: KnownSecretSnapshot, selected?: string, review = false): StandingGrantView {
  const values = [grant.id, ...[grant.actions, grant.scopes, grant.resource.ids].flat(),
    ...(grant.principals === 'all' ? [] : grant.principals.flatMap(person => [person.issuer, person.subject]))];
  const hidden = values.some(value => unsafe(value, known));
  if (hidden || (!review && JSON.stringify(grant).length > POLICY_CHANGE_SUMMARY_MAX)) return Object.freeze({
    id: unsafe(grant.id, known) ? '?' : grant.id, rule: null, ...(hidden ? {} : { reviewable: true as const }), key: '', tool: '?', kind: 'unknown', text: '' });
  const key = selected ?? (grant.resource.ids === 'all' ? '*' : grant.resource.ids[0]!);
  return Object.freeze({ id: grant.id, rule: grant, key, ...standingTarget(key) });
}
/** Decode one complete display key. Unknown formats stay literal. */
export function standingTarget(key: string): Pick<StandingGrantView, 'tool' | 'kind' | 'text'> {
  const match = /^v1:([^:]+):(command|directory):([\s\S]*)$/u.exec(key);
  return { tool: match?.[1] ?? '?', kind: (match?.[2] ?? 'unknown') as StandingGrantView['kind'], text: match?.[3] ?? key };
}
/** A v2 revision always contains '+'. The bounded removal version also binds every field of the selected rule. */
export function standingRevokeVersion(policy: Policy, id: string) {
  return `standing-v1:${sha256(encodeCommandProjection('standing-revoke:1', { revision: policy.revision, grant: policy.grants.find(rule => rule.id === id) ?? null }))}`;
}
export interface StandingReview { render(grant: StandingGrantView): string; ask(text: string, fingerprint: string): Promise<string> }
/** Own agent-tool-call grants use policy.administer@1, including separation of duties, delegation, audit and archive. */
export class PersistentStanding {
  constructor(private readonly deps: PersistentStandingDependencies) {}
  private async snapshot() {
    let policy;
    try { policy = await this.deps.policy.load(); } catch (error) { throw new StandingApprovalError('STANDING_UNSUPPORTED', error instanceof Error ? error.message : null); }
    // Role-based authority (policy v2 + bindings) is what the governed change and its bound are made of; a v1 policy has neither.
    if (policy.schemaVersion !== 2) throw new StandingApprovalError('STANDING_UNSUPPORTED', 'policy v1');
    return policy;
  }
  private mine(policy: Extract<Policy, { schemaVersion: 2 }>, principal: { readonly issuer: string; readonly subject: string }) {
    return policy.grants.filter(grant => grant.resource.kind === STANDING_GRANT_KIND && isStandingGrantId(grant.id) && grant.principals !== 'all'
      && grant.principals.length === 1 && grant.principals[0]!.issuer === principal.issuer && grant.principals[0]!.subject === principal.subject);
  }
  async list(scopeId: string, principal: { readonly issuer: string; readonly subject: string }): Promise<readonly StandingGrantView[]> {
    return Object.freeze(this.mine(await this.snapshot(), principal).filter(grant => inScope(grant, scopeId)).map(grant => grantView(grant, this.deps.knownSecrets)));
  }
  async shown(scopeId: string, principal: { readonly issuer: string; readonly subject: string }, id: string, render?: StandingReview['render'], expected?: string) {
    const snapshot = await this.snapshot(), expectedVersion = standingRevokeVersion(snapshot, id);
    if (expected !== undefined && expectedVersion !== expected) throw new EffectError('EFFECT_PRECONDITION_CHANGED');
    const found = this.mine(snapshot, principal).find(grant => grant.id === id && inScope(grant, scopeId));
    if (!found) return null;
    const expand = render && usablePolicyAdmins(snapshot, scopeId).some(admin => admin.issuer === principal.issuer && admin.subject === principal.subject);
    const grant = grantView(found, this.deps.knownSecrets, undefined, expand), text = render && grant.rule ? render(grant) : '';
    const fingerprint = text && sha256(`standing-review:1\0${expectedVersion}\0${text}`).slice(-8);
    return Object.freeze({ grant, expectedVersion, text, fingerprint, allow: found.effect === 'allow' });
  }
  /** Whether "always" can be offered for this pattern now: a policy that supports it, room for one more, and the person's own authority over it. */
  async offer(scopeId: string, principal: { readonly issuer: string; readonly subject: string }, pattern: StandingPattern): Promise<StandingOffer> {
    if (pattern.kind === 'command' && hasSecret(pattern.text, this.deps.knownSecrets)) return { available: false, reason: 'unsupported' };
    let policy;
    try { policy = await this.snapshot(); } catch { return { available: false, reason: 'unsupported' }; }
    if (this.mine(policy, principal).length >= STANDING_GRANTS_MAX) return { available: false, reason: 'limit' };
    try {
      const files = authorityDocuments(policy);
      const plan = planPolicyChange(files.policy, files.bindings, standingGrantChange({ id: standingGrantId('probe'), principal, scopeId, key: pattern.key }));
      return delegationWithin(policy, principal, plan.touched).ok ? { available: true } : { available: false, reason: 'delegation' };
    } catch { return { available: false, reason: 'unsupported' }; }
  }
  /** Persists one pattern as the person's own grant; an already persisted pattern is returned as it is (no second card, no second change). */
  async persist(input: { readonly scopeId: string; readonly principal: VerifiedPrincipal; readonly pattern: StandingPattern; readonly sourceApprovalId: string }): Promise<StandingGrantView> {
    const { scopeId, principal, pattern } = input;
    if (pattern.kind === 'command' && hasSecret(pattern.text, this.deps.knownSecrets)) throw new StandingApprovalError('STANDING_UNSUPPORTED', 'unsafe-target');
    const own = this.mine(await this.snapshot(), principal);
    const existing = own.find(grant => grant.resource.ids !== 'all' && grant.resource.ids.includes(pattern.key) && inScope(grant, scopeId));
    if (existing) return grantView(existing, this.deps.knownSecrets, pattern.key);
    if (own.length >= STANDING_GRANTS_MAX) throw new StandingApprovalError('STANDING_LIMIT');
    const id = standingGrantId(sha256(`standing-grant:1\0${scopeId}\0${principal.issuer}\0${principal.subject}\0${pattern.key}`).slice(0, 24));
    const change = standingGrantChange({ id, principal, scopeId, key: pattern.key });
    await this.apply({ scopeId, principal, change, tag: `persist:${id}`,
      reason: `Persisted from approval card ${input.sourceApprovalId}` });
    return grantView(change.changes[0]!.grant, this.deps.knownSecrets);
  }
  async revoke(input: { readonly scopeId: string; readonly principal: VerifiedPrincipal; readonly id: string; readonly reason: string; readonly expectedVersion: string;
    readonly review?: { render: StandingReview['render']; text: string; answer: string } }): Promise<void> {
    const { scopeId, principal, id, review } = input, current = await this.shown(scopeId, principal, id, review?.render, input.expectedVersion);
    if (!current) throw new StandingApprovalError('STANDING_NOT_FOUND');
    if (!current.grant.rule) throw new StandingApprovalError('STANDING_UNSUPPORTED', 'unsafe-target');
    if (review && (!current.text || current.text !== review.text)) throw new EffectError('EFFECT_PRECONDITION_CHANGED');
    if (review && current.fingerprint !== review.answer) throw new StandingApprovalError('STANDING_FINGERPRINT_MISMATCH');
    await this.apply({ scopeId, principal, change: standingRevokeChange(id), tag: `revoke:${id}`, reason: input.reason }, input.expectedVersion);
  }
  private async apply(input: { readonly scopeId: string; readonly principal: VerifiedPrincipal; readonly change: PolicyChange; readonly tag: string; readonly reason: string }, revision?: string) {
    try { await administerOwnPolicyChange(this.deps, { ...input, revision: revision ?? (await this.snapshot()).revision, kind: 'standing-change' }); }
    catch (error) {
      // The decider's authority is the bound (I3): a person cannot persist what their own rules do not hold.
      if (isCodedError(error, 'POLICY_DELEGATION_EXCEEDS')) throw new StandingApprovalError('STANDING_DELEGATION', (error as { detail?: string | null }).detail ?? null);
      if (isCodedError(error, 'NOT_SETTLED')) throw new StandingApprovalError('STANDING_NOT_SETTLED');
      throw error;
    }
  }
}

/** Reuse the person's card answer for the governed approval. The version binds both the command id and its precondition. */
export async function administerOwnPolicyChange(deps: Pick<PersistentStandingDependencies, 'administration' | 'approve'>, input: { readonly scopeId: string;
  readonly principal: { readonly issuer: string; readonly subject: string }; readonly change: PolicyChange; readonly tag: string; readonly reason: string; readonly revision: string;
  readonly kind: string }): Promise<void> {
  const options: DelegationOptions = input.kind === POLICY_RECOVERY_CHANGE_KIND ? { changeKind: POLICY_RECOVERY_CHANGE_KIND } : {}; // only the card's kind may raise (I2)
  const commandId = sha256(`${input.kind}:1\0${input.scopeId}\0${input.principal.issuer}\0${input.principal.subject}\0${input.tag}\0${input.revision}`);
  const command: EffectCommand = { schemaVersion: 1, commandId, scopeId: input.scopeId, operation: POLICY_ADMINISTER_OPERATION.operation,
    target: { kind: AUTHORITY_DOCUMENT_TARGET_KIND, id: 'installation' }, idempotencyKey: commandId, input: input.change, expectedVersion: input.revision };
  let outcome = await deps.administration.submit(command, undefined, options);
  if (outcome.status === 'approval-pending') {
    await deps.approve({ approvalId: outcome.approval.approvalId, revision: outcome.approval.revision }, `${commandId}-approve`, input.reason);
    outcome = await deps.administration.submit(command, undefined, options);
  }
  if (outcome.status !== 'settled') throw new CodedError('NOT_SETTLED');
}

type AuditedStanding = { readonly source: 'session' | 'grant'; readonly key: string; readonly grantId: string | null };
/**
 * The sealed-audit event of a standing approval at work (audit subject `standing-approval`): `remembered` is one per call position of the turn
 * that showed the card, `used` one per call position of the turn a standing approval lowered (the effect gate may be asked several times).
 */
export function standingApprovalAuditEvent(input: { readonly phase: 'remembered' | 'used'; readonly scopeId: string; readonly turnId: string;
  readonly execution: { readonly round: number; readonly index: number }; readonly callId: string; readonly principal: { readonly issuer: string; readonly subject: string };
  readonly revision: string; readonly atMs: number; readonly standing: AuditedStanding; readonly cell: StandingCellName; readonly approvalId: string | null;
  readonly tool: { readonly name: string; readonly version: number }; readonly argsDigest: string; readonly summary: Extract<AuditEvent['subject'], { kind: 'standing-approval' }>['summary'] }): AuditEvent {
  const { scopeId, turnId, execution, standing } = input;
  return { schemaVersion: auditSummaryVersion(input.summary), scopeId, principal: { issuer: input.principal.issuer, subject: input.principal.subject }, policyRevision: input.revision, atMs: input.atMs,
    eventId: sha256(`standing-${input.phase}:1\0${scopeId}\0${turnId}\0${execution.round}\0${execution.index}${input.phase === 'used' ? `\0${input.argsDigest}` : ''}`),
    subject: { kind: 'standing-approval', phase: input.phase, source: standing.source, grantId: standing.grantId, cell: input.cell, keyDigest: sha256(standing.key), approvalId: input.approvalId,
      tool: { name: input.tool.name, version: input.tool.version }, call: { turnId, round: execution.round, index: execution.index, callId: input.callId }, summary: input.summary } };
}
/** Whether a decision taken again at an effect admission is the standing approval the audit event recorded (same source, key, grant and revision). */
export const isAuditedStanding = (audited: AuditedStanding, revision: string, again: { readonly decision: string; readonly revision: string; readonly relaxation: unknown; readonly standing?: AuditedStanding }) =>
  again.decision === 'allow' && again.revision === revision && again.relaxation === null && again.standing?.source === audited.source && again.standing.key === audited.key && again.standing.grantId === audited.grantId;
