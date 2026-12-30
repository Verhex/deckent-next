import { createHash } from 'node:crypto';
import { readdirSync, unlinkSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { registerLoginWait, nativeWorkerPolicy } from '#adapters/core/native-cli-registry/index.js';
import { headlessDiagnostic } from '#platform/index.js';
import { ModelInvocationStoreError } from '#engine/index.js';
import { ledgerTransaction } from '#adapters/core/sqlite-ledger/index.js';

function queue(path: string, now: number, clean = false) {
  const prefix = basename(path) + '.wait-v1-';
  const rows: string[] = [];
  for (const name of readdirSync(dirname(path))) {
    if (!name.startsWith(prefix)) continue;
    const parts = /^(\d+)-(\d+)-([a-f0-9]{64})$/u.exec(name.slice(prefix.length));
    if (!parts) throw new ModelInvocationStoreError('MODEL_INVOCATION_CORRUPT');
    const record = join(dirname(path), name);
    if (Number(parts[2]) > now) rows.push(record);
    else if (clean) {
      try { unlinkSync(record); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
  }
  return rows.sort();
}
export function loginWaiting(path: string) {
  try { return queue(path, Date.now()).length > 0; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
const full = () => headlessDiagnostic('HEADLESS_LOGIN_BUSY', { holder: 'slots' });
/** Serialize wait registration with reservations. No SQLite transaction or process guard spans the sleep. */
export async function waitForLogin(db: DatabaseSync, path: string, request: string, occupancy: () => { limit: number; execution: number; inFlight: number; available: boolean },
  signal?: AbortSignal, notify?: import('#engine/index.js').ModelInvocationRuntime['capacityNotice']) {
  const { pollMs, waitMs, queueLimit } = nativeWorkerPolicy;
  const key = createHash('sha256').update(request).digest('hex');
  const { record, deadline, release } = ledgerTransaction(db, () => {
    const now = Date.now(), deadline = now + waitMs, rows = queue(path, now, true);
    if (rows.length >= queueLimit || rows.some(row => row.endsWith(key))) throw full();
    const record = path + '.wait-v1-' + now + '-' + deadline + '-' + key;
    return { record, deadline, release: registerLoginWait(path, request, waitMs, now) };
  });
  let announced = false;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const now = Date.now();
      if (now >= deadline) throw full();
      const { limit, execution, inFlight, available } = occupancy();
      if (queue(path, now)[0] === record && available) return release;
      if (!announced && notify) {
        announced = true;
        await notify({ limit, execution, evaluating: Math.max(0, inFlight - execution), remainingMs: deadline - now });
      }
      await delay(Math.min(deadline - now, pollMs), undefined, { signal });
    }
  } catch (error) { release(); throw error; }
}
