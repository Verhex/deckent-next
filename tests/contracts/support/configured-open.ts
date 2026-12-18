import { loadConfig, prepareProductDirectory, prepareProductFile, type ConfigLoadOptions } from '#platform/index.js';
import { FileArtifactStore, FileInstallationIdentityStore, FileProjectIdentityStore, pinCatalogProject, GitWorkspaceBroker, openSqliteAttemptStore, resolveGitWorkTarget, validateExecutionSupervisorProfile, type GitWorkspaceOptions } from '#adapters/index.js';

/** The installation and project identities `deckent init` publishes: the service's background passes create neither. KC-R4: this models a verified
 * fresh installation (install provenance, pinned catalog guard), so configured catalog writes are admitted; incidental publication is not. */
export async function publishConfiguredIdentities(projectRoot: string, options: ConfigLoadOptions = {}) {
  const config = await loadConfig(projectRoot, { ...options, heal: false }), timeout = config.configFile.writeLockTimeoutMs;
  await new FileInstallationIdentityStore(config.productLayout, timeout, undefined, config.installation).loadOrCreate();
  const project = await new FileProjectIdentityStore(config.projectRoot, timeout, undefined, { installationLayout: config.productLayout, provenance: 'install' }).loadOrCreate();
  if (!config.installation.sharedRegistrationId) await pinCatalogProject(config.productLayout, config.projectRoot, project.projectId, timeout);
}

/** Test opener. The configured adapter is chosen here; application and domain never branch on database brand.
 * No command ingress is exposed: the caller still supplies a verified principal and policy to the application.
 * Fixed to the allow migration posture (production opens use forbid).
 */
export async function openConfiguredAttemptStore(projectRoot: string, options: ConfigLoadOptions = {}) {
  const config = await loadConfig(projectRoot, { ...options, heal: false });
  const layout = config.productLayout;
  const path = await prepareProductFile(layout, 'ledger', ['-wal', '-shm', '-journal']);
  const store = await openSqliteAttemptStore(path, config.storage.sqlite, { now: Date.now, timeoutMs: config.runRuntime.parking.timeoutMs }, 'allow', { validate: validateExecutionSupervisorProfile });
  return Object.freeze({ store, layout, path });
}

export async function openConfiguredArtifactStore(projectRoot: string, options: ConfigLoadOptions = {}) {
  const config = await loadConfig(projectRoot, { ...options, heal: false });
  const layout = config.productLayout;
  const path = await prepareProductDirectory(layout, 'artifacts');
  const store = new FileArtifactStore({ root: path, maxBytes: config.artifacts.maxBytes });
  return Object.freeze({ store, layout, path });
}

/** Pins one layout snapshot; the broker receives no independently chosen data root. */
export async function openConfiguredWorkspaceBroker(projectRoot: string,
  execution: Omit<GitWorkspaceOptions, 'sourceRoot' | 'workspaceRoot'>, options: ConfigLoadOptions = {}) {
  const config = await loadConfig(projectRoot, { ...options, heal: false });
  const layout = config.productLayout;
  const path = await prepareProductDirectory(layout, 'workspaces');
  const broker = new GitWorkspaceBroker({ ...execution, ...(await resolveGitWorkTarget(projectRoot, config.execution && { ...config.execution, git: execution }, layout)).git, workspaceRoot: path });
  return Object.freeze({ broker, layout, path });
}
