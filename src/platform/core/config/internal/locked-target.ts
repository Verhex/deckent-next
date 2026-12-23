import { dirname, join } from 'node:path';
import { ErrorRegistry } from '#platform/core/errors/index.js';
import { makePrivateDirectory } from '#platform/core/utils/index.js';
import { assertGlobalConfigEnvironment } from '#platform/core/host/index.js';
import { getConfigFieldDefault } from '#platform/core/config-fields/index.js';
import { assertLockOwner, lockAt, type ConfigLockGuard, type ConfigLockOptions } from './lock.js';
import { nativePlatform, assertConfigTarget, changed, configPaths, inspectConfigTarget, openConfigParent, type ConfigTarget, type TargetOptions } from './target.js';
import { publishAt, type ConfigPublication } from './publication.js';
import { inDirectoryProcess } from './directory-process.js';

export interface ConfigWriter extends ConfigLockGuard {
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

/** `checkTarget`: the caller's own condition on the target (the name the person chose still leads there). It holds with the lock: before the work, before
 * the replacement and after it. */
export type ConfigTargetLockOptions = ConfigLockOptions & { readonly checkTarget?: () => Promise<void> };
/** One operation, one parent, at most one publication. Never expose reusable descriptor paths. */
export async function withConfigTargetLock<T>(requested: ConfigTarget, fn: (writer: ConfigWriter) => Promise<T>,
  timeoutMs = getConfigFieldDefault('configFile').writeLockTimeoutMs, options: ConfigTargetLockOptions = {}): Promise<T> {
  options.signal?.throwIfAborted();
  const target = await prepare(requested);
  let published = false;
  const check = async () => { await assertConfigTarget(target); await options.checkTarget?.(); };
  const run = async (publish: ConfigWriter['publish'], guard: ConfigLockGuard) => {
    const assertHeld = async () => { await guard.assertHeld(); await options.checkTarget?.(); };
    await check();
    guard.signal.throwIfAborted();
    let active = true;
    try {
      const result = await fn({ target, signal: guard.signal, assertHeld, async publish(input) {
        if (!active) changed();
        active = false;
        await options.checkTarget?.();
        guard.signal.throwIfAborted();
        const backup = await publish(input);
        published = true;
        await check();
        return backup === null ? null : join(dirname(target.path), backup);
      } });
      await assertHeld();
      return result;
    } finally { active = false; }
  };
  try {
    if (nativePlatform !== 'linux') return await inDirectoryProcess(target, timeoutMs, options, run);
    const parent = await openConfigParent(target.path);
    try {
      if (parent.identity !== target.identity) changed();
      return await lockAt(parent.bound, target.path, nonce => {
        const signal = options.signal ?? new AbortController().signal;
        const assertHeld = async () => {
          signal.throwIfAborted();
          await assertLockOwner(parent.bound, nonce, process.pid);
          signal.throwIfAborted();
        };
        return run(input => publishAt(parent.bound, input, signal, async () => { await assertHeld(); await options.checkTarget?.(); }), { signal, assertHeld });
      }, timeoutMs, options);
    } finally { await parent.handle.close(); }
  } catch (cause) {
    if (published) throw ErrorRegistry.createError('EFFECT_OUTCOME_UNKNOWN', { cause });
    throw cause;
  }
}

/** Installation transactions retain project-before-global order and a single waiting budget. */
export async function withConfigLayersLocked<T>(projectRoot: string, options: TargetOptions & ConfigLockOptions, fn: (guard: ConfigLockGuard) => Promise<T>): Promise<T> {
  options.signal?.throwIfAborted();
  const locking = { ...options, checkTarget: () => assertGlobalConfigEnvironment(options.env ?? {}) };
  const paths = configPaths(projectRoot, options);
  const project = await prepare(await inspectConfigTarget(paths.project));
  const global = paths.global === paths.project ? project : await prepare(await inspectConfigTarget(paths.global));
  const timeout = getConfigFieldDefault('configFile').writeLockTimeoutMs;
  const start = performance.now();
  return withConfigTargetLock(project, first => {
    const held = async (last: ConfigWriter) => {
      const signal = last.signal;
      const assertHeld = async () => {
        signal.throwIfAborted();
        await assertConfigTarget(project);
        if (global.path !== project.path) await assertConfigTarget(global);
        await first.assertHeld();
        if (first !== last) await last.assertHeld();
        signal.throwIfAborted();
      };
      await assertHeld();
      const result = await fn({ signal, assertHeld });
      await assertHeld();
      return result;
    };
    return global.identity === project.identity ? held(first)
      : withConfigTargetLock(global, held, Math.max(0, timeout - (performance.now() - start)), { ...locking, signal: first.signal });
  }, timeout, locking);
}
