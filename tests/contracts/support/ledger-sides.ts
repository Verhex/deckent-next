import { mkdir, readdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { expect } from 'vitest';
import { openSqliteLedger } from '#adapters/index.js';
import { getConfigFieldDefault } from '#platform/index.js';

/** Closes each ledger cleanly, so no SQLite side file is beside it, and returns the check that a read left none. */
export async function closedLedgers(...ledgers: readonly string[]) {
  expect(new Set(ledgers).size).toBe(ledgers.length);
  for (const path of ledgers) { await mkdir(dirname(path), { recursive: true, mode: 0o700 }); openSqliteLedger(path, getConfigFieldDefault('storage').sqlite).close(); }
  const leavesNone = async () => { for (const path of ledgers) expect((await readdir(dirname(path))).filter(name => /-(?:wal|shm)$/u.test(name)), path).toEqual([]); };
  await leavesNone();
  return leavesNone;
}
