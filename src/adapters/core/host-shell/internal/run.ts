import { modelTextPrefix, type ShellRealmRequest as HostShellRequest, type ShellRealmResult as HostShellResult } from '#domain/index.js';
import { WAIT_FOR_SHELL, waitedCpu } from './waited.js';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { callerEnvironment } from '#platform/index.js';
/** @deprecated Kept for one release (Tur 2 Q17). */
export const HOST_SHELL_ENV_ALLOWLIST: readonly string[] = Object.freeze(['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'LC_CTYPE',
  'LC_MESSAGES', 'TZ', 'TMPDIR', 'SHELL']);
/** Fixed non-interactive settings: nothing waits for a terminal, a pager or a credential prompt. */
const NON_INTERACTIVE: Readonly<Record<string, string>> = Object.freeze({ TERM: 'dumb', NO_COLOR: '1', PAGER: 'cat', GIT_PAGER: 'cat',
  GIT_TERMINAL_PROMPT: '0' });
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export const HOST_SHELL_DEFAULT_TIMEOUT_MS = 300_000;
/** @deprecated Kept for one release (Tur 2 Q17). */ export const HOST_SHELL_RESULT_MAX_BYTES = 16_384;
/** Largest streamed chunk (one `tool.output` event). */
export const HOST_SHELL_CHUNK_MAX_BYTES = 8_192;
/** SIGTERM to SIGKILL grace for the command's process group. */
const KILL_GRACE_MS = 2_000;
const GROUP_PROBE_MS = 25, GROUP_PROBES_AFTER_KILL = 80;
const PIPE_DRAIN_GRACE_MS = 1_000;
/** @deprecated Monotonic samples only. */ export interface HostShellClock { sample(): { readonly monotonicMs: number } }
const MONOTONIC_CLOCK: HostShellClock = Object.freeze({ sample: () => ({ monotonicMs: performance.now() }) });
export type { /** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ ShellRealmRequest as HostShellRequest, ShellRealmResult as HostShellResult } from '#domain/index.js';
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export function hostShellEnvironment(source: NodeJS.ProcessEnv, extra: readonly string[] = [], fixed: Readonly<Record<string, string>> = {}): Record<string, string> {
  const env: Record<string, string> = {}, from = callerEnvironment(source);
  for (const name of [...HOST_SHELL_ENV_ALLOWLIST, ...extra]) { const value = from[name]; if (typeof value === 'string') env[name] = value; }
  return { ...env, ...fixed, ...NON_INTERACTIVE };
}
/** UTF-8 safe head of `buffer` within `max` bytes (`buffer` holds whole sequences). */
function utf8Head(buffer: Buffer, max: number): Buffer {
  let end = Math.min(max, buffer.length);
  while (end > 0 && end < buffer.length && (buffer[end]! & 0xc0) === 0x80) end--;
  return buffer.subarray(0, end);
}
/** UTF-8 safe tail of `buffer` within `max` bytes (`buffer` holds whole sequences). */
function utf8Tail(buffer: Buffer, max: number): Buffer {
  let start = Math.max(0, buffer.length - max);
  while (start < buffer.length && (buffer[start]! & 0xc0) === 0x80) start++;
  return buffer.subarray(start);
}
/** Number of trailing bytes of `buffer` that begin a UTF-8 sequence the buffer does not complete (0 when it ends on a boundary). */
function utf8IncompleteTail(buffer: Buffer): number {
  for (let back = 1; back <= 3 && back <= buffer.length; back++) {
    const byte = buffer[buffer.length - back]!;
    if ((byte & 0xc0) === 0x80) continue;
    const length = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
    return length > back ? back : 0;
  }
  return 0;
}
/** Host-user command, no sandbox. Cancellation and exit clean the owned group. Escaped pipe holders get a bounded drain. */
export function runHostShell(request: HostShellRequest, clock: HostShellClock = MONOTONIC_CLOCK): Promise<HostShellResult> {
  return runShellProcess(BASH_LAUNCH, request, clock);
}
/** @deprecated Launcher setup failures use fd 3, closed before executing the command. */ export interface ShellLaunch { readonly file: string; readonly args: (command: string) => readonly string[]; readonly statusChannel?: boolean }
export const BASH_LAUNCH: ShellLaunch = Object.freeze({ file: 'bash', args: (command: string) => ['--noprofile', '--norc', '-c', command] });
/** SANDBOX-SPAWN (2026-10-18): a launch the OS refused says why (its errno, agent-facing words), never an empty `spawn-failed`. */
const SPAWN_ERRNO_WORDS: Readonly<Record<string, string>> = Object.freeze({ E2BIG: 'argument list too long', ENOENT: 'program or working directory not found', EACCES: 'permission denied', EAGAIN: 'process limit reached', ENOMEM: 'out of memory' });
const LAUNCH_STATUS_MAX_BYTES = 1_024;
export async function runShellProcess(launch: ShellLaunch, request: HostShellRequest, clock: HostShellClock = MONOTONIC_CLOCK): Promise<HostShellResult> {
  const started = clock.sample().monotonicMs;
  const elapsedMs = () => Math.max(0, Math.round(clock.sample().monotonicMs - started));
  const keep = request.resultMaxBytes ?? HOST_SHELL_RESULT_MAX_BYTES;
  const headMax = Math.floor(keep / 4), tailMax = keep - headMax;
  let head: Buffer = Buffer.alloc(0), tail: Buffer = Buffer.alloc(0), total = 0;
  // Once bytes went to the tail the head is closed, so the kept output stays in arrival order even while the head has room left.
  let headOpen = true;
  const done = (status: HostShellResult['status'], exitCode: number | null, signal: string | null, cleanup: HostShellResult['cleanup'] = 'clean'): HostShellResult => {
    const omitted = Math.max(0, total - head.length - tail.length);
    const output = omitted > 0 ? `${head.toString('utf8')}\n[… ${omitted} bytes of output omitted …]\n${tail.toString('utf8')}` : Buffer.concat([head, tail]).toString('utf8');
    return Object.freeze({ status, exitCode, signal, output, totalBytes: total, omittedBytes: omitted, durationMs: elapsedMs(), cleanup });
  };
  const notStarted = (error: unknown, code = String((error as { code?: unknown } | null)?.code ?? 'unknown error')): HostShellResult => Object.freeze({ ...done('spawn-failed', null, null),
    output: `[deckent] the command could not be started: ${code} (${SPAWN_ERRNO_WORDS[code] ?? 'the operating system refused to start it'}); nothing was run.` });
  if (process.platform === 'win32') return Promise.resolve(done('unsupported-platform', null, null));
  if (request.signal?.aborted) return Promise.resolve(done('cancelled', null, null));
  const meter = request.measure?.(), fd = await meter?.prepare().catch(() => null) ?? null;
  if (request.signal?.aborted) { await meter?.finish(); return done('cancelled', null, null); }
  // Only the command joins. Close cgroup descriptors before exec and preserve setup fd 3.
  const join = 'if printf "%s\\n" "$$" 2>/dev/null >&4; then printf 1 >&5; fi; exec 4>&- 5>&-; exec "$0" "$@"';
  return new Promise<HostShellResult>(resolve => {
    let child: ReturnType<typeof spawn>;
    const env = hostShellEnvironment(request.environment ?? process.env, request.extraEnv, request.fixedEnv);
    const measured = process.platform === 'linux' && meter?.settleCpu;
    try {
      const file = fd === null ? launch.file : '/bin/sh';
      const args = [...(fd === null ? [] : ['-c', join, launch.file]), ...launch.args(request.command)];
      const argv = measured ? ['-e', WAIT_FOR_SHELL, '--', launch.statusChannel ? '1' : '0', fd === null ? '0' : '1', BASH_LAUNCH.file, file, ...args] : args;
      // Namespace every key to avoid collisions and keep NODE_* inert until the actual command.
      const environment = measured ? Object.fromEntries(Object.entries(env).map(([key, value]) => [`D_${key}`, value])) : env;
      child = spawn(measured ? process.execPath : file, argv,
        { cwd: request.cwd, env: environment, stdio: ['ignore', 'pipe', 'pipe', launch.statusChannel ? 'pipe' : 'ignore',
          fd ?? 'ignore', fd === null ? 'ignore' : 'pipe', measured ? 'pipe' : 'ignore'], detached: true });
    } catch (error) { resolve(notStarted(error)); return; }
    let accounting = '', setupFailure = '';
    const stdout = measured ? child.stdio.at(6)! : child.stdout!;
    if (measured) child.stdout!.on('data', (data: Buffer) => { if (accounting.length < LAUNCH_STATUS_MAX_BYTES) accounting += data.toString('ascii'); });
    if (fd !== null) child.stdio.at(5)?.once('data', (data: Buffer) => { if (data.equals(Buffer.from('1'))) meter?.joinedCgroup(); });
    if (child.pid !== undefined) meter?.start(child.pid);
    let ending: 'timed-out' | 'cancelled' | null = null, exited = false, settled = false;
    let termSent = false, killSent = false, forceTimer: NodeJS.Timeout | null = null;
    let openPipes = 2, pipesReleased = false, drainTimer: NodeJS.Timeout | null = null;
    const releasePipes = () => { if (!pipesReleased && openPipes) { pipesReleased = true; stdout.destroy(); child.stderr?.destroy(); } };
    const signalGroup = (name: NodeJS.Signals) => {
      try { if (child.pid) process.kill(-child.pid, name); } catch { try { child.kill(name); } catch { /* already gone */ } }
    };
    const groupAlive = () => { if (!child.pid) return false; try { process.kill(-child.pid, 0); return true; } catch { return false; } };
    const terminateGroup = () => {
      if (termSent) return;
      termSent = true; signalGroup('SIGTERM');
      forceTimer = setTimeout(() => { killSent = true; signalGroup('SIGKILL'); }, KILL_GRACE_MS);
    };
    const stop = (why: 'timed-out' | 'cancelled') => {
      if (settled) return;
      if (exited) { releasePipes(); return; }
      if (ending) return;
      ending = why; terminateGroup();
    };
    const timer = setTimeout(() => stop('timed-out'), request.timeoutMs ?? HOST_SHELL_DEFAULT_TIMEOUT_MS);
    const onAbort = () => stop('cancelled');
    request.signal?.addEventListener('abort', onAbort, { once: true });
    const reapGroup = (): Promise<'clean' | 'group-ended' | 'unverified'> => new Promise(resolveReap => {
      if (!groupAlive()) { resolveReap('clean'); return; }
      terminateGroup();
      let probesAfterKill = 0;
      const probe = () => {
        if (!groupAlive()) { resolveReap('group-ended'); return; }
        if (killSent && ++probesAfterKill > GROUP_PROBES_AFTER_KILL) { resolveReap('unverified'); return; }
        setTimeout(probe, GROUP_PROBE_MS);
      };
      setTimeout(probe, GROUP_PROBE_MS);
    });
    const collect = (stream: 'stdout' | 'stderr') => {
      const decoder = new StringDecoder('utf8');
      // Trailing bytes of a UTF-8 sequence a pipe read cut in the middle, kept until the next read completes it (head/tail accounting).
      let carry: Buffer = Buffer.alloc(0);
      const emit = (text: string) => {
        if (!text || !request.onOutput) return;
        let rest = Buffer.from(text, 'utf8');
        while (rest.length > 0) { const part = utf8Head(rest, HOST_SHELL_CHUNK_MAX_BYTES); request.onOutput(stream, part.toString('utf8')); rest = rest.subarray(part.length); }
      };
      const retain = (bytes: Buffer) => {
        if (bytes.length === 0) return;
        if (headOpen && head.length < headMax) {
          const taken = utf8Head(bytes, headMax - head.length);
          head = Buffer.concat([head, taken]);
          if (taken.length < bytes.length) { headOpen = false; tail = utf8Tail(Buffer.concat([tail, bytes.subarray(taken.length)]), tailMax); }
        } else tail = utf8Tail(Buffer.concat([tail, bytes]), tailMax);
      };
      let ended = false;
      return {
        data(chunk: Buffer) {
          total += chunk.length;
          const bytes = carry.length > 0 ? Buffer.concat([carry, chunk]) : chunk;
          const cut = bytes.length - utf8IncompleteTail(bytes);
          carry = Buffer.from(bytes.subarray(cut));
          retain(bytes.subarray(0, cut));
          emit(decoder.write(chunk));
        },
        /** Flushes what is held back (once): at the stream's end, or at its close when it was released before ending. */
        end() { if (ended) return; ended = true; retain(carry); carry = Buffer.alloc(0); emit(decoder.end()); },
      };
    };
    for (const [pipe, stream] of [[stdout, 'stdout'], [child.stderr!, 'stderr']] as const) {
      const sink = collect(stream);
      pipe.on('data', sink.data).on('end', sink.end).on('close', () => { openPipes--; sink.end(); });
    }
    const finish = (result: HostShellResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer); if (forceTimer) clearTimeout(forceTimer); if (drainTimer) clearTimeout(drainTimer);
      request.signal?.removeEventListener('abort', onAbort);
      if (termSent) signalGroup('SIGKILL');
      resolve(result);
    };
    let reaping: Promise<HostShellResult['cleanup']> | null = null;
    child.once('error', error => finish(notStarted(error)));
    child.once('exit', () => {
      exited = true;
      reaping = reapGroup().then(cleanup => { if (openPipes > 0 && !settled) drainTimer = setTimeout(releasePipes, PIPE_DRAIN_GRACE_MS); return cleanup; });
    });
    child.stdio[3]?.on('data', (chunk: Buffer) => { if (setupFailure.length < LAUNCH_STATUS_MAX_BYTES) setupFailure += modelTextPrefix(chunk.toString('utf8'), LAUNCH_STATUS_MAX_BYTES); });
    child.once('close', (code, signal) => {
      if (accounting.startsWith('error:')) { finish(notStarted(null, accounting.slice(6))); return; }
      const [status, , times] = accounting.split('\n'), cpu = waitedCpu(times);
      const [exit, cause] = !status ? [code, signal] : status.startsWith('SIG') ? [null, status] : [Number(status), null];
      void (reaping ?? Promise.resolve<HostShellResult['cleanup']>('clean')).then(cleanup => {
        if (cpu) meter?.settleCpu?.(...cpu, cleanup === 'clean' && !pipesReleased);
        finish(setupFailure !== ''
          ? Object.freeze({ ...done('spawn-failed', null, null, cleanup), output: `[deckent] ${setupFailure.trim()}; nothing was run.` })
          : done(ending ?? 'exited', exit, cause, pipesReleased ? 'unverified' : cleanup));
      });
    });
  }).finally(() => meter?.finish().catch(() => undefined));
}
