import type { ConfigLockOptions } from './lock.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { ErrorRegistry } from '#platform/core/errors/index.js';
import type { JsonRead } from '#platform/core/utils/index.js';
import { createDefaultConfig } from './defaults.js';
import { withConfigTargetLock } from './locked-target.js';
import { changed, inspectConfigTarget, readConfigTarget, type ConfigTarget } from './target.js';

interface ConfigHealingOptions extends ConfigLockOptions { beforeHeal?: () => Promise<void> }
export async function healCorruptProjectConfig(path: string, corrupt: Extract<JsonRead, { kind: 'corrupt' }>, options: ConfigHealingOptions = {}): Promise<{ config: unknown; backupPath: string }> {
  return repair(await inspectConfigTarget(path), corrupt, options);
}
async function repair(target: ConfigTarget, corrupt: Extract<JsonRead, { kind: 'corrupt' }>, options: ConfigHealingOptions) {
  const config = createDefaultConfig();
  return withConfigTargetLock(target, async writer => {
    // Observe the installer's admission fence under the lock before any backup or repair.
    await options.beforeHeal?.();
    const backupPath = await writer.publish({ expected: corrupt.digest, document: config, heal: true, keep: config.configFile.backupKeep });
    if (!backupPath) changed();
    return { config, backupPath };
  }, config.configFile.writeLockTimeoutMs, options);
}
type ReadOptions = ConfigHealingOptions & { heal?: boolean; onHeal?: (path: string) => void };
export async function readProjectConfig(path: string, options: ReadOptions = {}): Promise<unknown> {
  return readProjectTarget(await inspectConfigTarget(path), options);
}
/** A transient read failure is never evidence that a document is corrupt. */
export async function readProjectTarget(target: ConfigTarget, options: ReadOptions, initial?: JsonRead): Promise<unknown> {
  let result = initial ?? await readConfigTarget(target);
  if (result.kind === 'corrupt') {
    await sleep(150, undefined, { signal: options.signal });
    const next = await inspectConfigTarget(target.path);
    if (next.identity !== target.identity) changed();
    result = await readConfigTarget(next);
  }
  if (result.kind === 'io') throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD', { cause: result.error });
  if (result.kind === 'absent') return {};
  if (result.kind === 'ready') return result.value;
  if (options.heal === false) throw ErrorRegistry.createError('CONFIG_FILE_INVALID');
  const healed = await repair(target, result, options);
  options.onHeal?.(healed.backupPath);
  return healed.config;
}
