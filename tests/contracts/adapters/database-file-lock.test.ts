import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, link, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { withDatabaseFileLock } from '#adapters/index.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
/** Another process that takes the same lock the same way and never lets go by itself. */
const HOLDER = `const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(process.argv[1]);
db.exec('PRAGMA busy_timeout=0; PRAGMA journal_mode=MEMORY; BEGIN EXCLUSIVE'); console.log('held'); setInterval(() => {}, 1000);`;

it('lets one holder in at a time across connections and processes, frees a killed holder and leaves an empty private file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-database-lock-')), path = join(root, 'ledger.db-target-00'), once0 = { waitMs: 0, pollMs: 10 }; roots.push(root);
  const first = await withDatabaseFileLock(path, once0); expect(first).not.toBeNull();
  // A refused try must not cost the holder its lock: the second refusal proves the first one left it in place.
  expect(await withDatabaseFileLock(path, once0)).toBeNull(); expect(await withDatabaseFileLock(path, once0)).toBeNull();
  const waiting = withDatabaseFileLock(path, { waitMs: 10_000, pollMs: 10 }); first!.release(); first!.release();
  const second = await waiting; expect(second).not.toBeNull(); second!.release();
  const child = spawn(process.execPath, ['-e', HOLDER, path], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await once(child.stdout, 'data'); expect(await withDatabaseFileLock(path, once0)).toBeNull();
    child.kill('SIGKILL'); await once(child, 'exit');
    const freed = await withDatabaseFileLock(path, { waitMs: 10_000, pollMs: 10 }); expect(freed).not.toBeNull(); freed!.release();
  } finally { child.kill('SIGKILL'); }
  expect(await readdir(root)).toEqual(['ledger.db-target-00']); const file = await stat(path); expect(file.size).toBe(0);
  if (process.platform !== 'win32') expect(file.mode & 0o777).toBe(0o600);
});

it.skipIf(process.platform === 'win32')('refuses a lock file that is a link, has a second name or is open to others', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-database-lock-')), real = join(root, 'real'); roots.push(root); await writeFile(real, '', { mode: 0o600 });
  await symlink(real, join(root, 'linked')); await writeFile(join(root, 'open'), ''); await chmod(join(root, 'open'), 0o666);
  for (const name of ['linked', 'open']) await expect(withDatabaseFileLock(join(root, name), { waitMs: 0, pollMs: 10 })).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_ENDPOINT_UNSAFE' });
  await link(real, join(root, 'twice')); await expect(withDatabaseFileLock(real, { waitMs: 0, pollMs: 10 })).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_ENDPOINT_UNSAFE' });
});
