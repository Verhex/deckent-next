import { mkdir, open, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ErrorRegistry } from '#platform/core/errors/index.js';
import { isAbsent, makePrivateDirectory, writeTextAtomic } from '#platform/core/utils/index.js';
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

/** One text document whose format its owner keeps (the secret store), replaced with the config writer's custody. */
export interface BoundTextTarget {
  /** The document in the held folder: on Linux it stays there whatever happens to the folder's name. Other systems name it by path, so there the check
   * right before the replacement narrows an exchange and the one after it reports it. */
  readonly path: string;
  /** Refused unless the folder's name still leads to the held folder and the caller's own condition holds. */
  check(): Promise<void>;
  /** At most one replacement, refused without a change when the folder or the document is no longer the one that was locked. A failure from the
   * replacement on is an unknown outcome. `beforeRename`: the owner's own record of the staged file, made only while that folder and document are proven and
   * judged once more after it. */
  publish(text: string, beforeRename?: (temp: string) => Promise<void>): Promise<void>;
}
/** The one folder a path led to when it was opened. */
export interface HeldFolder {
  /** The opened path in the held folder: on Linux it stays there whatever happens to the folder's name. */
  readonly path: string;
  /** Refused unless the folder's name still leads to the held folder and the caller's own condition holds. */
  check(): Promise<void>;
  /** Renames one entry inside the held folder, right after `check`. False: there is none. */
  move(from: string, to: string): Promise<boolean>;
  /** Makes one new private folder inside the held folder, right after `check`. */
  make(name: string): Promise<void>;
}
/** Every step of `fn` in the one folder that holds `path`. `identity`: the folder the caller already judged, compared with the opened one before anything
 * happens in it. `lock`: also under the write lock of `path`, waiting that long (`true`: the registered default). */
export async function withHeldFolder<T>(path: string, fn: (held: HeldFolder) => Promise<T>, options: { readonly identity?: string | null; readonly checkTarget?: (() => Promise<void>) | undefined; readonly lock?: number | true } = {}): Promise<T> {
  const parent = await openConfigParent(path), target: ConfigTarget = { path, identity: parent.identity, stamp: 'absent' };
  const check = async () => { await assertConfigTarget(target); await options.checkTarget?.(); };
  const folder = dirname(parent.bound);
  const flush = async () => { if (nativePlatform !== 'win32') { const handle = await open(folder); try { await handle.sync(); } finally { await handle.close(); } } };
  const held: HeldFolder = { path: parent.bound, check, async move(from, to) {
    await check();
    try { await rename(join(folder, from), join(folder, to)); } catch (error) { if (isAbsent(error)) return false; throw error; }
    await flush();
    return true;
  }, async make(name) { await check(); await mkdir(join(folder, name), 0o700); await flush(); } };
  const run = async () => { await check(); return fn(held); };
  const wait = options.lock === true ? getConfigFieldDefault('configFile').writeLockTimeoutMs : options.lock;
  try {
    if (options.identity !== undefined && parent.identity !== options.identity) changed();
    await check(); return wait === undefined ? await run() : await lockAt(parent.bound, path, run, wait, {});
  } finally { await parent.handle.close(); }
}
/** Lock, reads and publication in the one folder `path` led to when the lock was asked for. */
export async function withBoundTextTarget<T>(path: string, fn: (target: BoundTextTarget) => Promise<T>, timeoutMs: number, checkTarget?: () => Promise<void>): Promise<T> {
  const target = await prepare(await inspectConfigTarget(path));
  let replacing = false;
  try {
    return await withHeldFolder(path, async ({ path: bound, check }) => {
      const { stamp } = await inspectConfigTarget(bound);
      await check();
      const unchanged = async () => { if ((await inspectConfigTarget(bound)).stamp !== stamp) changed(); await check(); };
      return fn({ path: bound, check, async publish(text, beforeRename) {
        if (replacing) changed();
        await writeTextAtomic(bound, text, async temp => {
          await unchanged();
          if (beforeRename) { await beforeRename(temp); await unchanged(); }
          replacing = true;
        });
        await check();
      } });
    }, { identity: target.identity, lock: timeoutMs, checkTarget: async () => { await assertConfigTarget(target); await checkTarget?.(); } });
  } catch (cause) {
    if (replacing) throw ErrorRegistry.createError('EFFECT_OUTCOME_UNKNOWN', { cause });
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
