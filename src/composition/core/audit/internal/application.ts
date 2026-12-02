import { isDeepStrictEqual } from 'node:util';
import { hostname, userInfo } from 'node:os';
import { type Policy, AuditError, auditListQuerySchema, auditRebaselineCommandSchema, auditVerifyQuerySchema, type AuditListView, type AuditVerification } from '#domain/index.js';
import { AuditApplication, relatedAuditRecords, AuditCheckpointCycleError, AuditCheckpointApplication, approvalAssuranceProducerInventory, auditScopeRecorded, auditPolicyDigest, auditProducersDigest, authorizeApproval, assertApprovalLocation, coreApprovalAssuranceInventory } from '#engine/index.js';
import { localPrincipalChannel, localPrincipalPeer, openReadOnlyAuditStore, openSqliteAuditStore, openLocalIntegrityAuthority, LOCAL_AUTHENTICATOR_INVENTORY } from '#adapters/index.js';
import { loadConfiguredScopeAuthority, loadConfiguredScopeContext, personWitness } from '#composition/core/scoped-request/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { verifyRefusalTarget, type RefusalCandidate, type VerifiedRefusalCandidate } from './refusal-target.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { ErrorRegistry, inspectProductFile, type ConfigLoadOptions } from '#platform/index.js';
const unavailable = (scopeId: string, reason: AuditVerification['reason'] = 'unavailable'): AuditVerification => Object.freeze({ schemaVersion: 1, scopeId, status: 'unknown', reason, head: null, checkpoint: null });
/** One read-only producer summary for service, read and re-baseline: authenticators, Core levels, and every registered assurance-producer manifest under the configured selection. */
const producersDigest = (config: { readonly approvals: { readonly assuranceProducers: readonly { readonly id: string; readonly version: number }[] } }) => auditProducersDigest({ authenticators: LOCAL_AUTHENTICATOR_INVENTORY, assurance: coreApprovalAssuranceInventory(), producers: approvalAssuranceProducerInventory(config.approvals.assuranceProducers) });
/** All public consumers use this scoped, policy-authorized read. No migration, healing, key or checkpoint publication. */
export async function verifyConfiguredAudit(root: string, input: unknown, options: ConfigLoadOptions = {}): Promise<AuditVerification> {
  try {
    const query = auditVerifyQuerySchema.parse(input), context = await loadConfiguredScopeContext(root, query.scopeId, options, 'read');
    authorizeApproval(context.document, 'inspect', query.scopeId, query.scopeId, context.principal);
    if (!context.installationId) return unavailable(query.scopeId);
    try {
      const store = await openReadOnlyAuditStore(await context.path(), context.config.storage.sqlite);
      try {
        // Nothing recorded yet (fresh install: no events, no checkpoint, possibly no key): honest no-checkpoint-yet, never a key read.
        if (!auditScopeRecorded(store, query.scopeId)) return unavailable(query.scopeId, 'no-checkpoint-yet');
        const integrity = await openLocalIntegrityAuthority(context.layout, context.config.approvals.keyFile);
        return new AuditCheckpointApplication(store, integrity, context.config.audit).verify(query.scopeId,
        { installationId: context.installationId, policyDigest: auditPolicyDigest(context.document), producersDigest: producersDigest(context.config) }, query.witness);
      } finally { store.close(); }
    } catch { return unavailable(query.scopeId); }
  } catch (error) { throw queryFailure(error); }
}
/** BeUser S-04: one verified page of a scope's audit log (who did what, when) under the `approval/inspect` cell verify uses; read only, no key created. */
export async function listConfiguredAudit(root: string, input: unknown, options: ConfigLoadOptions = {}): Promise<AuditListView> {
  try { const query = auditListQuerySchema.parse(input), context = await loadConfiguredScopeContext(root, query.scopeId, options, 'read'), limit = query.limit ?? context.config.audit.pageSize;
    authorizeApproval(context.document, 'inspect', query.scopeId, query.scopeId, context.principal); const store = await openReadOnlyAuditStore(await context.path(), context.config.storage.sqlite);
    try {
      const audit = auditScopeRecorded(store, query.scopeId) ? new AuditApplication(store, await openLocalIntegrityAuthority(context.layout, context.config.approvals.keyFile)) : null;
      const records = audit?.list(query.scopeId, query.after, limit) ?? [];
      return Object.freeze({ schemaVersion: 1, scopeId: query.scopeId, records: records.map(record => ({ sequence: record.sequence, event: record.event })),
        next: records.length === limit ? records.at(-1)!.sequence : null, ...(audit ? relatedAuditRecords(audit, records, context.config.audit) : {}) });
    } finally { store.close(); }
  } catch (error) { throw queryFailure(error); } }
/** The Model Invocation owner supplies this port using the same bound person and snapshot and both inspect permissions. */
export type InspectRefusalCandidate = (context: Awaited<ReturnType<typeof loadConfiguredScopeContext>>, scopeId: string, candidate: RefusalCandidate)
  => Promise<VerifiedRefusalCandidate | null>;

export async function showConfiguredAuditCandidate(root: string, input: { readonly sequence: number; readonly scopeId: string; readonly candidate: RefusalCandidate },
  options: ConfigLoadOptions, inspect: InspectRefusalCandidate) {
  try {
    const { scopeId } = auditListQuerySchema.parse({ schemaVersion: 1, scopeId: input.scopeId });
    if (!Number.isSafeInteger(input.sequence) || input.sequence <= 0) throw new AuditError('AUDIT_INVALID');
    const context = await loadConfiguredScopeContext(root, scopeId, options, 'read');
    authorizeApproval(context.document, 'inspect', scopeId, scopeId, context.principal);
    const path = await context.path(), store = await openReadOnlyAuditStore(path, context.config.storage.sqlite);
    try {
      if (!auditScopeRecorded(store, scopeId)) return null;
      const key = await openLocalIntegrityAuthority(context.layout, context.config.approvals.keyFile);
      const audit = new AuditApplication(store, key), row = audit.atSequence(scopeId, input.sequence);
      if (row?.sequence !== input.sequence) return null;
      const { subject } = row.event;
      const result = { sequence: row.sequence, event: row.event, ...relatedAuditRecords(audit, [row], context.config.audit),
        targetResolution: 'not-resolvable' as 'verified-match' | 'not-resolvable' };
      if (subject.kind !== 'access-refusal-summary' || !subject.target.identity || subject.invocationId !== input.candidate.invocationId
        || !context.installationId || context.principal.assurance !== 'os-user') return result;
      try {
        const candidate = await inspect(context, scopeId, input.candidate);
        if (!candidate || candidate.scopeId !== scopeId || candidate.installationId !== context.installationId
          || candidate.companyId !== context.config.company.id || !isDeepStrictEqual(candidate.reference, input.candidate.reference)
          || !verifyRefusalTarget(subject, candidate, key)) return result;
        const current = await loadConfiguredScopeContext(root, scopeId, { ...options, force: true }, 'read');
        if (current.installationId === context.installationId && current.config.company.id === context.config.company.id
          && isDeepStrictEqual(current.layout, context.layout) && isDeepStrictEqual(current.principal, context.principal)
          && isDeepStrictEqual(current.document, context.document) && await current.path() === path) result.targetResolution = 'verified-match';
        return result;
      } catch { return result; }
    } finally { store.close(); }
  } catch (error) { throw queryFailure(error); }
}
/** Trusted service-only writer. This function is not an SDK/MCP mutation and never invents scope identities. */
export async function checkpointConfiguredAudit(root: string, installationId: string | null, options: ConfigLoadOptions = {}): Promise<readonly AuditVerification[]> {
  let store: Awaited<ReturnType<typeof openSqliteAuditStore>> | undefined;
  try {
    const config = await loadComposedConfig(root, { ...options, heal: false });
    if (!installationId) throw new AuditCheckpointCycleError('unavailable');
    store = await openSqliteAuditStore(await inspectProductFile(config.productLayout, 'ledger', ['-wal', '-shm', '-journal']), config.storage.sqlite);
    const scopes = store.scopeIds(config.audit.maxScopes);
    if (scopes.length > config.audit.maxScopes) throw new AuditCheckpointCycleError('limit');
    if (!scopes.length) return []; // no event and no checkpoint anywhere: nothing to anchor, and no key is required yet
    const document = await contextPolicySource({ layout: config.productLayout, config }).load();
    const integrity = await openLocalIntegrityAuthority(config.productLayout, config.approvals.keyFile);
    const app = new AuditCheckpointApplication(store, integrity, config.audit), context = { installationId,
      policyDigest: auditPolicyDigest(document), producersDigest: producersDigest(config) };
    // The service's own OS principal authors each checkpoint's sealed wipe marker under the policy revision in force.
    const writer = { principal: { issuer: hostname(), subject: String(userInfo().uid) }, policyRevision: document.revision };
    return scopes.map(scopeId => app.checkpoint(scopeId, context, Date.now(), writer));
  } catch (error) { throw error instanceof AuditCheckpointCycleError ? error : new AuditCheckpointCycleError('unavailable'); }
  finally { store?.close(); }
}
/** What the re-baseline card shows and the write is bound to: the verified state plus the policy and producer digests it was computed over. */
type AuditRebaselineView = AuditVerification & { readonly policyDigest: string; readonly producersDigest: string };
/** The explicit operator re-baseline: approval-decide authority on `audit-rebaseline` (on the AI floor), a witnessed human terminal and one y/N bound to the shown state. The policy is read again after the answer; the engine re-checks state, head and digests inside the write, and a change in between asks again (bounded), never writes over what the person did not see. */
export async function rebaselineConfiguredAudit(root: string, input: unknown, options: ConfigLoadOptions,
  confirm: (current: AuditRebaselineView) => Promise<boolean>, attempts = 3): Promise<AuditVerification | null> {
  try {
    // Authority and the unmarked person (fresh K3 floor) first on inputs that need no repair, then again on the write context (its conditional repair), which must resolve to the first one's location before the audit store opens.
    const command = auditRebaselineCommandSchema.parse(input), first = await loadConfiguredScopeAuthority(root, command.scopeId, options), admit = async ({ document, principal }: Pick<typeof first, 'document' | 'principal'>) => {
      authorizeApproval(document, 'decide', command.scopeId, 'audit-rebaseline', principal); if (localPrincipalChannel() === 'mcp' || localPrincipalPeer() || !await personWitness(root, options).attest()) throw ErrorRegistry.createError('AUDIT_REBASELINE_INTERACTIVE_REQUIRED'); };
    await admit(first); const context = await loadConfiguredScopeContext(root, command.scopeId, options, 'write'); await admit(context);
    if (!context.installationId) throw new AuditError('AUDIT_UNAVAILABLE');
    const installationId = context.installationId, policy = contextPolicySource(context);
    const scoped = async () => { const document = await policy.load(); return { document, value: { installationId, policyDigest: auditPolicyDigest(document), producersDigest: producersDigest(context.config) } }; };
    const integrity = await openLocalIntegrityAuthority(context.layout, context.config.approvals.keyFile); await assertApprovalLocation(first, await context.location()); const store = await openSqliteAuditStore(await context.path(), context.config.storage.sqlite, 'forbid');
    try {
      const app = new AuditCheckpointApplication(store, integrity, context.config.audit);
      for (let left = attempts; ; ) {
        // Authority is decided again on every policy this flow reads (REVIEW2561 R2): each card's, the write's, and inside the write.
        const shown = await scoped(), current = app.verify(command.scopeId, shown.value), authorize = (document: Policy) => authorizeApproval(document, 'decide', command.scopeId, 'audit-rebaseline', context.principal);
        authorize(shown.document);
        if (!['policy-changed', 'producers-changed', 'possible-wipe'].includes(current.status)) throw new AuditError('AUDIT_REBASELINE_REFUSED');
        if (!await confirm({ ...current, policyDigest: shown.value.policyDigest, producersDigest: shown.value.producersDigest })) return null;
        const fresh = await scoped(); authorize(fresh.document);
        try {
          return app.rebaseline(command.scopeId, fresh.value, Date.now(), { principal: { issuer: context.principal.issuer, subject: context.principal.subject },
            policyRevision: fresh.document.revision }, command.reason, { status: current.status, head: current.head, policyDigest: shown.value.policyDigest, producersDigest: shown.value.producersDigest },
            () => authorize(fresh.document));
        } catch (error) { if (!(error instanceof AuditError && error.code === 'AUDIT_REBASELINE_STALE') || --left <= 0) throw error; }
      }
    } finally { store.close(); }
  } catch (error) { throw queryFailure(error); }
}
