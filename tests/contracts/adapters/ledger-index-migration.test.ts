import { copyFile, mkdtemp, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { ATTEMPT_RESOURCE_LEDGER_VERSION, WORKER_CHECK_DECISION_LEDGER_VERSION, bindCapacityResource, WORKER_RESTART_LEDGER_VERSION, DISPATCH_FAILURE_LEDGER_VERSION, RUN_LIST_LEDGER_VERSION, PREVIOUS_WORK_LEDGER_VERSION, EFFECT_DECLARATION_LEDGER_VERSION, BUILTIN_PACKAGE_LEDGER_VERSION, CURRENT_LEDGER_VERSION, migrateLedger, openSqliteLedger, readCapacityOccupancy, upgradeExistingLedger } from '#adapters/core/sqlite-ledger/index.js';
import { DOWNGRADE_TO_V77_LEDGER_SQL, DOWNGRADE_TO_V76_LEDGER_SQL } from '../../fixtures/ledger-previous.js';

const roots: string[] = [];
const options = { busyTimeoutMs: 1000, journalMode: 'delete', durability: 'full' } as const;
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
function rows(db: DatabaseSync) {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  const result = Object.fromEntries(tables.map(({ name }) => [String(name), db.prepare(`SELECT ${name === 'runs' ? 'scope_id,run_id,revision,snapshot,policy' : '*'} FROM "${String(name)}"`).all()]));
  for (const name of ['work_turns', 'work_pending', 'work_revision', 'work_shown', 'work_sets']) {
    if (result[name]) expect(result[name]).toEqual([]);
    delete result[name];
  }
  return result;
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dn-index-migration-')); roots.push(root);
  const path = join(root, 'ledger.db'), backups = join(root, 'backups'); await mkdir(backups, { mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(await readFile(new URL('../../fixtures/ledger-v74.sql', import.meta.url), 'utf8'));
  return { path, backups, db };
}
it('freezes the populated v74 storage shapes, nullable allocations, child rows, FTS and integrity before any upgrade', async () => {
  const f = await fixture();
  try {
    expect(f.db.prepare('PRAGMA user_version').get()?.user_version).toBe(74);
    expect(f.db.prepare('PRAGMA table_info(model_invocations)').all().some(row => row.name === 'resource_key')).toBe(false);
    const before = rows(f.db);
    expect(Object.keys(before).filter(name => !name.startsWith('memory_search_'))).toHaveLength(93);
    expect(Object.entries(before).filter(([name, data]) => !name.startsWith('memory_search_') && data.length === 0)).toEqual([]);
    expect(f.db.prepare("SELECT max_calls FROM model_invocation_allocations WHERE allocation_id='allocation_id'").get()?.max_calls).toBeNull();
    expect(f.db.prepare("SELECT max_calls FROM model_invocation_allocations WHERE allocation_id='bounded'").get()?.max_calls).toBe(50);
    expect(f.db.prepare("SELECT text FROM memory_search WHERE memory_search MATCH 'retained'").get()?.text).toBe('migration retained text');
    expect(f.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(f.db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    const binding = { kind: 'fixture-legacy-reader', id: 'unbound-login' };
    const resource = bindCapacityResource(f.db, binding, { executionSlots: 1, inFlightSlots: 1 });
    expect(readCapacityOccupancy(f.db, resource.resourceKey, () => binding)).toEqual({ execution: 1, inFlight: 1 });
  } finally { f.db.close(); }
});
it('migrates malformed JSON in every v75 indexed column unchanged and keeps subsequent writes tolerable', async () => {
  const columns = [['runs', 'snapshot'], ['runs', 'policy'], ['dispatches', 'record'], ['effect_intents', 'record'],
    ['run_receipts', 'command'], ['run_receipts', 'snapshot'], ['approvals', 'snapshot'], ['hub_client_receipts', 'record'],
    ['memory_entry_support', 'record'], ['target_queue', 'record']] as const;
  for (const [table, column] of columns) {
    const f = await fixture();
    try {
      // The pre-existing v63 expression index already rejects malformed effect JSON; isolate the new v75 indexes.
      if (table === 'effect_intents') f.db.exec('DROP INDEX effect_intents_producer_attempt');
      const write = (id: string, sequence: number) => {
        if (table === 'hub_client_receipts') f.db.prepare('INSERT INTO hub_client_receipts VALUES(?,?,?)').run('scope_id', id, 'not-json');
        else if (table === 'memory_entry_support') f.db.prepare('INSERT INTO memory_entry_support VALUES(?,?,?,?,?)').run('scope_id', 'entry_id', id, sequence, 'not-json');
        else if (table === 'runs' && sequence === 3) f.db.exec(`UPDATE runs SET list_v1=NULL,${column}='not-json'`);
        else f.db.exec(`UPDATE ${table} SET ${column}='not-json'`);
      };
      write('corrupt', 2);
      const before = rows(f.db);
      f.db.exec('BEGIN IMMEDIATE');
      migrateLedger(f.db, 'allow'); f.db.exec('COMMIT');
      const after = rows(f.db); delete after.ledger_extensions; delete after.attempt_resource_receipts; delete after.builtin_package_installs;
      after.model_invocations = after.model_invocations!.map(({ resource_key, ...row }) => { expect(resource_key).toBeNull(); return row; });
      expect(after, `${table}.${column}`).toEqual(before);
      write('corrupt-v75', 3);
      expect(f.db.prepare(`SELECT ${column} AS value FROM ${table} WHERE NOT json_valid(${column})`).all().length).toBeGreaterThan(0);
      expect(f.db.prepare('PRAGMA user_version').get()?.user_version).toBe(CURRENT_LEDGER_VERSION);
      expect(f.db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
      expect(f.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { f.db.close(); }
  }
});
it('upgrades every populated v74 table once, uses the lookup indexes, preserves records and restores the private pre-upgrade file', async () => {
  const predecessor = await fixture();
  try {
    // v76 changed the record vocabulary only. Rebuild its populated shape from the retained v74 fixture.
    predecessor.db.exec('BEGIN IMMEDIATE');
    migrateLedger(predecessor.db, 'allow');
    predecessor.db.exec(DOWNGRADE_TO_V76_LEDGER_SQL + ' COMMIT');
    const previous = rows(predecessor.db);
    predecessor.db.exec('CREATE INDEX attempt_resources_agent ON dispatches(scope_id)');
    predecessor.db.exec('BEGIN IMMEDIATE');
    expect(() => migrateLedger(predecessor.db, 'allow')).toThrow('ATTEMPT_STORE_VERSION');
    predecessor.db.exec('ROLLBACK');
    expect(predecessor.db.prepare('PRAGMA user_version').get()?.user_version).toBe(WORKER_CHECK_DECISION_LEDGER_VERSION);
    expect(rows(predecessor.db)).toEqual(previous);
    predecessor.db.exec('DROP INDEX attempt_resources_agent');
    predecessor.db.exec('BEGIN IMMEDIATE');
    const versions: number[] = [WORKER_CHECK_DECISION_LEDGER_VERSION], execute = predecessor.db.exec.bind(predecessor.db);
    const trace = vi.spyOn(predecessor.db, 'exec').mockImplementation(sql => {
      execute(sql);
      const version = Number(predecessor.db.prepare('PRAGMA user_version').get()?.user_version);
      if (version !== versions.at(-1)) versions.push(version);
    });
    try { migrateLedger(predecessor.db, 'allow'); } finally { trace.mockRestore(); }
    expect(versions).toEqual([WORKER_CHECK_DECISION_LEDGER_VERSION, ATTEMPT_RESOURCE_LEDGER_VERSION, WORKER_RESTART_LEDGER_VERSION, DISPATCH_FAILURE_LEDGER_VERSION, RUN_LIST_LEDGER_VERSION, PREVIOUS_WORK_LEDGER_VERSION, EFFECT_DECLARATION_LEDGER_VERSION, BUILTIN_PACKAGE_LEDGER_VERSION]);
    predecessor.db.exec('COMMIT');
    const next = rows(predecessor.db);
    expect(next.attempt_resource_receipts).toEqual([]);
    expect(next.builtin_package_installs).toEqual([]);
    delete next.attempt_resource_receipts; delete next.builtin_package_installs;
    expect(next).toEqual(previous);
    const db = predecessor.db;
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(BUILTIN_PACKAGE_LEDGER_VERSION);
    db.exec(DOWNGRADE_TO_V77_LEDGER_SQL);
    db.exec(`INSERT INTO attempt_resource_receipts(scope_id,attempt_id,identity,ended_at_ms,record)
      SELECT scope_id,attempt_id,'{}',100,'{"retained":true}' FROM dispatches LIMIT 1`);
    const populated = rows(db);
    expect(populated.attempt_resource_receipts).toHaveLength(1);
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(ATTEMPT_RESOURCE_LEDGER_VERSION);
    expect(() => migrateLedger(db, 'forbid')).toThrow('ATTEMPT_STORE_VERSION');
    expect(() => db.exec("INSERT INTO approvals VALUES('s','old','worker-restart',NULL,NULL,'digest',1,'{}',1)")).toThrow(/CHECK/);
    db.exec('BEGIN IMMEDIATE');
    migrateLedger(db, 'allow');
    db.exec('COMMIT');
    expect(rows(db)).toEqual({ ...populated, builtin_package_installs: [] });
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(BUILTIN_PACKAGE_LEDGER_VERSION);
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    db.exec("INSERT INTO approvals VALUES('s','new','worker-restart',NULL,NULL,'digest',1,'{}',1)");
  } finally { predecessor.db.close(); }
  const f = await fixture(), before = rows(f.db); f.db.close();
  expect(CURRENT_LEDGER_VERSION).toBe(BUILTIN_PACKAGE_LEDGER_VERSION);
  expect(() => openSqliteLedger(f.path, options, 'forbid')).toThrow('ATTEMPT_STORE_VERSION');
  const upgrade = upgradeExistingLedger(f.path, options, f.backups, new Date('2026-11-09T00:00:00Z'))!;
  expect(upgrade).toMatchObject({ from: 74, to: CURRENT_LEDGER_VERSION });
  if (process.platform !== 'win32') expect((await stat(upgrade.backupPath)).mode & 0o777).toBe(0o600);
  let db = openSqliteLedger(f.path, options, 'forbid');
  try {
    const after = rows(db); expect(after.ledger_extensions).toEqual([]); delete after.ledger_extensions;
    expect(after.attempt_resource_receipts).toEqual([]); delete after.attempt_resource_receipts;
    expect(after.builtin_package_installs).toEqual([]); delete after.builtin_package_installs;
    expect(after.model_invocations?.map(({ resource_key, ...row }) => { expect(resource_key).toBeNull(); return row; })).toEqual(before.model_invocations);
    after.model_invocations = before.model_invocations!; expect(after).toEqual(before);
    expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    const plans: [string, string][] = [
      ['model_invocations_resource_claimed', "SELECT record FROM model_invocations WHERE state='claimed' AND resource_key='resource_key' UNION ALL SELECT record FROM model_invocations WHERE state='claimed' AND resource_key IS NULL"],
      ['run_capacity_resources_key', "SELECT task_id FROM run_capacity_resources WHERE resource_key='resource_key'"],
      ['runs_list', "SELECT list_order,run_id,substr(list_v1,1,instr(list_v1,':')-1) FROM runs WHERE scope_id='s' AND list_order<=100 ORDER BY list_order DESC LIMIT 64"],
      ['runs_nonterminal', "SELECT scope_id,run_id FROM runs WHERE (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.state.kind') END)!='terminal'"],
      ['runs_terminal_attention', "SELECT count(*) FROM runs WHERE scope_id='s' AND (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.state.kind') END)='terminal' AND (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.state.outcome') END) IN ('failed','incomplete')"],
      ['runs_terminal', "SELECT run_id FROM runs WHERE scope_id='s' AND (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.state.kind') END)='terminal' ORDER BY rowid DESC LIMIT 1"],
      ['runs_pool', "SELECT snapshot FROM runs WHERE (CASE WHEN json_valid(policy) THEN json_extract(policy,'$.poolId') END)='pool_id' OR (CASE WHEN json_valid(policy) THEN json_extract(policy,'$.poolId') END) IS NULL"],
      ['effect_intents_compensates', "SELECT command_id FROM effect_intents WHERE scope_id='scope_id' AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.intent.command.compensates') END)='original' AND state!='refused' ORDER BY CASE state WHEN 'settled' THEN 0 ELSE 1 END,sequence DESC LIMIT 1"],
      ['run_receipts_evaluation', "SELECT command FROM run_receipts WHERE scope_id='scope_id' AND (CASE WHEN json_valid(command) THEN json_extract(command,'$.action') END)='apply-task-evaluation' AND (CASE WHEN json_valid(command) THEN json_extract(command,'$.evaluation.identity.runId') END)='run_id' AND (CASE WHEN json_valid(command) THEN json_extract(command,'$.evaluation.identity.attemptId') END)='attempt_id' ORDER BY (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.revision') END) DESC LIMIT 1"],
      ['approvals_pending', "SELECT approval_id FROM approvals WHERE current=1 AND subject_kind='task' AND (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.status') END)='pending' ORDER BY scope_id,approval_id LIMIT 10"],
      ['hub_client_receipts_revocations', "SELECT record FROM hub_client_receipts WHERE scope_id='scope_id' AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.value.result.kind') END)='revocations' AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.value.result.hubId') END)='hub_id' ORDER BY rowid DESC LIMIT 1"],
      ['hub_client_receipts_revocation_cursor', "SELECT rowid,record FROM hub_client_receipts WHERE scope_id='scope_id' AND rowid>0 AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.value.result.kind') END)='revocations' ORDER BY rowid LIMIT 10"],
      ['memory_entry_support_run', "SELECT entry_id,support_id FROM memory_entry_support WHERE scope_id='scope_id' AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.value.source.runId') END)='run_id' AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.value.source.attemptId') END)='attempt_id' ORDER BY rowid"],
      ['target_queue_run', "SELECT * FROM target_queue WHERE scope_id='scope_id' AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.request.identity.runId') END)='run_id' ORDER BY command_id LIMIT 10"],
      ['target_queue_run_effect', "SELECT * FROM target_queue WHERE scope_id='scope_id' AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.effectCommandIds[3]') END)='run_id' LIMIT 2"],
      ['target_queue_epoch', "SELECT max((CASE WHEN json_valid(record) THEN json_extract(record,'$.epoch') END)) FROM target_queue WHERE target_key='target_key'"],
      ['target_queue_retry_candidates', "SELECT * FROM target_queue WHERE state='settled' AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.outcome') END)='conflict-needs-reattempt' AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.reason') END)='PATCH_BASE_ADVANCED' AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.request.deliveryIntent') END) IS NOT NULL AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.request.submittedAt') END)>0 ORDER BY target_key,ordinal LIMIT 10"],
      ['target_queue_reattempt', "SELECT 1 FROM target_queue WHERE scope_id='scope_id' AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.request.reattempt.sourceCommandId') END)='source'"],
      ['dispatches_run', "SELECT 1 FROM dispatches WHERE scope_id='scope_id' AND json_valid(record) AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.request.identity.runId') END)='run_id' AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.terminal') END) IS NULL"],
      ['run_quota_waits_channel', "SELECT * FROM run_quota_waits WHERE channel_id='channel_id' AND deadline_ms>0 AND released_at_ms IS NULL AND channel_held=1 ORDER BY deadline_ms DESC LIMIT 1"],
    ];
    for (const [index, sql] of plans) expect(db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().flatMap(row => String(row.detail).split(/\W+/u)), sql).toContain(index);
    expect(db.prepare("SELECT command_id FROM effect_intents WHERE (CASE WHEN json_valid(record) THEN json_extract(record,'$.intent.command.compensates') END)='original'").all()).toHaveLength(4);
    expect(db.prepare("SELECT command_id FROM effect_intents WHERE scope_id='scope_id' AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.intent.command.compensates') END)='original' AND state!='refused' ORDER BY CASE state WHEN 'settled' THEN 0 ELSE 1 END,sequence DESC LIMIT 1").get()?.command_id).toBe('settled');
    expect(db.prepare("SELECT attempt_id FROM run_quota_waits WHERE channel_id='channel_id' AND deadline_ms>0 AND released_at_ms IS NULL AND channel_held=1").all()).toEqual([{ attempt_id: 'attempt_id' }]);
    expect(db.prepare("SELECT approval_id FROM approvals WHERE current=1 AND subject_kind='task' AND (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.status') END)='pending'").all()).toEqual([{ approval_id: 'approval_id' }]);
    expect(db.prepare("SELECT command_id FROM target_queue WHERE scope_id='scope_id' AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.request.identity.runId') END)='run_id'").all()).toEqual([{ command_id: 'command_id' }]);
    expect(db.prepare("SELECT max((CASE WHEN json_valid(record) THEN json_extract(record,'$.epoch') END)) AS epoch FROM target_queue WHERE target_key='target_key'").get()?.epoch).toBe(2);
    expect(db.prepare("SELECT attempt_id FROM dispatches WHERE scope_id='scope_id' AND json_valid(record) AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.request.identity.runId') END)='run_id' AND (CASE WHEN json_valid(record) THEN json_extract(record,'$.terminal') END) IS NULL").all()).toEqual([{ attempt_id: 'attempt_id' }]);
    db.prepare('INSERT INTO ledger_extensions VALUES(?,?)').run('fixture.extension', 1);
    expect(() => db.prepare('INSERT INTO ledger_extensions VALUES(?,?)').run('fixture.extension', 2)).toThrow(/UNIQUE/);
    expect(() => db.prepare('INSERT INTO ledger_extensions VALUES(?,?)').run('', 1)).toThrow(/CHECK/);
    expect(() => db.prepare('INSERT INTO ledger_extensions VALUES(?,?)').run('invalid', 0)).toThrow(/CHECK/);
  } finally { db.close(); }
  expect(upgradeExistingLedger(f.path, options, f.backups, new Date())).toBeNull();
  db = openSqliteLedger(f.path, options, 'forbid');
  try { expect(db.prepare('SELECT * FROM ledger_extensions').all()).toEqual([{ namespace: 'fixture.extension', version: 1 }]); }
  finally { db.close(); }
  const backup = new DatabaseSync(upgrade.backupPath, { readOnly: true });
  try { expect(backup.prepare('PRAGMA user_version').get()?.user_version).toBe(74); expect(rows(backup)).toEqual(before); }
  finally { backup.close(); }
  const unused = join(dirname(f.path), 'unused-restore-fixture.db');
  await copyFile(upgrade.backupPath, unused);
  expect(await readFile(unused)).toEqual(await readFile(upgrade.backupPath));
  const restored = new DatabaseSync(unused, { readOnly: true });
  try { expect(restored.prepare('PRAGMA user_version').get()?.user_version).toBe(74); expect(rows(restored)).toEqual(before); expect(restored.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok'); }
  finally { restored.close(); }
  // A contradictory schema must roll back the column and every index, leaving the v74 data intact.
  const bad = new DatabaseSync(unused); bad.exec('CREATE TABLE ledger_extensions(wrong TEXT)'); bad.close();
  expect(() => openSqliteLedger(unused, options)).toThrow('ATTEMPT_STORE_VERSION');
  const refused = new DatabaseSync(unused);
  try {
    const unchanged = rows(refused); delete unchanged.ledger_extensions; expect(unchanged).toEqual(before);
    expect(refused.prepare('PRAGMA user_version').get()?.user_version).toBe(74);
    expect(refused.prepare('PRAGMA table_info(model_invocations)').all().some(row => row.name === 'resource_key')).toBe(false);
    expect(refused.prepare("SELECT name FROM sqlite_schema WHERE name='effect_intents_compensates'").get()).toBeUndefined();
  } finally { refused.close(); }
  const kept = openSqliteLedger(f.path, options, 'forbid');
  try { expect(kept.prepare('SELECT * FROM ledger_extensions').all()).toEqual([{ namespace: 'fixture.extension', version: 1 }]); }
  finally { kept.close(); }
});
