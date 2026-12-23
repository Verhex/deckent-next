import { CodedError } from '#platform/index.js';
import { createHash, randomUUID } from 'node:crypto';
import { asPolicy, AUDIT_EVENT_SCHEMA_VERSION, assertPolicyAdministrationPreserved, authorityDocuments, policyNamedPeople, type Policy, type ApprovalActor, resolvePolicyBindings, type AdministrationAssurance, type AuditEvent, type DelegationCell, type DelegationVerdict } from '#domain/index.js';
import { auditPolicyDigest } from '#engine/core/audit/index.js';
import type { PermissionModeSnapshot } from './permission-mode-admin.js';

/**
 * One authority write (POLICY-ADMIN P2): the next policy.json and/or bindings.json document (null = that file does not change) and the
 * order the two renames happen in (I8; the planner verified both intermediate states). A document carries its chained revision.
 * `beforePublish` (the change's audit record) runs under the writer's lock after the last-admin check and before any temporary file,
 * archive record or rename: when it throws, nothing was published and the error propagates unchanged.
 */
export interface AuthorityWrite { readonly policy: unknown | null; readonly bindings: unknown | null; readonly order: 'policy-first' | 'bindings-first'; readonly beforePublish?: () => void | Promise<void>;
  /** Check any enclosing configuration transaction again after asynchronous preparation. */
  readonly assertHeld?: () => Promise<void> }
export type AuthorityLookup = { readonly status: 'applied'; readonly version: string } | { readonly status: 'absent' } | null;
/**
 * The installation's authority documents as one conditional, atomic write target — the single writer of policy.json and bindings.json
 * for every product path (`policy.administer`, `/mode`). `updateAuthority` reads both files under the source guards and, serialized with
 * every other authority write in this process, asks `work` (synchronously, inside the read-to-rename window: it may record audit
 * evidence; a throw writes nothing) what to write. Each file is replaced only if both files are still exactly the ones read
 * (`POLICY_CONFLICT` otherwise, nothing replaced by this call before the check). Every write is archived with the documents before and
 * after; a `key` (the C11 wire key) names the archive record so `lookupAuthority` can tell applied, absent or unknown after a crash.
 */
export interface AuthorityDocumentStore {
  updateAuthority<T>(work: (snapshot: PermissionModeSnapshot) => { readonly write: AuthorityWrite | null; readonly result: T }, key?: string): Promise<T>;
  lookupAuthority(key: string): Promise<AuthorityLookup>;
  /** Stable identity of the documents (the C11 target binding pins it). */
  identity(): string;
}
/**
 * Display facts of a delegation-bound refusal (alpha.56 U5-S1): the cell it stopped at, why, and who the policy names in the scope — `sole`: the
 * decider is the only person it names. They choose the refusal text's hint only; the bound decided before they were read. `detail` stays the raw
 * `ruleId:reason` (audit and callers compare it).
 */
interface DelegationRefusalFacts {
  readonly cell: DelegationCell; readonly reason: Extract<DelegationVerdict, { ok: false }>['reason'];
  readonly sole: boolean; readonly people: readonly { readonly issuer: string; readonly subject: string }[];
}
export class AuthorityChangeError extends CodedError {
  constructor(override readonly code: 'POLICY_CONFLICT' | 'POLICY_DELEGATION_EXCEEDS', readonly detail: string | null = null, readonly refusal: DelegationRefusalFacts | null = null) {
    super(code); this.name = 'AuthorityChangeError';
  }
}
/** The bound's refusal with its display facts (alpha.56 U5-S1): who this scope's policy names beside the decider; never a decision input. */
export function delegationExceeded(verdict: Extract<DelegationVerdict, { ok: false }>, policy: Policy, scopeId: string, decider: ApprovalActor): AuthorityChangeError {
  let named: readonly { readonly issuer: string; readonly subject: string }[] = [];
  try { named = policyNamedPeople(authorityDocuments(policy).policy, scopeId, 3); } catch { /* no hint facts: the refusal stands */ }
  const self = (person: { readonly issuer: string; readonly subject: string }) => person.issuer === decider.issuer && person.subject === decider.subject;
  return new AuthorityChangeError('POLICY_DELEGATION_EXCEEDS', `${verdict.ruleId}:${verdict.reason}`, { cell: verdict.cell, reason: verdict.reason,
    sole: named.length === 1 && self(named[0]!), people: named.filter(person => !self(person)).slice(0, 2) });
}
/**
 * The next revision of an authority document: `prefix-` + sha256(tag, previous revision, new body)[:40]. Chained, so returning to earlier
 * content never reuses a revision (no ABA for a stale conditional writer). `/mode` keeps its own tag and `m` prefix byte for byte.
 */
export function chainAuthorityRevision(tag: string, prefix: 'a' | 'm', previous: string, body: unknown): string {
  return `${prefix}-${createHash('sha256').update(`${tag}\0${previous}\0${JSON.stringify(body)}`).digest('hex').slice(0, 40)}`;
}
/** Whether a resolved revision (`policy+bindings`) has a part `chainAuthorityRevision` wrote (`a-`/`m-`): an authority write since the template's own. */
export const administeredSince = (revision: string) => revision.split('+').some(part => part.startsWith('a-') || part.startsWith('m-'));
/** The installer's template-upgrade archive key, `policy-template-upgrade-v<template version>-<64 hex>`, and the version a key names (null: not one). */
export const policyTemplateUpgradeKey = (version: number, digest: string) => `policy-template-upgrade-v${version}-${digest}`;
export function policyTemplateUpgradeKeyVersion(key: string | null): number | null {
  const match = /^policy-template-upgrade-v(\d+)-[a-f0-9]{64}$/.exec(key ?? '');
  return match ? Number(match[1]) : null;
}

type Person = { readonly issuer: string; readonly subject: string };
/** The sealed-audit event of one applied `policy.administer` change (audit subject `authority-change`), recorded before any file changes. */
export function authorityChangeAuditEvent(input: { readonly scopeId: string; readonly requester: Person; readonly decider: Person; readonly atMs: number;
  readonly operation: { readonly id: string; readonly version: number }; readonly commandId: string; readonly approvalId: string; readonly inputDigest: string;
  readonly before: string; readonly after: string; readonly counts: { readonly grantsAdded: number; readonly grantsRemoved: number; readonly bindingsAdded: number; readonly bindingsRemoved: number };
  readonly policyDigest?: string | undefined; readonly policyDigestBefore?: string | undefined }): AuditEvent {
  return { schemaVersion: AUDIT_EVENT_SCHEMA_VERSION, eventId: randomUUID(), scopeId: input.scopeId, principal: { issuer: input.requester.issuer, subject: input.requester.subject },
    policyRevision: input.before, atMs: input.atMs, subject: { kind: 'authority-change', operation: { id: input.operation.id, version: input.operation.version },
      commandId: input.commandId, approvalId: input.approvalId, decider: { issuer: input.decider.issuer, subject: input.decider.subject }, inputDigest: input.inputDigest,
      revision: { before: input.before, after: input.after }, counts: { ...input.counts }, ...(input.policyDigest ? { policyDigest: input.policyDigest, ...(input.policyDigestBefore ? { policyDigestBefore: input.policyDigestBefore } : {}) } : {}) } };
}
/**
 * The audit-checkpoint digest of an effective policy as a governed write sees it (the same resolution a policy load returns). Never throws: a
 * document it cannot resolve has no digest, and a governed event without one cannot extend a checkpoint's policy chain (fails closed).
 */
export function governedPolicyDigest(policy: unknown, bindings: unknown): string | undefined {
  try { return auditPolicyDigest(bindings === null || bindings === undefined ? asPolicy(policy) : resolvePolicyBindings(policy, bindings)); } catch { return undefined; }
}

/** The sealed-audit event of one refused authority change (audit subject `authority-refusal`): the stage it stopped at and its stable code. */
export function authorityRefusalAuditEvent(input: { readonly scopeId: string; readonly principal: Person; readonly atMs: number; readonly policyRevision: string;
  readonly stage: 'decide' | 'submit' | 'settle'; readonly code: string; readonly operation: { readonly id: string; readonly version: number };
  readonly commandId: string | null; readonly approvalId: string | null; readonly decider: Person | null }): AuditEvent {
  return { schemaVersion: AUDIT_EVENT_SCHEMA_VERSION, eventId: randomUUID(), scopeId: input.scopeId, principal: { issuer: input.principal.issuer, subject: input.principal.subject },
    policyRevision: input.policyRevision, atMs: input.atMs, subject: { kind: 'authority-refusal', stage: input.stage, code: input.code,
      operation: { id: input.operation.id, version: input.operation.version }, commandId: input.commandId, approvalId: input.approvalId,
      decider: input.decider && { issuer: input.decider.issuer, subject: input.decider.subject } } };
}

/** One invariant checkpoint used by the authority writer under its read-to-rename lock, including crash-visible intermediate states. */
export function validateAuthorityWrite(snapshot: PermissionModeSnapshot, write: AuthorityWrite, assurance?: AdministrationAssurance): void {
  const before = resolvePolicyBindings(snapshot.policy, snapshot.bindings);
  const after = resolvePolicyBindings(write.policy ?? snapshot.policy, write.bindings ?? snapshot.bindings);
  assertPolicyAdministrationPreserved(before, after, assurance);
  if (write.policy !== null && write.bindings !== null) {
    const intermediate = write.order === 'policy-first' ? resolvePolicyBindings(write.policy, snapshot.bindings) : resolvePolicyBindings(snapshot.policy, write.bindings);
    assertPolicyAdministrationPreserved(before, intermediate, assurance);
  }
}
