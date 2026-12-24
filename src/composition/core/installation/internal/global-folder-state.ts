import { lstat } from 'node:fs/promises';
import { createInstallationSecretStoreSelection } from '#adapters/index.js';
import { olderPendingRecovery, policyTemplateGlobalFolder, type PolicyTemplateGlobalFolder } from '#engine/index.js';
import { ErrorRegistry, globalConfigOptions, globalFolderNamedByLink, isCodedError, loadConfigLanguage, normalizeGlobalScopePlatform, observeBootstrapState, shellCommand, type ConfigLoadOptions } from '#platform/index.js';
import { configuredAttachmentStore } from '#composition/core/scoped-request/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';

export const registerCommand = (scopeId: string, action: '--preview' | '--apply') => shellCommand(['deckent', 'terminal', 'attach', '--register', '--scope', scopeId, action]);
/** The shared record as this installation reads it. An unsafe folder or file is refused under its own code, never as an unexpected failure. */
export const readRegistration = (store: ReturnType<typeof configuredAttachmentStore>) => store.registration().catch((error: unknown) => {
  if (isCodedError(error, 'INSTALLATION_FILE_UNSAFE')) throw ErrorRegistry.createError(error.code, { params: { ...error.params as Record<string, string> }, cause: error });
  throw error;
});
/** The global folder's store, read from the installation layer alone: a pending first installation has no project configuration to read yet. */
export const globalStore = async (projectRoot: string, options: ConfigLoadOptions) => {
  // Every global read judges the folder the product writes (the caller's selection, or one made now), never the name it was configured with.
  const selected = await globalConfigOptions(options);
  return configuredAttachmentStore(await loadComposedConfig(projectRoot, { ...selected, globalOnly: true, heal: false, force: true }), selected);
};
const windows = (options: ConfigLoadOptions) => normalizeGlobalScopePlatform(options.platform ?? process.platform, options.env ?? process.env) === 'win32';
/** Owner 355: nothing is written automatically unless the folder in use is the recorded one. `null`: nothing to prove. */
export async function globalFolderProven(projectRoot: string, options: ConfigLoadOptions, target: string | null): Promise<boolean> {
  // Native Windows writes no key store default, so there is nothing to prove there.
  if (target === null || windows(options)) return true;
  return (await globalStore(projectRoot, options)).assertRegistrationTarget(target).then(() => true, () => false);
}
/** Why the folder in use is not proven: `device` the same directory under another device number, `unrecorded` the setup recorded no digest to
 * compare, `folder` another directory, `unsafe` it cannot be read as a safe folder. Only the first two can be approved by a person. */
export type GlobalFolderCause = 'device' | 'unrecorded' | 'folder' | 'unsafe';
async function causeOf(recorded: PolicyTemplateGlobalFolder, current: Readonly<{ target: string; inode: string }> | null, root: string): Promise<GlobalFolderCause | null> {
  // A folder that is not there is not the recorded one (or nothing was recorded to compare); one that is there and cannot be captured is unsafe.
  if (!current) return lstat(root).then(() => 'unsafe', error => (error as NodeJS.ErrnoException).code !== 'ENOENT' ? 'unsafe' : recorded.inode ? 'folder' : 'unrecorded');
  if (current.target === recorded.target) return null;
  if (recorded.inode && recorded.inode !== current.inode) return 'folder';
  return recorded.target && recorded.inode ? 'device' : 'unrecorded';
}
/** The first setup's hold on the global folder, read only; undefined when there is none. A renumbered device alone holds nothing once that
 * setup left nothing undone (a finished installation must not be held again after a restart). What another installation put into a folder
 * proves nothing. */
export async function globalFolderHold(projectRoot: string, options: ConfigLoadOptions) {
  const { record } = await observeBootstrapState(projectRoot), scopeId = record?.recovery['scopeId'];
  const recorded = record && policyTemplateGlobalFolder(olderPendingRecovery(record) ?? record.recovery);
  if (!record || !recorded || typeof scopeId !== 'string' || windows(options)) return;
  options = await globalConfigOptions(options); // an unselected reader would take a linked folder for an unreadable one and hold a finished setup
  const registry = await globalStore(projectRoot, options);
  const current = await registry.registrationTargetParts().catch(() => null);
  let cause = await causeOf(recorded, current, registry.global.root) ?? recorded.approving;
  if (!cause) return;
  const env = options.env ?? process.env, platform = options.platform ?? process.platform;
  const store = await createInstallationSecretStoreSelection(env, platform).read().then(selection => selection.store, () => null);
  const language = await loadConfigLanguage(projectRoot, options).catch(() => undefined);
  const committed = record.phase === 'committed', steps = record.recovery['steps'] as Record<string, unknown> | undefined;
  const unfinished = !committed || Object.values(steps ?? {}).includes('pending') || recorded.skipped.length > 0 || recorded.approving !== null;
  // A store step recorded `not-set` is an outcome too (owner 355): it does not hold a finished installation again.
  if (cause === 'device' && !unfinished && (store !== null || steps?.['secretStore'] === 'not-set') && language) return;
  // A held folder is never approved through a link standing where it is named: the person would approve whatever it leads to now.
  if (await globalFolderNamedByLink(options.env)) cause = 'unsafe';
  const registration = await registry.registration().catch(() => null);
  return { record, scopeId, registry, current, cause, committed, skipped: recorded.skipped, store, language, registration };
}
