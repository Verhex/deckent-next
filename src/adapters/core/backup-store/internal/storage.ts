import { link, lstat, mkdir, readdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { CATALOG_PROJECT_GUARD, CATALOG_UNPROVEN_FLAG, FileInstallationIdentityStore, FileProjectIdentityStore, catalogProjectGuardBytes, parseCatalogProjectGuard, parseCatalogUnprovenFlag,
  parseProjectIdentityRecord, readCatalogProjectGuard, type CatalogProjectGuard } from '#adapters/core/installation-files/index.js';
import { runtimeSocketLocation } from '#adapters/core/local-runtime-socket/index.js';
import { KEY_TEMP_INFIX, PERMIT_EPOCH_DIRECTORY, PERMIT_EPOCH_FILE, replacePermitEpoch } from '#adapters/core/local-keyring/index.js';
import { withExclusiveFileLock } from '#adapters/core/file-lock/index.js';
import { PRODUCT_LAYOUT_REGISTRY, ConfigValidationError, pathWithin, configSections, deepMerge, getConfigFieldDefault, isRecord, readJsonFile, sha256, validateConfig, versionedConfig, productResourcePath, resolveProductLayout, restoreHoldPath, writeConfig, type ProductLayout } from '#platform/index.js';
import type { BackupCommand, BackupResult, BackupStoragePort } from '#engine/index.js';
import { ledgerFingerprint, openSetLedger } from './fingerprint.js';
import { createBackupSet, locateBackupSet, verifyBackupSet, type VerifiedBackup } from './set.js';
import { BACKUP_RESOURCES, archivedAsOneConfig, directoryResources, splitArchivedConfig, type BackupConfigLayers, type BackupLimits } from './archive.js';
import { ensurePrivateDirectory, namesOneFile, ownerOnlyWritable, readPrivate, refuse, safePath, syncDirectory, writePrivate } from './files.js';
const FIXED = PRODUCT_LAYOUT_REGISTRY.fixedResources;
const STAGE_PREFIX = '.backup-restore-', UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const STAGE = new RegExp(`^${escape(STAGE_PREFIX)}${UUID}$`);
/**
 * S1 D4: what an interrupted restore can leave behind: its stage (plaintext ledger and state; alpha.18 staged it in the project root and
 * staged the decrypted authority key too), a pending hold file and a decrypted key that was not yet renamed into place. Read-only; only
 * entries of this user with the exact generated names are listed. Doctor shows them; the next successful restore removes them.
 */
export async function restoreLeftovers(projectRoot: string, approvals: string, keyFile: string): Promise<string[]> {
  const area = dirname(restoreHoldPath(projectRoot)), found: string[] = [];
  const scan = async (directory: string, pattern: RegExp, kind: 'directory' | 'file') => {
    const names = await readdir(directory).catch(error => { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return [] as string[]; throw error; });
    for (const name of names.filter(item => pattern.test(item)).sort()) {
      const info = await lstat(join(directory, name)).catch(() => null);
      // Owner only, any mode: a leftover with loose bits is listed too (doctor shows it), never hidden by a private-file rule.
      if (info && info.uid === process.getuid?.() && (kind === 'directory' ? info.isDirectory() : info.isFile())) found.push(join(directory, name));
    }
  };
  await scan(area, STAGE, 'directory'); await scan(resolve(projectRoot), STAGE, 'directory');
  await scan(area, new RegExp(`^${escape(basename(restoreHoldPath(projectRoot)))}\\.${UUID}$`), 'file');
  for (const [folder, name] of [[approvals, keyFile], [join(approvals, PERMIT_EPOCH_DIRECTORY), PERMIT_EPOCH_FILE]] as const) await scan(folder, new RegExp(`^\\.${escape(name)}${escape(KEY_TEMP_INFIX)}${UUID}$`), 'file');
  return found;
}

/**
 * KC-R4 (KC-R4-DESIGN Revision 2, restore matrix): the project an authenticated set may publish and the catalog guard the target keeps. Same-root
 * and confirmed targets are checked too. A set without P recovers data only (null guard); a destination holding another project, a guard for
 * another project or a quarantined (null) guard is never replaced; an archived positive guard without its project is an inconsistent set.
 * Read-only; it also decides whether a set could be restored here at all (owner 387).
 * Returns the guard to stage into the installation identity resource, or undefined when the archive's own guard travels (or a v3 set has none).
 */
export async function catalogRestorePreflight(state: VerifiedBackup['state'], target: string, layout: ProductLayout): Promise<CatalogProjectGuard | undefined> {
  const entry = (resource: string, path: string) => state.entries.find(item => item.resource === resource && item.path === path);
  const bytes = (item: { content: string } | undefined) => item && Buffer.from(item.content, 'base64');
  let archived: string | null, pin: CatalogProjectGuard | undefined, flagged: boolean;
  try {
    const record = bytes(entry('projectIdentity', 'identity.json')), guard = bytes(entry('installationIdentity', CATALOG_PROJECT_GUARD)), flag = bytes(entry('projectIdentity', CATALOG_UNPROVEN_FLAG));
    archived = record ? parseProjectIdentityRecord(record) : null; pin = guard && parseCatalogProjectGuard(guard); flagged = !!flag;
    if (flag) parseCatalogUnprovenFlag(flag);
  } catch { return refuse('BACKUP_SET_INVALID'); }
  if ((!archived && state.entries.some(item => item.resource === 'projectIdentity')) || (pin?.projectId && pin.projectId !== archived)) return refuse('BACKUP_SET_INVALID');
  let held: string | null, guard: CatalogProjectGuard | null;
  try {
    const read = await new FileProjectIdentityStore(target).read();
    held = read.status === 'available' ? read.value.projectId : null; guard = await readCatalogProjectGuard(layout);
  } catch { return refuse('BACKUP_TARGET_IDENTITY_MISMATCH'); }
  if ((held !== null && held !== archived) || (guard && guard.projectId !== archived)) return refuse('BACKUP_TARGET_IDENTITY_MISMATCH');
  if (state.schemaVersion === 3 || pin) return undefined;
  return archived === null ? { projectId: null } : flagged ? undefined : { projectId: archived };
}
interface BackupSource { readonly layout: ProductLayout; readonly projectRoot: string; readonly installationId: string; readonly keyFile: string;
  readonly coverageRequired?: boolean;
  readonly verifyCoverage?: (base: VerifiedBackup) => Promise<void>;
  readonly prepareRestore?: (base: VerifiedBackup, target: string) => Promise<{ publish(): Promise<void>; close(): void }>;
  readonly configDocument?: () => Promise<BackupConfigLayers>;
  /** The per-user global config file of the restoring environment (S1 D1); absent: the global layer is not restored. */
  readonly globalConfigPath?: string; readonly checkGlobal?: () => Promise<void> }
export class FileBackupStorage implements BackupStoragePort {
  constructor(private readonly source: BackupSource, private readonly limits: BackupLimits) {}
  locate(set: string): Promise<void> { return locateBackupSet(set); }
  /** Verify keeping the handle open: a caller that binds members to the set (uninstall) never verifies it again; it closes the handle. */
  async open(set: string, passphrase: string): Promise<VerifiedBackup> {
    await FileInstallationIdentityStore.assertTransferAllowed(this.source.layout); return verifyBackupSet(set, passphrase, this.limits);
  }
  async execute(command: BackupCommand, passphrase: string): Promise<BackupResult> {
    if (command.action === 'create') { await FileInstallationIdentityStore.assertTransferAllowed(this.source.layout);
      return createBackupSet(this.source.layout, this.source.projectRoot, this.source.installationId, this.source.keyFile, command.set, passphrase, this.limits, await this.source.configDocument?.(), this.source.coverageRequired); }
    const verified = await this.open(command.set, passphrase);
    try {
      if (command.action === 'verify') {
        if (verified.state.coverage) {
          if (!this.source.verifyCoverage) return refuse('BACKUP_COVERAGE_INCOMPLETE');
          await this.source.verifyCoverage(verified);
        }
        return verified.result('verify');
      }
      if (verified.state.coverage && !this.source.prepareRestore) return refuse('BACKUP_COVERAGE_INCOMPLETE');
      const prepared = await this.source.prepareRestore?.(verified, resolve(command.target));
      try { return await this.restore(command, verified, prepared?.publish); }
      finally { prepared?.close(); }
    } finally { verified.close(); }
  }
  private async restore(command: Extract<BackupCommand, { action: 'restore' }>, verified: VerifiedBackup, finish?: () => Promise<void>): Promise<BackupResult> {
    const target = await safePath(command.target), state = verified.state;
    verified.assertInstallation(this.source.installationId, () => refuse('BACKUP_TARGET_IDENTITY_MISMATCH'));
    if (pathWithin(target, verified.set) || pathWithin(verified.set, target)) return refuse('BACKUP_PATH_UNSAFE');
    const exists = await lstat(target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (exists && (!exists.isDirectory() || exists.uid !== process.getuid?.())) return refuse('BACKUP_PATH_UNSAFE'); // a project root need not be private
    if (exists && (await readdir(target)).length && command.confirmTarget !== target) return refuse('BACKUP_TARGET_NOT_EMPTY');
    const same = target === resolve(this.source.projectRoot);
    const customResources = Object.fromEntries(Object.entries(state.resources).filter(([key]) => !FIXED.includes(key)));
    const layout = same ? this.source.layout : resolveProductLayout({ projectRoot: target, resources: customResources });
    await FileInstallationIdentityStore.assertTransferAllowed(layout);
    // Astra 2471 R2: the restored config names exactly the layout every resource is published into (same root keeps the current map).
    const targetResources = Object.fromEntries(Object.entries(layout.resources).filter(([key]) => !FIXED.includes(key)));
    const archivedLayout = resolveProductLayout({ projectRoot: state.projectRoot, root: state.layoutRoot, resources: customResources });
    if (target === state.projectRoot && productResourcePath(layout, 'ledger') !== productResourcePath(archivedLayout, 'ledger')) return refuse('BACKUP_PATH_UNSAFE');
    const targetConfig = join(target, '.deckent/config.json');
    // One file for both layers there: only a set whose layers are one document can fill it; the file itself is compared once its restored content is known.
    const oneConfig = !!this.source.globalConfigPath && await namesOneFile(productResourcePath(layout, 'config'), this.source.globalConfigPath);
    if (oneConfig && !archivedAsOneConfig(state)) return refuse('BACKUP_TARGET_ONE_CONFIG', { path: productResourcePath(layout, 'config') });
    if (!same && await lstat(targetConfig).catch(error => { if (error.code === 'ENOENT') return null; throw error; })) {
      // An existing target may host its service in another layout. Never replace its bootstrap while checking an unrelated ledger lock.
      let current;
      if (oneConfig) await dropInterruptedName(targetConfig, productResourcePath(layout, 'ledger') + '-lock', dirname(restoreHoldPath(target)), customResources);
      try { current = validateConfig(JSON.parse((await readPrivate(targetConfig, this.limits.maxFileBytes)).toString('utf8'))).config; }
      catch { return refuse('BACKUP_PATH_UNSAFE'); }
      const currentLayout = resolveProductLayout({ projectRoot: target, ...(current.layout.root ? { root: current.layout.root } : {}), resources: current.layout.resources });
      for (const resource of [...BACKUP_RESOURCES, 'ledger' as const, 'approvals' as const, 'runtimeSocket' as const])
        if (productResourcePath(currentLayout, resource) !== productResourcePath(layout, resource)) return refuse('BACKUP_PATH_UNSAFE');
    }
    const identityPath = join(productResourcePath(layout, 'installationIdentity'), 'identity.json');
    if (!same && await lstat(identityPath).catch(error => { if (error.code === 'ENOENT') return null; throw error; })) {
      let identity: unknown;
      try { identity = JSON.parse((await readPrivate(identityPath, this.limits.maxFileBytes)).toString('utf8')); }
      catch (error) { if (!(error instanceof SyntaxError)) throw error; }
      if (identity && typeof identity === 'object' && 'installationId' in identity && identity.installationId !== state.installationId) return refuse('BACKUP_TARGET_IDENTITY_MISMATCH');
    }
    const hold = restoreHoldPath(target), paths = [...BACKUP_RESOURCES, 'ledger' as const, 'approvals' as const].map(resource => productResourcePath(layout, resource));
    // S1 D4: the stage lives in the installation's private area beside the hold (never the project root) and holds no plaintext key.
    const stage = join(dirname(hold), `${STAGE_PREFIX}${randomUUID()}`);
    if (paths.some(path => pathWithin(path, hold) || pathWithin(hold, path) || pathWithin(path, stage) || pathWithin(stage, path))) return refuse('BACKUP_PATH_UNSAFE');
    // A nested/aliased resource cannot be published atomically as independent state. Refuse before any target write.
    for (let i = 0; i < paths.length; i++) for (let j = i + 1; j < paths.length; j++)
      if (pathWithin(paths[i]!, paths[j]!) || pathWithin(paths[j]!, paths[i]!)) return refuse('BACKUP_PATH_UNSAFE');
    for (const path of [...paths, productResourcePath(layout, 'ledger'), productResourcePath(layout, 'approvals')]) await safePath(path);
    // S1 D2: every existing directory this restore writes into is checked before staging, custody or any write.
    for (const directory of new Set([dirname(hold), ...paths.map(path => dirname(path)), productResourcePath(layout, 'approvals'), ...(exists ? [] : [dirname(target)])]))
      await ownerOnlyWritable(directory);
    const socket = runtimeSocketLocation(layout);
    if (await lstat(socket).catch(error => { if (error.code === 'ENOENT') return null; throw error; })) return refuse('BACKUP_SERVICE_RUNNING');
    if (!exists) { await ensurePrivateDirectory(dirname(target)); await mkdir(target, { mode: 0o700 }); }
    await ensurePrivateDirectory(dirname(productResourcePath(layout, 'ledger')));
    const lock = await withExclusiveFileLock(productResourcePath(layout, 'ledger') + '-lock', { waitMs: 0, pollMs: 0 }).catch(() => undefined);
    if (!lock) return refuse(lock === null ? 'BACKUP_SERVICE_RUNNING' : 'BACKUP_CUSTODY_UNAVAILABLE');
    let published = false, holdCreated = false, keepConfig = false, sharedDocument: Record<string, unknown> | null = null; // the one file for both layers, as this set publishes it
    let restoredConfig: ReturnType<typeof validateConfig>['config'] | undefined, globalPlan: Awaited<ReturnType<typeof planGlobalLayer>> | null = null, globalConfig: BackupResult['globalConfig'] = null;
    const token = randomUUID(), preserved: string[] = [], changed = new Set<string>();
    try {
      await FileInstallationIdentityStore.assertTransferAllowed(layout);
      // Recheck under the same kernel custody the service must acquire before any migration or startup.
      if (await lstat(socket).catch(error => { if (error.code === 'ENOENT') return null; throw error; })) return refuse('BACKUP_SERVICE_RUNNING');
      const catalogGuard = await catalogRestorePreflight(state, target, layout); // KC-R4: under ledger custody (service exclusion first), before staging, the hold or any rename
      await ensurePrivateDirectory(stage); await writePrivate(join(stage, '.gitignore'), '*\n');
      const staged = resolveProductLayout({ projectRoot: stage, resources: customResources });
      for (const item of state.entries) {
        const isDir = directoryResources.has(item.resource);
        if ((!isDir && item.path !== '') || (isDir && item.path === '')) return refuse('BACKUP_SET_INVALID');
        let content = Buffer.from(item.content, 'base64');
        if (item.resource === 'config') {
          const relocate = (value: unknown, pointer: string): unknown => {
            if (typeof value === 'string') {
              const mapping = [[state.layoutRoot, layout.root], [state.projectRoot, target]] as const;
              // A text rewrite of any config string, not a containment check: only the exact root or its literal `root/` prefix is moved.
              for (const [before, after] of mapping) if ((value === before || value.startsWith(before + sep)) && before !== after) { changed.add(pointer); return after + value.slice(before.length); }
              return value;
            }
            if (Array.isArray(value)) return value.map((item, i) => relocate(item, `${pointer}/${i}`));
            if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, relocate(item, `${pointer}/${key}`)]));
            return value;
          };
          // S1 D1: the project layer is published as the project config; the global layer only fills the per-user global config below.
          const layers = splitArchivedConfig(state), config = relocate(oneConfig ? { ...layers.global, ...layers.project } : layers.project, '') as Record<string, unknown>;
          config['layout'] = { ...(config['layout'] as Record<string, unknown> | undefined), root: layout.root === resolveProductLayout({ projectRoot: target }).root ? null : layout.root, resources: targetResources };
          // A restored scheduler must be re-enabled deliberately after identity keep and credential provisioning.
          config['backup'] = { ...(config['backup'] as Record<string, unknown> | undefined), schedule: getConfigFieldDefault('backup').schedule };
          // Astra 2475 R1: before any write, check the TARGET's effective config (its loaded global layer under this project layer, normalized like loading); bind the published key to the name it opens (project layer; the global stays).
          globalPlan = this.source.globalConfigPath && !oneConfig ? await planGlobalLayer(this.source.globalConfigPath, layers.global, this.source.checkGlobal) : null;
          const targetGlobal = globalPlan?.effective ?? {}, conflict = (section: string) => refuse('BACKUP_TARGET_CONFIG_CONFLICT', { path: globalPlan?.path ?? '', section });
          if (oneConfig) await this.source.checkGlobal?.();
          for (const [name, section] of configSections()) {
            if (oneConfig) { try { section.options.validateLayers?.(config[name], undefined); } catch { return refuse('BACKUP_SET_INVALID'); } continue; }
            try { section.options.validateLayers?.(layers.global[name], config[name]); } catch { return refuse('BACKUP_SET_INVALID'); }
            try { section.options.validateLayers?.(targetGlobal[name], config[name]); } catch { return conflict(name); }
          }
          const effective = () => { try { return validateConfig(deepMerge(versionedConfig(targetGlobal), versionedConfig(config))).config; }
            catch (error) { return conflict(error instanceof ConfigValidationError ? String(error.issues[0]?.path ?? '').split('.')[0] || 'config' : 'config'); } };
          if (effective().approvals.keyFile !== state.keyFile) { config['approvals'] = { ...(config['approvals'] as Record<string, unknown> | undefined), keyFile: state.keyFile }; changed.add('/approvals/keyFile'); }
          restoredConfig = effective();
          // Two separate files with the same content make the same set as one shared file, so a file that is there is not replaced: only one that already holds
          // exactly this document passes, the one an interrupted restore of this set published. A hold does not name its set, so it excuses nothing.
          // It is then left alone (never published over), so a change another process makes to it meanwhile stays.
          if (oneConfig) await dropStagedName(productResourcePath(layout, 'config'), dirname(hold), customResources);
          const there = oneConfig ? await fileHolds(productResourcePath(layout, 'config'), config, this.limits.maxFileBytes) : null;
          keepConfig = there === true; if (oneConfig) sharedDocument = config;
          if (there === false) return refuse('BACKUP_TARGET_CONFIG_PRESENT', { path: productResourcePath(layout, 'config') });
          changed.add('/backup/schedule');
          // The one file for both layers is read back under the same bound: written without indentation when only that fits, refused before publication when neither does.
          const fits = (bytes: Buffer) => bytes.length <= this.limits.maxFileBytes, indented = Buffer.from(JSON.stringify(config, null, 2) + '\n');
          content = fits(indented) ? indented : Buffer.from(JSON.stringify(config) + '\n');
          if (oneConfig && !fits(content)) return refuse('BACKUP_LIMIT');
        }
        await writePrivate(join(productResourcePath(staged, item.resource), ...(item.path ? item.path.split('/') : [])), content);
      }
      // KC-R4: the guard is part of the staged installation resource, published with it (no separate post-restore window).
      if (catalogGuard) await writePrivate(join(productResourcePath(staged, 'installationIdentity'), CATALOG_PROJECT_GUARD), catalogProjectGuardBytes(catalogGuard));
      // Snapshot ledger uses online backup again; never copy a live WAL-ledger or share verification sidecars.
      const { backup } = await import('node:sqlite');
      const ledger = productResourcePath(staged, 'ledger'); await writePrivate(ledger, new Uint8Array());
      const db = openSetLedger(join(verified.set, 'ledger.db'));
      try { await backup(db, ledger); } finally { db.close(); }
      // The copy matches the fingerprint the manifest verified, so a set ledger swapped after verify is never restored.
      if (ledgerFingerprint(ledger) !== verified.fingerprint) return refuse('BACKUP_FINGERPRINT_INVALID');
      // Astra 2471 R1: a durable hold precedes the first publication; config admission refuses it until the last one completed.
      if (!await lstat(hold).catch(error => { if (error.code === 'ENOENT') return null; throw error; })) {
        const pending = `${hold}.${token}`; await writePrivate(pending, JSON.stringify({ schemaVersion: 1, kind: 'backup-restore', operation: token, target, startedAt: new Date().toISOString() }) + '\n');
        holdCreated = true; await rename(pending, hold); await syncDirectory(dirname(hold));
      }
      const publish = async (from: string, to: string) => {
        await ensurePrivateDirectory(dirname(to));
        if (await lstat(to).catch(error => { if (error.code === 'ENOENT') return null; throw error; })) {
          const saved = `${to}.damaged-${token}`; await rename(to, saved); published = true; preserved.push(saved);
        }
        await rename(from, to); published = true; await syncDirectory(dirname(to));
      };
      if (globalPlan) globalConfig = await globalPlan.apply(token, preserved, () => { published = true; });
      else if (oneConfig) await this.source.checkGlobal?.();
      // Preserve the whole old directory, including stale files absent from the recovery set. Keep ledger-lock's inode throughout.
      for (const resource of BACKUP_RESOURCES) {
        if (resource === 'config' && keepConfig) continue;
        const from = productResourcePath(staged, resource);
        if (!await lstat(from).catch(() => null)) {
          // A set taken before the project identity existed carries no record: publish nothing, so the target keeps its own identity or stays
          // not-created; an empty directory would read as a lost record and refuse every scoped operation (CI-KARARLILIK 2026-10-14).
          if (resource === 'projectIdentity' || resource === 'projectAttachment' && state.schemaVersion !== 3 || resource === 'installationIdentity' && state.schemaVersion === 3) continue;
          if (directoryResources.has(resource)) await ensurePrivateDirectory(from); else return refuse('BACKUP_SET_INVALID');
        }
        if (resource !== 'config' || !sharedDocument) { await publish(from, productResourcePath(layout, resource)); continue; }
        const to = productResourcePath(layout, resource); await ensurePrivateDirectory(dirname(to)); // absent above: named only while that holds, so a file made meanwhile is not replaced
        try { await link(from, to); } catch (error) { if ((error as { code?: string }).code === 'EEXIST') return refuse('BACKUP_TARGET_CONFIG_PRESENT', { path: to }); throw error; }
        published = true; await rm(from); await syncDirectory(dirname(to));
      }
      // The authority key is decrypted only now, next to its final name in the approvals directory, and renamed into place.
      const approvals = productResourcePath(layout, 'approvals'), keyTemp = join(approvals, `.${state.keyFile}${KEY_TEMP_INFIX}${token}`);
      await verified.restoreKey(keyTemp); await publish(keyTemp, join(approvals, state.keyFile));
      // A new permit epoch: every limit and job permit in the restored ledger is over, also one taken back after the backup. In place before that ledger, so no
      // reader sees the two together with the old epoch; the replaced one is not kept.
      await replacePermitEpoch(approvals);
      for (const suffix of ['-wal', '-shm', '-journal']) {
        const path = productResourcePath(layout, 'ledger') + suffix;
        if (await lstat(path).catch(() => null)) { await safePath(path); const saved = `${path}.damaged-${token}`; await rename(path, saved); preserved.push(saved); }
      }
      await publish(ledger, productResourcePath(layout, 'ledger'));
      // Astra 2475 R1: the hold stays unless the key the effective config opens is the set's key (same derivation as the keyring's key id).
      if (sha256((await readPrivate(join(approvals, restoredConfig!.approvals.keyFile), 32)).toString('hex')) !== verified.integrity().keyId) return refuse('BACKUP_RESTORE_INCOMPLETE');
      if (catalogGuard && (await readCatalogProjectGuard(layout))?.projectId !== catalogGuard.projectId) return refuse('BACKUP_RESTORE_INCOMPLETE'); // published state, before the hold clears
      let required = false;
      try { if (state.schemaVersion === 3) required = target !== state.projectRoot; else await new FileInstallationIdentityStore(layout, restoredConfig!.configFile.writeLockTimeoutMs, undefined, restoredConfig!.installation).read(); }
      catch (error) { if (error && typeof error === 'object' && 'code' in error && error.code === 'INSTALLATION_IDENTITY_RELOCATED') required = true; else throw error; }
      // Companion publication and lifecycle settlement share the ledger lock and the durable restore hold.
      await finish?.();
      await replacePermitEpoch(approvals); // a companion archive may have written an older one back; the hold stays if this fails
      await rm(stage, { recursive: true, force: true });
      // S1 D4: an earlier interrupted attempt's stage (also alpha.18's project-root location) and pending key/hold files go with this success.
      for (const leftover of await restoreLeftovers(target, productResourcePath(layout, 'approvals'), state.keyFile)) await rm(leftover, { recursive: true, force: true });
      // The key and the layout were checked for this document: another one in its place keeps the hold.
      if (sharedDocument && await fileHolds(productResourcePath(layout, 'config'), sharedDocument, this.limits.maxFileBytes) !== true) return refuse('BACKUP_RESTORE_INCOMPLETE');
      await rm(hold); await syncDirectory(dirname(hold));
      return { ...verified.result('restore'), relocation: { required, target, changedPaths: [...changed].sort() }, globalConfig, preserved };
    } catch (error) {
      if (published && (error as { code?: string })?.code === 'UNINSTALL_RESTORE_KEPT') throw error;
      if (published) return refuse('BACKUP_RESTORE_INCOMPLETE');
      // Nothing was published: a hold this attempt created is withdrawn; an earlier attempt's hold stays.
      if (holdCreated) { await rm(hold, { force: true }); await rm(`${hold}.${token}`, { force: true }); await syncDirectory(dirname(hold)); }
      throw error;
    }
    finally { try { if (!published || await lstat(stage).then(() => false, () => true)) await rm(stage, { recursive: true, force: true }); } finally { lock.release(); } }
  }
}

/** A restore that died after it published the shared config and before it removed the staged name leaves one file with two names, which every private
 * read refuses. The staged name goes, only when an interrupted restore's stage of this user holds this same file; any other second name stays refused. */
async function dropStagedName(...from: Parameters<typeof stagedName>) {
  const staged = await stagedName(...from); if (staged) { await rm(staged); await syncDirectory(dirname(staged)); }
}
/** The same for a restore into another folder, whose config is read before custody: only when such a name is there, that restore's own ledger lock is taken for the removal. */
async function dropInterruptedName(path: string, lockPath: string, ...from: [area: string, resources: Parameters<typeof stagedName>[2]]) {
  if (!await stagedName(path, ...from)) return;
  const lock = await withExclusiveFileLock(lockPath, { waitMs: 0, pollMs: 0 }).catch(() => undefined);
  if (!lock) return refuse(lock === null ? 'BACKUP_SERVICE_RUNNING' : 'BACKUP_CUSTODY_UNAVAILABLE');
  try { await dropStagedName(path, ...from); } finally { lock.release(); }
}
async function stagedName(path: string, area: string, resources: Parameters<typeof resolveProductLayout>[0]['resources']): Promise<string | null> {
  const seen = (file: string) => lstat(file, { bigint: true }).catch(() => null), file = await seen(path);
  if (!file?.isFile() || file.nlink !== 2n || file.uid !== BigInt(process.getuid?.() ?? -1)) return null;
  for (const name of (await readdir(area)).filter(item => STAGE.test(item))) {
    const staged = productResourcePath(resolveProductLayout({ projectRoot: join(area, name), ...(resources ? { resources } : {}) }), 'config'), other = await seen(await safePath(staged));
    if (other?.isFile() && other.dev === file.dev && other.ino === file.ino) return staged;
  }
  return null;
}
/** Whether the file holds exactly this JSON document (an unreadable or malformed one does not); null when no file is there. */
async function fileHolds(path: string, document: Record<string, unknown>, maximum: number): Promise<boolean | null> {
  try { return isDeepStrictEqual(JSON.parse((await readPrivate(path, maximum)).toString('utf8')), JSON.parse(JSON.stringify(document))); }
  catch (error) { return (error as { code?: string }).code === 'ENOENT' ? null : false; }
}
/** S1 D1: the per-user global config is shared by this user's installations: restore adds only archived sections it lacks, never replaces a present
 * one (`kept`), keeps an unreadable file (ignored by config loading) as `.damaged-<token>` and writes with the config writer (lock, read digest
 * precondition, atomic 0600). Astra 2475 R1: read before any write; `effective` is the layer loaded after restore; no archived layer, no write. */
async function planGlobalLayer(path: string, archived: Record<string, unknown>, checkTarget?: () => Promise<void>) {
  await checkTarget?.();
  const current = await readJsonFile(path); if (current.kind === 'io') throw current.error;
  const ready = current.kind === 'ready' && isRecord(current.value) ? current : null, present = ready ? ready.value as Record<string, unknown> : {};
  const added = Object.keys(archived).filter(name => !Object.hasOwn(present, name)).sort(), effective = { ...present, ...Object.fromEntries(added.map(name => [name, archived[name]])) };
  const kept = Object.keys(archived).filter(name => Object.hasOwn(present, name) && JSON.stringify(present[name]) !== JSON.stringify(archived[name])).sort();
  return { path, effective, apply: async (token: string, preserved: string[], effect: () => void): Promise<BackupResult['globalConfig']> => {
    if (!Object.keys(archived).length) return null;
    await checkTarget?.();
    if (current.kind !== 'absent' && !ready) { const saved = `${path}.damaged-${token}`; effect(); await rename(path, saved); preserved.push(saved); }
    if (added.length) { effect(); await writeConfig(path, effective, ready ? ready.digest : null, checkTarget ? { checkTarget } : {}); }
    return { path, added, kept }; } };
}
