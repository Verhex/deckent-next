import { createHash, randomUUID } from 'node:crypto';
import { localProjectAttachmentPorts } from '#adapters/index.js';
import { projectAttachmentCommandSchema } from '#domain/index.js';
import { assertGlobalConfigEnvironment, ErrorRegistry, globalConfigOptions, isCodedError, resolveLocale, shellCommand, SystemTrustedClock, type ConfigLoadOptions, type Locale } from '#platform/index.js';
import { configuredAttachmentStore } from '#composition/core/scoped-request/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { policyTemplateRecovery } from '#engine/index.js';
import { observeBootstrapState } from '#platform/index.js';
import { createConfiguredConfigApplication, resolveConfiguredConfigPrincipal, snapshotConfiguredConfig } from '#composition/core/config/index.js';
import { configuredProjectAttachment, executeAttachmentCommand, prepareConfiguredAttachmentDirectory } from './attachment.js';
import { amendPolicyTemplateRecovery, publishedReservedIdentity } from './policy-template.js';
import { defaultSecretStore } from './secret-default.js';
import { globalFolderHold, globalStore, registerCommand, type GlobalFolderCause } from './global-folder-state.js';

type Hold = NonNullable<Awaited<ReturnType<typeof globalFolderHold>>>;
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
const approvable = (cause: GlobalFolderCause) => cause === 'device' || cause === 'unrecorded';
/** The one statement every surface shows while the first setup's global folder is unproven: why, what was left undone and the next command. A
 * person's approval runs through `terminal attach --register --apply`; another directory cannot be approved, so there the person's own store and
 * language commands stay available. Reads only. */
export async function inspectSetupGlobalFolder(projectRoot: string, options: ConfigLoadOptions & Readonly<{ language: Locale }>) {
  const hold = await globalFolderHold(projectRoot, options);
  if (!hold) return;
  const { scopeId, cause, store, language } = hold, here = await registeredHere(projectRoot, hold, options);
  const kept = await keptRecord(projectRoot, hold, options);
  const skipped = [...(store === null ? ['secretStore' as const] : []), ...(here ? [] : ['registration' as const]), ...(language ? [] : ['language' as const])];
  return Object.freeze({ folder: hold.registry.global.root, cause, skipped: Object.freeze(skipped),
    registers: here || !kept && await originVerified(projectRoot, hold, options), ...(kept ? { keptRecord: true } : {}),
    ...(hold.committed && approvable(cause) ? { command: registerCommand(scopeId, '--apply') } : {}),
    commands: Object.freeze(approvable(cause) ? {} : {
      ...(store === null ? { secretStore: shellCommand(['deckent', 'secret', 'store', '--to', 'core.secret-store.encrypted-file@1', '--scope', scopeId]) } : {}),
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
  const writes = { registration: verified && (!registration || registration.unregistered === true && !kept),
    secretStore: store === null, language: language ? null : resolveLocale(options.language, options.env) };
  const globalFolder = { folder: hold.registry.global.root, cause, registrations, registeredHere: here, originVerified: verified, ...(kept ? { keptRecord: true } : {}), writes };
  const planDigest = createHash('sha256').update(JSON.stringify(['deckent.global-folder-approval.v1', projectRoot, hold.scopeId, current, hold.record.planDigest, globalFolder])).digest('hex');
  // The source is shown too: a person recognizes what they would register.
  return Object.freeze({ schemaVersion: 1 as const, status: 'preview' as const, scopeId: hold.scopeId, source: { projectRoot: config.projectRoot, scopeId: hold.scopeId }, planDigest, globalFolder });
}
/** A person's approval of the folder in use (owner 355): the witness first, then the evidence into the committed installation record, then the
 * setup's own steps. Another installation's registration stays; this one is not registered beside it. */
async function approve(projectRoot: string, expect: string, hold: Hold, options: ConfigLoadOptions & Readonly<{ language?: Locale }>) {
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false, force: true }), store = configuredAttachmentStore(config, options);
  const ports = localProjectAttachmentPorts(config, options, store);
  await ports.authorize();
  const scopeId = hold.scopeId;
  // A missing folder (no digest was recorded to compare) is created, empty and private, only here: after the person's witness, only for the card
  // that showed it missing, and only by this command (an exclusive create; one that appeared meanwhile is somebody else's and is refused).
  let created: string | null = null;
  if (!hold.current) {
    if ((await approvalPreview(projectRoot, hold, options)).planDigest !== expect || !approvable(hold.cause)) throw ErrorRegistry.createError('PROJECT_ATTACHMENT_CHANGED');
    created = await hold.registry.createMissingGlobalFolder();
  }
  // The key store and the language are published into the folder selected here, before the card's digest is compared again (bound there). The
  // inspections keep reading it by its name, so a link in its place is still refused rather than followed.
  const bound = await globalConfigOptions(options);
  // Before the lock is made in it: the name still leads to the directory created above.
  if (created && (await hold.registry.registrationTarget().catch(() => null)) !== created) throw ErrorRegistry.createError('PROJECT_ATTACHMENT_CHANGED');
  const preview = await store.hold(async () => {
    const fresh = await globalFolderHold(projectRoot, options);
    // The card of a missing folder is compared as it was shown: the folder this command created, and nothing in it that changes what it promised.
    const seen = fresh && await approvalPreview(projectRoot, created ? { ...fresh, current: null } : fresh, options);
    if (!fresh?.current || !seen || seen.planDigest !== expect || !approvable(fresh.cause) || created && fresh.current.target !== created) throw ErrorRegistry.createError('PROJECT_ATTACHMENT_CHANGED');
    // The publications are bound to the folder selected by name above: it is the one just compared.
    await assertGlobalConfigEnvironment(bound.env);
    await amendPolicyTemplateRecovery(projectRoot, fresh.record, recovery => ({ ...recovery, globalFolderApproval: {
      targetDigest: fresh.current!.target, targetInode: fresh.current!.inode, cause: fresh.cause, atMs: new SystemTrustedClock().sample().wallMs,
      issuer: ports.actor.issuer, subject: ports.actor.subject, done: false } }));
    return { ...seen, target: fresh.current.target };
  });
  const { writes, registeredHere: here } = preview.globalFolder;
  // The registration and the approval record are
  // checked against the directory the card showed: another one at the same path gets neither, and the hold shows a new card.
  const shown = () => hold.registry.assertRegistrationTarget(preview.target);
  await shown();
  const secretStore = writes.secretStore ? (await defaultSecretStore(projectRoot, scopeId, bound)).status : 'kept';
  let registration: 'registered' | 'kept' | 'other' | 'unverified' | 'preserved' = here ? 'kept' : preview.globalFolder.keptRecord ? 'preserved' : hold.registration ? 'other' : preview.globalFolder.originVerified ? 'kept' : 'unverified';
  if (writes.registration) {
    const application = await configuredProjectAttachment(projectRoot, options), source = await application.registrationPreview(projectRoot, scopeId);
    await application.register(projectRoot, scopeId, source.planDigest, undefined, preview.target);
    registration = 'registered';
  }
  if (writes.language) {
    const snapshot = await snapshotConfiguredConfig(projectRoot, bound, 'global');
    await createConfiguredConfigApplication(projectRoot, bound).set({ keyPath: 'language', value: writes.language, layer: 'global', expect: snapshot.digest,
      principal: await resolveConfiguredConfigPrincipal(projectRoot, scopeId, bound), scopeId, commandId: randomUUID() });
  }
  await shown();
  // The record ends as an uninterrupted setup in this folder would: each held step gets its outcome. A store that could not be selected keeps the
  // approval open, so the same command offers it again.
  const unfinished = secretStore === 'not-set';
  await amendPolicyTemplateRecovery(projectRoot, hold.record, recovery => {
    const steps = recovery['steps'] as Record<string, unknown> | undefined;
    return { ...recovery, globalFolderApproval: { ...recovery['globalFolderApproval'] as Record<string, unknown>, done: !unfinished }, globalFolderSkipped: unfinished ? ['secretStore'] : [], ...(steps ? { steps: { ...steps,
      ...(steps['secretStore'] === 'not-set' ? { secretStore } : {}), ...(steps['registration'] && preview.globalFolder.originVerified ? { registration: registration === 'registered' || registration === 'preserved' ? registration : 'kept' } : {}) } } : {}) };
  });
  return Object.freeze({ schemaVersion: 1 as const, status: 'approved' as const, scopeId, globalFolder: preview.globalFolder.folder, secretStore, registration,
    language: writes.language });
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
    if (hold?.committed && hold.scopeId === command.scopeId && hold.cause !== 'unsafe') {
      // Another directory than the first setup used is never approved: the person returns to that folder.
      if (!approvable(hold.cause)) throw ErrorRegistry.createError('INSTALLATION_GLOBAL_FOLDER_DIFFERENT', { params: { folder: hold.registry.global.root } });
      return command.action === 'register' ? approve(root, command.expect, hold, options) : approvalPreview(root, hold, options);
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
