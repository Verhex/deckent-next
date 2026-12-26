import { selectWorkTarget } from '#adapters/index.js';
import { configuredProposalRegistry, queueTargetConfigRefusal, sealedPackages, type WorkPermitSetting } from '#engine/index.js';
import { executionRegistrySchema, type TaskGraph } from '#domain/index.js';
import type { ResolvedConfig } from '#platform/index.js';

type Execution = ResolvedConfig['execution'];
/** The one branch a job permit may name: the registered work target's base branch, listed for adoption and not protected by configuration. The queue's
 * own binding still refuses the repository's default, remote-head and checked-out branches at every use. */
export function workPermitTargetRef(execution: Execution): string | null {
  const ref = execution ? selectWorkTarget(execution)?.baseRef : undefined;
  return ref && !queueTargetConfigRefusal(ref, execution!.adoption.targets, execution!.adoption.protectedTargets) ? ref : null;
}
/** The class registry a permit is composed from and checked against. */
export const workPermitRegistry = (config: Pick<ResolvedConfig, 'admission'>) => configuredProposalRegistry(config.admission);
export const workPermitSetting = (execution: Execution): WorkPermitSetting | undefined => execution?.adoption.workPermit;
/** Whether this job's plan card also lists a worker profile's sealed packages (the permit then has less room on it); unknown counts as yes. */
export function listsSealedPackages(config: Pick<ResolvedConfig, 'admission'>, graph: TaskGraph): boolean {
  const registry = executionRegistrySchema.safeParse(config.admission?.registry).data, used = registry?.kinds.filter(row => graph.tasks.some(task => task.kind === row.kind)).map(row => row.profile);
  return !registry || registry.profiles.some(profile => used!.some(row => row.id === profile.id && row.version === profile.version) && sealedPackages(profile).length > 0);
}
