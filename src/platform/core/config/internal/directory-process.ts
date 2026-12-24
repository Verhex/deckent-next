import { fork } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
import { HOST_LIMITS_REGISTRY } from '#platform/core/common/index.js';
import { ErrorRegistry } from '#platform/core/errors/index.js';
import { emit } from '#platform/core/output/index.js';
import type { Params } from '#platform/core/i18n/index.js';
import type { ConfigWarning } from './validate/issues.js';
import { assertLockOwner, type ConfigLockGuard, type ConfigLockOptions } from './lock.js';
import { nativePlatform, type ConfigTarget } from './target.js';
import type { ConfigPublication, TextPublication } from './publication.js';

/** What the process in the held directory does for its caller. */
export interface DirectoryWriter { publish(input: ConfigPublication | TextPublication): Promise<string | null>; create(name: string, bytes: Uint8Array): Promise<void> }

export type DirectoryReply = { ready: true; nonce: string } | { warning: ConfigWarning } | { backup: string | null } | { created: true }
  | { failed: string; params?: Params; causeCode?: string } | { released: true };

async function stoppedWithinGrace(stopped: Promise<void>) {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), HOST_LIMITS_REGISTRY.configDirectoryStopMs); });
  try { return await Promise.race([stopped.then(() => true), timeout]); }
  finally { clearTimeout(timer); }
}

/** macOS resolves relative syscalls from the process cwd. Windows locks its cwd against
 * moves. Use a dedicated process in the resolved directory, never change the caller's cwd. */
export async function inDirectoryProcess<T>(target: ConfigTarget, timeoutMs: number, options: ConfigLockOptions,
  work: (publish: DirectoryWriter['publish'], guard: ConfigLockGuard, create: DirectoryWriter['create']) => Promise<T>): Promise<T> {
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
    if (failure) return;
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
  const request = async (message: object, lockWait = 0) => {
    if (failure) throw failure;
    const budget = Math.min(2_147_483_647, HOST_LIMITS_REGISTRY.configDirectoryReplyMs + lockWait);
    const timer = setTimeout(() => fail(ErrorRegistry.createError('CONFIG_READ_IO_HOLD')), budget);
    let reply: DirectoryReply;
    try {
      reply = await new Promise<DirectoryReply>(resolve => {
        pending = resolve;
        child.send(message, error => { if (error) fail(error); });
      });
    } finally {
      clearTimeout(timer);
      pending = undefined;
    }
    if (failure) throw failure;
    if ('failed' in reply) {
      failure = ErrorRegistry.createError(reply.failed, { params: reply.params ?? {}, ...(reply.causeCode ? { cause: { code: reply.causeCode } } : {}) });
      if (!publishing && options.signal?.aborted) failure = options.signal.reason;
      lost.abort(failure);
      throw failure;
    }
    return reply;
  };
  const abort = () => {
    if (child.connected) child.send({ abort: true }, () => {});
    if (pending) fail(options.signal?.reason ?? ErrorRegistry.createError('CONFIG_READ_IO_HOLD'));
  };
  let result: T, cleanExit: boolean;
  options.signal?.addEventListener('abort', abort, { once: true });
  try {
    options.signal?.throwIfAborted();
    const ready = await request({ target, timeoutMs, locale: options.locale }, timeoutMs);
    if (!('ready' in ready) || !child.pid) throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD');
    const pid = child.pid;
    const assertHeld = async () => {
      signal.throwIfAborted();
      await assertLockOwner(target.path, ready.nonce, pid);
      signal.throwIfAborted();
    };
    result = await work(async publish => {
      publishing = true;
      const reply = await request({ publish });
      if (!('backup' in reply)) throw ErrorRegistry.createError('EFFECT_OUTCOME_UNKNOWN');
      return reply.backup;
    }, { signal, assertHeld }, async (name, bytes) => {
      if (!('created' in await request({ create: { name, data: Buffer.from(bytes).toString('base64') } }))) throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD');
    });
    if (failure) throw failure;
    options.signal?.throwIfAborted();
    if (!('released' in await request({ release: true }))) throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD');
    signal.throwIfAborted();
  } finally {
    options.signal?.removeEventListener('abort', abort);
    if (child.connected) child.disconnect();
    // Only terminate after the protected callback (including its cleanup) has unwound.
    cleanExit = await stoppedWithinGrace(stopped);
    if (!cleanExit) {
      child.kill('SIGKILL');
      if (!await stoppedWithinGrace(stopped)) {
        child.stdin?.destroy();
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.unref();
      }
    }
  }
  if (!cleanExit) throw ErrorRegistry.createError('CONFIG_READ_IO_HOLD');
  return result;
}
