import { lockTable, marker, loginOccupancy, timedLoginWait } from './login-occupancy.js';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { type HeadlessEntry, nativeWorkerLoginViews, readNativeCliWorkerParameters } from '#capabilities/index.js';
import { LOGIN_OBSERVER, nativeCliLoginCapacity, nativeCliAgent, nativeWorkerPolicy } from './registry.js';

export const workerBinding = (profile: Parameters<typeof readNativeCliWorkerParameters>[0]) => readNativeCliWorkerParameters(profile)?.binding;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const LOCK_DIR = 'login-locks';
export const loginGuardPath = (configDir: string, stateDir: string) =>
  join(dirname(stateDir), LOCK_DIR, digest(configDir).slice(0, 32) + '.lock');
export const loginRecordPath = (configDir: string, stateDir: string) => loginGuardPath(configDir, stateDir).replace(/\.lock$/u, '.login');
const externalLogin = (path: string, configDir: string) =>
  relative(realpathSync(dirname(dirname(path))), realpathSync(configDir)).split(sep)[0] === '..';

/** Before admission only the login locks are observable. A missing lock table means serial use. */
function loginWaitCounts(entry: HeadlessEntry, configDir: string, path: string) {
  const limit = nativeWorkerPolicy.limits[entry.id] ?? entry.headless.connect.maxInFlight;
  if (limit > 1) {
    try {
      const held = loginOccupancy(path);
      if (!held.unobservable && !externalLogin(path, configDir)) return { limit, execution: Math.max(1, held.execution) };
    } catch { /* An unavailable count must not change lock acquisition. */ }
  }
  return { limit: 1, execution: 1 };
}
export function loginWaitObserver(entry: HeadlessEntry, configDir: string, path: string, deadline: number,
  notify: (counts: ReturnType<typeof loginWaitCounts> & { remainingMs: number; evaluating: number }) => void | Promise<void>) {
  let announced = false;
  return () => {
    if (announced) return;
    announced = true;
    return notify({ ...loginWaitCounts(entry, configDir, path), evaluating: 0, remainingMs: Math.max(0, deadline - performance.now()) });
  };
}
function syncDirectory(path: string) {
  const fd = openSync(dirname(path), constants.O_DIRECTORY | constants.O_RDONLY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function publish(path: string, value: string) {
  try {
    writeFileSync(path, value, { mode: 0o600, flag: 'wx', flush: true });
    syncDirectory(path);
    return true;
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; return false; }
}
export type LoginUse = Readonly<{ configDir: string; stateDir: string; resourceKey: string; family: string; ledger: string }>;
export function registerLoginWait(path: string, token: string, waitMs: number, now = Date.now()) {
  const record = path + '.wait-v1-' + now + '-' + (now + waitMs) + '-' + digest(token);
  writeFileSync(record, '', { mode: 0o600, flag: 'wx', flush: true });
  return () => {
    try { unlinkSync(record); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  };
}
const transitions = ['stopped', 'reopened', 'recovered', 'malformed-recovered', 'ledger-changed', 'unsafe-temporary'] as const;
type Transition = typeof transitions[number];
/** Installation login has no project principal. The next authorized writer records observations, never credentials or paths. */
export async function auditLogin(path: string, resourceKey: string, scopeId: string, context: {
  principal: { issuer: string; subject: string }; document: { revision: string }
}, write: (work: (audit: { record(input: unknown): unknown; load(scopeId: string, eventId: string): unknown }) => void) => Promise<void>) {
  const prefix = basename(path) + '.event-';
  const events = readdirSync(dirname(path)).filter(name => name.startsWith(prefix)).flatMap(name => {
    const file = join(dirname(path), name), eventId = name.slice(prefix.length);
    const bytes = marker(file);
    if (bytes === null) return [];
    const row = JSON.parse(bytes);
    if (!/^[a-f0-9-]{36}$/u.test(eventId) || !transitions.includes(row.action) || !Number.isSafeInteger(row.atMs)) throw new Error('LOGIN_EVENT_INVALID');
    return [{ file, eventId, action: row.action as Transition, atMs: Number(row.atMs) }];
  }).sort((a, b) => a.atMs - b.atMs);
  if (!events.length) return;

  await write(audit => {
    for (const event of events) {
      if (!audit.load(scopeId, event.eventId)) audit.record({ schemaVersion: 1, eventId: event.eventId, scopeId,
        principal: LOGIN_OBSERVER, policyRevision: context.document.revision, atMs: event.atMs,
        subject: { kind: 'login-coordination', resourceKey, action: event.action } });
    }
  });
  for (const event of events) {
    try { unlinkSync(event.file); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}
export function loginTransition(path: string, action: Transition) {
  const id = randomUUID(), temp = path + '.pending-' + process.pid + '-' + id;
  writeFileSync(temp, JSON.stringify({ action, atMs: Date.now() }), { mode: 0o600, flag: 'wx', flush: true });
  renameSync(temp, path + '.event-' + id);
  syncDirectory(path);
}
export const { loginCommand, loginTaskWaits, workerLoginNotices } = nativeWorkerLoginViews({
  agent: nativeCliAgent, login: workerLogin, capacity: nativeCliLoginCapacity, occupancy: loginOccupancy, waiting: timedLoginWait
});
export const stopLogin = (path: string) => { if (publish(path + '.stopped', '1')) loginTransition(path, 'stopped'); };
export function reopenLogin(path: string) {
  if (marker(path + '.stopped') === null) return;
  unlinkSync(path + '.stopped');
  loginTransition(path, 'reopened');
}
/** The first ledger is an observation only. Shared kernel slots span project resource UUIDs. */
export function workerLogin(use: LoginUse, bind: boolean | 'invocation' = false) {
  const entry = nativeCliAgent(use.family), limit = entry && nativeWorkerPolicy.limits[entry.id];
  if (!limit || !entry) return null;
  // Serial workers need no shared slots. Model calls still coordinate through the same private queue.
  const shared = limit > entry.headless.connect.maxInFlight;
  if (!shared && bind !== 'invocation') return null;
  const path = loginGuardPath(use.configDir, use.stateDir), root = dirname(path);
  try {
    if (bind) mkdirSync(root, { recursive: true, mode: 0o700 });
    const info = lstatSync(root);
    if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077)) throw new Error();
    if (bind === true) {
      const stamp = digest(JSON.stringify([use.ledger, use.resourceKey, entry.id]));
      if (!publish(path + '.owner', stamp) && marker(path + '.owner') !== stamp
        && publish(path + '.seen-' + stamp, '1')) loginTransition(path, 'ledger-changed');
    }
    const stopped = marker(path + '.stopped') !== null;
    const external = externalLogin(path, use.configDir);
    const unobservable = lockTable() === null;
    return { path, shared, external, unobservable, limit: stopped ? 0 : external || unobservable ? entry.headless.connect.maxInFlight : limit, state: stopped ? 'stopped' as const : 'ready' as const };
  } catch { return { path, limit: 0, state: 'conflict' as const }; }
}
