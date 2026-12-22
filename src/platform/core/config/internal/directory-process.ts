import { fork } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
import { ErrorRegistry } from '#platform/core/errors/index.js';
import { emit } from '#platform/core/output/index.js';
import type { Params } from '#platform/core/i18n/index.js';
import type { ConfigWarning } from './validate/issues.js';
import { assertLockOwner, type ConfigLockGuard, type ConfigLockOptions } from './lock.js';
import { nativePlatform, type ConfigTarget } from './target.js';
import type { ConfigWriter } from './locked-target.js';

export type DirectoryReply = { ready: true; nonce: string } | { warning: ConfigWarning } | { backup: string | null }
  | { failed: string; params?: Params; causeCode?: string } | { released: true };

/** macOS resolves relative syscalls from the process cwd. Windows locks its cwd against
 * moves. Use a dedicated process in the resolved directory, never change the caller's cwd. */
export async function inDirectoryProcess<T>(target: ConfigTarget, timeoutMs: number, options: ConfigLockOptions,
  work: (publish: ConfigWriter['publish'], guard: ConfigLockGuard) => Promise<T>): Promise<T> {
  const cwd = await realpath(dirname(target.path));
  const worker = new URL('./directory-worker.js', import.meta.url);
  if (import.meta.url.endsWith('.ts')) worker.pathname = worker.pathname.replace('/src/platform/', '/dist/platform/');
  const child = fork(worker, [], { cwd, execArgv: [], silent: true,
    env: nativePlatform === 'win32' ? { SystemRoot: process.env['SystemRoot'] } : {} });
  child.stdout?.resume();
  child.stderr?.resume();
  // A disconnected fork can exit without a close event. Failed spawn can close without exit.
  const stopped = new Promise<void>(resolve => {
    child.once('exit', () => resolve());
    child.once('close', () => resolve());
  });
  const lost = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, lost.signal]) : lost.signal;
  let failure: unknown, released = false, publishing = false;
  let pending: ((reply: DirectoryReply) => void) | undefined;
  const fail = (cause: unknown) => {
    failure = publishing ? ErrorRegistry.createError('EFFECT_OUTCOME_UNKNOWN', { cause }) : cause;
    lost.abort(failure);
    pending?.({ failed: 'CONFIG_READ_IO_HOLD' });
  };
  child.on('error', fail);
  const disconnected = () => { if (!released && !failure) fail(ErrorRegistry.createError('CONFIG_READ_IO_HOLD')); };
  child.once('exit', disconnected);
  child.once('disconnect', disconnected);
  child.on('message', (reply: DirectoryReply) => {
    if ('warning' in reply) {
      try {
        if (options.onWarning) options.onWarning(reply.warning);
        else emit(reply.warning, { level: 'warning', render: value => value.message });
      } catch (cause) { fail(cause); }
      return;
    }
    if ('released' in reply) released = true;
    pending?.(reply);
  });
  const request = async (message: object) => {
    if (failure) throw failure;
    const reply = await new Promise<DirectoryReply>(resolve => {
      pending = resolve;
      child.send(message, error => { if (error) fail(error); });
    });
    pending = undefined;
    if (failure) throw failure;
    if ('failed' in reply) {
      failure = ErrorRegistry.createError(reply.failed, { params: reply.params ?? {}, ...(reply.causeCode ? { cause: { code: reply.causeCode } } : {}) });
      if (!publishing && options.signal?.aborted) failure = options.signal.reason;
      lost.abort(failure);
      throw failure;
    }
    return reply;
  };
  const abort = () => { if (child.connected) child.send({ abort: true }, () => {}); };
  options.signal?.addEventListener('abort', abort, { once: true });
  try {
    options.signal?.throwIfAborted();
    const ready = await request({ target, timeoutMs, locale: options.locale });
    if (!('ready' in ready) || !child.pid) throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD');
    const pid = child.pid;
    const assertHeld = async () => {
      signal.throwIfAborted();
      await assertLockOwner(target.path, ready.nonce, pid);
      signal.throwIfAborted();
    };
    const result = await work(async publish => {
      publishing = true;
      const reply = await request({ publish });
      if (!('backup' in reply)) throw ErrorRegistry.createError('EFFECT_OUTCOME_UNKNOWN');
      return reply.backup;
    }, { signal, assertHeld });
    if (failure) throw failure;
    options.signal?.throwIfAborted();
    await request({ release: true });
    return result;
  } finally {
    options.signal?.removeEventListener('abort', abort);
    if (child.connected) child.disconnect();
    await stopped;
  }
}
