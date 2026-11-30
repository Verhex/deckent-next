import { ConfigApplicationError, configFieldView, configLayersOf, type ConfigLayer, type ConfigSnapshot, type ConfigDocumentPort } from '#engine/index.js';
import { loadConfig, productResourcePath, resolveProductLayout, resolveGlobalConfigPaths,
  readJsonFile, configIdentityOf, configFileIdentity, versionedConfig, withConfigWriteLock, writeJsonAtomic, serializeJsonDocument, type ConfigLoadOptions } from '#platform/index.js';
import { AGENT_ENVIRONMENT_KEY, isRecord, digestText, assertConfigPreimage, backupConfig, pruneConfigBackups, ErrorRegistry } from '#platform/index.js';
/** Filesystem adapter: fixed bootstrap paths, guarded preimages, durable backups and atomic publication. */
export function createConfigFileDocuments(projectRoot: string, options: ConfigLoadOptions = {}): ConfigDocumentPort {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  // The loader's fixed bootstrap path is the existing config owner; layout overrides govern other product resources.
  const projectPath = productResourcePath(resolveProductLayout({ projectRoot, platform: platform === 'win32' ? 'win32' : 'posix' }), 'config');
  const globalPath = resolveGlobalConfigPaths(env, platform).platformPath;
  const pathFor = (layer: ConfigLayer) => layer === 'global' ? globalPath : projectPath;
  const snapshot = (layer: ConfigLayer) => readConfigFileSnapshot(projectRoot, options, layer);
  // A project-addressed write of one shared file writes the installation layer; an unproven layout decides no address (a read hold).
  const writeLayer = async (layer: ConfigLayer) => { const identity = layer === 'project' ? await configFileIdentity(projectPath, globalPath) : 'different';
    if (identity === 'unknown') throw new ConfigApplicationError('CONFIG_READ_IO_HOLD'); return identity === 'same' ? 'global' as const : layer; };
  return { snapshot, writeLayer, async publish(input, planner) {
    const layer = input.layer ?? 'project', path = pathFor(layer);
    const waitingPolicy = (await snapshot(layer)).effective.configFile;
    return withConfigWriteLock(path, async () => {
      const before = await snapshot(layer), plan = await planner(before);
      await assertConfigPreimage(path, before.digest);
      const current = await readJsonFile(path);
      if (current.kind === 'io' || current.kind === 'corrupt') throw new ConfigApplicationError('CONFIG_READ_IO_HOLD');
      const backupPath = current.kind === 'ready' ? await backupConfig(path, current.text) : null;
      await assertConfigPreimage(path, before.digest);
      await writeJsonAtomic(path, plan.document);
      if (backupPath !== null) {
        try { await pruneConfigBackups(path, before.effective.configFile.backupKeep, backupPath); }
        catch (cause) { throw ErrorRegistry.createError('CONFIG_BACKUP_PRUNE_FAILED', { cause }); }
      }
      const after = { ...before, document: plan.document, ...configLayersOf(before, plan.document) };
      return { keyPath: input.keyPath, layer, beforeDigest: before.digest, afterDigest: digestText(serializeJsonDocument(plan.document)), backupPath,
        // K3: a project only adds to the floored marker list, so it never overrides an installation write of it.
        overridden: configFieldView(after, input.keyPath).source === 'env' || layer === 'global' && !`${input.keyPath}.`.startsWith(`${AGENT_ENVIRONMENT_KEY}.`)
          && configFieldView(after, input.keyPath).source === 'project' };
    }, waitingPolicy.writeLockTimeoutMs);
  } };
}

/** Read-only layer projection; an action always goes through the document port above. */
export async function readConfigFileSnapshot(projectRoot: string, options: ConfigLoadOptions, layer: ConfigLayer, effective?: ConfigSnapshot['effective']): Promise<ConfigSnapshot> {
  const env = options.env ?? process.env, platform = options.platform ?? process.platform;
  const projectPath = productResourcePath(resolveProductLayout({ projectRoot, platform: platform === 'win32' ? 'win32' : 'posix' }), 'config');
  const globalPath = resolveGlobalConfigPaths(env, platform).platformPath;
  const [globalRead, projectRead, resolved] = await Promise.all([
    readJsonFile(globalPath), options.globalOnly ? Promise.resolve({ kind: 'absent' as const }) : readJsonFile(projectPath), effective ?? loadConfig(projectRoot, { ...options, force: true, heal: false }),
  ]);
  // The identity the loader observed for this effective config decides the layers too: one observation. Unproven (or not the loader's value):
  // a read hold here, so no reader, authority decision, card or writer is handed an unproven layout.
  const identity = configIdentityOf(resolved), oneFile = identity === 'same' ? identity : undefined;
  if (identity !== 'same' && identity !== 'different') throw new ConfigApplicationError('CONFIG_READ_IO_HOLD');
  for (const read of [globalRead, projectRead]) if (read.kind === 'io' || read.kind === 'corrupt' || read.kind === 'ready' && !isRecord(read.value)) throw new ConfigApplicationError('CONFIG_READ_IO_HOLD');
  const global = globalRead.kind === 'ready' && isRecord(globalRead.value) ? versionedConfig(globalRead.value) : {};
  const project = projectRead.kind === 'ready' && isRecord(projectRead.value) ? versionedConfig(projectRead.value) : {};
  // One file for both layers: the loader's view (installation layer only); both addresses take the document and its digest from that one read
  // (also under `globalOnly`, which skips the project path's read).
  const targetRead = layer === 'global' || oneFile ? globalRead : projectRead;
  return { document: layer === 'global' || oneFile ? global : project, global, project: oneFile ? {} : project, effective: resolved,
    digest: targetRead.kind === 'ready' ? targetRead.digest : null, layer, env, ...(oneFile ? { oneFile } : {}) };
}
