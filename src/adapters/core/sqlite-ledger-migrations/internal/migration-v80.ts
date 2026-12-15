import type { DatabaseSync } from 'node:sqlite';
import { AttemptStoreError } from '#engine/index.js';

/** v79 → v80. The caller owns the upgrade transaction. Never adopt a partial projection.
 * NULL is a rewrite request, consumed inside the same statement. Only the nested update
 * sees OLD.list_v1 IS NULL. A direct change to the class, order or source is refused. */
export function migrateRunList(db: DatabaseSync): void {
  const derive = 'list_order=rowid,list_v1=deckent_run_list_v1(scope_id,run_id,revision,snapshot,policy)';
  try {
    const source = ['scope_id', 'run_id', 'revision', 'snapshot', 'policy'];
    const columns = db.prepare('PRAGMA table_xinfo(runs)').all();
    const legacy = columns.every(c => c.notnull === 0);
    if (columns.length !== source.length || columns.some((c, i) =>
      c.name !== source[i] || c.hidden !== 0 || c.dflt_value !== null || (!legacy && c.notnull !== 1)
      || c.type !== (i === 2 ? 'INTEGER' : 'TEXT') || c.pk !== (i < 2 ? i + 1 : 0))) {
      throw new AttemptStoreError('ATTEMPT_STORE_VERSION');
    }
    // Earlier receipt migrations rewrite values in place. Restore missing constraints
    // without moving rowids or replacing indexes and triggers. Actual NULLs abort the upgrade.
    if (legacy) for (const name of source) db.exec(`ALTER TABLE runs ALTER COLUMN ${name} SET NOT NULL`);
    db.exec(`ALTER TABLE runs ADD COLUMN list_order INTEGER;
      ALTER TABLE runs ADD COLUMN list_v1 TEXT;
      UPDATE runs SET ${derive};
      CREATE INDEX runs_list ON runs(scope_id,list_order DESC,run_id,substr(list_v1,1,instr(list_v1,':')-1));
      CREATE TRIGGER runs_list_create BEFORE INSERT ON runs WHEN NEW.list_v1 IS NOT NULL OR NEW.list_order IS NOT NULL
        BEGIN SELECT RAISE(ABORT,'RUN_LIST_REWRITE'); END;
      CREATE TRIGGER runs_list_guard BEFORE UPDATE ON runs WHEN OLD.list_v1 IS NOT NULL AND NEW.list_v1 IS NOT NULL
        BEGIN SELECT RAISE(ABORT,'RUN_LIST_REWRITE'); END;
      CREATE TRIGGER runs_list_insert AFTER INSERT ON runs BEGIN UPDATE runs SET ${derive} WHERE rowid=NEW.rowid; END;
      CREATE TRIGGER runs_list_update AFTER UPDATE ON runs WHEN NEW.list_v1 IS NULL
        BEGIN UPDATE runs SET ${derive} WHERE rowid=NEW.rowid; END;`);
    if (db.prepare('SELECT 1 FROM runs WHERE list_order IS NOT rowid OR list_v1 IS NULL LIMIT 1').get()) throw new AttemptStoreError('ATTEMPT_STORE_VERSION');
  } catch { throw new AttemptStoreError('ATTEMPT_STORE_VERSION'); }
}
