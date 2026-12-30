import { timedAsync } from '#platform/index.js';
import { spawn } from 'node:child_process';
import { processCommandSchema, validateProcessEvidence, ProcessRunnerError, type ProcessCommand, type ProcessEvidence } from './contract.js';
import type { ProcessMeasurement } from './process-measurement.js';
// The fixed realm shell joins itself before executing the same pinned launcher. Neither descriptor reaches the realm.
const REALM_TRAP = 'trap "" INT; ';
const REALM_EXEC = 'exec "$0" "$@"';
const JOIN_GROUP = 'if printf "%s\\n" "$$" 2>/dev/null >&4; then printf 1 >&5; fi; exec 4>&- 5>&-; ';
type LineAction = 'stop' | 'reply' | void;
/** A v2 stdout line consumer: complete lines in order (UTF-8, without the newline); `stop` ends the process group at once (reason `stopped`).
 * `ended` runs once when stdout has ended (in the sandbox: the tree exited) and its last (partial) line was consumed; unsandboxed, that can be while the process itself still runs. */
export type ProcessLineConsumer = ((line: string, signal?: AbortSignal) => LineAction | Promise<LineAction>) & { readonly ended?: () => void;
  /** Private two-step exchange: send this fixed continuation once on 'reply'. Both streams share outputBytes and leave no payload in evidence. */
  readonly privateReply?: string;
  /** Filter private diagnostics synchronously before any retention or output accounting. */
  readonly filterStderr?: (chunk: Buffer, keep: (bytes: Buffer) => void) => void;
  /** 246a: the spawned process (the group leader: the realm's launcher) right after spawn; the worker's incarnation is recorded from it. */
  readonly spawned?: (pid: number) => void; readonly beforeSpawn?: () => Promise<void> };
/** Linux comparison profile: explicit environment, closed (v1) or bounded (v2) stdin, owned process group, raw bounded output.
 * This reports the command process, never the Docker container or a Task's success.
 */
async function runNodeProcessInner(input: ProcessCommand, signal?: AbortSignal, onLine?: ProcessLineConsumer, bindFd?: number,
  measurement?: ProcessMeasurement): Promise<ProcessEvidence> {
  const parsed = processCommandSchema.safeParse(input);
  if (!parsed.success) throw new ProcessRunnerError('PROCESS_RUNNER_INVALID');
  if (process.platform !== 'linux') throw new ProcessRunnerError('PROCESS_RUNNER_UNSUPPORTED');
  const command = parsed.data, v2 = command.schemaVersion === 2 ? command : null, start = performance.now();
  if (onLine && !v2?.maxLineBytes) throw new ProcessRunnerError('PROCESS_RUNNER_INVALID');
  const errLimit = v2?.stderrBytes ?? command.outputBytes, stdin = v2?.stdinBase64 === undefined ? null : Buffer.from(v2.stdinBase64, 'base64');
  const reply = onLine?.privateReply;
  if (reply !== undefined && (!stdin || Buffer.byteLength(reply) > command.outputBytes || onLine?.filterStderr))
    throw new ProcessRunnerError('PROCESS_RUNNER_INVALID');
  const evidence = (values: Partial<ProcessEvidence>): ProcessEvidence => Object.freeze({ schemaVersion: 1, requestId: command.requestId,
    started: false, reason: 'start-failed', exitCode: null, signal: null, stdoutBase64: '', stderrBase64: '',
    stdoutTruncated: false, stderrTruncated: false, ...values, durationMs: performance.now() - start });
  if (signal?.aborted) return validateProcessEvidence(command, evidence({ reason: 'cancelled' }));
  const realmLaunch = bindFd !== undefined && command.args[0] === '-c' && command.args[1] === REALM_TRAP + REALM_EXEC;
  const groupFd = realmLaunch ? await measurement?.prepare().catch(() => null) ?? null : null;
  if (!signal?.aborted && onLine?.beforeSpawn) {
    try { await onLine.beforeSpawn(); }
    catch (error) { await measurement?.finish(); throw error; }
  }
  if (signal?.aborted) {
    await measurement?.finish();
    return validateProcessEvidence(command, evidence({ reason: 'cancelled' }));
  }
  const args = [...command.args];
  if (groupFd !== null) args[1] = REALM_TRAP + JOIN_GROUP + REALM_EXEC;
  const result = await new Promise<ProcessEvidence>(resolve => {
    let child;
    try { child = spawn(command.executable, args, { cwd: command.cwd, env: { ...command.env }, detached: true, shell: false,
      stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe', ...(bindFd === undefined ? [] : [bindFd]), ...(groupFd === null ? [] : [groupFd, 'pipe' as const])] }); }
    catch { resolve(evidence({})); return; }
    if (groupFd !== null) child.stdio.at(5)?.once('data', (chunk: Buffer) => { if (chunk.equals(Buffer.from('1'))) measurement?.joinedCgroup(); });
    if (child.pid !== undefined && measurement) { measurement.start(child.pid); child.once('exit', measurement.exited); }
    if (child.pid !== undefined) { try { onLine?.spawned?.(child.pid); } catch { /* reporting never stops the process */ } }
    const out = child.stdout!, err = child.stderr!;
    const stdout: Buffer[] = []; const stderr: Buffer[] = []; let outBytes = 0; let errBytes = 0; let pending = Buffer.alloc(0);
    let started = false, closed = false, replied = false; let reason: ProcessEvidence['reason'] | undefined; let stdoutTruncated = false; let stderrTruncated = false;
    let grace: NodeJS.Timeout | undefined, lines = Promise.resolve();
    let interruptLine: (() => void) | undefined;
    const consumer = new AbortController();
    const group = (name: NodeJS.Signals) => { if (!closed && child.pid) { try { process.kill(-child.pid, name); } catch { /* Exit evidence determines whether the command terminated. */ } } };
    const kill = () => {
      clearTimeout(grace); grace = undefined; group('SIGKILL');
      // Escaped descendants holding inherited pipes must not extend our transport lifetime.
      out.destroy(); err.destroy();
    };
    const stop = (cause: ProcessEvidence['reason']) => {
      const first = reason === undefined; reason ??= cause; consumer.abort(); interruptLine?.();
      // v2 graceful stop for timeout/cancel only: SIGINT ends the turn, SIGKILL follows after the grace bound; limits and `stop` kill at once.
      if (first && v2?.interruptGraceMs && (cause === 'timeout' || cause === 'cancelled')) { group('SIGINT'); grace = setTimeout(kill, v2.interruptGraceMs); }
      else if (first || grace !== undefined) kill();
    };
    const line = async (bytes: Buffer) => {
      if (reason !== undefined) return;
      const interruption = new Promise<void>(resolve => { interruptLine = resolve; });
      try {
        const text = reply === undefined ? bytes.toString('utf8') : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        const action = await Promise.race([onLine?.(text, consumer.signal), interruption]);
        if (action === 'reply' && reply !== undefined && !replied && child.stdin && !closed && !reason) {
          replied = true;
          child.stdin.write(reply);
        } else if (action === 'stop' || action === 'reply') stop('stopped');
      }
      catch { stop('stopped'); }
      finally { interruptLine = undefined; }
    };
    const abort = () => stop('cancelled'); const timer = setTimeout(() => stop('timeout'), command.timeoutMs);
    signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
    child.on('spawn', () => { started = true; });
    child.on('error', () => { reason ??= 'start-failed'; });
    if (stdin && child.stdin) {
      child.stdin.on('error', () => { if (reply !== undefined) stop('stopped'); });
      if (reply === undefined) child.stdin.end(stdin);
      else child.stdin.write(stdin);
    }
    out.on('data', (chunk: Buffer) => {
      if (reply !== undefined && outBytes + errBytes + chunk.length > command.outputBytes) return stop('stopped');
      const kept = chunk.subarray(0, Math.max(0, command.outputBytes - outBytes));
      if (reply === undefined) stdout.push(kept);
      outBytes += kept.length;
      if (onLine) {
        // Await each consumer before accepting the next line; total queued bytes remain output-bounded.
        lines = lines.then(async () => {
          if (reason !== undefined) return;
          pending = Buffer.concat([pending, kept]);
          for (let index = pending.indexOf(10); index >= 0 && reason === undefined; index = pending.indexOf(10)) {
            if (index > v2!.maxLineBytes!) { stop('line-limit'); break; }
            await line(pending.subarray(0, index)); pending = pending.subarray(index + 1);
          }
          if (pending.length > v2!.maxLineBytes! && reason === undefined) stop('line-limit');
        });
      }
      if (kept.length !== chunk.length) { stdoutTruncated = true; stop('output-limit'); }
    });
    let outputEnded = false;
    const ended = async () => {
      if (outputEnded) return;
      outputEnded = true;
      if (reply !== undefined) {
        // A private reply must be newline framed. EOF without a decision cannot complete the exchange.
        if (started && !closed && !reason) stop('stopped');
      } else if (onLine && pending.length > 0) await line(pending);
      onLine?.ended?.();
    };
    out.on('end', () => { if (onLine) lines = lines.then(ended); });
    const keepError = (chunk: Buffer) => {
      if (reply !== undefined) {
        errBytes += chunk.length;
        if (outBytes + errBytes > command.outputBytes) stop('stopped');
        return;
      }
      const kept = chunk.subarray(0, Math.max(0, errLimit - errBytes)); stderr.push(kept); errBytes += kept.length;
      if (kept.length !== chunk.length) { stderrTruncated = true; stop('output-limit'); }
    };
    const filter = onLine?.filterStderr;
    err.on('data', filter ? (chunk: Buffer) => {
      try { filter(chunk, keepError); } catch { stop('stopped'); }
    } : keepError);
    child.on('close', async (exitCode, exitSignal) => {
      if (grace !== undefined) { clearTimeout(grace); group('SIGKILL'); grace = undefined; }
      closed = true; // A notice deadline after exit must never signal a reused process id.
      await lines; await ended();
      clearTimeout(timer); signal?.removeEventListener('abort', abort);
      resolve(evidence({ started, reason: reason ?? (exitSignal ? 'signal' : 'exit'), exitCode: started ? exitCode : null, signal: started ? exitSignal : null,
        stdoutBase64: Buffer.concat(stdout).toString('base64'), stderrBase64: Buffer.concat(stderr).toString('base64'), stdoutTruncated, stderrTruncated }));
    });
  });
  await measurement?.finish();
  return validateProcessEvidence(command, result);
}

export const runNodeProcess = timedAsync('child-node', runNodeProcessInner);
