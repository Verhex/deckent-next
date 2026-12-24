import { mkdir, open, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ErrorRegistry, isCodedError } from '#platform/core/errors/index.js';
import { isAbsent, makePrivateDirectory, writeTextAtomic } from '#platform/core/utils/index.js';
import { bindGlobalFolder } from '#platform/core/host/index.js';
import { getConfigFieldDefault } from '#platform/core/config-fields/index.js';
import { assertLockOwner, lockAt, type ConfigLockGuard, type ConfigLockOptions } from './lock.js';
import { nativePlatform, assertConfigTarget, changed, configPaths, inspectConfigTarget, openConfigParent, type ConfigTarget, type TargetOptions } from './target.js';
import { createAt, publishAt, publishTextAt, type ConfigPublication, type TextPublication } from './publication.js';
import { inDirectoryProcess, type DirectoryWriter } from './directory-process.js';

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
  /** A private file beside the document, created once in the held folder; an existing one is left as it is. */
  create(name: string, bytes: Uint8Array): Promise<void>;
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
 * happens in it. `lock`: also under the write lock of `path`, waiting that long (`true`: the registered default), with the options `locking`. */
export async function withHeldFolder<T>(path: string, fn: (held: HeldFolder) => Promise<T>, options: { readonly identity?: string | null; readonly checkTarget?: (() => Promise<void>) | undefined; readonly lock?: number | true; readonly locking?: ConfigLockOptions } = {}): Promise<T> {
  const parent = await openConfigParent(path), target: ConfigTarget = { path, identity: parent.identity, stamp: 'absent' };
  // The caller's condition first: it names what the person can do next.
  const check = async () => { await options.checkTarget?.(); await assertConfigTarget(target); };
  const folder = dirname(parent.bound);
  const flush = async () => { if (nativePlatform !== 'win32') { const handle = await open(folder); try { await handle.sync(); } finally { await handle.close(); } } };
  const held: HeldFolder = { path: parent.bound, check, async move(from, to) {
    await check();
    try { await rename(join(folder, from), join(folder, to)); } catch (error) { if (isAbsent(error)) return false; throw error; }
    await flush();
    return true;
  }, async make(name) { await check(); await mkdir(join(folder, name), 0o700); await flush(); } };
  const run = async () => { await check(); return fn(held); };
  const locking = options.locking ?? {}, wait = options.lock === true ? getConfigFieldDefault('configFile').writeLockTimeoutMs : options.lock;
  try {
    if (options.identity !== undefined && parent.identity !== options.identity) changed();
    await check(); return wait === undefined ? await run() : await lockAt(parent.bound, path, run, wait, locking, !locking.signal);
  } finally { await parent.handle.close(); }
}
/** Lock, reads and publication in the one folder `path` led to when the lock was asked for. */
export async function withBoundTextTarget<T>(path: string, fn: (target: BoundTextTarget) => Promise<T>, timeoutMs: number, checkTarget?: () => Promise<void>): Promise<T> {
  await checkTarget?.();
  const target = await prepare(await inspectConfigTarget(path));
  let replaced = false;
  const check = async () => { await checkTarget?.(); await assertConfigTarget(target); };
  type Writer = Pick<DirectoryWriter, 'create'> & { publish(input: TextPublication, beforeRename?: (temp: string) => Promise<void>): Promise<unknown> };
  const run = async (at: string, held: Writer) => {
    await check();
    const { stamp } = await inspectConfigTarget(at);
    await check();
    return fn({ path: at, check, async create(name, bytes) { await check(); await held.create(name, bytes); await check(); }, async publish(text, beforeRename) {
      if (replaced) changed();
      await check();
      try { await held.publish({ text, stamp }, beforeRename); }
      // Remembered here: the owner of the format may report its own words for a failure after the replacement.
      catch (error) { replaced = isCodedError(error, 'EFFECT_OUTCOME_UNKNOWN'); throw error; }
      replaced = true;
      await check();
    } });
  };
  try {
    if (nativePlatform !== 'linux') return await inDirectoryProcess(target, timeoutMs, {}, (publish, _guard, create) => run(path, { create, async publish(input, beforeRename) {
      // The owner's record of a staged file needs the held folder, which only Linux gives a name.
      if (beforeRename) throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD');
      await publish(input);
    } }));
    return await withHeldFolder(path, held => run(held.path, { create: (name, bytes) => createAt(join(dirname(held.path), name), bytes),
      publish: (input, beforeRename) => publishTextAt(held.path, input, held.check, beforeRename) }), { identity: target.identity, lock: timeoutMs, checkTarget });
  } catch (cause) {
    if (replaced) throw ErrorRegistry.createError('EFFECT_OUTCOME_UNKNOWN', { cause });
    throw cause;
  }
}
/** A lock around work that publishes on its own, in the folder `check` accepts. Once the work is done a lock that cannot be released leaves an unknown
 * outcome, never "nothing was stored". */
export async function withCheckedLock<T>(path: string, work: () => Promise<T>, timeoutMs: number, check: () => Promise<void>, options: ConfigLockOptions = {}): Promise<T> {
  let done = false;
  await check();
  try {
    return await withHeldFolder(path, async () => { const result = await work(); done = true; await check(); return result; }, { lock: timeoutMs, checkTarget: check, locking: options });
  } catch (cause) {
    if (done) throw ErrorRegistry.createError('EFFECT_OUTCOME_UNKNOWN', { cause });
    throw cause;
  }
}
/** One change below a folder the operation selected, through the opened parent of `path`: refused while nothing changed when `check` or the parent no
 * longer holds, an unknown outcome once `admit` let the change through. On Linux the change stays in the opened folder; elsewhere it is made by path. */
async function atBoundParent(path: string, check: () => Promise<void>, change: (bound: string, admit: () => Promise<void>) => Promise<void>): Promise<void> {
  await check();
  const parent = await openConfigParent(path), same = async () => { await check(); await assertConfigTarget({ path, identity: parent.identity, stamp: '' }); };
  let changing = false;
  try {
    await same();
    await change(parent.bound, async () => { await same(); changing = true; });
    await same();
  } catch (cause) {
    if (changing) throw ErrorRegistry.createError('EFFECT_OUTCOME_UNKNOWN', { cause });
    throw cause;
  } finally { await parent.handle.close(); }
}
/** Atomic replacement of one document in an existing folder; `before` is the caller's own last look at what it replaces. */
export const publishBoundText = (path: string, text: string | Uint8Array, check: () => Promise<void>, before?: () => Promise<void>, mode?: number): Promise<void> =>
  atBoundParent(path, check, (bound, admit) => writeTextAtomic(bound, text, async () => { await before?.(); await admit(); }, mode));
/** One new private file; an existing one is kept as it is. */
export const createBoundFile = (path: string, bytes: Uint8Array | string, check: () => Promise<void>): Promise<void> =>
  atBoundParent(path, check, async (bound, admit) => { await admit(); await createAt(bound, Buffer.from(bytes)); });
export const removeBoundFile = (path: string, check: () => Promise<void>): Promise<void> =>
  atBoundParent(path, check, async (bound, admit) => { await admit(); await unlink(bound); });

/** Installation transactions retain project-before-global order and a single waiting budget. */
export async function withConfigLayersLocked<T>(projectRoot: string, options: TargetOptions & ConfigLockOptions, fn: (guard: ConfigLockGuard) => Promise<T>): Promise<T> {
  options.signal?.throwIfAborted();
  const folder = await bindGlobalFolder(options, { create: true }), locking = { ...options, checkTarget: folder.check };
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
