import type { DatabaseSync } from 'node:sqlite';
import { AttemptStoreError } from '#engine/index.js';

/** Caller owns the migration transaction: retain all old sealed bytes and refuse a partial upgrade. */
export function migrateWorkerRestartApprovals(db: DatabaseSync): void {
  try { db.exec(`CREATE TABLE approvals_v78(scope_id TEXT NOT NULL,approval_id TEXT NOT NULL,subject_kind TEXT NOT NULL CHECK(subject_kind IN('task','agent-tool-call','operation','config-change','run-create','worker-restart')),
    run_id TEXT,task_id TEXT,action_digest TEXT NOT NULL,revision INTEGER NOT NULL,snapshot TEXT NOT NULL,current INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(scope_id,approval_id),CHECK((subject_kind='task')=(run_id IS NOT NULL) AND (subject_kind='task')=(task_id IS NOT NULL)));
    INSERT INTO approvals_v78 SELECT scope_id,approval_id,subject_kind,run_id,task_id,action_digest,revision,snapshot,current FROM approvals;
    `);
    if (db.prepare('SELECT * FROM approvals EXCEPT SELECT * FROM approvals_v78 LIMIT 1').get()) throw new AttemptStoreError('ATTEMPT_STORE_VERSION');
    db.exec(`DROP TABLE approvals; ALTER TABLE approvals_v78 RENAME TO approvals;
    CREATE UNIQUE INDEX approvals_current_action ON approvals(scope_id,run_id,task_id,action_digest) WHERE current=1 AND subject_kind='task';
    CREATE UNIQUE INDEX approvals_current_tool_call ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='agent-tool-call';
    CREATE UNIQUE INDEX approvals_current_operation ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='operation';
    CREATE UNIQUE INDEX approvals_current_config_change ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='config-change';
    CREATE UNIQUE INDEX approvals_current_run_create ON approvals(scope_id,json_extract(snapshot,'$.request.subject.commandId')) WHERE current=1 AND subject_kind='run-create';
    CREATE UNIQUE INDEX approvals_current_worker_restart ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='worker-restart';
    CREATE INDEX approvals_pending ON approvals(subject_kind,scope_id,approval_id) WHERE current=1 AND (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.status') END)='pending';`); }
  catch { throw new AttemptStoreError('ATTEMPT_STORE_VERSION'); }
}
