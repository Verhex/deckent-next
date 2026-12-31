import { access, opendir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { probeDockerImageSetAvailability, runNodeDockerCommand, type DockerCommandRunner } from '#adapters/core/docker-supervisor/index.js';
import bounds from './discovery-bounds.json' with { type: 'json' };
import { inheritedEnvironment, CHILD_BASE_ENVIRONMENT } from '#platform/index.js';
const exec = promisify(execFile);
export interface ConfigDiscoveryLimits { readonly timeoutMs: number; readonly outputBytes: number; readonly maxEntries: number }
/** A discovery's answer; `partial` names what cut it short: its time limit, or a size bound with entries left unread. The values found are kept as before. */
type ConfigDiscovery = Readonly<{ values: readonly string[]; partial: false | 'time' | 'size' }>;
/**
 * Scan bounds beside the caller's limits (Astra 2456): at most this many PATH directories are probed, and a directory listing reads at most
 * `maxEntries × CONFIG_DISCOVERY_SCAN_FACTOR` entries (every entry seen counts, not only matches); both stop at the limits' `timeoutMs`.
 * Local images are inspected in at most `imageProcesses` concurrent `docker image inspect` calls of at most `imageChunk` ids (J3-IMAGES,
 * measured on 43 images: one call 1.5 s, four 0.55 s; the CLI inspects the ids of one call one after another).
 */
export const CONFIG_DISCOVERY_BOUNDS = Object.freeze({ pathDirectories: bounds.pathDirectories, scanFactor: bounds.scanFactor,
  imageProcesses: bounds.imageProcesses, imageChunk: bounds.imageChunk, imageAfterCheckMs: bounds.imageAfterCheckMs });
/** At most `maxEntries` of the values found; one more says the size bound cut them. */
const sized = (found: readonly string[], maxEntries: number): ConfigDiscovery => ({ values: found.slice(0, maxEntries), partial: found.length > maxEntries && 'size' });
/** Discovery never starts a shell, mutates Git, pulls an image or opens a ledger writer. */
export async function discoverConfigExecutables(name: 'docker' | 'git', env: NodeJS.ProcessEnv, limits: Pick<ConfigDiscoveryLimits, 'timeoutMs'>): Promise<ConfigDiscovery> {
  const deadline = AbortSignal.timeout(limits.timeoutMs);
  const listed = (env['PATH'] ?? env['Path'] ?? '').split(delimiter).filter(Boolean), paths = listed.slice(0, CONFIG_DISCOVERY_BOUNDS.pathDirectories), extensions = process.platform === 'win32' ? (env['PATHEXT'] ?? '.EXE').split(';').filter(extension => extension.toLowerCase() === '.exe') : [''];
  const candidates = [...new Set(paths.flatMap(path => extensions.map(extension => resolve(path, name + extension))))];
  const probes = Promise.all(candidates.map(async path => { try { await access(path, constants.X_OK); return path; } catch { return null; } }));
  // The whole probe shares one deadline: a hung network mount answers nothing rather than holding the window.
  const expired = new Promise<null>(resolve => { if (deadline.aborted) resolve(null); else deadline.addEventListener('abort', () => resolve(null), { once: true }); });
  const observed = await Promise.race([probes, expired]);
  return { values: (observed ?? []).filter((path): path is string => path !== null), partial: observed === null ? 'time' : listed.length > paths.length && 'size' };
}
export async function discoverConfigBranches(executable: string, root: string, env: NodeJS.ProcessEnv, limits: ConfigDiscoveryLimits): Promise<ConfigDiscovery> {
  const result = await exec(executable, ['for-each-ref', '--format=%(refname)', 'refs/heads/'], { cwd: root, env: inheritedEnvironment(env, CHILD_BASE_ENVIRONMENT), encoding: 'utf8', timeout: limits.timeoutMs, maxBuffer: limits.outputBytes });
  return sized(result.stdout.trim().split('\n').filter(value => /^refs\/heads\/[A-Za-z0-9._/-]{1,200}$/u.test(value)), limits.maxEntries);
}
export async function discoverConfigImages(executable: string, limits: ConfigDiscoveryLimits, runner: DockerCommandRunner = runNodeDockerCommand): Promise<ConfigDiscovery> {
  const started = performance.now(), deadline = AbortSignal.timeout(limits.timeoutMs);
  const output = await runner({ executable, args: ['image', 'ls', '--no-trunc', '--quiet'], ...limits }, deadline);
  const listed = [...new Set(output.stdout.trim().split('\n'))].filter(id => /^sha256:[a-f0-9]{64}$/u.test(id)), imageIds = listed.slice(0, limits.maxEntries);
  if (!imageIds.length) return { values: [], partial: false };
  const size = listed.length > imageIds.length && 'size'; // a time cut below is named first: fewer than the bound were proven
  // One endpoint pin and daemon id check around all inspects; images not proven by the deadline are left out, the proven ones kept.
  const probe = { executable, imageIds, outputBytes: limits.outputBytes, timeoutMs: Math.max(1, Math.floor(limits.timeoutMs - (performance.now() - started))),
    chunkSize: CONFIG_DISCOVERY_BOUNDS.imageChunk, processes: CONFIG_DISCOVERY_BOUNDS.imageProcesses, minAfterCheckMs: CONFIG_DISCOVERY_BOUNDS.imageAfterCheckMs };
  return probeDockerImageSetAvailability(probe, runner, deadline).then(set => ({ values: set.imageIds, partial: set.partial ? 'time' as const : size }),
    () => ({ values: [], partial: false })); // Changed daemon or unreachable endpoint: nothing is proposed (refused, not partial).
}
export async function discoverConfigFiles(directory: string, limits: ConfigDiscoveryLimits): Promise<ConfigDiscovery> {
  const paths: string[] = [], deadline = Date.now() + limits.timeoutMs, scanLimit = limits.maxEntries * CONFIG_DISCOVERY_BOUNDS.scanFactor;
  let scanned = 0, partial: ConfigDiscovery['partial'] = false;
  for await (const entry of await opendir(directory)) { // an entry read past a full list or the scan bound: the listing had more (size)
    if (paths.length >= limits.maxEntries || scanned >= scanLimit) { partial = 'size'; break; }
    if (entry.isFile()) paths.push(join(directory, entry.name));
    scanned++; if (Date.now() >= deadline) { partial = 'time'; break; }
  }
  return { values: paths, partial };
}
/** One page of pool ids after `after`: which of them count is the caller's policy, so the page says nothing of the rest. */
export function discoverConfigPools(path: string, busyTimeoutMs: number, maxEntries: number, after = ''): readonly string[] {
  const db = new (createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')).DatabaseSync(path, { readOnly: true }); // lazy: SDK import never loads it
  try { db.exec(`PRAGMA busy_timeout=${busyTimeoutMs}`); return db.prepare('SELECT pool_id FROM execution_pools WHERE pool_id > ? ORDER BY pool_id LIMIT ?').all(after, maxEntries).map(row => String(row['pool_id'])); }
  finally { db.close(); }
}
