import { selectWorkTarget } from '#adapters/index.js';
import { affectedToolchainProfiles, configuredProposalRegistry, maskedCoverage, permitKinds, queueTargetConfigRefusal, sealedPackages, type PermitCoverage, type WorkPermitSetting } from '#engine/index.js';
import { executionRegistrySchema, type TaskGraph } from '#domain/index.js';
import { getConfigKnownSecrets, loadConfig, type ConfigLoadOptions, type ResolvedConfig } from '#platform/index.js';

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
/** The task kinds `deckent coding template` can give a class: those on a native coding profile. */
export const codingKinds = (config: Pick<ResolvedConfig, 'admission'>): readonly string[] => { const pins = affectedToolchainProfiles(config);
  return executionRegistrySchema.safeParse(config.admission?.registry).data?.kinds.filter(row => pins.some(pin => pin.profile.id === row.profile.id && pin.profile.version === row.profile.version)).map(row => row.kind) ?? []; };
/** What the turned-on delivery permit reaches in this installation, as configured now; null = off. Read only. */
export async function inspectConfiguredPermitCoverage(projectRoot: string, options: ConfigLoadOptions): Promise<PermitCoverage | null> {
  const config = await loadConfig(projectRoot, { ...options, force: true, heal: false }), setting = workPermitSetting(config.execution);
  if (!setting?.enabled) return null;
  const registry = executionRegistrySchema.safeParse(config.admission?.registry).data;
  return maskedCoverage({ target: workPermitTargetRef(config.execution) !== null, kinds: permitKinds(setting, registry?.workClasses, registry?.kinds.map(row => row.kind) ?? []),
    coding: codingKinds(config) }, getConfigKnownSecrets(config));
}
