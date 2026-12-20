import { dirname, join } from 'node:path';
import { ErrorRegistry } from '#platform/core/errors/index.js';
import { makePrivateDirectory } from '#platform/core/utils/index.js';
import { getConfigFieldDefault } from '#platform/core/config-fields/index.js';
import { lockAt, type ConfigLockOptions } from './lock.js';
import { nativePlatform, assertConfigTarget, changed, configPaths, inspectConfigTarget, openConfigParent, type ConfigTarget, type TargetOptions } from './target.js';
import { publishAt, type ConfigPublication } from './publication.js';
import { inDirectoryProcess } from './directory-process.js';

export interface ConfigWriter {
  readonly target: ConfigTarget;
  publish(input: ConfigPublication): Promise<string | null>;
}

async function prepare(target: ConfigTarget) {
  if (target.identity !== null) return target;
  await makePrivateDirectory(dirname(target.path));
  const created = await inspectConfigTarget(target.path);
  if (created.identity === null || created.stamp !== 'absent') changed();
  return created;
}

/** One operation, one parent, at most one publication. Never expose reusable descriptor paths. */
export async function withConfigTargetLock<T>(requested: ConfigTarget, fn: (writer: ConfigWriter) => Promise<T>,
  timeoutMs = getConfigFieldDefault('configFile').writeLockTimeoutMs, options: ConfigLockOptions = {}): Promise<T> {
  options.signal?.throwIfAborted();
  const target = await prepare(requested);
  let published = false;
  const run = async (publish: ConfigWriter['publish']) => {
    await assertConfigTarget(target);
    options.signal?.throwIfAborted();
    let active = true;
    try {
      return await fn({ target, async publish(input) {
        if (!active) changed();
        active = false;
        options.signal?.throwIfAborted();
        const backup = await publish(input);
        published = true;
        await assertConfigTarget(target);
        return backup === null ? null : join(dirname(target.path), backup);
      } });
    } finally { active = false; }
  };
  try {
    if (nativePlatform !== 'linux') return await inDirectoryProcess(target, timeoutMs, options, run);
    const parent = await openConfigParent(target.path);
    try {
      if (parent.identity !== target.identity) changed();
      return await lockAt(parent.bound, target.path, () => run(input => publishAt(parent.bound, input, options.signal)), timeoutMs, options);
    } finally { await parent.handle.close(); }
  } catch (cause) {
    if (published) throw ErrorRegistry.createError('EFFECT_OUTCOME_UNKNOWN', { cause });
    throw cause;
  }
}

/** Installation transactions retain project-before-global order and a single waiting budget. */
export async function withConfigLayersLocked<T>(projectRoot: string, options: TargetOptions & ConfigLockOptions, fn: () => Promise<T>): Promise<T> {
  options.signal?.throwIfAborted();
  const paths = configPaths(projectRoot, options);
  const project = await prepare(await inspectConfigTarget(paths.project));
  const global = paths.global === paths.project ? project : await prepare(await inspectConfigTarget(paths.global));
  const timeout = getConfigFieldDefault('configFile').writeLockTimeoutMs;
  const start = performance.now();
  const held = async () => {
    await assertConfigTarget(project);
    await assertConfigTarget(global);
    options.signal?.throwIfAborted();
    return fn();
  };
  return withConfigTargetLock(project, () => global.identity === project.identity ? held()
    : withConfigTargetLock(global, held, Math.max(0, timeout - (performance.now() - start)), options), timeout, options);
}
