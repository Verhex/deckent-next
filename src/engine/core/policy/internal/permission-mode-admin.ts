import { CodedError, ErrorRegistry } from '#platform/index.js';
import { createHash, randomUUID } from 'node:crypto';
import { asPolicy, AUDIT_EVENT_SCHEMA_VERSION, bindingsFileSchema, evaluatePolicy, PERMISSION_MODES, parsePermissionModeCommand, parsePermissionModeQuery, permissionModeView, policyResources,
  resolvePolicyBindings, withPrincipalPermissionMode, type AuditEvent, type PermissionMode, type PermissionModeChange, type PermissionModeView,
  type PolicyDecision, type VerifiedPrincipal } from '#domain/index.js';
import { PolicyAuthorizationError } from './authorize.js';
import { turnPermissionMode } from './permission-mode.js';
import { policyVerdictRefusal } from './verdict.js';
import { AuthorityChangeError, chainAuthorityRevision, governedPolicyDigest, type AuthorityDocumentStore } from './authority.js';

export class PermissionModeError extends CodedError {
  /** `mode` names the refused target for `PERMISSION_MODE_DENIED` (the message says which grant is missing). */
  constructor(override readonly code: 'PERMISSION_MODE_CONFLICT' | 'PERMISSION_MODE_UNSUPPORTED' | 'PERMISSION_MODE_INVALID' | 'PERMISSION_MODE_DENIED', readonly mode?: string) {
    super(code); this.name = 'PermissionModeError';
  }
}
/** One guarded read of the authority files: the policy document and — for a v2 policy — the raw bindings document (null for v1). */
export interface PermissionModeSnapshot { readonly policy: unknown; readonly bindings: unknown }
/**
 * The bindings file as a conditional, atomic write target (T-L4 slice 4c). `update` reads policy + bindings under the store's file
 * guards and, serialized with every other update of the same file, asks `work` what to write. A document to write replaces the file
 * atomically and only if both authority files — the bindings and the policy that authorized the change — are still exactly the ones
 * read; a replacement of either in between is `PERMISSION_MODE_CONFLICT` and nothing is written. `work` runs synchronously inside that window (it may record audit evidence; a throw writes nothing).
 */
export interface PermissionModeBindingsStore {
  update<T>(work: (snapshot: PermissionModeSnapshot) => { readonly write: unknown; readonly result: T }): Promise<T>;
}
/** Persists one sealed audit event before the change it records; throws (typically `AuditError`) when it cannot. */
export type PermissionModeAudit = (event: AuditEvent) => void;

/**
 * Whether a person's own mode move only narrows authority (the marked-terminal rule, owner beta.2.2): a mode no wider in the registry's order,
 * neither as stored nor as a turn reads it (a stored full-access runs standart, so full-access → full-auto would widen the turn), "ask for edits
 * too" not turned off, a pair different from the current one, and never a session full-access switch.
 */
function narrowsPermissionMode(before: Pick<PermissionModeView, 'mode' | 'askEdits'>,
  command: Pick<ReturnType<typeof parsePermissionModeCommand>, 'mode' | 'askEdits' | 'session'>): boolean {
  const askEdits = command.askEdits ?? before.askEdits;
  const wider = (next: PermissionMode, current: PermissionMode) => PERMISSION_MODES.indexOf(next) > PERMISSION_MODES.indexOf(current);
  return !command.session && !wider(command.mode, before.mode) && !wider(turnPermissionMode(command.mode), turnPermissionMode(before.mode))
    && !(before.askEdits && !askEdits) && !(command.mode === before.mode && askEdits === before.askEdits);
}
/** The marked-terminal pre-check over a read-only policy snapshot, before any write starts: the command parses, the policy has modes, the revision
 * is the one read and the move narrows the caller's current mode. Anything unprovable is no proof (the write path checks again atomically). */
export function provesPermissionModeNarrowing(policy: unknown, principal: VerifiedPrincipal, input: unknown): boolean {
  try {
    const command = parsePermissionModeCommand(input), view = permissionModeView(asPolicy(policy), principal, command.scopeId);
    return view.supported && view.revision === command.expectedRevision && narrowsPermissionMode(view, command);
  } catch { return false; }
}
/** The caller's own mode in the queried scope over the request's trusted policy snapshot (the scope was admitted by the caller). */
export function inspectPermissionMode(policy: unknown, principal: VerifiedPrincipal, input: unknown): PermissionModeView {
  let query;
  try { query = parsePermissionModeQuery(input); } catch { throw new PermissionModeError('PERMISSION_MODE_INVALID'); }
  return permissionModeView(asPolicy(policy), principal, query.scopeId);
}
/**
 * A person sets their own terminal permission mode in one scope (T-L4 slice 4c, owner q7; MODES-3). The principal is the verified caller —
 * never an input — and only that exact issuer + subject's `modes` entries change. The change is conditional on the effective revision
 * (`policy+bindings`) the caller read, needs a company `permission-mode`/`set` grant for `full-auto` or `full-access` (the latter stored only
 * as the person's start mode; require-approval has no broker here: `POLICY_APPROVAL_UNSUPPORTED`); `standart` — the default — and the
 * "ask for edits too" preference need none (owner R4), and every decision is audited; an allowed change is recorded before the file is
 * replaced (no record, no change). A `session` full-access switch (FA-SESSION) is decided and audited the same way but writes nothing. Every write is bindings v3 (a v1/v2 file is upgraded on its first write; the authority writer archives
 * the document before and after). The mode itself grants nothing: lowering stays the decision function's, on company-eligible rules only.
 */
export class PermissionModeApplication {
  /** The store is the installation's one authority writer (POLICY-ADMIN P3: the same `updateAuthority` path `policy.administer` uses). */
  /** `beforeRecord` runs under the writer's lock after every check has passed, right before an accepted change's record (a marked terminal's
   * audit key is created only there, so a refused request creates nothing). */
  constructor(private readonly store: AuthorityDocumentStore, private readonly audit: PermissionModeAudit, private readonly now: () => number,
    private readonly beforeRecord?: () => Promise<void>, private readonly assertHeld?: () => Promise<void>) {}

  /** `narrowOnly`: the caller is a marked terminal (an AI-agent or CI launch marker at a real terminal), which may only make its own mode stricter. */
  async set(principal: VerifiedPrincipal, input: unknown, narrowOnly = false): Promise<PermissionModeChange> {
    let command;
    try { command = parsePermissionModeCommand(input); } catch { throw new PermissionModeError('PERMISSION_MODE_INVALID'); }
    try { return await this.write(principal, command, narrowOnly); }
    catch (error) { throw error instanceof AuthorityChangeError && error.code === 'POLICY_CONFLICT' ? new PermissionModeError('PERMISSION_MODE_CONFLICT') : error; }
  }

  private write(principal: VerifiedPrincipal, command: ReturnType<typeof parsePermissionModeCommand>, narrowOnly: boolean): Promise<PermissionModeChange> {
    const actor = { issuer: principal.issuer, subject: principal.subject };
    return this.store.updateAuthority<PermissionModeChange>(snapshot => {
      const policy = snapshot.bindings === null ? asPolicy(snapshot.policy) : resolvePolicyBindings(snapshot.policy, snapshot.bindings);
      if (policy.revision !== command.expectedRevision) throw new PermissionModeError('PERMISSION_MODE_CONFLICT');
      if (policy.schemaVersion === 1) throw new PermissionModeError('PERMISSION_MODE_UNSUPPORTED');
      const bindings = bindingsFileSchema.parse(snapshot.bindings);
      const before = permissionModeView(policy, principal, command.scopeId);
      const askEdits = command.askEdits ?? before.askEdits;
      // A marked terminal moves only to a stricter pair, judged again on this snapshot (the caller proved it read-only before any write began).
      if (narrowOnly && !narrowsPermissionMode(before, command)) throw ErrorRegistry.createError('AUTHORITY_WITNESS_REQUIRED', { params: { operation: 'setPermissionMode' } });
      const evaluated = evaluatePolicy(policy, { principal, scopeId: command.scopeId, action: policyResources.permissionMode.actions[0],
        resource: { kind: policyResources.permissionMode.kind, id: command.mode } });
      // Owner R4 (2026-09-27), MODES-3: `standart` — the most restrictive mode, the absence of an entry — and the edits preference need no set
      // grant, and a company deny cannot keep a person in a relaxed mode. The scope boundary still holds. Audited as `allow` with no rule id: a
      // grant always names its rule, so a null rule records that no grant was required.
      const decision: Pick<PolicyDecision, 'decision' | 'ruleId'> = command.mode === 'standart' && evaluated.reason !== 'SCOPE' ? { decision: 'allow' } : evaluated;
      const record = (after: string | null, digests?: { readonly policyDigestBefore: string | undefined; readonly policyDigest: string | undefined }) => this.audit({ schemaVersion: AUDIT_EVENT_SCHEMA_VERSION, eventId: randomUUID(), scopeId: command.scopeId,
        principal: actor, policyRevision: policy.revision, atMs: this.now(), subject: { kind: 'permission-mode-change', requested: command.mode, previous: before.mode,
          decision: { effect: decision.decision, ruleId: decision.ruleId ?? null }, bindingsRevision: { before: bindings.revision, after },
          askEdits: { requested: askEdits, previous: before.askEdits }, ...(digests?.policyDigest ? { policyDigest: digests.policyDigest, ...(digests.policyDigestBefore ? { policyDigestBefore: digests.policyDigestBefore } : {}) } : {}) } });
      // FA-SESSION (owner 2026-10-07): full access for this terminal session only is the same grant decision, recorded as its own kind; nothing
      // is written, so the stored mode — the next launch's — stays the person's last normal one.
      const session = command.session ? (() => {
        const sessionId = command.session.sessionId;
        return () => this.audit({ schemaVersion: AUDIT_EVENT_SCHEMA_VERSION, eventId: randomUUID(), scopeId: command.scopeId, principal: actor,
          policyRevision: policy.revision, atMs: this.now(), subject: { kind: 'permission-mode-session', requested: 'full-access', stored: before.mode, sessionId,
            decision: { effect: decision.decision, ruleId: decision.ruleId ?? null }, bindingsRevision: bindings.revision } });
      })() : null;
      if (decision.decision !== 'allow') {
        // A refusal is recorded when possible; an unrecordable refusal is still a refusal.
        try { if (session) session(); else record(null); } catch { /* refused either way */ }
        // A refused mode is its own typed answer (which mode, which grant is missing), not the generic denial.
        const refusal = policyVerdictRefusal(decision.decision, { deny: 'PERMISSION_MODE_DENIED' });
        throw refusal === 'POLICY_APPROVAL_UNSUPPORTED' ? new PolicyAuthorizationError(refusal) : new PermissionModeError('PERMISSION_MODE_DENIED', command.mode);
      }
      if (session) {
        // No record, no switch: the event is durable before the service answers.
        session();
        return { write: null, result: Object.freeze({ ...before, previous: before.mode, changed: false }) };
      }
      const modes = withPrincipalPermissionMode(bindings, actor, command.scopeId, command.mode, askEdits,
        `m-${createHash('sha256').update(`permission-mode-entry:1\0${actor.issuer}\0${actor.subject}\0${command.mode}`).digest('hex').slice(0, 16)}`);
      if (modes === null) {
        record(null);
        return { write: null, result: Object.freeze({ ...before, previous: before.mode, changed: false }) };
      }
      // The new revision chains the previous one, so returning to earlier content never reuses a revision (no ABA for a stale writer).
      const body = { bindings: bindings.bindings, modes };
      const next = bindingsFileSchema.parse({ schemaVersion: 3, revision: chainAuthorityRevision('permission-mode-bindings:1', 'm', bindings.revision, body), ...body });
      const after = permissionModeView(resolvePolicyBindings(snapshot.policy, next), principal, command.scopeId);
      // No record, no change: the audit event is durable before the file is replaced.
      return { write: { ...(this.assertHeld ? { assertHeld: this.assertHeld } : {}), beforePublish: async () => { await this.beforeRecord?.(); record(next.revision, { policyDigestBefore: governedPolicyDigest(snapshot.policy, snapshot.bindings), policyDigest: governedPolicyDigest(snapshot.policy, next) }); }, policy: null, bindings: next, order: 'policy-first' as const }, result: Object.freeze({ ...after, previous: before.mode, changed: true }) };
    });
  }
}
