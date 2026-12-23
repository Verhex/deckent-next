import { withConfigTargetLock, type ConfigTargetLockOptions } from './locked-target.js';
import { inspectConfigTarget } from './target.js';
import type { ConfigLockOptions } from './lock.js';
import { deepMerge, type JsonRecord } from '#platform/core/utils/index.js';
export { assertConfigPreimage, backupConfig, pruneConfigBackups } from './publication.js';
import { createDefaultConfig } from './defaults.js';
import { versionedConfig } from './validate/version.js';
import { validateConfig } from './validate/sections.js';
import { bindGlobalFolder, globalConfigOptions, resolveGlobalConfigPaths } from '#platform/core/host/index.js';
import type { PathContext } from '#platform/core/host/index.js';

export async function writeConfig(path: string, config: JsonRecord, expectedDigest?: string | null, options: ConfigTargetLockOptions = {}): Promise<void> {
  options.signal?.throwIfAborted();
  const document = versionedConfig(config);
  const validated = validateConfig(deepMerge(createDefaultConfig(), document)).config;
  const target = await inspectConfigTarget(path);
  await withConfigTargetLock(target, async writer => {
    await writer.publish({ document, ...(expectedDigest === undefined ? {} : { expected: expectedDigest }) });
  }, validated.configFile.writeLockTimeoutMs, options);
}
export async function saveGlobalConfig(config: JsonRecord, options: PathContext & ConfigLockOptions = {}): Promise<void> {
  const selected = await globalConfigOptions(options), folder = await bindGlobalFolder(selected, { create: true });
  const { platformPath } = resolveGlobalConfigPaths(selected.env, selected.platform);
  await writeConfig(platformPath, config, undefined, { ...options, checkTarget: folder.check });
}
