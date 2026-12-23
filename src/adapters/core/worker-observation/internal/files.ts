import { SystemTrustedClock, MAX_WALL_SKEW_MS } from '#platform/index.js';
import { attemptIdentitySchema, sameAttemptIdentity, processExitCauseSchema, workerEventSchema, workerActivityPhase, summarizeWorkerEvents, type AttemptIdentity, type WorkerEvent } from '#domain/index.js';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { WorkerObservationError, type ObservationLimits, type WorkerSidecars } from '#engine/index.js';
import catalog from './catalog.json' with { type: 'json' };
export async function observationDirectory(path: string) {
  const stat = await lstat(path);
  if (!isAbsolute(path) || !stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.()
    || (stat.mode & 0o022) || await realpath(path) !== path) throw new WorkerObservationError('WORKER_OBSERVATION_UNAVAILABLE');
}
async function readObservationFile(path: string, maxBytes: number, tail = false) {
  try {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || (stat.mode & 0o022)) throw new Error('unsafe');
      if (!tail && stat.size > maxBytes) return { state: 'too-large', bytes: Buffer.alloc(0), size: stat.size, mtime: stat.mtimeMs, truncated: true };
      const bytes = Buffer.alloc(Math.min(stat.size, maxBytes));
      const read = await handle.read(bytes, 0, bytes.length, tail ? stat.size - bytes.length : 0);
      const after = await handle.stat();
      if (read.bytesRead !== bytes.length || (!tail && (stat.mtimeMs !== after.mtimeMs || stat.size !== after.size))) throw new Error('changed');
      return { state: 'available', bytes, size: stat.size, mtime: stat.mtimeMs, truncated: stat.size > bytes.length };
    } finally { await handle.close(); }
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
    return { state: code === 'ENOENT' ? 'missing' : 'unavailable', bytes: Buffer.alloc(0), size: 0, mtime: null, truncated: false };
  }
}
function object(bytes: Buffer): Record<string, unknown> | null {
  try { const value: unknown = JSON.parse(bytes.toString('utf8')); return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null; }
  catch { return null; }
}
/** Validated `{ receivedAt, event }` lines of a (tail of a) live `worker.events` projection; a partial first line is skipped by validation. */
function eventLines(bytes: Buffer) {
  return bytes.toString('utf8').split('\n').flatMap(line => {
    const value = object(Buffer.from(line)); const parsed = value ? workerEventSchema.safeParse(value.event) : null;
    if (!parsed?.success) return [];
    return [{ receivedAt: typeof value?.receivedAt === 'number' && Number.isSafeInteger(value.receivedAt) ? value.receivedAt : null, event: parsed.data }];
  });
}
/** MONITOR v1.1: the validated tail (`maxBytes`) of one attempt's live `worker.events` under the same directory and file guards; untrusted
 * worker-reported events with the host's `receivedAt`. */
export async function readWorkerEventTail(directory: string, stem: string, maxBytes: number) {
  await observationDirectory(directory);
  if (!/^[a-zA-Z0-9_.:-]+$/.test(stem) || stem === '.' || stem === '..') throw new WorkerObservationError('WORKER_OBSERVATION_INVALID');
  const root = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { return eventLines((await readObservationFile(join(`/proc/self/fd/${root.fd}`, stem + '.events'), maxBytes, true)).bytes); } finally { await root.close(); }
}
export async function readWorkerSidecars(directory: string, stem: string, limits: ObservationLimits, now = new SystemTrustedClock().sample().wallMs,
  identity?: AttemptIdentity, includeRefusalAuditLoss = true): Promise<WorkerSidecars> {
  await observationDirectory(directory);
  if (!/^[a-zA-Z0-9_.:-]+$/.test(stem) || stem === '.' || stem === '..') throw new WorkerObservationError('WORKER_OBSERVATION_INVALID');
  const root = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  let captured;
  try {
    const pinned = `/proc/self/fd/${root.fd}`;
    captured = await Promise.all([readObservationFile(join(pinned, stem + '.hb'), limits.maxFileBytes),
      readObservationFile(join(pinned, stem + '.log'), limits.maxFileBytes, true), readObservationFile(join(pinned, stem + '.result'), limits.maxFileBytes),
      readObservationFile(join(pinned, stem + '.events'), limits.maxFileBytes, true)]);
  } finally { await root.close(); }
  const [hb, log, result, eventFile] = captured;
  // Tail only: a partial first line is skipped by validation; events are re-validated against the current schema.
  let lastReceivedAt: number | null = null;
  const workerEvents = eventLines(eventFile.bytes).map((line): WorkerEvent => { if (line.receivedAt !== null) lastReceivedAt = line.receivedAt; return line.event; });
  let heartbeat = object(hb.bytes); let outcome = object(result.bytes);
  const bound = (value: Record<string, unknown> | null) => {
    const parsed = attemptIdentitySchema.safeParse(value?.identity);
    return !identity || (parsed.success && sameAttemptIdentity(identity, parsed.data));
  };
  if (heartbeat && !bound(heartbeat)) { heartbeat = null; hb.state = 'identity-mismatch'; }
  if (outcome && !bound(outcome)) { outcome = null; result.state = 'identity-mismatch'; }
  const marked = (value: Record<string, unknown> | null, terminalRequired: boolean) => {
    if (value?.refusalAuditLoss !== 'refusal-audit-loss' || value.schemaVersion !== 1
      || typeof value.backend !== 'string' || !catalog.hostBackends.includes(value.backend)
      || typeof value.provider !== 'string' || typeof value.workspace !== 'string' || !isAbsolute(value.workspace)
      || !Number.isSafeInteger(value.observedAt) || typeof value.process !== 'string' || !catalog.hostProcessStates.includes(value.process)
      || (value.handle !== null && typeof value.handle !== 'string') || typeof value.outputRecorded !== 'boolean') return false;
    if (value.terminal === null) return !terminalRequired;
    const end = value.terminal as Record<string, unknown> | undefined;
    return typeof end?.handle === 'string' && (end.interrupted === null || typeof end.interrupted === 'boolean')
      && processExitCauseSchema.safeParse({ exitCode: end.exitCode, signal: end.signal }).success;
  };
  const refusalAuditLoss = identity && includeRefusalAuditLoss && (marked(outcome, true) || marked(heartbeat, false));
  const phase = heartbeat?.process ?? heartbeat?.status;
  const terminal = outcome?.terminal && typeof outcome.terminal === 'object' ? outcome.terminal as Record<string, unknown> : outcome;
  const elapsed = heartbeat && hb.state === 'available' && hb.mtime !== null ? now - hb.mtime : null;
  // File timestamps can have fractional milliseconds; the Desktop bridge reads an integer age.
  const ageMs = elapsed === null || elapsed < 0 ? null : Math.floor(elapsed);
  const text = log.bytes.toString('utf8');
  const events = text.split('\n').flatMap(line => {
    const value = object(Buffer.from(line));
    if (!value || !Number.isSafeInteger(value.sequence) || typeof value.sequence !== 'number' || typeof value.observedAt !== 'number'
      || !Number.isSafeInteger(value.observedAt) || typeof value.process !== 'string' || !catalog.phases.includes(value.process)) return [];
    const terminal = value.terminal && typeof value.terminal === 'object' ? value.terminal as Record<string, unknown> : null;
    return [{ sequence: value.sequence, observedAt: value.observedAt, process: value.process,
      exitCode: typeof terminal?.exitCode === 'number' && Number.isSafeInteger(terminal.exitCode) ? terminal.exitCode : null }];
  });
  return { provider: typeof heartbeat?.provider === 'string' && ['codex', 'claude', 'cursor', 'docker'].includes(heartbeat.provider) ? heartbeat.provider : 'unknown', heartbeat: { state: hb.state === 'available' && !heartbeat ? 'malformed' : hb.state, ageMs,
    // Keep the clock-skew margin for the freshness decision only.
    freshness: elapsed === null ? 'unknown' : elapsed < -MAX_WALL_SKEW_MS ? 'future' : elapsed - MAX_WALL_SKEW_MS > limits.staleMs ? 'stale' : 'fresh',
    phase: typeof phase === 'string' && catalog.phases.includes(phase) ? phase : 'unknown' },
  log: { state: log.state, byteLength: log.size, truncated: log.truncated, sampledLines: text ? text.split('\n').filter(Boolean).length : 0,
    events, diagnostics: Object.entries(catalog.diagnostics).filter(([, pattern]) => new RegExp(pattern, 'i').test(text)).map(([key]) => key) },
  result: { state: result.state === 'available' && !outcome ? 'malformed' : result.state,
    exitCode: typeof terminal?.exitCode === 'number' && Number.isSafeInteger(terminal.exitCode) ? terminal.exitCode : null,
    reportedAssessment: typeof outcome?.selfAssessment === 'string' && catalog.assessments.includes(outcome.selfAssessment) ? outcome.selfAssessment : null },
  pid: typeof heartbeat?.pid === 'number' && Number.isSafeInteger(heartbeat.pid) && heartbeat.pid > 0 ? heartbeat.pid : null,
  ...(refusalAuditLoss ? { refusalAuditLoss: 'refusal-audit-loss' as const } : {}),
  activity: (() => { const phase = workerActivityPhase(workerEvents); return phase ? { ...phase, receivedAt: lastReceivedAt } : null; })(), usage: workerEvents.length ? summarizeWorkerEvents(workerEvents) : null, eventsTruncated: eventFile.truncated };
}
