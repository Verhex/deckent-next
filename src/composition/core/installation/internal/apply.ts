import { loadComposedConfig } from '#composition/core/root/index.js';
import { globalConfigOptions, agentEnvironmentFloor, automationMarker, ErrorRegistry, persistedString, bootstrapPublishesConfig, getConfigFieldDefault, observeBootstrapState, SystemTrustedClock, validateConfig, versionedConfig, resolveProductLayout, resolveGlobalConfigReadPath, isCodedError, type BootstrapObservation, type ConfigLoadOptions } from '#platform/index.js';
import { realpath } from 'node:fs/promises';
import { createOwnGlobalFolder, defaultSecretStore, reserveInitialStore } from './secret-default.js';
import { createHash, randomUUID } from 'node:crypto';
import { dirname, isAbsolute } from 'node:path';
import { z } from 'zod';
import { attestLocalInteractiveTerminal, ensureLocalPrefixCacheSaltKey, FileInstallationIdentityStore, FileProjectAttachmentStore, FileProjectIdentityStore, identityInForce, localPrincipalChannel, withInstallationJournal } from '#adapters/index.js';
import { counterSchema, immutableJsonObjectSchema } from '#domain/index.js';
import { assertAuthorityWitness, InstallationPublicationApplication, InstallationPublicationError, suppliedPolicyWithinTemplate, validateInstallationRecovery, type InstallationConsent, type InstallationRecovery, type PreparedInstallation } from '#engine/index.js';
import { prepareSuppliedInstallation } from './preview.js';
import { inspectPreparedInstallation } from './evidence.js';
import { installationPublicationPorts } from './publication.js';
import { loadConfiguredInstallationIdentity } from '#composition/core/scoped-request/index.js';
import { installationProjectBinding } from './project-binding.js';
const choicesSchema = z.strictObject({ allowShutdown: z.boolean(), dockerExecutable: persistedString(z.string().min(1)).refine(isAbsolute),
  proposalDigest: z.string().regex(/^[a-f0-9]{64}$/), acceptCustom: z.literal(true) }).readonly();
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type InstallationApplyChoices = z.infer<typeof choicesSchema>;
function choices(input: unknown): InstallationApplyChoices {
  const safe = immutableJsonObjectSchema.safeParse(input), parsed = safe.success ? choicesSchema.safeParse(safe.data) : null;
  if (!parsed?.success) throw new InstallationPublicationError('INSTALLATION_PUBLICATION_INVALID');
  return parsed.data;
}
function retained(observed: BootstrapObservation): InstallationRecovery | null {
  if (!observed.record) return null;
  // Structural read only: the engine cross-validates recovery against preparation and current identity before publication.
  const schema = z.looseObject({ material: z.looseObject({ authoredProfile: immutableJsonObjectSchema,
    configuration: immutableJsonObjectSchema, allowShutdown: z.boolean() }),
    consent: z.looseObject({ id: persistedString(z.string().min(1)), atMs: counterSchema }) });
  if (!schema.safeParse(observed.record.recovery).success) throw new InstallationPublicationError('INSTALLATION_PUBLICATION_INVALID');
  return observed.record.recovery as unknown as InstallationRecovery;
}
/** ID-1C: observe the composed identity before effects; config-publishing recovery owns its target layout and publication refuses existing invalid config.
 * A3-K2 (owner): the plain policy installer's refusal in an attached folder names the attach route; supplied and resume keep their text. */
export async function assertConfiguredInstallationIdentity(projectRoot: string, publicationGuarded = false, options: ConfigLoadOptions = {}, attached?: 'attached-folder') {
  if (bootstrapPublishesConfig(await observeBootstrapState(projectRoot), projectRoot)) return;
  try {
    if (publicationGuarded && (await loadComposedConfig(projectRoot, { ...options, pendingBootstrap: 'config-settled', heal: false })).installation.sharedRegistrationId) throw new InstallationPublicationError('INSTALLATION_PUBLICATION_CONFLICT', attached);
    await loadConfiguredInstallationIdentity(projectRoot, { ...options, pendingBootstrap: 'config-settled' });
  } catch (error) { if (!publicationGuarded || !isCodedError(error, 'CONFIG_VALIDATION')) throw error; }
}
/** Settled binding settings, or defaults while config publication is pending. */
export async function configuredInstallationBinding(projectRoot: string, options: ConfigLoadOptions = {}) {
  if (bootstrapPublishesConfig(await observeBootstrapState(projectRoot), projectRoot)) return getConfigFieldDefault('installation');
  return (await loadComposedConfig(projectRoot, { ...options, pendingBootstrap: 'config-settled', heal: false })).installation;
}
export async function applySuppliedInstallation(projectRoot: string, supplied: unknown, input: InstallationApplyChoices) {
  const operator = choices(input), options = await globalConfigOptions({}); await assertConfiguredInstallationIdentity(projectRoot, true, options); // Snapshot and validate before the lock or bootstrap directory.
  const initial = await prepareSuppliedInstallation(projectRoot, supplied, operator);
  const authority = await assertSuppliedAuthority(projectRoot, initial, options); await approvedEvidence(initial, operator);
  await identityStores(projectRoot, initial, lockTimeout(initial), options).admitWrite(); // before the journal or any bootstrap directory
  await createOwnGlobalFolder([projectRoot, initial.material.layout.root], options);
  return executeInstallation(projectRoot, operator, lockTimeout(initial), options, authority, initial.material.authoredProfile);
}
export async function resumeInstallation(projectRoot: string, input: InstallationApplyChoices) {
  const operator = choices(input), options = await globalConfigOptions({}); await assertConfiguredInstallationIdentity(projectRoot, true, options); const recovery = retained(await observeBootstrapState(projectRoot));
  if (!recovery) throw new InstallationPublicationError('INSTALLATION_PUBLICATION_INVALID');
  const initial = await prepareSuppliedInstallation(projectRoot, recovery.material.authoredProfile, { allowShutdown: operator.allowShutdown }, recovery.material.configuration);
  validateInstallationRecovery(recovery, initial);
  const authority = await assertSuppliedAuthority(projectRoot, initial, options); await approvedEvidence(initial, operator);
  await identityStores(projectRoot, initial, lockTimeout(initial), options).admitWrite();
  await createOwnGlobalFolder([projectRoot, initial.material.layout.root], options);
  return executeInstallation(projectRoot, operator, lockTimeout(initial), options, authority);
}
/** The approved proposal binds the prepared profile. The settled marker setting is independent of that proposal. */
async function assertSuppliedAuthority(projectRoot: string, prepared: PreparedInstallation, options: ConfigLoadOptions, observed?: BootstrapObservation) {
  options = await globalConfigOptions(options);
  if (suppliedPolicyWithinTemplate(prepared.preview)) return null;
  const observation = observed ?? await observeBootstrapState(projectRoot), pending = bootstrapPublishesConfig(observation, projectRoot);
  // A global root can point at the pending project bootstrap directory too.
  const globalIsTarget = pending && await realpath(dirname(await resolveGlobalConfigReadPath(options.env))).catch(() => undefined)
    === await realpath(dirname(prepared.material.layout.bootstrapConfigPath));
  // The config the first call read in place; a resume takes it from the journal (absent before publication: nothing).
  const target = pending ? pendingTargetLayer(observation, prepared) : {};
  const markers = globalIsTarget ? agentEnvironmentFloor(target, {}) : [...new Set([...(await loadComposedConfig(projectRoot, {
    // Both authority checks need the current trusted marker basis.
    ...options, force: true, globalOnly: pending, pendingBootstrap: 'config-settled', heal: false, secretResolver: async () => undefined,
    onWarning: warning => {
      if (warning.code === 'CONFIG_GLOBAL_CORRUPT') throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD', {
        params: { reason: 'installation-authority-global-config', path: warning.path },
      });
    },
  })).cli.agentEnvironment, ...agentEnvironmentFloor({ cli: { agentEnvironment: [] } }, target)])]; // K3: a project config only adds names
  await assertAuthorityWitness('installationProfilePolicy', localPrincipalChannel(), { attest: async () =>
    !automationMarker(process.env, markers) && await attestLocalInteractiveTerminal() });
  return JSON.stringify([pending, [...new Set(markers)].sort()]);
}
/** Reviewer 3853: the first call read the target file itself, as the installation config (global root on the project bootstrap directory) or
 * as the project config; a resume decides from the journal's config preimage, never from the file the publication may already have written.
 * Absent before publication: no layer (the profile is never the authority). Present: publication admits only the target bytes
 * (`installationPublishTargets` encoding), so that file was the prepared configuration. */
function pendingTargetLayer(observation: BootstrapObservation, prepared: PreparedInstallation): unknown {
  const preimage = observation.record?.resources.find(resource => resource.resource === 'config')?.preimageDigest ?? null;
  if (preimage === null) return {};
  const target = `${JSON.stringify(immutableJsonObjectSchema.parse(prepared.material.configuration))}\n`;
  if (preimage !== createHash('sha256').update(target, 'utf8').digest('hex')) throw new InstallationPublicationError('INSTALLATION_PUBLICATION_CONFLICT');
  return prepared.material.configuration;
}
async function approvedEvidence(prepared: PreparedInstallation, operator: InstallationApplyChoices) {
  const evidence = await inspectPreparedInstallation(prepared, operator.dockerExecutable);
  if (evidence.proposalDigest !== operator.proposalDigest) throw new InstallationPublicationError('INSTALLATION_PUBLICATION_CHANGED');
  return evidence;
}
/** The preflight of every installer: the write path's binding rules, and what a source registration knows of the disk. */
export async function admitInstallationWrite(store: FileInstallationIdentityStore, registry: FileProjectAttachmentStore) {
  await store.admitWrite();
  await identityInForce(registry, await store.read());
}
/** The identity stores of the prepared configuration: its layout root and resources and its installation binding settings. */
function identityStores(projectRoot: string, prepared: PreparedInstallation, timeoutMs: number, options: ConfigLoadOptions) {
  const config = validateConfig(versionedConfig(prepared.material.configuration)).config;
  const layout = resolveProductLayout({ projectRoot, root: prepared.material.layout.root, resources: config.layout.resources });
  const installation = new FileInstallationIdentityStore(layout, timeoutMs, undefined, config.installation, undefined, undefined, reserveInitialStore(projectRoot, layout, options, config.installation));
  return { layout, installation, admitWrite: () => admitInstallationWrite(installation, new FileProjectAttachmentStore(layout, options, config.installation.profileMaxBytes, timeoutMs)),
    project: new FileProjectIdentityStore(projectRoot, timeoutMs, undefined, { installationLayout: layout, provenance: 'incidental' }) };
}
function lockTimeout(prepared: PreparedInstallation) {
  return Math.min(getConfigFieldDefault('installation').writeLockTimeoutMs, validateConfig(versionedConfig(prepared.material.configuration)).config.installation.writeLockTimeoutMs);
}
async function executeInstallation(projectRoot: string, operator: InstallationApplyChoices, timeoutMs: number, options: ConfigLoadOptions, authority: string | null, supplied?: unknown) {
  return withInstallationJournal(projectRoot, { timeoutMs }, async journal => {
    const observed = await journal.observe(), recovery = retained(observed), clock = new SystemTrustedClock(); // I40: journal times are compared (TIME_ORDER)
    if (!supplied && !recovery) throw new InstallationPublicationError('INSTALLATION_PUBLICATION_INVALID');
    const prepared = await prepareSuppliedInstallation(projectRoot, supplied ?? recovery!.material.authoredProfile,
      { allowShutdown: operator.allowShutdown }, recovery?.material.configuration);
    if (recovery) validateInstallationRecovery(recovery, prepared);
    const evidence = await approvedEvidence(prepared, operator);
    if (await assertSuppliedAuthority(projectRoot, prepared, options, observed) !== authority) throw new InstallationPublicationError('INSTALLATION_PUBLICATION_CHANGED');
    const { layout, installation: installationIdentity, project: projectIdentity, admitWrite } = identityStores(projectRoot, prepared, timeoutMs, options);
    await admitWrite(); // re-admitted under the journal lock, before any target is published
    const consent: InstallationConsent = recovery?.consent ?? Object.freeze({ schemaVersion: 1, mode: 'operator-custom',
      id: randomUUID(), atMs: Date.now(), proposalDigest: operator.proposalDigest, principal: prepared.preview.principal });
    // KC-R5: the project binding is decided from this transaction's journal record (its first ledger), inside the transaction, before commit.
    const binding = installationProjectBinding(projectRoot, layout, installationIdentity, projectIdentity, timeoutMs);
    const result = await new InstallationPublicationApplication({ journal, ...installationPublicationPorts(projectRoot, prepared),
      revalidateEvidence: () => inspectPreparedInstallation(prepared, operator.dockerExecutable), now: () => clock.sample().wallMs,
      bindProject: binding.bindProject }).apply(prepared, evidence, consent);
    // The default secret store follows a first policy publication, read from the journal record (its absent pre-image), also after a resume.
    const policyAbsent = (await journal.observe()).record?.resources.some(resource => resource.resource === 'policy' && resource.preimageDigest === null) ?? false;
    await ensureLocalPrefixCacheSaltKey(layout); // VLLM-CACHE-SALT: the installation's salt secret exists from init (older installations: first use)
    return { result, policyAbsent, scopeId: prepared.preview.scopeId };
  }).then(async ({ result, policyAbsent, scopeId }) => policyAbsent && result.status === 'installed'
    ? Object.freeze({ ...result, secretStore: await defaultSecretStore(projectRoot, scopeId, options) }) : result);
}
