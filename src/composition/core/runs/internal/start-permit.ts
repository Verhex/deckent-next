import type { RunSnapshot, StandingDecision } from '#domain/index.js';
import { localPermitEpoch, localPrincipalChannel, openLocalIntegrityAuthority, openReadOnlyApprovalStore } from '#adapters/index.js';
import { assertAuthorityWitness, assertStartPermitDrawable, authorizeApproval, composeStartPermitTerms, drawStartPermit, standingStartOf, startPermitStatus, withdrawStartPermit,
  type AuthorityWitness, type StartPermit, type StartPermitAsk, type StartPermitStatus, type StartPermitTerms } from '#engine/index.js';
import { ErrorRegistry, getConfigKnownSecrets, resolveLocale, type ConfigLoadOptions } from '#platform/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { loadConfiguredScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { configuredWorkerCheck } from './worker-check.js';
import { workPermitRegistry, workPermitSetting, workPermitTargetRef } from './work-permit.js';

type Context = Awaited<ReturnType<typeof loadConfiguredScopeContext>>;
const enabled = (c: Context) => c.config.approvals.startPermit?.enabled === true;
/** Who may not read the scope's approvals could not take the limit back, so they do not draw one. */
async function drawing(c: Context, scopeId: string, ask: StartPermitAsk) {
  authorizeApproval(c.document, 'inspect', scopeId, 'standing-permit', c.principal);
  const { execution } = c.config, registry = workPermitRegistry(c.config), locale = resolveLocale(undefined, {}, c.config.language);
  const check = configuredWorkerCheck(c.config)?.sealed, terms = composeStartPermitTerms(ask, { ...(check ? { check } : {}), epoch: (await localPermitEpoch(c.layout, true))!, known: getConfigKnownSecrets(c.config), registry, setting: workPermitSetting(execution), targetRef: workPermitTargetRef(execution), reattempts: c.config.targetQueue.reattempts, locale });
  return { scopeId, principal: c.principal, policyRevision: c.document.revision, atMs: Date.now(), terms, enabled: enabled(c), policy: c.document, registry, locale };
}
/** What the installation would seal for this request; refuses whatever the drawing itself would refuse. Writes no permit; the installation's first permit epoch is made here, because the terms name it. */
export async function previewConfiguredStartPermit(root: string, input: Readonly<{ scopeId: string; ask: StartPermitAsk }>, options: ConfigLoadOptions, witness: AuthorityWitness): Promise<StartPermitTerms> {
  try {
    await assertAuthorityWitness('work-permit-draw', localPrincipalChannel(), witness);
    const c = await loadConfiguredScopeContext(root, input.scopeId, options, 'write'), draw = await drawing(c, input.scopeId, input.ask);
    await withScopeAudit(c, audit => { assertStartPermitDrawable(audit, draw); });
    return draw.terms;
  } catch (error) { throw queryFailure(error); }
}
/** Owner 375: a person at a terminal draws the limit. It seals exactly the terms they saw: an installation that changed since then is refused, not re-read. */
export async function drawConfiguredStartPermit(root: string, input: Readonly<{ scopeId: string; ask: StartPermitAsk; shown: StartPermitTerms }>, options: ConfigLoadOptions, witness: AuthorityWitness): Promise<void> {
  try {
    await assertAuthorityWitness('work-permit-draw', localPrincipalChannel(), witness);
    const c = await loadConfiguredScopeContext(root, input.scopeId, options, 'write'), draw = await drawing(c, input.scopeId, input.ask);
    if (JSON.stringify(draw.terms) !== JSON.stringify(input.shown)) throw ErrorRegistry.createError('APPROVAL_STALE');
    await withScopeAudit(c, audit => { drawStartPermit(audit, draw); });
  } catch (error) { throw queryFailure(error); }
}
/** The limit a job started inside, for its worker's tools. Null: a person answered its card, or none was needed; an unreadable record rejects. */
export async function loadConfiguredStandingStart(root: string, run: Pick<RunSnapshot, 'identity' | 'authority'>, options: ConfigLoadOptions): Promise<StandingDecision | null> {
  if (!run.authority?.approval) return null;
  const c = await loadConfiguredScopeContext(root, run.identity.scopeId, options, 'read'), approvals = openReadOnlyApprovalStore(await c.path(), c.config.storage.sqlite);
  try { return standingStartOf(approvals.store, await openLocalIntegrityAuthority(c.layout, c.config.approvals.keyFile), run); } finally { approvals.close(); }
}
async function status(c: Context, scopeId: string): Promise<StartPermitStatus | null> {
  authorizeApproval(c.document, 'inspect', scopeId, 'standing-permit', c.principal);
  const approvals = openReadOnlyApprovalStore(await c.path(), c.config.storage.sqlite);
  try { return await withScopeAudit(c, async audit => startPermitStatus(audit, (scope, permitId) => approvals.store.standingStarts(scope, permitId), scopeId, Date.now(), await localPermitEpoch(c.layout),
    { registry: workPermitRegistry(c.config), setting: workPermitSetting(c.config.execution) }), false, 'read'); } finally { approvals.close(); }
}
/** The newest limit of the scope and its counts now; whoever may read the scope's approvals may read it. */
export async function inspectConfiguredStartPermit(root: string, scopeId: string, options: ConfigLoadOptions): Promise<Readonly<{ enabled: boolean; status: StartPermitStatus | null }>> {
  try { const c = await loadConfiguredScopeContext(root, scopeId, options, 'read'); return { enabled: enabled(c), status: await status(c, scopeId) }; } catch (error) { throw queryFailure(error); }
}
/** Owner 63, 375: a person at a terminal takes back exactly the limit they were shown, also while the setting is off. Returns the jobs that limit started and that are still open, for the caller to wind down. */
export async function withdrawConfiguredStartPermit(root: string, { scopeId, shown }: Readonly<{ scopeId: string; shown: Pick<StartPermit, 'permitId' | 'digest'> }>, options: ConfigLoadOptions, witness: AuthorityWitness): Promise<readonly string[]> {
  try {
    await assertAuthorityWitness('work-permit-withdraw', localPrincipalChannel(), witness);
    const c = await loadConfiguredScopeContext(root, scopeId, options, 'write'), locale = resolveLocale(undefined, {}, c.config.language);
    authorizeApproval(c.document, 'inspect', scopeId, 'standing-permit', c.principal); // its jobs are read below: refused before anything is sealed
    const { permitId } = await withScopeAudit(c, async audit => withdrawStartPermit(audit, { scopeId, principal: c.principal, policyRevision: c.document.revision, atMs: Date.now(), locale, shown }));
    const approvals = openReadOnlyApprovalStore(await c.path(), c.config.storage.sqlite);
    try { return approvals.store.standingStarts(scopeId, permitId).filter(row => row.open).map(row => row.runId); } finally { approvals.close(); }
  } catch (error) { throw queryFailure(error); }
}
