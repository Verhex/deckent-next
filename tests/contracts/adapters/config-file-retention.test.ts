import { afterEach, expect, it, vi } from 'vitest';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createConfigFileDocuments } from '#adapters/core/config-file/index.js';
import { ConfigApplication } from '#engine/core/config/index.js';
import { withConfigWriteLock, writeConfig } from '#platform/index.js';

vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, unlink: vi.fn(actual.unlink), lstat: vi.fn(actual.lstat), stat: vi.fn(actual.stat) };
});
const roots: string[] = [];
const principal = { id: 'test', issuer: 'local-os', subject: 'test', assurance: 'os-user', scopeIds: ['test'] } as const;
const command = { keyPath: 'max_workers', principal, scopeId: 'test', commandId: 'retention-test' };
afterEach(async () => {
  vi.mocked(unlink).mockReset();
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(unlink).mockImplementation(actual.unlink); vi.mocked(lstat).mockImplementation(actual.lstat); vi.mocked(stat).mockImplementation(actual.stat);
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
    if (!String(path).includes('.bak.')) return actual.unlink(path);
    expect(JSON.parse(await readFile(`${f.path}.write-lock/owner.json`, 'utf8')).pid).toBe(process.pid);
    expect(JSON.parse(await readFile(f.path, 'utf8')).max_workers).toBe(5);
    throw failure;
  });
  await expect(f.app.set({ ...command, value: 5 })).rejects.toMatchObject({ code: 'CONFIG_BACKUP_PRUNE_FAILED', cause: failure });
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
      const operation = write(); pending.push(operation);
      try {
        await expect(Promise.race([operation, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('configured lock deadline ignored')), 500); })]))
          .rejects.toMatchObject({ code: 'CONFIG_WRITE_LOCKED' });
      } finally { clearTimeout(timer); }
    }
  } finally { release(); await held; await Promise.allSettled(pending); }
  await expect(readFile(f.path)).rejects.toMatchObject({ code: 'ENOENT' });
  // SF: one directory seen through a linked parent is one file only while its entries are one file too: a file mounted over one view
  // (simulated: that entry reports another inode) leaves two layers.
  await writeFile(f.path, '{}'); const alias = join(f.root, 'alias'); await symlink(dirname(f.path), alias);
  const aliased = createConfigFileDocuments(f.root, { env: { DECKENT_GLOBAL_HOME: alias } }), actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  expect((await aliased.snapshot('global')).oneFile).toBe('same');
  // SF: an unproven identity (the linked folder's `stat` fails) is a read hold where layers are produced: no snapshot and no write address.
  vi.mocked(stat).mockImplementation((async (path: string, options?: { bigint?: boolean }) => options?.bigint && path === alias
    ? Promise.reject(Object.assign(new Error('fault'), { code: 'EIO' })) : actual.stat(path, options as never)) as never);
  await expect(aliased.snapshot('project')).rejects.toMatchObject({ code: 'CONFIG_READ_IO_HOLD' });
  await expect(aliased.writeLayer!('project')).rejects.toMatchObject({ code: 'CONFIG_READ_IO_HOLD' });
  vi.mocked(stat).mockImplementation(actual.stat);
  // SF: a missing folder is named by its nearest existing folder and the names below it. A fresh project and a global home that does not exist
  // yet are two files (a project write lands in the project file); a global home under a link to the project root is the project's one file.
  const fresh = await mkdtemp(join(tmpdir(), 'config-fresh-')), linked = await mkdtemp(join(tmpdir(), 'config-linked-')); roots.push(fresh, linked);
  await new ConfigApplication(createConfigFileDocuments(fresh, { env: { DECKENT_GLOBAL_HOME: join(fresh, 'missing/global') } }), { async authorize() { return 'test-policy'; },
    async audit() {} }).set({ ...command, value: 3 });
  expect([JSON.parse(await readFile(join(fresh, '.deckent/config.json'), 'utf8')).max_workers, await readdir(fresh)]).toEqual([3, ['.deckent']]);
  await symlink(linked, join(fresh, 'link')); const through = createConfigFileDocuments(linked, { env: { DECKENT_GLOBAL_HOME: join(fresh, 'link/.deckent') } });
  expect([(await through.snapshot('project')).oneFile, await through.writeLayer!('project')]).toEqual(['same', 'global']);
  vi.mocked(lstat).mockImplementation((async (path: string, options?: { bigint?: boolean }) => { const found = await actual.lstat(path, options as never);
    return options?.bigint && path === join(alias, 'config.json') ? { ...found, ino: (found.ino as unknown as bigint) + 1n } : found; }) as never);
  expect((await aliased.snapshot('global')).oneFile).toBeUndefined();
  // SF: one folder whose two views disagree on whether the file exists proves neither one file nor two: a read hold.
  vi.mocked(lstat).mockImplementation((async (path: string, options?: { bigint?: boolean }) => options?.bigint && path === join(alias, 'config.json')
    ? Promise.reject(Object.assign(new Error('fixture'), { code: 'ENOENT' })) : actual.lstat(path, options as never)) as never);
  await expect(aliased.snapshot('global')).rejects.toMatchObject({ code: 'CONFIG_READ_IO_HOLD' });
  vi.mocked(lstat).mockImplementation(actual.lstat);
  // SF: missing folder names under one existing folder that differ only by letter case, a missing name that is a link, or a parent name that is
  // a file are not proven two files: the write address is a read hold.
  const cased = await mkdtemp(join(tmpdir(), 'config-cased-')); roots.push(cased); await symlink(join(cased, 'nowhere'), join(cased, 'dangling'));
  await writeFile(join(cased, 'plain'), '');
  for (const home of ['.Deckent', 'dangling', 'plain'])
    await expect(createConfigFileDocuments(cased, { env: { DECKENT_GLOBAL_HOME: join(cased, home) } }).writeLayer!('project')).rejects.toMatchObject({ code: 'CONFIG_READ_IO_HOLD' });
});
