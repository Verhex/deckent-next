import { createHash, randomUUID } from 'node:crypto';
import { FileInstallationIdentityStore, FileProjectIdentityStore, localProjectAttachmentPorts } from '#adapters/index.js';
import { projectAttachmentCommandSchema } from '#domain/index.js';
import { canonicalLocation, ErrorRegistry, globalConfigOptions, globalFolderNamedByLink, isCodedError, resolveLocale, shellCommand, SystemTrustedClock, type ConfigLoadOptions, type Locale } from '#platform/index.js';
import { configuredAttachmentStore } from '#composition/core/scoped-request/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { ENCRYPTED_FILE_SECRET_STORE_ID, policyTemplateRecovery } from '#engine/index.js';
import { observeBootstrapState } from '#platform/index.js';
import { createConfiguredConfigApplication, resolveConfiguredConfigPrincipal, snapshotConfiguredConfig } from '#composition/core/config/index.js';
import { admitInstallationWrite } from './apply.js';
import { configuredProjectAttachment, executeAttachmentCommand, prepareConfiguredAttachmentDirectory, previewsSource } from './attachment.js';
import { amendPolicyTemplateRecovery, publishedReservedIdentity } from './policy-template.js';
import { defaultSecretStore } from './secret-default.js';
import { globalFolderHold, globalStore, readRegistration, registerCommand, type GlobalFolderCause } from './global-folder-state.js';

const oneLine = (path: string) => path.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' '); // a path shown to a person carries no control text
type Hold = NonNullable<Awaited<ReturnType<typeof globalFolderHold>>>;
const storeCommand = (scopeId: string) => shellCommand(['deckent', 'secret', 'store', '--to', ENCRYPTED_FILE_SECRET_STORE_ID, '--scope', scopeId]);
/** The registration application's own answer, never a second rule here: whether `register` refuses this source. */
const refused = async (projectRoot: string, scopeId: string, options: ConfigLoadOptions) =>
  await (await configuredProjectAttachment(projectRoot, options)).registrationRefusal(projectRoot, scopeId) !== null;
const registeredHere = async (projectRoot: string, hold: Hold, options: ConfigLoadOptions) => {
  const config = await loadComposedConfig(projectRoot, { ...options, globalOnly: true, heal: false, force: true });
  // A pending setup has no verified source yet (`register` refuses it as unfinished), so no record is claimed for it.
  if (!hold.committed || !hold.registration || hold.registration.unregistered || hold.registration.source.projectRoot !== config.projectRoot
    || hold.registration.source.scopeId !== hold.scopeId) return false;
  // A live record of this folder and scope is this installation's only when `register` accepts this source (the same identity).
  try { return !await refused(projectRoot, hold.scopeId, options); }
  catch (error) { if (isCodedError(error, 'PROJECT_ATTACHMENT_UNAVAILABLE')) return false; throw error; } // no identity to show: not claimed
};
/** Registration needs an identity this setup itself published; an older record's origin is unverified and keeps its own preview. */
const originVerified = async (projectRoot: string, hold: Hold, options: ConfigLoadOptions) => {
  const reservation = policyTemplateRecovery(hold.record.recovery)?.reservation;
  return !!reservation && publishedReservedIdentity(projectRoot, reservation, options);
};
/** A removed record `register` cannot write again stays as it is: approval promises no registration over it. */
const keptRecord = async (projectRoot: string, hold: Hold, options: ConfigLoadOptions) => hold.committed && hold.registration?.unregistered === true
  && await originVerified(projectRoot, hold, options) && refused(projectRoot, hold.scopeId, options);
/** The installation and project identities this folder holds now, read only: what an approval is about. */
async function heldIdentities(projectRoot: string, options: ConfigLoadOptions) {
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false, force: true }), timeoutMs = config.configFile.writeLockTimeoutMs;
  const installation = await new FileInstallationIdentityStore(config.productLayout, timeoutMs, undefined, config.installation).read();
  return { config, installation, project: await new FileProjectIdentityStore(config.projectRoot, timeoutMs).read() };
}
const approvable = (cause: GlobalFolderCause) => cause === 'device' || cause === 'unrecorded';
/** The one statement every surface shows while the first setup's global folder is unproven: why, what was left undone and the next command. A
 * person's approval runs through `terminal attach --register --apply`; another directory cannot be approved, so there the person's own store and
 * language commands stay available. Reads only. */
export async function inspectSetupGlobalFolder(projectRoot: string, options: ConfigLoadOptions & Readonly<{ language: Locale }>) {
  options = await globalConfigOptions(options); // the hold and every read behind its notice answer for one folder
  const hold = await globalFolderHold(projectRoot, options);
  if (!hold) return;
  const { scopeId, cause, store, language } = hold, here = await registeredHere(projectRoot, hold, options);
  const kept = await keptRecord(projectRoot, hold, options);
  const skipped = [...(store === null ? ['secretStore' as const] : []), ...(here ? [] : ['registration' as const]), ...(language ? [] : ['language' as const])];
  return Object.freeze({ folder: hold.registry.global.root, cause, skipped: Object.freeze(skipped),
    registers: here || !kept && await originVerified(projectRoot, hold, options), ...(kept ? { keptRecord: true } : {}),
    ...(hold.committed && approvable(cause) ? { command: registerCommand(scopeId, '--apply') } : {}),
    commands: Object.freeze(approvable(cause) ? {} : {
      ...(store === null ? { secretStore: storeCommand(scopeId) } : {}),
      ...(language ? {} : { language: shellCommand(['deckent', 'config', 'set', 'language', JSON.stringify(options.language), '--global']) }) }) });
}
/** What the person approves; its digest is the approval's `expect`, so a folder or registry that changed after the card is refused. */
async function approvalPreview(projectRoot: string, hold: Hold, options: ConfigLoadOptions & Readonly<{ language?: Locale }>) {
  const { registration, current, cause, store, language } = hold, here = await registeredHere(projectRoot, hold, options);
  const registrations = registration && !registration.unregistered
    ? [{ projectRoot: registration.source.projectRoot, scopeId: registration.source.scopeId }] : [];
  const verified = here || await originVerified(projectRoot, hold, options);
  const config = await loadComposedConfig(projectRoot, { ...options, globalOnly: true, heal: false, force: true });
  const kept = await keptRecord(projectRoot, hold, options);
  // A folder that does not exist yet is only created by this answer, so its card promises no write.
  const writes = current ? { registration: verified && (!registration || registration.unregistered === true && !kept),
    secretStore: store === null, language: language ? null : resolveLocale(options.language, options.env) } : { registration: false, secretStore: false, language: null };
  const globalFolder = { folder: hold.registry.global.root, cause, registrations, registeredHere: here, originVerified: verified, ...(kept ? { keptRecord: true } : {}),
    ...(current ? {} : { creates: true }), writes };
  const { installation, project } = await heldIdentities(projectRoot, options);
  const identity = { installationId: installation.status === 'available' ? installation.value.installationId : null,
    projectId: project.status === 'available' ? project.value.projectId : null };
  // A removed record this approval writes over: the folders that lose their registration with it are part of the answer.
  const dropsProjects = writes.registration && registration ? (await (await configuredProjectAttachment(projectRoot, options)).registrationPreview(projectRoot, hold.scopeId)).dropsProjects : undefined;
  // The card's digest names these identities: an answer given for others is refused.
  const planDigest = createHash('sha256').update(JSON.stringify(['deckent.global-folder-approval.v1', projectRoot, hold.scopeId, current, hold.record.planDigest, globalFolder, identity, ...(dropsProjects ? [dropsProjects] : [])])).digest('hex');
  // The source is shown too: a person recognizes what they would register.
  const card = Object.freeze({ schemaVersion: 1 as const, status: 'preview' as const, scopeId: hold.scopeId, source: { projectRoot: config.projectRoot, scopeId: hold.scopeId }, planDigest, globalFolder, ...(dropsProjects ? { dropsProjects } : {}) });
  return { card, identity };
}
/** A person's approval of the folder in use (owner 355): the witness first, then the evidence into the committed installation record, then the
 * setup's own steps. Another installation's registration stays; this one is not registered beside it. */
async function approve(projectRoot: string, expect: string, hold: Hold, options: ConfigLoadOptions & Readonly<{ language?: Locale }>) {
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false, force: true }), store = configuredAttachmentStore(config, options);
  const ports = localProjectAttachmentPorts(config, options, store);
  await ports.authorize();
  // The installer preflight (#306): an identity that is not where it was recorded gets no approval record either.
  await admitInstallationWrite(new FileInstallationIdentityStore(config.productLayout, config.configFile.writeLockTimeoutMs, undefined, config.installation), store);
  // A committed setup published both identities before its commit: one that is gone is restored, never made again by an approval. A setup cut
  // before that has a pending record and is completed by the setup command itself.
  const assertIdentities = async (shown?: Readonly<{ installationId: string | null; projectId: string | null }>) => {
    const { installation, project } = await heldIdentities(projectRoot, options);
    if (installation.status !== 'available') throw ErrorRegistry.createError('INSTALLATION_IDENTITY_UNAVAILABLE',
      installation.reason === 'not-created' ? { params: { state: 'missing', root: config.projectRoot, data: config.productLayout.root } } : {});
    if (project.status !== 'available') throw ErrorRegistry.createError('PROJECT_IDENTITY_UNAVAILABLE', { params: { binding: 'install', reason: 'unproven' } });
    if (shown && (installation.value.installationId !== shown.installationId || project.value.projectId !== shown.projectId)) throw ErrorRegistry.createError('PROJECT_ATTACHMENT_CHANGED');
  };
  await assertIdentities();
  await readRegistration(hold.registry); // an unreadable shared record refuses before the first write
  const scopeId = hold.scopeId;
  // An answer for another card writes nothing, not even the lock's own folder.
  if ((await approvalPreview(projectRoot, hold, options)).card.planDigest !== expect || !approvable(hold.cause)) throw ErrorRegistry.createError('PROJECT_ATTACHMENT_CHANGED');
  // The answer to a missing folder's card creates it and nothing more: it never carries to a write. The folder that now exists has its own card.
  if (!hold.current) {
    await hold.registry.createMissingGlobalFolder();
    return Object.freeze({ schemaVersion: 1 as const, status: 'folder-created' as const, scopeId, globalFolder: hold.registry.global.root, command: registerCommand(scopeId, '--apply') });
  }
  // The key store and the language are published into the folder selected here, before the card's digest is compared again (bound there). The
  // inspections keep reading it by its name, so a link in its place is still refused rather than followed.
  const bound = await globalConfigOptions(options);
  const preview = await store.hold(async () => {
    const fresh = await globalFolderHold(projectRoot, options);
    const seen = fresh && await approvalPreview(projectRoot, fresh, options);
    if (!fresh?.current || !seen || seen.card.planDigest !== expect || !approvable(fresh.cause)) throw ErrorRegistry.createError('PROJECT_ATTACHMENT_CHANGED');
    await amendPolicyTemplateRecovery(projectRoot, fresh.record, recovery => ({ ...recovery, globalFolderApproval: {
      targetDigest: fresh.current!.target, targetInode: fresh.current!.inode, cause: fresh.cause, atMs: new SystemTrustedClock().sample().wallMs,
      issuer: ports.actor.issuer, subject: ports.actor.subject, done: false } }));
    return { ...seen.card, identity: seen.identity, target: fresh.current.target };
  });
  const { writes, registeredHere: here } = preview.globalFolder;
  // The registration and the approval record are
  // checked against the directory the card showed: another one at the same path gets neither, and the hold shows a new card.
  const shown = () => hold.registry.assertRegistrationTarget(preview.target);
  await shown();
  const selection = writes.secretStore ? await defaultSecretStore(projectRoot, scopeId, bound, undefined, 'existing') : undefined, secretStore = selection?.status ?? 'kept';
  await assertIdentities(preview.identity); // lost or another one since the answer: the approval stays open and is given again once the identity is restored
  let registration: 'registered' | 'kept' | 'other' | 'unverified' | 'preserved' = here ? 'kept' : preview.globalFolder.keptRecord ? 'preserved' : hold.registration ? 'other' : preview.globalFolder.originVerified ? 'kept' : 'unverified';
  if (writes.registration) {
    const application = await configuredProjectAttachment(projectRoot, options), source = await application.registrationPreview(projectRoot, scopeId);
    // Only the installation the card was about: `register` compares this preview's source again under its lock.
    const { installationId, projectId } = preview.identity;
    if (JSON.stringify(source.dropsProjects ?? []) !== JSON.stringify(preview.dropsProjects ?? [])) throw ErrorRegistry.createError('PROJECT_ATTACHMENT_CHANGED'); // and only the losses it named
    if (!installationId || !projectId || !previewsSource(source.source, config.productLayout, { installationId, projectId })) throw ErrorRegistry.createError('PROJECT_ATTACHMENT_CHANGED');
    await application.register(projectRoot, scopeId, source.planDigest, undefined, preview.target);
    registration = 'registered';
  }
  if (writes.language) {
    const snapshot = await snapshotConfiguredConfig(projectRoot, bound, 'global');
    await createConfiguredConfigApplication(projectRoot, bound, undefined, undefined, undefined, 'existing').set({ keyPath: 'language', value: writes.language, layer: 'global', expect: snapshot.digest,
      principal: await resolveConfiguredConfigPrincipal(projectRoot, scopeId, bound), scopeId, commandId: randomUUID() });
  }
  await shown(); await assertIdentities(preview.identity);
  // The record ends as an uninterrupted setup in this folder would: each held step gets its outcome. A store that could not be selected is an
  // outcome too (owner 355): it is recorded with its reason and never retried; keys stay in the environment until a person opens the store.
  await amendPolicyTemplateRecovery(projectRoot, hold.record, recovery => {
    const steps = recovery['steps'] as Record<string, unknown> | undefined;
    return { ...recovery, globalFolderApproval: { ...recovery['globalFolderApproval'] as Record<string, unknown>, done: true, ...(selection?.code ? { secretStoreCode: selection.code } : {}) }, globalFolderSkipped: [], ...(steps ? { steps: { ...steps,
      ...(steps['secretStore'] === 'not-set' ? { secretStore } : {}), ...(steps['registration'] && preview.globalFolder.originVerified ? { registration: registration === 'registered' || registration === 'preserved' ? registration : 'kept' } : {}) } } : {}) };
  });
  return Object.freeze({ schemaVersion: 1 as const, status: 'approved' as const, scopeId, globalFolder: preview.globalFolder.folder, secretStore, registration,
    language: writes.language,
    ...(secretStore === 'not-set' ? { storeCommand: storeCommand(scopeId) } : {}) });
}
/** The same command after an approval that kept a removed record: nothing is left to do, so it says that again instead of refusing. */
async function completedKeepingRecord(projectRoot: string, scopeId: string, options: ConfigLoadOptions) {
  const { record } = await observeBootstrapState(projectRoot);
  if (record?.phase !== 'committed' || record.recovery['scopeId'] !== scopeId
    || policyTemplateRecovery(record.recovery)?.steps.registration !== 'preserved' || !await refused(projectRoot, scopeId, options)) return;
  return Object.freeze({ schemaVersion: 1 as const, status: 'approved' as const, scopeId, globalFolder: (await globalStore(projectRoot, options)).global.root,
    secretStore: 'kept' as const, registration: 'preserved' as const, language: null, planDigest: record.planDigest });
}
/** The attachment commands, with the one difference a held first setup makes: registering there is the person's approval of that global folder. */
export async function executeConfiguredProjectAttachment(root: string, input: unknown, options: ConfigLoadOptions & Readonly<{ language?: Locale }> = {}, confirm?: (path: string) => Promise<boolean>) {
  const command = projectAttachmentCommandSchema.parse(input);
  if (command.action === 'register' || command.action === 'register-preview') {
    if (confirm) await prepareConfiguredAttachmentDirectory(root, options, confirm);
    const hold = await globalFolderHold(root, options);
    // The caller's selection writes through a link to whatever it leads to: a held folder is never registered that way.
    const link = hold ? await globalFolderNamedByLink(options.env) : null;
    if (link) throw ErrorRegistry.createError('INSTALLATION_FILE_UNSAFE', { params: { reason: 'global-link',
      path: oneLine(link), folder: oneLine(await canonicalLocation(link)) } });
    if (hold?.committed && hold.scopeId === command.scopeId && hold.cause !== 'unsafe') {
      // Another directory than the first setup used is never approved: the person returns to that folder.
      if (!approvable(hold.cause)) throw ErrorRegistry.createError('INSTALLATION_GLOBAL_FOLDER_DIFFERENT', { params: { folder: hold.registry.global.root } });
      return command.action === 'register' ? approve(root, command.expect, hold, options) : (await approvalPreview(root, hold, options)).card;
    }
    const done = !hold && await completedKeepingRecord(root, command.scopeId, options);
    if (done) {
      // Saying "approved" to the approval command answers the person only: the same witness as the approval itself.
      if (command.action === 'register') {
        const config = await loadComposedConfig(root, { ...options, heal: false, force: true });
        await localProjectAttachmentPorts(config, options, configuredAttachmentStore(config, options)).authorize();
      }
      return done;
    }
  }
  return executeAttachmentCommand(root, command, options, confirm);
}
