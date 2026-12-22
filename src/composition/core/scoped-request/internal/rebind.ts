import { userInfo } from 'node:os';
import { automationMarker, isCodedError, type ConfigLoadOptions, type ResolvedConfig } from '#platform/index.js';
import { REBIND_CLASS } from '#domain/index.js';
import { verifyMove, assertAuthorityWitness, policyRebindAdmission, InstallationIdentityError, type RebindAdmission } from '#engine/index.js';
import { readLocalOsIdentity, attestLocalInteractiveTerminal, localPrincipalChannel, localPrincipalPeer, FileProjectAttachmentStore,
  type FileInstallationIdentityStore } from '#adapters/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';

/** Static producer capability, never inferred from a failed attestation. Linux is the only current producer. */
export async function plainMacosRebinding(config: ResolvedConfig, options: ConfigLoadOptions, installationId: string | null,
  platform: NodeJS.Platform = process.platform, witnessProducer = platform === 'linux') {
  if (platform !== 'darwin' || witnessProducer || config.installation.sharedRegistrationId) return false;
  const store = new FileProjectAttachmentStore(config.productLayout, options, config.installation.profileMaxBytes, config.installation.writeLockTimeoutMs);
  if (await store.attachment()) return false;
  const registration = await store.registration();
  return !registration || (registration.source.installationId !== installationId && registration.source.projectRoot !== config.projectRoot
    && !registration.entries.some(entry => entry.attachment.location.canonicalRoot === config.projectRoot));
}

export async function admitInstallationRebinding(config: ResolvedConfig, options: ConfigLoadOptions, store: FileInstallationIdentityStore,
  principal: { readonly issuer: string; readonly subject: string }) {
  const observed = await store.inspectPlainRebinding(config.projectRoot);
  if (!observed.installationId) return { admission: { class: REBIND_CLASS.deviceOnly, basis: 'open-class' } as const };
  const decide = (actor: typeof principal) => rebindBasis(config, options, actor, observed);
  const admission = await decide(principal);
  const permissionDigest = await verifyMove(observed, principal, admission, observed.permission);
  if (!admission) throw new InstallationIdentityError('INSTALLATION_IDENTITY_REBIND_REQUIRED');
  if (!observed.control) return { admission };
  return { admission, moveCheck: { observed, principal, projectRoot: config.projectRoot, permissionDigest, async refresh() {
    const actor = readLocalOsIdentity();
    return { principal: actor, admission: await decide(actor) };
  } } };
}

async function rebindBasis(config: ResolvedConfig, options: ConfigLoadOptions, principal: { issuer: string; subject: string },
  observed: Awaited<ReturnType<FileInstallationIdentityStore['inspectPlainRebinding']>>): Promise<RebindAdmission | null> {
  if (observed.class !== REBIND_CLASS.moved) return { class: REBIND_CLASS.deviceOnly, basis: 'open-class' };
  try {
    await assertAuthorityWitness('project.attach', localPrincipalChannel() ?? (localPrincipalPeer() ? 'mcp' : undefined), { attest: async () =>
      !automationMarker(process.env, config.cli.agentEnvironment) && !automationMarker(options.env ?? process.env, config.cli.agentEnvironment)
      && await attestLocalInteractiveTerminal() });
    return { class: REBIND_CLASS.moved, basis: 'human-tty' };
  } catch (error) { if (!isCodedError(error, 'AUTHORITY_WITNESS_REQUIRED')) throw error; }
  let grant;
  try { grant = policyRebindAdmission(await contextPolicySource({ layout: config.productLayout, config, ownerUid: userInfo().uid }).load(), principal, observed.class); }
  catch { /* Unsafe, missing or invalid policy never authorizes the rule path. */ }
  if (grant || observed.control) return grant ?? null;
  // The caller must recheck this exception under the attachment lifecycle hold before writing.
  if (await plainMacosRebinding(config, options, observed.installationId)) return { class: REBIND_CLASS.moved, basis: 'macos-plain' };
  return null;
}
