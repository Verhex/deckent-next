import { localPrincipalChannel, selectWorkTarget } from '#adapters/index.js';
import { assertAuthorityWitness, queueTargetConfigRefusal, sealedPackages, withdrawWorkPermit, type AuthorityWitness, type WorkPermitSetting } from '#engine/index.js';
import { executionRegistrySchema, type TaskGraph } from '#domain/index.js';
import type { ConfigLoadOptions, ResolvedConfig } from '#platform/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { loadConfiguredScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';

type Execution = ResolvedConfig['execution'];
/** The one branch a job permit may name: the registered work target's base branch, listed for adoption and not protected by configuration. The queue's
 * own binding still refuses the repository's default, remote-head and checked-out branches at every use. */
export function workPermitTargetRef(execution: Execution): string | null {
  const ref = execution ? selectWorkTarget(execution)?.baseRef : undefined;
  return ref && !queueTargetConfigRefusal(ref, execution!.adoption.targets, execution!.adoption.protectedTargets) ? ref : null;
}
export const workPermitSetting = (execution: Execution): WorkPermitSetting | undefined => execution?.adoption.workPermit;
/** Whether this job's plan card also lists a worker profile's sealed packages (the permit then has less room on it); unknown counts as yes. */
export function listsSealedPackages(config: Pick<ResolvedConfig, 'admission'>, graph: TaskGraph): boolean {
  const registry = executionRegistrySchema.safeParse(config.admission?.registry).data, used = registry?.kinds.filter(row => graph.tasks.some(task => task.kind === row.kind)).map(row => row.profile);
  return !registry || registry.profiles.some(profile => used!.some(row => row.id === profile.id && row.version === profile.version) && sealedPackages(profile).length > 0);
}
/** Owner 373: a person at a terminal takes a job's permit back (sealed audit, append-only). From the next check on, that job's deliveries ask. */
export async function withdrawConfiguredWorkPermit(root: string, input: Readonly<{ scopeId: string; runId: string }>, options: ConfigLoadOptions, witness: AuthorityWitness): Promise<void> {
  try {
    await assertAuthorityWitness('work-permit-withdraw', localPrincipalChannel(), witness);
    const c = await loadConfiguredScopeContext(root, input.scopeId, options, 'write');
    await withScopeAudit(c, audit => withdrawWorkPermit(audit, { ...input, principal: c.principal, policyRevision: c.document.revision, atMs: Date.now() }));
  } catch (error) { throw queryFailure(error); }
}
