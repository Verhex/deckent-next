import type { DatabaseSync } from 'node:sqlite';
import { AttemptStoreError } from '#engine/index.js';

const columns = 'scope_id,command_id,target_kind,target_id,sequence,idempotency_key_hash,state,record';
// Only the v63 and v75 indexes hang on this table. Any other index or trigger would be lost with the old table, so it refuses the upgrade.
const known = ['effect_intents_compensates', 'effect_intents_producer_attempt'];

/** v81 → v82. The caller owns the transaction. `effect_intents` admits `declared` (a person's answer about an effect whose result stays
 * unknown); every row keeps its rowid and sealed bytes. Spending gains a per-run total and the index from a run to its reservations:
 * an older reservation names no run, so it is never attributed to one. Downgrade = restore the pre-switch backup. */
export function migrateEffectDeclaration(db: DatabaseSync): void {
  try {
    if (db.prepare('PRAGMA table_xinfo(effect_intents)').all().map(column => column.name).join() !== columns) throw new AttemptStoreError('ATTEMPT_STORE_VERSION');
    const dependents = db.prepare("SELECT type,name,sql FROM sqlite_schema WHERE tbl_name='effect_intents' AND type!='table' AND sql IS NOT NULL").all();
    if (dependents.some(item => item.type !== 'index' || !known.includes(String(item.name)))) throw new AttemptStoreError('ATTEMPT_STORE_VERSION');
    db.exec(`CREATE TABLE effect_intents_v82(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,target_kind TEXT NOT NULL,target_id TEXT NOT NULL,
      sequence INTEGER NOT NULL CHECK(sequence>0),idempotency_key_hash TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN('claimed','settled','unknown','refused','declared')),record TEXT NOT NULL,
      PRIMARY KEY(scope_id,command_id),UNIQUE(scope_id,idempotency_key_hash),UNIQUE(target_kind,target_id,sequence));
      INSERT INTO effect_intents_v82(rowid,${columns}) SELECT rowid,${columns} FROM effect_intents;`);
    const differs = (from: string, to: string) => db.prepare(`SELECT rowid,* FROM ${from} EXCEPT SELECT rowid,* FROM ${to} LIMIT 1`).get();
    if (differs('effect_intents', 'effect_intents_v82') || differs('effect_intents_v82', 'effect_intents')) throw new AttemptStoreError('ATTEMPT_STORE_VERSION');
    db.exec('DROP TABLE effect_intents; ALTER TABLE effect_intents_v82 RENAME TO effect_intents;');
    for (const item of dependents) db.exec(String(item.sql));
    db.exec(`CREATE TABLE run_spend_totals(scope_id TEXT NOT NULL,run_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),digest TEXT NOT NULL,record TEXT NOT NULL,
        PRIMARY KEY(scope_id,run_id),FOREIGN KEY(scope_id) REFERENCES provider_spend_accounts(scope_id),FOREIGN KEY(scope_id,run_id) REFERENCES runs(scope_id,run_id)) STRICT;
      CREATE INDEX model_invocation_spend_run ON model_invocation_spend_reservations(scope_id,(CASE WHEN json_valid(record) THEN json_extract(record,'$.descriptor.source.runId') END),invocation_id)
        WHERE (CASE WHEN json_valid(record) THEN json_extract(record,'$.descriptor.source.runId') END) IS NOT NULL;`);
  } catch { throw new AttemptStoreError('ATTEMPT_STORE_VERSION'); }
}
