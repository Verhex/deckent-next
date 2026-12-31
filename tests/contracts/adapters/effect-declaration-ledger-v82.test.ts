import { copyFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import * as ledger from '#adapters/core/sqlite-ledger/index.js';
import { DOWNGRADE_TO_V81_LEDGER_SQL } from '../../fixtures/ledger-previous.js';

const { CURRENT_LEDGER_VERSION, EFFECT_DECLARATION_LEDGER_VERSION, PREVIOUS_WORK_LEDGER_VERSION, openSqliteLedger, upgradeExistingLedger } = ledger;
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const options = { busyTimeoutMs: 1000, journalMode: 'delete', durability: 'full' } as const;
// Read from a ledger that the v81 build created (b9db049a8), not from the current source.
const PRODUCER = "CREATE INDEX effect_intents_producer_attempt ON effect_intents(scope_id,json_extract(record,'$.intent.producer.identity.attemptId'))";
const COMPENSATES = "CREATE INDEX effect_intents_compensates ON effect_intents(scope_id,(CASE WHEN json_valid(record) THEN json_extract(record,'$.intent.command.compensates') END),CASE state WHEN 'settled' THEN 0 ELSE 1 END,sequence DESC) WHERE state!='refused'";
const indexes = (db: DatabaseSync) => db.prepare("SELECT sql FROM sqlite_schema WHERE type='index' AND tbl_name='effect_intents' AND sql IS NOT NULL ORDER BY name").all().map(row => row.sql);
const effects = (db: DatabaseSync) => db.prepare('SELECT rowid,* FROM effect_intents ORDER BY rowid').all();
const reservations = (db: DatabaseSync) => db.prepare('SELECT * FROM model_invocation_spend_reservations ORDER BY invocation_id').all();
const version = (db: DatabaseSync) => db.prepare('PRAGMA user_version').get()?.user_version;
const schema = (db: DatabaseSync) => db.prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY name').all();
const insert = (db: DatabaseSync, rowid: number, id: string, state: string, record = `{"state":"${state}",  "intent":{"command":{"commandId":"${id}"}}}`) =>
  db.prepare('INSERT INTO effect_intents(rowid,scope_id,command_id,target_kind,target_id,sequence,idempotency_key_hash,state,record) VALUES(?,?,?,?,?,?,?,?,?)')
    .run(rowid, 's', id, 'erp-order', `order-${id}`, 1, `key-${id}`, state, record);

/** A v81 ledger with every old effect state (rowids with a gap, as a surface tail reads them) and reservations of every old version. */
async function v81() {
  const root = await mkdtemp(join(tmpdir(), 'dn-effect-declaration-v82-')); roots.push(root);
  const path = join(root, 'ledger.db'), backups = join(root, 'backups'); await mkdir(backups, { mode: 0o700 });
  openSqliteLedger(path, options).close();
  const db = new DatabaseSync(path); db.exec(`PRAGMA foreign_keys=OFF; ${DOWNGRADE_TO_V81_LEDGER_SQL}`);
  ['claimed', 'settled', 'unknown', 'refused'].forEach((state, index) => insert(db, [9, 3, 27, 4][index]!, state, state));
  for (const reservation of [2, 3, 4, 5]) db.prepare('INSERT INTO model_invocation_spend_reservations(scope_id,invocation_id,digest,record) VALUES(?,?,?,?)')
    .run('s', `v${reservation}`, 'd'.repeat(64), `{"schemaVersion":${reservation},"descriptor":{"schemaVersion":1,"scopeId":"s"}}`);
  return { path, backups, db };
}

it('a new ledger starts at v82 with the declared state, both effect indexes and the per-run spending record', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dn-effect-declaration-v82-')); roots.push(root);
  const db = openSqliteLedger(join(root, 'ledger.db'), options);
  try {
    expect([version(db), EFFECT_DECLARATION_LEDGER_VERSION, CURRENT_LEDGER_VERSION]).toEqual([82, 82, 82]);
    expect(indexes(db)).toEqual([COMPENSATES, PRODUCER]);
    insert(db, 1, 'answered', 'declared');
    expect(() => insert(db, 2, 'other', 'guessed')).toThrow(/CHECK/);
    // A total belongs to a run that exists and to its scope's account.
    expect(() => db.prepare('INSERT INTO run_spend_totals VALUES(?,?,?,?,?)').run('s', 'absent', 1, 'd', '{}')).toThrow(/FOREIGN KEY/);
    db.exec('PRAGMA foreign_keys=OFF');
    expect(() => db.prepare('INSERT INTO run_spend_totals VALUES(?,?,?,?,?)').run('s', 'run', 0, 'd', '{}')).toThrow(/CHECK/);
    db.prepare('INSERT INTO run_spend_totals VALUES(?,?,?,?,?)').run('s', 'run', 1, 'd', '{}');
    expect(() => db.prepare('INSERT INTO run_spend_totals VALUES(?,?,?,?,?)').run('s', 'run', 2, 'd', '{}')).toThrow(/UNIQUE/);
  } finally { db.close(); }
});

it('upgrades v81 with every effect row, rowid and reservation byte unchanged, and attributes no older reservation to a run', async () => {
  const f = await v81(); const before = { effects: effects(f.db), reservations: reservations(f.db) };
  expect(version(f.db)).toBe(PREVIOUS_WORK_LEDGER_VERSION); expect(indexes(f.db)).toEqual([COMPENSATES, PRODUCER]);
  expect(() => insert(f.db, 40, 'early', 'declared')).toThrow(/CHECK/); f.db.close();
  expect(before.effects.map(row => row.rowid)).toEqual([3, 4, 9, 27]);
  expect(() => openSqliteLedger(f.path, options, 'forbid')).toThrow('ATTEMPT_STORE_VERSION');
  const upgrade = upgradeExistingLedger(f.path, options, f.backups, new Date('2026-12-31T00:00:00Z'))!;
  expect(upgrade).toMatchObject({ from: 81, to: 82 });
  const db = new DatabaseSync(f.path); db.exec('PRAGMA foreign_keys=OFF');
  try {
    expect({ effects: effects(db), reservations: reservations(db) }).toEqual(before);
    expect(indexes(db)).toEqual([COMPENSATES, PRODUCER]);
    expect(db.prepare('SELECT * FROM run_spend_totals').all()).toEqual([]);
    expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    const byRun = "SELECT invocation_id FROM model_invocation_spend_reservations WHERE scope_id=? AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.descriptor.source.runId') END)=? ORDER BY invocation_id";
    db.prepare('INSERT INTO model_invocation_spend_reservations(scope_id,invocation_id,digest,record) VALUES(?,?,?,?)')
      .run('s', 'sourced', 'd', '{"schemaVersion":3,"descriptor":{"schemaVersion":2,"source":{"runId":"run"}}}');
    expect(db.prepare(byRun).all('s', 'run')).toEqual([{ invocation_id: 'sourced' }]);
    expect(db.prepare(`EXPLAIN QUERY PLAN ${byRun}`).all('s', 'run').map(row => row.detail)).toEqual([expect.stringContaining('model_invocation_spend_run')]);
  } finally { db.close(); }
  // The way back is the file saved before the upgrade.
  const restored = join(f.backups, 'restored.db'); await copyFile(upgrade.backupPath, restored);
  const old = new DatabaseSync(restored);
  try { expect(version(old)).toBe(81); expect({ effects: effects(old), reservations: reservations(old) }).toEqual(before); } finally { old.close(); }
});

it.each([
  ['before the rebuild: an unknown trigger would be lost with the table', "CREATE TRIGGER foreign_guard BEFORE UPDATE ON effect_intents BEGIN SELECT RAISE(ABORT,'x'); END"],
  ['before the rebuild: an unknown column would be lost with the table', 'ALTER TABLE effect_intents ADD COLUMN foreign_note TEXT'],
  ['after the rebuild: the per-run table already exists', 'CREATE TABLE run_spend_totals(wrong TEXT)'],
  ['at the last statement: the run index already exists', 'CREATE INDEX model_invocation_spend_run ON model_invocation_spend_reservations(digest)'],
])('leaves a v81 ledger as it was when the step stops %s', async (_when, sql) => {
  const f = await v81(); f.db.exec(sql);
  const before = { schema: schema(f.db), effects: effects(f.db), reservations: reservations(f.db) }; f.db.close();
  expect(() => upgradeExistingLedger(f.path, options, f.backups, new Date('2026-12-31T00:00:00Z'))).toThrow('ATTEMPT_STORE_VERSION');
  const db = new DatabaseSync(f.path);
  try { expect(version(db)).toBe(81); expect({ schema: schema(db), effects: effects(db), reservations: reservations(db) }).toEqual(before); }
  finally { db.close(); }
});

it('a build that knows an older version refuses a newer ledger for reading and writing, and writes nothing to it', async () => {
  const f = await v81(); f.db.exec(`PRAGMA user_version=${CURRENT_LEDGER_VERSION + 1}`);
  const before = schema(f.db); f.db.close();
  for (const mode of ['allow', 'forbid'] as const) expect(() => openSqliteLedger(f.path, options, mode)).toThrow('ATTEMPT_STORE_VERSION');
  expect(() => upgradeExistingLedger(f.path, options, f.backups, new Date())).toThrow('ATTEMPT_STORE_VERSION');
  const db = new DatabaseSync(f.path, { readOnly: true });
  try { expect(version(db)).toBe(CURRENT_LEDGER_VERSION + 1); expect(schema(db)).toEqual(before); } finally { db.close(); }
});
