import { afterEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createConfigFileDocuments } from '#adapters/core/config-file/index.js';
import { ConfigApplication } from '#engine/core/config/index.js';
import { withConfigLayersLocked, withConfigWriteLock, writeConfig } from '#platform/index.js';
import { TARGET_SWAPS, targetSwap } from '../support/target-swap.js';

const probe = vi.hoisted(() => ({ armed: false, waiting: undefined as (() => void) | undefined }));
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, fork: (worker: URL, args: string[], options: import('node:child_process').ForkOptions) => {
    if (!probe.armed) return actual.fork(worker, args, options);
    const fixture = new URL('../../fixtures/config-directory-faults.mjs', import.meta.url);
    const child = actual.fork(worker, args, { ...options, execArgv: ['--import', fixture.href] });
    child.stdout?.once('data', () => probe.waiting?.());
    return child;
  } };
});
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, rename: vi.fn(actual.rename), unlink: vi.fn(actual.unlink) };
});
const roots: string[] = [];
const principal = { id: 'test', issuer: 'local-os', subject: 'test', assurance: 'os-user', scopeIds: ['test'] } as const;
const command = { keyPath: 'max_workers', principal, scopeId: 'test', commandId: 'retention-test' };
afterEach(async () => {
  probe.armed = false; probe.waiting = undefined;
  vi.mocked(unlink).mockReset();
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(unlink).mockImplementation(actual.unlink);
  vi.mocked(rename).mockReset().mockImplementation(actual.rename);
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});
async function fixture(settings?: { backupKeep?: number; writeLockTimeoutMs?: number }) {
  const root = await mkdtemp(join(tmpdir(), 'config-retention-')); roots.push(root);
  const path = join(root, '.deckent/config.json'), global = join(root, 'global/config.json');
  await mkdir(dirname(path), { recursive: true }); await mkdir(dirname(global), { recursive: true });
  if (settings) await writeFile(global, JSON.stringify({ configFile: settings }));
  const documents = createConfigFileDocuments(root, { env: { DECKENT_GLOBAL_HOME: dirname(global) } });
  const app = new ConfigApplication(documents, { async authorize() { return 'test-policy'; }, async audit() {} });
  return { root, path, app };
}
for (const keep of [3, 2]) it(`keeps exactly ${keep} newest backups through governed writes using ${keep === 3 ? 'registry defaults' : 'configured retention'}`, async () => {
  const f = await fixture(keep === 3 ? undefined : { backupKeep: keep });
  const receipts: string[] = [];
  for (let value = 1; value <= 7; value++) {
    const result = await f.app.set({ ...command, value });
    if (result.backupPath) receipts.push(result.backupPath);
    const names = (await readdir(dirname(f.path))).filter(name => name.includes('.bak.'));
    expect(names).toHaveLength(Math.min(value - 1, keep));
    if (result.backupPath) expect(names).toContain(basename(result.backupPath));
    await sleep(2); // Distinct timestamps make prior filename ordering deterministic.
  }
  const values = await Promise.all(receipts.slice(-keep).map(async path => JSON.parse(await readFile(path, 'utf8')).max_workers));
  expect(values).toEqual(Array.from({ length: keep }, (_, index) => 7 - keep + index));
  for (const path of receipts.slice(0, -keep)) await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
});
it('reports a typed pruning failure after publication, preserves the saved document and releases its lock', async () => {
  const f = await fixture();
  for (let value = 1; value <= 4; value++) await f.app.set({ ...command, value });
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const failure = Object.assign(new Error('backup deletion unavailable'), { code: 'EACCES' });
  vi.mocked(unlink).mockImplementation(async path => {
    if (!basename(String(path)).startsWith('config.json.bak.')) return actual.unlink(path);
    expect(JSON.parse(await readFile(`${f.path}.write-lock/owner.json`, 'utf8')).pid).toBe(process.pid);
    expect(JSON.parse(await readFile(f.path, 'utf8')).max_workers).toBe(5);
    throw failure;
  });
  probe.armed = true;
  await expect(f.app.set({ ...command, value: 5 })).rejects.toMatchObject({
    code: 'CONFIG_BACKUP_PRUNE_FAILED', cause: process.platform === 'linux' ? failure : { code: 'EACCES' },
  });
  expect(JSON.parse(await readFile(f.path, 'utf8')).max_workers).toBe(5);
  await expect(readFile(`${f.path}.write-lock/owner.json`)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await readdir(dirname(f.path))).filter(name => name.includes('.bak.'))).toHaveLength(4);
});
it('uses configured lock waiting for governed publication and compatibility writeConfig', async () => {
  const f = await fixture({ writeLockTimeoutMs: 25 });
  let release!: () => void, acquired!: () => void;
  const ready = new Promise<void>(resolve => { acquired = resolve; });
  const held = withConfigWriteLock(f.path, () => new Promise<void>(resolve => { release = resolve; acquired(); }));
  await ready;
  const pending: Promise<unknown>[] = [];
  try {
    // The guard makes a literal 2s timeout fail promptly while releasing the owner in finally.
    for (const write of [() => f.app.set({ ...command, value: 2 }), () => writeConfig(f.path, { configFile: { writeLockTimeoutMs: 25 }, max_workers: 2 })]) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      // In the directory process, measure lock waiting from the first mkdir, excluding OS ownership checks and startup.
      probe.armed = true;
      const deadline = new Promise<never>((_, reject) => {
        probe.waiting = () => { timer = setTimeout(() => reject(new Error('configured lock deadline ignored')), 500); };
        if (process.platform === 'linux') probe.waiting();
      });
      const operation = write(); pending.push(operation);
      try {
        await expect(Promise.race([operation, deadline]))
          .rejects.toMatchObject({ code: 'CONFIG_WRITE_LOCKED' });
        expect(timer).toBeDefined();
      } finally { clearTimeout(timer); probe.armed = false; probe.waiting = undefined; }
    }
  } finally { release(); await held; await Promise.allSettled(pending); }
  await expect(readFile(f.path)).rejects.toMatchObject({ code: 'ENOENT' });

  const installation = dirname(f.path), other = join(f.root, 'global'), alias = join(f.root, 'link');
  await symlink(installation, alias, 'junction');
  const env = { DECKENT_GLOBAL_HOME: alias };
  const port = createConfigFileDocuments(f.root, { env });
  await writeFile(f.path, '{"language":"en"}');
  const shared = await port.snapshot('project');
  expect(shared).toMatchObject({ oneFile: true, global: { language: 'en' }, document: { language: 'en' } });
  expect(shared.project).toEqual({});
  const planner = vi.fn(async () => { throw new Error('project authority reached the shared file'); });
  await expect(port.publish(command, planner)).rejects.toMatchObject({ code: 'CONFIG_LAYER_INVALID' });
  expect(planner).not.toHaveBeenCalled();

  const controller = new AbortController();
  await withConfigWriteLock(f.path, async () => {
    const waiting = withConfigLayersLocked(f.root, { env, signal: controller.signal }, planner);
    setTimeout(() => controller.abort(), 10);
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
  });
  const before = await readFile(join(other, 'config.json'));
  const switching = new ConfigApplication(port, { async authorize() { return 'test-policy'; }, async audit() {
    await unlink(alias); await symlink(other, alias, 'junction');
  } });
  await expect(switching.set({ ...command, layer: 'global', value: 2 })).rejects.toMatchObject({ code: 'CONFIG_CONCURRENT_REVISION_HOLD' });
  expect(await readFile(f.path, 'utf8')).toBe('{"language":"en"}');
  expect(await readFile(join(other, 'config.json'))).toEqual(before);
  for (const directory of [installation, other]) expect(await readdir(directory)).toEqual(['config.json']);
});

it.skipIf(process.platform !== 'linux')('preserves backups when the lock is replaced at the config rename', async () => {
  const f = await fixture({ backupKeep: 1 });
  for (const value of [1, 2]) await f.app.set({ ...command, value });
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const lock = f.path + '.write-lock';
  vi.mocked(rename).mockImplementation(async (from, to) => {
    await actual.rename(from, to);
    if (basename(String(to)) !== 'config.json') return;
    await actual.rename(lock, lock + '.lost');
    await mkdir(lock);
    await writeFile(join(lock, 'owner.json'), 'replacement');
  });
  await expect(f.app.set({ ...command, value: 3 })).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
  expect(JSON.parse(await readFile(f.path, 'utf8')).max_workers).toBe(3);
  expect(await readFile(join(lock, 'owner.json'), 'utf8')).toBe('replacement');
  expect((await readdir(dirname(f.path))).filter(name => name.includes('.bak.'))).toHaveLength(2);
});

it.skipIf(process.platform !== 'linux').each(TARGET_SWAPS)('a folder changed right before the config rename is refused, one changed at it is an unknown outcome; only the previewed folder is written (%s)', async kind => {
  for (const moment of ['before', 'at'] as const) {
    const f = await fixture(), first = join(f.root, 'first'), other = join(f.root, 'other'), name = join(f.root, 'name');
    for (const folder of [first, other]) { await mkdir(folder); await writeFile(join(folder, 'config.json'), '{}'); }
    const target = targetSwap(kind, name, first, other); let at = target.now;
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(rename).mockImplementation(async (from, to) => {
      await actual.rename(from, to);
      if (moment === 'at' && basename(String(to)) === 'config.json') at = target.swap();
    });
    // The audit row is the last step before the bytes are published.
    const app = new ConfigApplication(createConfigFileDocuments(f.root, { env: { DECKENT_GLOBAL_HOME: name } }), { async authorize() { return 'test-policy'; }, async audit() { if (moment === 'before') at = target.swap(); } });
    await expect(app.set({ ...command, layer: 'global', value: 4 })).rejects.toMatchObject({ code: moment === 'at' ? 'EFFECT_OUTCOME_UNKNOWN' : 'CONFIG_CONCURRENT_REVISION_HOLD' });
    expect(JSON.parse(await readFile(join(at.a, 'config.json'), 'utf8')).max_workers).toBe(moment === 'at' ? 4 : undefined);
    expect(await readFile(join(at.b, 'config.json'), 'utf8')).toBe('{}'); expect(await readdir(at.b)).toEqual(['config.json']);
  }
});
