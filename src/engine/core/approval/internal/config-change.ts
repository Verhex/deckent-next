import { randomUUID } from 'node:crypto';
import { approvalRequestSchema, approvalSubject, configChangeSubjectConsistent, encodeCommandProjection, ApprovalError, type ApprovalActor, type ApprovalFacts,
  type ApprovalRecord, type ApprovalSubject } from '#domain/index.js';
import { sha256, type IntegrityAuthority, type TrustedClock } from '#platform/index.js';
import type { ApprovalStore } from './store.js';
import { admitDecided, expireDue, sealApproval, verifyApproval, witnessedPersonDecision } from './integrity.js';
import { minimumApprovalAssurance } from './assurance.js';

type ConfigChangeSubject = Extract<ApprovalSubject, { kind: 'config-change' }>;
/** Bind the command, value, preimage and selected global folder (path and identity). An older card (`:1`, or `:2` with the path alone) still reads, but its global change is asked again. */
export const configChangeApprovalActionDigest = (scopeId: string, subject: ConfigChangeSubject, requester: ApprovalActor, globalTarget?: ConfigChangeApprovalRequest['globalTarget']) =>
  sha256(encodeCommandProjection(globalTarget ? 'config-change-approval:3' : 'config-change-approval:1', { scopeId, requester,
    ...(globalTarget ? { globalTarget: { path: globalTarget.path, file: globalTarget.file } } : {}), commandId: subject.commandId, action: subject.action, layer: subject.layer,
    keyPath: subject.keyPath, valueDigest: subject.valueDigest, expectDigest: subject.expectDigest }));

/** A proposed setting delegates no decision authority: its existing authority-risk fact requires the person's card. Undo is undeclared. */
export function configChangeApprovalFacts(policy: unknown, scopeId: string, personDecision = false): ApprovalFacts {
  const risk = { source: 'effect-class' as const, effectClass: 'write' as const, authority: personDecision };
  return Object.freeze({ risk, reversibility: null, onExpiry: 'nothing-runs' as const, requiredAssurance: minimumApprovalAssurance(policy, scopeId, 'config-change', risk) });
}

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface ConfigChangeApprovalRequest {
  readonly scopeId: string; readonly requester: ApprovalActor; readonly subject: ConfigChangeSubject;
  /** Selected by composition, hashed into the action only. Never store the host path in a card. */
  readonly globalTarget?: { readonly path: string; readonly file: string | null };
  readonly policy: unknown; readonly policyRevision: string; readonly personDecision?: boolean;
  /** A witnessed consent may require the same requester to review and answer its exact preview. */
  readonly witnessedConsent?: boolean;
  /** The card's bounded, human-readable sentence (the producer's words in the requester's language). */
  readonly summary: string;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type ConfigChangeApprovalAdmission =
  | { readonly pending: { readonly approvalId: string; readonly revision: number; readonly expiresAt: number; readonly summary: string } }
  | { readonly approved: { readonly approvalId: string; readonly actionDigest: string } };

/**
 * Approval broker for config writes (T3 L2, the `OperationApprovalBroker` pattern): a policy `require-approval` opens — or finds — the
 * request for exactly this change and reports it as pending; nothing is written until a stored, verified `allow` of the same change is
 * found again within its admission window. Producer-only: subject, digest and times come from the engine, never from a caller. Denied,
 * expired or unused approvals are typed refusals; another command (a new command id) opens its own request.
 */
export class ConfigChangeApprovalBroker {
  constructor(private readonly store: ApprovalStore, private readonly integrity: IntegrityAuthority, private readonly clock: TrustedClock,
    private readonly options: { readonly requestTtlMs: number; readonly admitWithinMs: number }) {
    for (const value of [options.requestTtlMs, options.admitWithinMs]) if (!Number.isSafeInteger(value) || value < 1) throw new ApprovalError('APPROVAL_INVALID');
  }

  admit(input: ConfigChangeApprovalRequest): ConfigChangeApprovalAdmission {
    if (!configChangeSubjectConsistent(input.subject)) throw new ApprovalError('APPROVAL_INVALID');
    const actionDigest = configChangeApprovalActionDigest(input.scopeId, input.subject, input.requester, input.globalTarget);
    const now = this.clock.sample().wallMs;
    const found = this.store.findConfigChange(input.scopeId, actionDigest);
    if (!found) return { pending: this.pending(this.open(input, actionDigest, now)) };
    const current = expireDue(this.store, this.integrity, verifyApproval(found, this.integrity), now);
    if (current.status === 'pending') return { pending: this.pending(current) };
    admitDecided(current, { now, window: this.options.admitWithinMs }, input.witnessedConsent
      ? witnessedPersonDecision(current, false) : !input.personDecision || witnessedPersonDecision(current));
    return { approved: { approvalId: current.request.approvalId, actionDigest } };
  }

  private open(input: ConfigChangeApprovalRequest, actionDigest: string, now: number): ApprovalRecord {
    const request = approvalRequestSchema.parse({ schemaVersion: 3, approvalId: randomUUID(), scopeId: input.scopeId, subject: input.subject, requester: input.requester,
      actionDigest, policyRevision: input.policyRevision, summary: input.summary.slice(0, 2048), createdAt: now, expiresAt: now + this.options.requestTtlMs,
      facts: configChangeApprovalFacts(input.policy, input.scopeId, input.personDecision || input.witnessedConsent) });
    // `create` is idempotent on the digest: a concurrent open of the same change returns the one stored request.
    return verifyApproval(this.store.create(sealApproval({ request, revision: 0, status: 'pending', decision: null }, this.integrity)), this.integrity);
  }

  private pending(record: ApprovalRecord) {
    return { approvalId: record.request.approvalId, revision: record.revision, expiresAt: record.request.expiresAt, summary: record.request.summary };
  }
}

/** First runtime protocol version whose approval records may carry the `config-change` subject (T3 L2; the integration raises the protocol to it). */
export const CONFIG_CHANGE_SUBJECT_PROTOCOL_VERSION = 22;

type ConfigChangeQuery = Readonly<{ scopeId: string; requester: Pick<ApprovalActor, 'issuer' | 'subject'>; keyPath: string; prefix: string }>;
/** The requester's newest stored change request for `keyPath` whose command id starts with `prefix`, or null. Reads only. */
export function newestConfigChange(store: Pick<ApprovalStore, 'list'>, integrity: IntegrityAuthority, query: ConfigChangeQuery): { readonly commandId: string; readonly record: ApprovalRecord } | null {
  let newest: { readonly commandId: string; readonly record: ApprovalRecord } | null = null;
  for (let after: string | null = null, more = true; more;) {
    const page = store.list(query.scopeId, after, 100);
    for (const row of page) {
      const { request } = row, subject = approvalSubject(request);
      if (subject.kind !== 'config-change' || subject.keyPath !== query.keyPath || !subject.commandId.startsWith(query.prefix) || newest && newest.record.request.createdAt >= request.createdAt
        || request.requester.issuer !== query.requester.issuer || request.requester.subject !== query.requester.subject) continue;
      newest = { commandId: subject.commandId, record: verifyApproval(row, integrity) };
    }
    after = page.at(-1)?.request.approvalId ?? null; more = page.length === 100;
  }
  return newest;
}
