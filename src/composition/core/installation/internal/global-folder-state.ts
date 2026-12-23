import { lstat } from 'node:fs/promises';
import { createInstallationSecretStoreSelection } from '#adapters/index.js';
import { olderPendingRecovery, policyTemplateGlobalFolder, type PolicyTemplateGlobalFolder } from '#engine/index.js';
import { ErrorRegistry, loadConfigLanguage, normalizeGlobalScopePlatform, observeBootstrapState, readGlobalFolder, sameGlobalFolder, shellCommand, type ConfigLoadOptions, type GlobalFolder } from '#platform/index.js';
import { configuredAttachmentStore } from '#composition/core/scoped-request/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';

export const registerCommand = (scopeId: string, action: '--preview' | '--apply') => shellCommand(['deckent', 'terminal', 'attach', '--register', '--scope', scopeId, action]);
/** The global folder's store, read from the installation layer alone: a pending first installation has no project configuration to read yet. */
export const globalStore = async (projectRoot: string, options: ConfigLoadOptions) =>
  configuredAttachmentStore(await loadComposedConfig(projectRoot, { ...options, globalOnly: true, heal: false, force: true }), options);
const windows = (options: ConfigLoadOptions) => normalizeGlobalScopePlatform(options.platform ?? process.platform, options.env ?? process.env) === 'win32';
/** Owner 355: nothing is written automatically unless the folder in use is the recorded one. `null`: nothing to prove. */
export async function globalFolderProven(projectRoot: string, options: ConfigLoadOptions, target: string | null): Promise<boolean> {
  // Native Windows writes no key store default, so there is nothing to prove there.
  if (target === null || windows(options)) return true;
  return (await globalStore(projectRoot, options)).assertRegistrationTarget(target).then(() => true, () => false);
}
/** A setup stage a person chose on a card that showed the global folder writes only while the path still holds that directory. */
export async function assertShownFolder({ env, platform, shownFolder }: ConfigLoadOptions & Readonly<{ shownFolder?: GlobalFolder }>): Promise<void> {
  if (!shownFolder) return;
  const now = await readGlobalFolder(env ?? process.env, platform ?? process.platform).catch(() => null);
  // A folder shown before it existed is recognised by its path (its first write creates it); one shown with an identity keeps that identity.
  if (!now || !sameGlobalFolder(shownFolder, now)) throw ErrorRegistry.createError('CONFIG_CONCURRENT_REVISION_HOLD');
}
/** The same proof as `globalFolderProven`, repeated by a writer right before each publication. */
export const globalFolderCheck = (projectRoot: string, options: ConfigLoadOptions, target: string | null) => async () => {
  if (target !== null && !windows(options)) await (await globalStore(projectRoot, options)).assertRegistrationTarget(target);
};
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
  const registry = await globalStore(projectRoot, options);
  const current = await registry.registrationTargetParts().catch(() => null), cause = await causeOf(recorded, current, registry.global.root) ?? recorded.approving;
  if (!cause) return;
  const env = options.env ?? process.env, platform = options.platform ?? process.platform;
  const store = await createInstallationSecretStoreSelection(env, platform).read().then(selection => selection.store, () => null);
  const language = await loadConfigLanguage(projectRoot, options).catch(() => undefined);
  const committed = record.phase === 'committed', steps = record.recovery['steps'] as Record<string, unknown> | undefined;
  const unfinished = !committed || Object.values(steps ?? {}).includes('pending') || recorded.skipped.length > 0 || recorded.approving !== null;
  if (cause === 'device' && !unfinished && store !== null && language) return;
  const registration = await registry.registration().catch(() => null);
  return { record, scopeId, registry, current, cause, committed, skipped: recorded.skipped, store, language, registration };
}
