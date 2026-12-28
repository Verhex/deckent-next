import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { openServiceLedgerAnchor, openSqliteAttemptStore, openSqliteLedger } from '#adapters/index.js';

const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
const options = { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' } as const;
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-activity-')), path = join(root, 'ledger.db'); closers.push(() => rm(root, { recursive: true, force: true }));
  (await openSqliteAttemptStore(path, options, { now: Date.now, timeoutMs: 86_400_000 })).close();
  await chmod(path, 0o600); const anchor = openServiceLedgerAnchor(path, options), db = openSqliteLedger(path, options, 'forbid'); closers.push(() => anchor.close(), () => db.close());
  db.exec('PRAGMA foreign_keys=OFF; PRAGMA ignore_check_constraints=ON');
  return { anchor, db };
}
/** A row with the given columns; every other required column gets a filler, so a case names only what decides. */
function put(db: DatabaseSync, table: string, values: Record<string, string | number | null>) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string; notnull: number }[];
  const row = Object.fromEntries(columns.filter(column => column.name in values || column.notnull).map(column => [column.name, column.name in values ? values[column.name]! : column.type === 'INTEGER' ? 1 : '{}']));
  db.prepare(`INSERT INTO ${table}(${Object.keys(row).join(',')}) VALUES(${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row));
}
const json = (value: unknown) => JSON.stringify(value);

it.skipIf(process.platform === 'win32')('a commit of another connection moves the mark; a read does not', async () => {
  const { anchor, db } = await fixture(), first = anchor.activity(1)!; expect(first.open()).toBe(false);
  db.prepare('SELECT count(*) FROM runs').get(); expect(anchor.activity(1)!.version).toBe(first.version);
  put(db, 'scope_registry', { scope_id: 'other' }); expect(anchor.activity(1)!.version).not.toBe(first.version); expect(anchor.activity(1)!.open()).toBe(false);
  anchor.close(); expect(() => anchor.activity(1)).not.toThrow(); expect(anchor.activity(1)).toBeNull();
});

it.skipIf(process.platform === 'win32').each([
  ['runs', { snapshot: json({ state: { kind: 'terminal' } }) }, { snapshot: json({ state: { kind: 'running' } }) }], ['runs', { snapshot: json({ state: { kind: 'terminal' } }) }, { snapshot: json({ state: { kind: 'parked' } }) }],
  ['dispatches', { record: json({ terminal: {} }) }, { record: json({ terminal: null }) }], ['dispatches', { record: json({ terminal: {} }) }, { record: 'damaged' }],
  ['cancellation_deliveries', { record: json({ state: 'exhausted' }) }, { record: json({ state: 'queued' }) }], ['effect_intents', { state: 'settled' }, { state: 'uncertain' }],
  ['target_queue', { state: 'parked' }, { state: 'awaiting-confirmation' }], ['model_invocations', { state: 'responded' }, { state: 'claimed' }], ['agent_turns', { state: 'finished' }, { state: 'running' }],
  ['recovery_cases', { state: 'applied' }, { state: 'open' }], ['workspace_integrations', { manifest: '{}' }, { manifest: null }], ['workspace_deliveries', { delivered: 1 }, { delivered: 0 }], ['workspace_adoptions', { settled: 1 }, { settled: 0 }],
] as const)('%s: a closed row (%j) is no work, an open one (%j) is', async (table, closed, open) => {
  const { anchor, db } = await fixture(), key = (id: string, over: object) => Object.fromEntries(Object.entries({ scope_id: 's', run_id: id, attempt_id: id, command_id: id, invocation_id: id, turn_id: id, case_id: id, target_id: id, idempotency_key_hash: id, target_key: id, repository: id, ...over })
    .filter(([name]) => (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).some(column => column.name === name))) as Record<string, string | number | null>;
  for (const row of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name=?").all(table)) db.exec(`DROP TRIGGER "${String(row.name)}"`);
  put(db, table, key('closed', closed)); expect(anchor.activity(1)!.open()).toBe(false);
  put(db, table, key('open', open)); expect(anchor.activity(1)!.open()).toBe(true);
});

it.skipIf(process.platform === 'win32')('a waiting approval is work until its own expiry, without another commit', async () => {
  const { anchor, db } = await fixture(); for (const row of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='approvals'").all()) db.exec(`DROP TRIGGER "${String(row.name)}"`);
  const approval = (id: string, snapshot: object) => put(db, 'approvals', { scope_id: 's', approval_id: id, action_digest: id, run_id: null, task_id: null, snapshot: json(snapshot), current: 1 });
  approval('done', { status: 'decided', request: { expiresAt: 9000 } }); approval('late', { status: 'expired', request: { expiresAt: 9000 } }); expect(anchor.activity(1)!.open()).toBe(false);
  approval('waiting', { status: 'pending', request: { expiresAt: 5000 } }); expect(anchor.activity(4999)!.open()).toBe(true); expect(anchor.activity(5000)!.open()).toBe(false);
  approval('unknown', { status: 'pending', request: {} }); expect(anchor.activity(5000)!.open()).toBe(true);
});
