import { randomUUID } from 'node:crypto';
import { AUDIT_EVENT_SCHEMA_VERSION } from '#domain/index.js';
import { assertAuthorityWitness, ENCRYPTED_FILE_SECRET_STORE_ID as backend, PersonalCustodyError, policySecretStoreSwitchAuthorization } from '#engine/index.js';
import { createInstallationSecretCustody, createInstallationSecretStoreSelection, installationSecretRoot, localPrincipalChannel, localPrincipalPeer, FileInstallationIdentityStore } from '#adapters/index.js';
import { consumeStoreUse, readStoreUse, storeMachine } from '#composition/core/root/index.js';
import { loadConfiguredScopeContext, personWitness, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { DeckentError, ErrorRegistry, type ConfigLoadOptions } from '#platform/index.js';

type Review = { installation: string; company: string; scope: string; path: string; upgrade: boolean };
/** A local person decision, separate from the subsequent service mutation. Never hold custody across a prompt. */
export async function reviewStore(project: string, scopeId: string, options: ConfigLoadOptions, ask: (review: Review) => Promise<boolean>) {
  const env = options.env ?? process.env, platform = options.platform ?? process.platform;
  const selection = createInstallationSecretStoreSelection(env, platform), initial = await selection.read();
  if (initial.store !== backend) return 'other' as const;
  const root = installationSecretRoot(env, platform);
  const refuse = (error?: unknown): never => {
    const reason = error instanceof PersonalCustodyError ? error.reason : undefined;
    throw ErrorRegistry.createError('SECRET_STORE_TRUST_REQUIRED', { params: { path: root ?? '', ...(reason ? { reason } : {}) } });
  };
  if (!root || platform !== 'linux') return refuse();
  const safe = { ...options, force: true, heal: false, secretResolver: async () => undefined };
  const observe = async () => {
    await assertAuthorityWitness('secretSet', localPrincipalChannel() ?? (localPrincipalPeer() ? 'mcp' : undefined), personWitness(project, safe));
    const context = await loadConfiguredScopeContext(project, scopeId, safe, 'write', undefined, undefined, 'require');
    const { config, installationId, layout, principal } = context;
    if (!installationId || principal.assurance !== 'os-user' || !principal.scopeIds.includes(scopeId)) return refuse();
    const identity = await new FileInstallationIdentityStore(layout, undefined, undefined, config.installation).read();
    if (identity.status !== 'available' || identity.pendingWrite || identity.binding?.source !== 'platform' || identity.value.installationId !== installationId) return refuse();
    const selected = await selection.read();
    if (selected.store !== backend || selected.digest !== initial.digest) return refuse();
    const site = { project: config.projectRoot, layout, companyId: config.company.id, env, root, installationId };
    const receipt = await readStoreUse(site, scopeId).catch(() => { throw new PersonalCustodyError('binding-changed'); });
    const used = typeof receipt === 'string', partial = used || !receipt ? undefined : receipt;
    if (used && receipt !== scopeId) return refuse();
    const machine = storeMachine(site, scopeId, async () => false);
    const upgrade = used ? null : await machine.preview(!!partial);
    const target = upgrade ? upgrade.target : await machine.emptyTarget();
    if (!target) return null;
    const actor = { issuer: principal.issuer, subject: principal.subject };
    const policy = await policySecretStoreSwitchAuthorization(context.document, principal)({ principal: actor, scopeId, to: backend, confirmDowngrade: false });
    if (policy.effect !== 'allow') throw ErrorRegistry.createError('SECRET_STORE_SWITCH_DENIED', { params: { to: backend } });
    const review = { installation: installationId, company: config.company.id, scope: scopeId, path: root, upgrade: !used };
    return { context, actor, site, review, policy, target, partial, resuming: upgrade?.resuming };
  };
  try {
    const before = await observe();
    if (!before) return 'current' as const;
    const deadline = Date.now() + before.context.config.approvals.sessionTtlMs;
    if (!await ask(before.review)) return 'cancelled' as const;
    await createInstallationSecretCustody(env, platform).exclusive(async () => {
      const next = await observe();
      if (!next || next.target !== before.target || next.resuming !== before.resuming || next.policy.policyRevision !== before.policy.policyRevision || Date.now() >= deadline) return refuse();
      const { site, actor, policy, review, target } = next;
      const action = review.upgrade ? 'upgrade' : 'first-write';
      await withScopeAudit(next.context, audit => audit.record({ schemaVersion: AUDIT_EVENT_SCHEMA_VERSION, eventId: randomUUID(), scopeId,
        principal: actor, policyRevision: policy.policyRevision, atMs: Date.now(), subject: { kind: 'store-trust', action, targetDigest: target, ruleId: policy.ruleId } }));
      const machine = storeMachine(site, scopeId, async (step, digest) => step === action && digest === target);
      if (review.upgrade) await machine.adopt(() => consumeStoreUse(site, scopeId, next.partial), next.resuming);
      else await machine.initialize();
    });
    return 'accepted' as const;
  } catch (error) { if (error instanceof DeckentError) throw error; return refuse(error); }
}
