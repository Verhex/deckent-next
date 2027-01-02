/** Fixture only. Production downgrade restores the pre-upgrade backup. */
export const DOWNGRADE_TO_V82_LEDGER_SQL = 'DROP TABLE builtin_package_installs; PRAGMA user_version=82;';
export const DOWNGRADE_TO_V81_LEDGER_SQL = DOWNGRADE_TO_V82_LEDGER_SQL + `DROP INDEX model_invocation_spend_run;
  CREATE TABLE effect_intents_v81(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,target_kind TEXT NOT NULL,target_id TEXT NOT NULL,
    sequence INTEGER NOT NULL CHECK(sequence>0),idempotency_key_hash TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN('claimed','settled','unknown','refused')),
    record TEXT NOT NULL,PRIMARY KEY(scope_id,command_id),UNIQUE(scope_id,idempotency_key_hash),UNIQUE(target_kind,target_id,sequence));
  INSERT INTO effect_intents_v81(rowid,scope_id,command_id,target_kind,target_id,sequence,idempotency_key_hash,state,record)
    SELECT rowid,scope_id,command_id,target_kind,target_id,sequence,idempotency_key_hash,state,record FROM effect_intents;
  DROP TABLE effect_intents; ALTER TABLE effect_intents_v81 RENAME TO effect_intents;
  CREATE INDEX effect_intents_producer_attempt ON effect_intents(scope_id,json_extract(record,'$.intent.producer.identity.attemptId'));
  CREATE INDEX effect_intents_compensates ON effect_intents(scope_id,(CASE WHEN json_valid(record) THEN json_extract(record,'$.intent.command.compensates') END),CASE state WHEN 'settled' THEN 0 ELSE 1 END,sequence DESC) WHERE state!='refused';
  PRAGMA user_version=81;`;
export const DOWNGRADE_TO_V80_LEDGER_SQL = DOWNGRADE_TO_V81_LEDGER_SQL + `DROP TRIGGER work_turn_insert; DROP TRIGGER work_turn_update;
  DROP TRIGGER work_turn_delete; DROP TRIGGER work_proposal_insert; DROP TRIGGER work_proposal_update; DROP TRIGGER work_allow;
  DROP INDEX work_status; DROP INDEX work_summary; DROP INDEX work_active; DROP INDEX work_create;
  DROP TABLE work_turns; DROP TABLE work_pending; DROP TABLE work_revision; DROP TABLE work_sets; DROP TABLE work_shown; PRAGMA user_version=80;`;
export const DOWNGRADE_TO_V79_LEDGER_SQL = DOWNGRADE_TO_V80_LEDGER_SQL + `DROP TRIGGER runs_list_insert; DROP TRIGGER runs_list_update;
  DROP TRIGGER runs_list_guard; DROP TRIGGER runs_list_create; DROP INDEX runs_list;
  ALTER TABLE runs DROP COLUMN list_v1; ALTER TABLE runs DROP COLUMN list_order; PRAGMA user_version=79;`;
/** Restore the pre-restart approval constraint. A restart approval refuses the downgrade. */
export const DOWNGRADE_TO_V77_LEDGER_SQL = DOWNGRADE_TO_V79_LEDGER_SQL + `DROP INDEX IF EXISTS runs_terminal_attention; DROP INDEX IF EXISTS runs_terminal; CREATE TABLE approvals_v77(scope_id TEXT NOT NULL,approval_id TEXT NOT NULL,subject_kind TEXT NOT NULL CHECK(subject_kind IN('task','agent-tool-call','operation','config-change','run-create')),
    run_id TEXT,task_id TEXT,action_digest TEXT NOT NULL,revision INTEGER NOT NULL,snapshot TEXT NOT NULL,current INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(scope_id,approval_id),CHECK((subject_kind='task')=(run_id IS NOT NULL AND task_id IS NOT NULL)));
    INSERT INTO approvals_v77 SELECT scope_id,approval_id,subject_kind,run_id,task_id,action_digest,revision,snapshot,current FROM approvals;
    DROP TABLE approvals; ALTER TABLE approvals_v77 RENAME TO approvals;
    CREATE UNIQUE INDEX approvals_current_action ON approvals(scope_id,run_id,task_id,action_digest) WHERE current=1 AND subject_kind='task';
    CREATE UNIQUE INDEX approvals_current_tool_call ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='agent-tool-call';
    CREATE UNIQUE INDEX approvals_current_operation ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='operation';
    CREATE UNIQUE INDEX approvals_current_config_change ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='config-change';
    CREATE UNIQUE INDEX approvals_current_run_create ON approvals(scope_id,json_extract(snapshot,'$.request.subject.commandId')) WHERE current=1 AND subject_kind='run-create';
    CREATE INDEX approvals_pending ON approvals(subject_kind,scope_id,approval_id) WHERE current=1 AND (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.status') END)='pending';
    PRAGMA user_version=77;`;
/** Test fixture only, for an empty resource receipt table. */
export const DOWNGRADE_TO_V76_LEDGER_SQL = DOWNGRADE_TO_V77_LEDGER_SQL + 'DROP TABLE IF EXISTS attempt_resource_receipts; PRAGMA user_version=76;';
/** v76 (owner 266) is a version step only: every v75 row is unchanged. */
export const DOWNGRADE_TO_V75_LEDGER_SQL = DOWNGRADE_TO_V76_LEDGER_SQL + ' PRAGMA user_version=75;';
export const DOWNGRADE_TO_V74_LEDGER_SQL = DOWNGRADE_TO_V75_LEDGER_SQL + ' DROP INDEX IF EXISTS model_invocations_resource_claimed; DROP INDEX IF EXISTS runs_nonterminal; DROP INDEX IF EXISTS runs_pool; DROP INDEX IF EXISTS effect_intents_compensates; DROP INDEX IF EXISTS run_receipts_evaluation; DROP INDEX IF EXISTS approvals_pending; DROP INDEX IF EXISTS hub_client_receipts_revocations; DROP INDEX IF EXISTS hub_client_receipts_revocation_cursor; DROP INDEX IF EXISTS memory_entry_support_run; DROP INDEX IF EXISTS target_queue_run; DROP INDEX IF EXISTS target_queue_run_effect; DROP INDEX IF EXISTS target_queue_epoch; DROP INDEX IF EXISTS target_queue_retry_candidates; DROP INDEX IF EXISTS target_queue_reattempt; DROP INDEX IF EXISTS dispatches_run; DROP TABLE IF EXISTS ledger_extensions; ALTER TABLE model_invocations DROP COLUMN resource_key; PRAGMA user_version=74;';
/**
 * Previous-schema fixtures. `DOWNGRADE_TO_PREVIOUS_LEDGER_SQL` retains the historical v50 target.
 * It removes v53 proposal tables, restores the v51 approval CHECK (run-create rows refuse downgrade),
 * then removes the v51 acceptance metrics table and index. `DOWNGRADE_TO_V49_LEDGER_SQL` also removes the
 * v50 unreconciled-held-spend index. `DOWNGRADE_TO_V48_LEDGER_SQL` also goes back to v48 (v49 adds measured-tariff spending and append-only management receipts). v47→v48 only
 * widened the approvals subject CHECK to `config-change`, so the rebuild back to three values is exact — a config-change row makes it fail, as it
 * must. `DOWNGRADE_TO_V46_LEDGER_SQL` also drops the v47 capacity override and receipt tables. V45 additionally drops the two v46 decision tables. `DOWNGRADE_TO_V44_LEDGER_SQL` also reverts
 * the v45 (A1/A3) Run snapshot v4 -> v3 change (exact for ledgers whose Runs were never parked/closed).
 * `DOWNGRADE_TO_V43_LEDGER_SQL` also drops the two execution pool hold tables (v43 -> v44 only
 * added the two execution pool hold tables, so dropping them is exact); `DOWNGRADE_TO_V42_LEDGER_SQL` also drops the four v43 model
 * catalog tables (exact for the same reason); `DOWNGRADE_TO_V41_LEDGER_SQL` also goes back to v41 (v42 changed
 * only the adoption record contract, so the version alone goes back — exact for a ledger without v2 adoption records, which a test
 * writes in the v1 form itself); `DOWNGRADE_TO_V40_LEDGER_SQL` also removes the v41 audit tables and their append-only triggers;
 * `DOWNGRADE_TO_V39_LEDGER_SQL` also reverses the v40 approvals rebuild to the
 * two-value subject CHECK (an operation approval row makes it fail, as it must); `DOWNGRADE_TO_V38_LEDGER_SQL` also removes the v39
 * scope registry and companies tables; `DOWNGRADE_TO_V37_LEDGER_SQL` also rebuilds the v38 operation-keyed approvals table back to
 * task-only columns (a tool-call approval row makes it fail); `DOWNGRADE_TO_V36_LEDGER_SQL` also removes the v37 agent turn tables;
 * `DOWNGRADE_TO_V35_LEDGER_SQL` goes one step further and reverses the v36 allocation rebuild (max_calls NOT NULL again, the
 * checkpoint child rebuilt against it).
 */
export const PREVIOUS_LEDGER_VERSION = 50;
/** v58 → v57: the adoption journal back to one sequence per ref name (no repository column, settled 0/1). A released row, or two
 * repositories' rows of one target at the same sequence, makes it fail, as it must; restoring the pre-switch backup is the real path. */
/** v59 → v58 (PRE-7): v59 widened only record vocabularies (environment park, `not-run` acceptance), so the version alone goes back —
 * exact for a ledger that holds none of them; restoring the pre-switch backup is the real path. */
/** v66 → v65 (S6R-4 recovery cases): the additive table (with its index and triggers) is dropped; exact for a ledger without recovery cases;
 * restoring the pre-switch backup is the real path. */
/** v67 → v66 (S8-1a agent standing): the additive tables (with index and triggers) are dropped; exact for a ledger without standing rows;
 * restoring the pre-switch backup is the real path. */
/** v68 → v67 (S8-5 signer keys): the additive tables (with their triggers) are dropped; exact for a ledger without signer rows; restoring the
 * pre-switch backup is the real path. */
/** v69 → v68 (S8-2 aggregator pass position): the additive table (with its triggers) is dropped; exact (it is rebuildable state). */
/** v70 → v69 (S8-3 catalog suggestions): the additive tables (with their indexes and triggers) are dropped; exact for a ledger without suggestions (the
 * windows are rebuildable state); restoring the pre-switch backup is the real path. */
export const DOWNGRADE_TO_V73_LEDGER_SQL = DOWNGRADE_TO_V74_LEDGER_SQL + 'DROP TABLE IF EXISTS run_capacity_resources; DROP TABLE IF EXISTS capacity_resources; PRAGMA user_version=73;';
export const DOWNGRADE_TO_V71_LEDGER_SQL = DOWNGRADE_TO_V73_LEDGER_SQL + 'DROP TABLE IF EXISTS provider_spend_period_history; PRAGMA user_version=71;';
export const DOWNGRADE_TO_V70_LEDGER_SQL = DOWNGRADE_TO_V71_LEDGER_SQL + 'DROP TABLE IF EXISTS hub_revocation_entries; DROP TABLE IF EXISTS hub_client_receipts; DROP TABLE IF EXISTS hub_revocation_snapshots; DROP TABLE IF EXISTS hub_installs; DROP TABLE IF EXISTS hub_sources; PRAGMA user_version=70;';
export const DOWNGRADE_TO_V69_LEDGER_SQL = DOWNGRADE_TO_V70_LEDGER_SQL + 'DROP TABLE IF EXISTS catalog_evolution_windows; DROP TABLE IF EXISTS catalog_suggestion_states; DROP TABLE IF EXISTS catalog_suggestions; PRAGMA user_version=69;';
export const DOWNGRADE_TO_V68_LEDGER_SQL = DOWNGRADE_TO_V69_LEDGER_SQL + ' DROP TABLE catalog_evolution_positions; PRAGMA user_version=68;';
export const DOWNGRADE_TO_V67_LEDGER_SQL = DOWNGRADE_TO_V68_LEDGER_SQL + ' DROP TABLE skill_signer_receipts; DROP TABLE skill_signer_key_revisions; DROP TABLE skill_signer_keys; PRAGMA user_version=67;';
export const DOWNGRADE_TO_V66_LEDGER_SQL = DOWNGRADE_TO_V67_LEDGER_SQL + ' DROP TABLE agent_standing_receipts; DROP TABLE agent_standing_revisions; DROP TABLE agent_standings; PRAGMA user_version=66;';
export const DOWNGRADE_TO_V65_LEDGER_SQL = DOWNGRADE_TO_V66_LEDGER_SQL + ' DROP TABLE recovery_cases; PRAGMA user_version=65;';
/** v65 → v64 (S4B-1 memory automation): the additive tables (with their indexes and triggers) are dropped and the v61 no-update trigger on revisions
 * is restored; exact for a ledger without automation rows or tombstones; restoring the pre-switch backup is the real path. */
export const DOWNGRADE_TO_V64_LEDGER_SQL = DOWNGRADE_TO_V65_LEDGER_SQL + ' DROP TABLE memory_purges; DROP TABLE memory_contests; DROP TABLE memory_evaluations; DROP TABLE memory_extraction_cursors; '
  + 'DROP TABLE memory_extraction_receipts; DROP TABLE memory_entry_support; DROP TRIGGER memory_entry_revisions_tombstone_only; '
  + "CREATE TRIGGER memory_entry_revisions_no_update BEFORE UPDATE ON memory_entry_revisions BEGIN SELECT RAISE(ABORT,'MEMORY_APPEND_ONLY'); END; PRAGMA user_version=64;";
/** v64 → v63 (S7 agent/skill catalog): the additive catalog tables (and with them their indexes and triggers) are dropped; exact for a ledger
 * without catalog rows; restoring the pre-switch backup is the real path. */
export const DOWNGRADE_TO_V63_LEDGER_SQL = DOWNGRADE_TO_V64_LEDGER_SQL + ' DROP TABLE agent_catalog_receipts; DROP TABLE skill_definition_revisions; DROP TABLE skill_definitions; '
  + 'DROP TABLE agent_definition_revisions; DROP TABLE agent_definitions; PRAGMA user_version=63;';
/** v63 → v62 (S6R-1 effect producer): the producer-Attempt index is dropped; intents keep their recorded producer (an older build refuses the
 * new records), so this is exact for a ledger without producer-bearing intents; restoring the pre-switch backup is the real path. */
export const DOWNGRADE_TO_V62_LEDGER_SQL = DOWNGRADE_TO_V63_LEDGER_SQL + ' DROP INDEX effect_intents_producer_attempt; PRAGMA user_version=62;';
/** v62 → v61 (ATAMA-1): v62 widened only record contracts (work input v2, sealed assignment), so the version alone goes back — exact for a
 * ledger that holds none of them; restoring the pre-switch backup is the real path. */
export const DOWNGRADE_TO_V61_LEDGER_SQL = DOWNGRADE_TO_V62_LEDGER_SQL + ' PRAGMA user_version=61;';
/** v61 → v60 (S4 memory journal): the additive memory tables are dropped; restoring the pre-switch backup is the real path. */
export const DOWNGRADE_TO_V60_LEDGER_SQL = DOWNGRADE_TO_V61_LEDGER_SQL + ' DROP TABLE memory_search; DROP TABLE memory_command_receipts; DROP TABLE memory_entry_revisions; DROP TABLE memory_entries; PRAGMA user_version=60;';
/** v60 → v59 (ATAMA-0): the metrics table back to the producer-only key without `superseded_by`; rowids kept. Two outcome kinds of one producer
 * make it fail, as they must; restoring the pre-switch backup is the real path. */
export const DOWNGRADE_TO_V59_LEDGER_SQL = `${DOWNGRADE_TO_V60_LEDGER_SQL} CREATE TABLE acceptance_metrics_v59(scope_id TEXT NOT NULL, producer_command_id TEXT NOT NULL, run_id TEXT NOT NULL,
    task_id TEXT NOT NULL, attempt_id TEXT NOT NULL, outcome_kind TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY(scope_id,producer_command_id));
  INSERT INTO acceptance_metrics_v59(rowid,scope_id,producer_command_id,run_id,task_id,attempt_id,outcome_kind,record)
    SELECT rowid,scope_id,producer_command_id,run_id,task_id,attempt_id,outcome_kind,record FROM acceptance_metrics ORDER BY rowid;
  DROP TABLE acceptance_metrics; ALTER TABLE acceptance_metrics_v59 RENAME TO acceptance_metrics;
  CREATE INDEX acceptance_metrics_attempt ON acceptance_metrics(scope_id,run_id,task_id,attempt_id,outcome_kind); PRAGMA user_version=59;`;
export const DOWNGRADE_TO_V58_LEDGER_SQL = `${DOWNGRADE_TO_V59_LEDGER_SQL} PRAGMA user_version=58;`;
export const DOWNGRADE_TO_V57_LEDGER_SQL = `${DOWNGRADE_TO_V58_LEDGER_SQL} CREATE TABLE workspace_adoptions_v57(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,target_ref TEXT NOT NULL,
    sequence INTEGER NOT NULL CHECK(sequence>0),kind TEXT NOT NULL CHECK(kind IN('adopt','rollback')),intent TEXT NOT NULL,
    settled INTEGER NOT NULL CHECK(settled IN(0,1)),PRIMARY KEY(scope_id,command_id),UNIQUE(target_ref,sequence));
  INSERT INTO workspace_adoptions_v57 SELECT scope_id,command_id,target_ref,sequence,kind,intent,settled FROM workspace_adoptions;
  DROP TABLE workspace_adoptions; ALTER TABLE workspace_adoptions_v57 RENAME TO workspace_adoptions; PRAGMA user_version=57;`;
export const DOWNGRADE_TO_V56_LEDGER_SQL = `${DOWNGRADE_TO_V57_LEDGER_SQL} DROP TABLE target_queue_events; DROP TABLE target_queue; PRAGMA user_version=56;`;
export const DOWNGRADE_TO_V55_LEDGER_SQL = `${DOWNGRADE_TO_V56_LEDGER_SQL} DROP TABLE audit_checkpoints; PRAGMA user_version=55;`;
export const DOWNGRADE_TO_V54_LEDGER_SQL = `${DOWNGRADE_TO_V55_LEDGER_SQL} DROP TABLE model_invocation_plan_usage; PRAGMA user_version=54;`;
export const DOWNGRADE_TO_V53_LEDGER_SQL = `${DOWNGRADE_TO_V54_LEDGER_SQL} DROP TRIGGER run_quota_waits_insert; DROP TRIGGER run_quota_waits_update; DROP TRIGGER run_quota_waits_delete; DROP TABLE run_quota_waits; DROP TABLE quota_release_receipts; PRAGMA user_version=53;`;
export const DOWNGRADE_TO_V52_LEDGER_SQL = `${DOWNGRADE_TO_V53_LEDGER_SQL} DROP TABLE run_proposal_receipts; DROP TABLE run_proposals; PRAGMA user_version=52;`;
export const DOWNGRADE_TO_V51_LEDGER_SQL = `${DOWNGRADE_TO_V52_LEDGER_SQL} CREATE TABLE approvals_v51(scope_id TEXT NOT NULL,approval_id TEXT NOT NULL,subject_kind TEXT NOT NULL CHECK(subject_kind IN('task','agent-tool-call','operation','config-change')),
  run_id TEXT,task_id TEXT,action_digest TEXT NOT NULL,revision INTEGER NOT NULL,snapshot TEXT NOT NULL,current INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY(scope_id,approval_id),CHECK((subject_kind='task')=(run_id IS NOT NULL AND task_id IS NOT NULL)));
  INSERT INTO approvals_v51 SELECT scope_id,approval_id,subject_kind,run_id,task_id,action_digest,revision,snapshot,current FROM approvals;
  DROP TABLE approvals; ALTER TABLE approvals_v51 RENAME TO approvals;
  CREATE UNIQUE INDEX approvals_current_action ON approvals(scope_id,run_id,task_id,action_digest) WHERE current=1 AND subject_kind='task';
  CREATE UNIQUE INDEX approvals_current_tool_call ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='agent-tool-call';
  CREATE UNIQUE INDEX approvals_current_operation ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='operation';
  CREATE UNIQUE INDEX approvals_current_config_change ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='config-change'; PRAGMA user_version=51;`;
export const DOWNGRADE_TO_V50_LEDGER_SQL = `${DOWNGRADE_TO_V51_LEDGER_SQL} DROP INDEX acceptance_metrics_attempt; DROP TABLE acceptance_metrics; PRAGMA user_version=50;`;
export const DOWNGRADE_TO_PREVIOUS_LEDGER_SQL = DOWNGRADE_TO_V50_LEDGER_SQL;
export const DOWNGRADE_TO_V49_LEDGER_SQL = `${DOWNGRADE_TO_V50_LEDGER_SQL} DROP INDEX model_invocation_spend_unreconciled_holds; PRAGMA user_version=49;`;
export const DOWNGRADE_TO_V48_LEDGER_SQL = `${DOWNGRADE_TO_V49_LEDGER_SQL} DROP TRIGGER IF EXISTS provider_spend_management_no_update; DROP TRIGGER IF EXISTS provider_spend_management_no_delete; DROP TABLE provider_spend_management; PRAGMA user_version=48;`;
export const DOWNGRADE_TO_V47_LEDGER_SQL = `${DOWNGRADE_TO_V48_LEDGER_SQL} CREATE TABLE approvals_v47(scope_id TEXT NOT NULL,approval_id TEXT NOT NULL,subject_kind TEXT NOT NULL CHECK(subject_kind IN('task','agent-tool-call','operation')),
    run_id TEXT,task_id TEXT,action_digest TEXT NOT NULL,revision INTEGER NOT NULL,snapshot TEXT NOT NULL,current INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(scope_id,approval_id),CHECK((subject_kind='task')=(run_id IS NOT NULL AND task_id IS NOT NULL)));
  INSERT INTO approvals_v47 SELECT scope_id,approval_id,subject_kind,run_id,task_id,action_digest,revision,snapshot,current FROM approvals;
  DROP TABLE approvals; ALTER TABLE approvals_v47 RENAME TO approvals;
  CREATE UNIQUE INDEX approvals_current_action ON approvals(scope_id,run_id,task_id,action_digest) WHERE current=1 AND subject_kind='task';
  CREATE UNIQUE INDEX approvals_current_tool_call ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='agent-tool-call';
  CREATE UNIQUE INDEX approvals_current_operation ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='operation'; PRAGMA user_version=47;`;
export const DOWNGRADE_TO_V46_LEDGER_SQL = `${DOWNGRADE_TO_V47_LEDGER_SQL} DROP TABLE execution_pool_capacity_receipts; DROP TABLE execution_pool_capacities; PRAGMA user_version=46;`;
export const DOWNGRADE_TO_V45_LEDGER_SQL = `${DOWNGRADE_TO_V46_LEDGER_SQL} DROP TABLE decision_command_receipts; DROP TABLE decision_cases; PRAGMA user_version=45;`;
export const DOWNGRADE_TO_V44_LEDGER_SQL = `${DOWNGRADE_TO_V45_LEDGER_SQL} UPDATE runs SET snapshot=json_remove(json_set(snapshot,'$.schemaVersion',3),'$.state');
  UPDATE run_receipts SET snapshot=json_remove(json_set(snapshot,'$.schemaVersion',3),'$.state'); PRAGMA user_version=44;`;
export const DOWNGRADE_TO_V43_LEDGER_SQL = `${DOWNGRADE_TO_V44_LEDGER_SQL} DROP TABLE execution_pool_hold_receipts; DROP TABLE execution_pool_holds; PRAGMA user_version=43;`;
export const DOWNGRADE_TO_V42_LEDGER_SQL = `${DOWNGRADE_TO_V43_LEDGER_SQL} DROP TABLE model_catalog_receipts; DROP TABLE model_catalog_activations;
  DROP TABLE model_catalog_models; DROP TABLE model_catalog_channels; PRAGMA user_version=42;`;
export const DOWNGRADE_TO_V41_LEDGER_SQL = `${DOWNGRADE_TO_V42_LEDGER_SQL} PRAGMA user_version=41;`;
export const DOWNGRADE_TO_V40_LEDGER_SQL = `${DOWNGRADE_TO_V41_LEDGER_SQL} DROP TRIGGER audit_events_no_update; DROP TRIGGER audit_events_no_delete;
  DROP TABLE audit_counters; DROP TABLE audit_events; PRAGMA user_version=40;`;
export const DOWNGRADE_TO_V39_LEDGER_SQL = `${DOWNGRADE_TO_V40_LEDGER_SQL} CREATE TABLE approvals_v39(scope_id TEXT NOT NULL,approval_id TEXT NOT NULL,subject_kind TEXT NOT NULL CHECK(subject_kind IN('task','agent-tool-call')),
    run_id TEXT,task_id TEXT,action_digest TEXT NOT NULL,revision INTEGER NOT NULL,snapshot TEXT NOT NULL,current INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(scope_id,approval_id),CHECK((subject_kind='task')=(run_id IS NOT NULL AND task_id IS NOT NULL)));
  INSERT INTO approvals_v39 SELECT scope_id,approval_id,subject_kind,run_id,task_id,action_digest,revision,snapshot,current FROM approvals;
  DROP TABLE approvals; ALTER TABLE approvals_v39 RENAME TO approvals;
  CREATE UNIQUE INDEX approvals_current_action ON approvals(scope_id,run_id,task_id,action_digest) WHERE current=1 AND subject_kind='task';
  CREATE UNIQUE INDEX approvals_current_tool_call ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='agent-tool-call'; PRAGMA user_version=39;`;
export const DOWNGRADE_TO_V38_LEDGER_SQL = `${DOWNGRADE_TO_V39_LEDGER_SQL} DROP TABLE scope_registry; DROP TABLE companies; PRAGMA user_version=38;`;
export const DOWNGRADE_TO_V37_LEDGER_SQL = `${DOWNGRADE_TO_V38_LEDGER_SQL} CREATE TABLE approvals_v37(scope_id TEXT NOT NULL,approval_id TEXT NOT NULL,run_id TEXT NOT NULL,
    task_id TEXT NOT NULL,action_digest TEXT NOT NULL,revision INTEGER NOT NULL,snapshot TEXT NOT NULL,current INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(scope_id,approval_id));
  INSERT INTO approvals_v37 SELECT scope_id,approval_id,run_id,task_id,action_digest,revision,snapshot,current FROM approvals;
  DROP TABLE approvals; ALTER TABLE approvals_v37 RENAME TO approvals;
  CREATE UNIQUE INDEX approvals_current_action ON approvals(scope_id,run_id,task_id,action_digest) WHERE current=1; PRAGMA user_version=37;`;
export const DOWNGRADE_TO_V36_LEDGER_SQL = `${DOWNGRADE_TO_V37_LEDGER_SQL} DROP TABLE agent_turn_tool_calls; DROP TABLE agent_turns; PRAGMA user_version=36;`;
export const DOWNGRADE_TO_V35_LEDGER_SQL = `${DOWNGRADE_TO_V36_LEDGER_SQL} PRAGMA defer_foreign_keys=ON;
  CREATE TABLE model_invocation_allocations_v35(scope_id TEXT NOT NULL,allocation_id TEXT NOT NULL,
  max_calls INTEGER NOT NULL,max_in_flight INTEGER NOT NULL,lifetime_calls INTEGER NOT NULL,in_flight INTEGER NOT NULL,
  record TEXT NOT NULL,PRIMARY KEY(scope_id,allocation_id));
  INSERT INTO model_invocation_allocations_v35 SELECT scope_id,allocation_id,max_calls,max_in_flight,lifetime_calls,in_flight,record FROM model_invocation_allocations;
  CREATE TABLE model_invocation_allocation_checkpoints_v35(scope_id TEXT NOT NULL,allocation_id TEXT NOT NULL,
    revision INTEGER NOT NULL CHECK(revision>=1),digest TEXT NOT NULL,PRIMARY KEY(scope_id,allocation_id),
    FOREIGN KEY(scope_id,allocation_id) REFERENCES model_invocation_allocations_v35(scope_id,allocation_id));
  INSERT INTO model_invocation_allocation_checkpoints_v35 SELECT scope_id,allocation_id,revision,digest FROM model_invocation_allocation_checkpoints;
  DROP TABLE model_invocation_allocation_checkpoints; DROP TABLE model_invocation_allocations;
  ALTER TABLE model_invocation_allocations_v35 RENAME TO model_invocation_allocations;
  ALTER TABLE model_invocation_allocation_checkpoints_v35 RENAME TO model_invocation_allocation_checkpoints; PRAGMA user_version=35;`;
