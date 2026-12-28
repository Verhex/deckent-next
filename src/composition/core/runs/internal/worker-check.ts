import { resolveDockerTaskProfile } from '#adapters/index.js';
import { executionRegistrySchema } from '#domain/index.js';
import { executionProfileFingerprint, workerCheckCommand, type StartPermitTerms } from '#engine/index.js';
import { ErrorRegistry, getConfigKnownSecrets, type ResolvedConfig } from '#platform/index.js';

/** The check `execution.adoption.workerCheck` names as registered now, and what a start limit seals of it; null = none is set. Only a plain Docker task
 * may be named: one with a sign-in, a model relay or output files is refused, as is a profile that is not registered. */
export function configuredWorkerCheck(config: ResolvedConfig): Readonly<{ sealed: NonNullable<StartPermitTerms['check']>; profile: ReturnType<typeof resolveDockerTaskProfile> }> | null {
  const named = config.execution?.adoption.workerCheck; if (!named) return null;
  const definition = executionRegistrySchema.safeParse(config.admission?.registry).data?.profiles.find(row => row.id === named.id && row.version === named.version);
  let profile;
  try { profile = resolveDockerTaskProfile(definition!); } catch (cause) { throw ErrorRegistry.createError('EXECUTION_PROFILE_INVALID', { cause }); }
  if (profile.nativeSubscription || profile.siwcWorker || profile.options.outputFiles) throw ErrorRegistry.createError('EXECUTION_PROFILE_INVALID');
  return { profile, sealed: { id: named.id, version: named.version, digest: executionProfileFingerprint(definition), command: workerCheckCommand(profile.argv, getConfigKnownSecrets(config)) } };
}
