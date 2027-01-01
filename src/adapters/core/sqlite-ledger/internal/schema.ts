import { registerRunListWriter } from './run-list.js';
import { migrateEffectDeclaration, migratePreviousWork, migrateRunList, migrateCapacityResources, migrateWorkerRestartApprovals, migrateLedgerIndexes } from '#adapters/core/sqlite-ledger-migrations/index.js';
import type { DatabaseSync } from 'node:sqlite';
import { migrateProviderSpendPeriods, migrateAdoptionVerification, migrateAuditCheckpoints, migrateAuditEvents, migrateDecisionPort, migrateEffectProducerIndex, migrateExecutionPoolHolds, migrateImmediateEligibility, migrateMeasuredTariffSpend, migrateModelAllocationCheckpoints, migrateModelCatalog, migrateModelInvocationContents, migrateModelInvocationControl, migrateModelInvocationEvidence, migrateModelInvocationPurge, migratePoolCapacity, migrateProviderReportedSpend, migrateProviderSpend, migrateQuotaWaits, migrateRunCreateApprovals, migrateRunParking, migrateScopeRegistry, requireLedgerV5Custody, requireLedgerV6ProfileCompatibility, requireLedgerV8ExecutionRegistry } from '#adapters/core/sqlite-ledger-migrations/index.js';
import { AttemptStoreError, type SupervisorProfileValidator } from '#engine/index.js';
import { getConfigFieldDefault } from '#platform/index.js';
import { effectStateSchema, isEffectOpen } from '#domain/index.js';
// Persisted Next schema history. Versions are protocol invariants, not customer configuration.
export const CANCELLATION_DELIVERY_LEDGER_VERSION = 7;
export const DISPATCH_LEDGER_VERSION = 8;
// Minimum readable Run shape; earlier ledgers need the explicit writer migration.
export const RUN_LEDGER_VERSION = 12;
const IMMEDIATE_ELIGIBILITY_LEDGER_VERSION = 12;
export const MODEL_ACTIVATION_LEDGER_VERSION = 13;
export const MODEL_INVOCATION_LEDGER_VERSION = 18;
export const MODEL_ALLOCATION_LEDGER_VERSION = 19;
export const PROVIDER_SPEND_LEDGER_VERSION = 21;
export const PROVIDER_SPEND_AUDIT_LEDGER_VERSION = 22;
// Current durable contract; older writers must not reopen newer records.
export const LOOKUP_INDEX_LEDGER_VERSION = 75;
// Owner 266: a person-only decision for a worker check reported `unknown` (report evidence `unknown`, task decision and failure reason
// `worker-check-unknown`, accepted `acceptedCause` and `verified` model evidence, an accept/reject receipt's `attemptId`, run-lifecycle audit v3).
// Additive like v59: every v75 record parses unchanged and no row is read or rewritten; the step keeps an older build (which refuses a newer
// ledger) from reading the new vocabulary. Downgrade = restore the pre-switch backup.
export const WORKER_CHECK_DECISION_LEDGER_VERSION = 76;
export const ATTEMPT_RESOURCE_LEDGER_VERSION = 77;
export const WORKER_RESTART_LEDGER_VERSION = 78;
// Protocol v34 adds an optional failureCode to the strict dispatch terminal. No old row needs rewriting.
export const DISPATCH_FAILURE_LEDGER_VERSION = 79;
export const RUN_LIST_LEDGER_VERSION = 80;
export const PREVIOUS_WORK_LEDGER_VERSION = 81;
export const EFFECT_DECLARATION_LEDGER_VERSION = 82;
// SA1 (owner 389): one sealed, append-only receipt per built-in agent package install; it is the command receipt too. Additive: no earlier row is
// read or rewritten and an existing table is refused. Downgrade = restore the pre-switch backup (an older build refuses v83).
export const BUILTIN_PACKAGE_LEDGER_VERSION = 83;
export const CURRENT_LEDGER_VERSION = BUILTIN_PACKAGE_LEDGER_VERSION;
export const CAPACITY_RESOURCE_LEDGER_VERSION = 74;
// alpha.56 BP budget periods: each period-less spend checkpoint is archived once (append-only history) and gets its first local month boundary.
// Older binaries refuse v72; rollback restores the pre-switch backup (the rewritten account records carry the period).
export const PROVIDER_SPEND_PERIOD_LEDGER_VERSION = 72;
// H2 additive client metadata and v2 skill reader. Older binaries refuse v71; rollback restores the pre-switch backup, never drops installed rows.
export const HUB_CLIENT_LEDGER_VERSION = 71;
// S8-3/S8-4 catalog suggestions (lane v70 after s82's v69; the lead renumbers at landing): sealed suggestion rows whose state moves once from `open`
// (one revision, CAS) with append-only state history, and the aggregator's rebuildable per-key window cache. Additive; older code ignores the tables.
// Downgrade = restore the pre-switch backup (an older build refuses v70).
export const CATALOG_SUGGESTION_LEDGER_VERSION = 70;
// S8-5 signer keys (lane v68 after s81's v67; lead renumbers): one row per (scope, key) that moves only active → revoked (revision 1 → 2), append-only
// revisions and command receipts. Additive; no earlier row is read or rewritten. Downgrade = restore the pre-switch backup.
export const SIGNER_KEY_LEDGER_VERSION = 68;
// S8-1a agent standing (lane v67 after s6r4's v66; lead renumbers): current standing per (agent revision, WorkClass), forward-only and undeletable, append-only
// history and S8-4 command receipts. Additive; pre-v67 agents have no standing row (not selectable until revised). Downgrade = restore the pre-switch backup.
export const AGENT_STANDING_LEDGER_VERSION = 67;
// S8-2 aggregator pass position (lane v69 after s85's v68 signer keys; the lead renumbers at landing): one
// rebuildable pass record per scope whose position only moves forward and is never deleted. Additive; older code ignores the table.
export const CATALOG_EVOLUTION_LEDGER_VERSION = 69;
// S6R-4 recovery cases (lane v66 after s4b1's v65; the lead renumbers at landing): one additive table, a case per lost Attempt and Nervous rule
// (open → gated → decided → applied | escalated), moved only forward by one revision under compare-and-swap; a closed case is final and no row is
// deleted. No earlier row is read or rewritten. Downgrade = restore the pre-switch backup (an older build refuses v66).
export const RECOVERY_CASES_LEDGER_VERSION = 66;
// S4B-1 memory automation (lane v65 after s7's v64; the lead renumbers at landing): the one memory migration for S4B-1..S4B-7 — support rows,
// extraction receipts + cursor, evaluation records, contests, purge records (all sealed; append-only except the cursor and a contest's single
// resolution) and the revision trigger that allows only the tombstone rewrite of the same (scope, entry, revision): a sealed record whose
// `$.value.content.purged` is true, over a row that is not yet a tombstone. No earlier row is read or rewritten. Downgrade = restore the pre-switch
// backup (an older build refuses v65).
export const MEMORY_AUTOMATION_LEDGER_VERSION = 65;
// S7 agent/skill catalog (lane v64 after s6r1's v63; the lead renumbers at landing): additive tables only, append-only revisions and receipts; an existing
// table is refused, never adopted; no earlier row is read or rewritten. Downgrade = restore the pre-switch backup (an older build refuses v64).
export const AGENT_CATALOG_LEDGER_VERSION = 64;
// S6R-1 effect producer (v63 after s1's v62): every new effect intent records its producer (Attempt | principal) in the record; the step adds
// only the producer-Attempt index (migration-v63.ts). Older intents stay as written. Downgrade = restore the pre-switch backup.
export const EFFECT_PRODUCER_LEDGER_VERSION = 63;
/** KG10 F1: the one `effect_intents` open-state filter, from the domain set; "not terminal", so a state outside the enum counts as open (fail closed). */
export const EFFECT_OPEN_STATE_SQL = `state NOT IN(${effectStateSchema.options.filter(state => !isEffectOpen(state)).map(state => `'${state}'`).join(',')})`;
// ATAMA-1 system assignment (lane v62; the lead renumbers at landing): Run graphs may hold work input v2 (no model), Run execution snapshots a
// sealed `assignment` per task, and metric rows its summary. Additive: every v61 record parses unchanged, nothing is read or rewritten; the
// version step alone keeps an older build (which refuses a newer ledger) from reading the new records. Downgrade = restore the pre-switch backup.
export const WORKER_ASSIGNMENT_LEDGER_VERSION = 62;
// S4 memory journal v1 (v61 after S0's v60 on a55/integrate): additive tables (current entry, append-only revisions and receipts, FTS5 index
// keyed by the entry's explicit `id`, which VACUUM never renumbers). No earlier row is read or rewritten. Downgrade = restore the pre-switch backup (an older build refuses v61).
export const MEMORY_JOURNAL_LEDGER_VERSION = 61;
// PRE-7 ORTAM-HAZIR: environment park + `not-run` acceptance vocabularies (Run park reason and its requirement as failure code, a
// `launch-refused` previous binding, the launch refusal's `requirement` and `probe`, a binding's probe custody `probes`, report evidence `not-run`,
// task reason `acceptance-check-not-run`).
// Additive: every v58 record already parses under the widened contracts, so no row is read or rewritten; the version step alone keeps an
// older build (which refuses a newer ledger) from reading the new vocabulary. Downgrade = restore the pre-switch backup.
export const ENVIRONMENT_READINESS_LEDGER_VERSION = 59;
// ATAMA-0 metrics v2: the producer key gains the outcome kind (one producer may record a human decision and a Run observation) and
// `superseded_by` makes one current row per (Task, Attempt, outcome kind) a storage invariant. v1 rows are kept byte for byte and in order.
export const METRICS_V2_LEDGER_VERSION = 60;
// BENIMSEME-DEPO-KIMLIGI: adoptions numbered per (repository, target); pre-v58 rows stamped 'pre-v58'; settled 2 = released as not applied.
export const ADOPTION_REPOSITORY_LEDGER_VERSION = 58;
export const MODEL_INVOCATION_PLAN_USAGE_LEDGER_VERSION = 55;
// ONAY-GUVENCE D2: chained audit checkpoints (additive; lane v55, renumbered to v56 at the pre-beta wave integration).
export const AUDIT_CHECKPOINT_LEDGER_VERSION = 56;
export const RUN_PROPOSAL_LEDGER_VERSION = 53;
// v2 intent/planned envelopes; no existing record changes. Down step requires restoring the v72 backup.
export const RUN_INTENT_LEDGER_VERSION = 73;
export const POOL_CAPACITY_LEDGER_VERSION = 47;
// T3 L2 CONFIG-APPROVAL: the `config-change` approval subject (approvals CHECK widened, one current row per (scope, digest)).
export const CONFIG_CHANGE_APPROVAL_LEDGER_VERSION = 48;
export const SCOPE_REGISTRY_LEDGER_VERSION = 39;
export const AUDIT_EVENT_LEDGER_VERSION = 41;
// B06-2b: adoption intent v2 (verification binding); exact v1 adopt records are rewritten, the table is unchanged.
export const ADOPTION_VERIFICATION_LEDGER_VERSION = 42;
// WORKER-CURRENCY-1: ledger model catalog (channel + exact model id facts, scoped hierarchical activation, receipts).
export const MODEL_CATALOG_LEDGER_VERSION = 43;
// K5: typed execution pool hold (one row per pool + per-scope command receipts); additive.
export const POOL_HOLD_LEDGER_VERSION = 44;
export const RUN_PARKING_LEDGER_VERSION = 45;
// AOF-DECISION-PORT: sealed decision cases and command receipts; additive (lane v45, renumbered at batch-27 integration).
export const DECISION_PORT_LEDGER_VERSION = 46;
export const INTEGRATION_LEDGER_VERSION = 30;
// Sealed worker event logs (table since v35); read-only readers require it before reading a log.
export const WORKER_EVENT_LOG_LEDGER_VERSION = 35;
const append = (table: string, ...ops: readonly ('UPDATE' | 'DELETE')[]) => ops.map(op => `CREATE TRIGGER ${table}_no_${op.toLowerCase()} BEFORE ${op} ON ${table} BEGIN SELECT RAISE(ABORT,'AGENT_CATALOG_APPEND_ONLY'); END;`).join('');
const memoryAppend = (table: string, ...ops: readonly ('UPDATE' | 'DELETE')[]) => ops.map(op => `CREATE TRIGGER ${table}_no_${op.toLowerCase()} BEFORE ${op} ON ${table} BEGIN SELECT RAISE(ABORT,'MEMORY_APPEND_ONLY'); END;`).join('');
const migrations: Readonly<Record<number, string>> = Object.freeze({
  [RUN_INTENT_LEDGER_VERSION]: 'PRAGMA user_version=73;',
  [BUILTIN_PACKAGE_LEDGER_VERSION]: `CREATE TABLE builtin_package_installs(scope_id TEXT NOT NULL,package_id TEXT NOT NULL,version TEXT NOT NULL,command_id TEXT NOT NULL,
    record TEXT NOT NULL,PRIMARY KEY(scope_id,package_id,version),UNIQUE(scope_id,command_id));
    CREATE TRIGGER builtin_package_installs_no_delete BEFORE DELETE ON builtin_package_installs BEGIN SELECT RAISE(ABORT,'BUILTIN_PACKAGE_APPEND_ONLY'); END;
    CREATE TRIGGER builtin_package_installs_no_update BEFORE UPDATE ON builtin_package_installs BEGIN SELECT RAISE(ABORT,'BUILTIN_PACKAGE_APPEND_ONLY'); END;
    PRAGMA user_version=83;`,
  [HUB_CLIENT_LEDGER_VERSION]: `CREATE TABLE hub_sources(scope_id TEXT NOT NULL,hub_id TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN('active','removed')),
    revision INTEGER NOT NULL CHECK(revision>0),record TEXT NOT NULL,PRIMARY KEY(scope_id,hub_id));
    CREATE TABLE hub_installs(scope_id TEXT NOT NULL,hub_id TEXT NOT NULL,package_id TEXT NOT NULL,version TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN('installed','retired')),revision INTEGER NOT NULL CHECK(revision>0),seq INTEGER NOT NULL,record TEXT NOT NULL,
    PRIMARY KEY(scope_id,hub_id,package_id,version));
    CREATE INDEX hub_installs_current ON hub_installs(scope_id,hub_id,package_id,seq DESC);
    CREATE TABLE hub_revocation_snapshots(scope_id TEXT NOT NULL,hub_id TEXT NOT NULL,sequence INTEGER NOT NULL CHECK(sequence>0),record TEXT NOT NULL,PRIMARY KEY(scope_id,hub_id,sequence));
    CREATE TABLE hub_revocation_entries(scope_id TEXT NOT NULL,hub_id TEXT NOT NULL,kind TEXT NOT NULL,id TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,hub_id,kind,id));
    CREATE TABLE hub_client_receipts(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,command_id));
    CREATE TRIGGER hub_sources_no_delete BEFORE DELETE ON hub_sources BEGIN SELECT RAISE(ABORT,'HUB_APPEND_ONLY'); END;
    CREATE TRIGGER hub_sources_forward BEFORE UPDATE ON hub_sources WHEN NEW.scope_id!=OLD.scope_id OR NEW.hub_id!=OLD.hub_id OR NEW.revision!=OLD.revision+1 BEGIN SELECT RAISE(ABORT,'HUB_APPEND_ONLY'); END;
    CREATE TRIGGER hub_installs_no_delete BEFORE DELETE ON hub_installs BEGIN SELECT RAISE(ABORT,'HUB_APPEND_ONLY'); END;
    CREATE TRIGGER hub_installs_forward BEFORE UPDATE ON hub_installs WHEN NEW.scope_id!=OLD.scope_id OR NEW.hub_id!=OLD.hub_id OR NEW.package_id!=OLD.package_id OR NEW.version!=OLD.version OR NEW.revision!=OLD.revision+1 BEGIN SELECT RAISE(ABORT,'HUB_APPEND_ONLY'); END;
    CREATE TRIGGER hub_feed_no_delete BEFORE DELETE ON hub_revocation_snapshots BEGIN SELECT RAISE(ABORT,'HUB_APPEND_ONLY'); END;
    CREATE TRIGGER hub_feed_forward BEFORE UPDATE ON hub_revocation_snapshots BEGIN SELECT RAISE(ABORT,'HUB_APPEND_ONLY'); END;
    CREATE TRIGGER hub_revocation_no_delete BEFORE DELETE ON hub_revocation_entries BEGIN SELECT RAISE(ABORT,'HUB_APPEND_ONLY'); END;
    CREATE TRIGGER hub_receipts_no_delete BEFORE DELETE ON hub_client_receipts BEGIN SELECT RAISE(ABORT,'HUB_APPEND_ONLY'); END;
    CREATE TRIGGER hub_receipts_no_update BEFORE UPDATE ON hub_client_receipts BEGIN SELECT RAISE(ABORT,'HUB_APPEND_ONLY'); END;
    PRAGMA user_version=71;`,
  [CATALOG_SUGGESTION_LEDGER_VERSION]: `CREATE TABLE catalog_suggestions(scope_id TEXT NOT NULL,suggestion_id TEXT NOT NULL,kind TEXT NOT NULL,key_digest TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN('open','decided','dismissed','superseded')),state_revision INTEGER NOT NULL CHECK(state_revision>0),seq INTEGER NOT NULL,record TEXT NOT NULL,
    state_record TEXT NOT NULL,PRIMARY KEY(scope_id,suggestion_id)); CREATE INDEX catalog_suggestions_key ON catalog_suggestions(scope_id,key_digest,state);
    CREATE INDEX catalog_suggestions_open ON catalog_suggestions(scope_id,state,seq);
    CREATE TRIGGER catalog_suggestions_state_once BEFORE UPDATE ON catalog_suggestions WHEN NEW.scope_id IS NOT OLD.scope_id OR NEW.suggestion_id IS NOT OLD.suggestion_id
      OR NEW.kind IS NOT OLD.kind OR NEW.key_digest IS NOT OLD.key_digest OR NEW.seq IS NOT OLD.seq OR NEW.record IS NOT OLD.record OR OLD.state IS NOT 'open' OR NEW.state IS 'open'
      OR NEW.state_revision IS NOT OLD.state_revision+1 BEGIN SELECT RAISE(ABORT,'AGENT_CATALOG_APPEND_ONLY'); END;
    CREATE TABLE catalog_suggestion_states(scope_id TEXT NOT NULL,suggestion_id TEXT NOT NULL,revision INTEGER NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,suggestion_id,revision));
    CREATE TABLE catalog_evolution_windows(scope_id TEXT NOT NULL,key_digest TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,key_digest));
    CREATE TRIGGER catalog_evolution_windows_no_delete BEFORE DELETE ON catalog_evolution_windows BEGIN SELECT RAISE(ABORT,'CATALOG_EVOLUTION_POSITION_CONFLICT'); END;
    ${append('catalog_suggestions', 'DELETE')}${append('catalog_suggestion_states', 'UPDATE', 'DELETE')} PRAGMA user_version=70;`,
  [CATALOG_EVOLUTION_LEDGER_VERSION]: `CREATE TABLE catalog_evolution_positions(scope_id TEXT PRIMARY KEY NOT NULL,position INTEGER NOT NULL CHECK(position>0),record TEXT NOT NULL);
    CREATE TRIGGER catalog_evolution_positions_forward BEFORE UPDATE ON catalog_evolution_positions WHEN NEW.scope_id IS NOT OLD.scope_id OR NEW.position<=OLD.position
      BEGIN SELECT RAISE(ABORT,'CATALOG_EVOLUTION_POSITION_CONFLICT'); END;
    CREATE TRIGGER catalog_evolution_positions_no_delete BEFORE DELETE ON catalog_evolution_positions BEGIN SELECT RAISE(ABORT,'CATALOG_EVOLUTION_POSITION_CONFLICT'); END;
    PRAGMA user_version=69;`,
  [SIGNER_KEY_LEDGER_VERSION]: `CREATE TABLE skill_signer_keys(scope_id TEXT NOT NULL,key_id TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN('active','revoked')),
    revision INTEGER NOT NULL CHECK(revision IN(1,2)),seq INTEGER NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,key_id));
    CREATE TRIGGER skill_signer_keys_revoke_only BEFORE UPDATE ON skill_signer_keys WHEN NEW.scope_id IS NOT OLD.scope_id OR NEW.key_id IS NOT OLD.key_id OR OLD.state IS NOT 'active'
      OR NEW.state IS NOT 'revoked' OR NEW.revision IS NOT 2 BEGIN SELECT RAISE(ABORT,'AGENT_CATALOG_APPEND_ONLY'); END;
    CREATE TABLE skill_signer_key_revisions(scope_id TEXT NOT NULL,key_id TEXT NOT NULL,revision INTEGER NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,key_id,revision));
    CREATE TABLE skill_signer_receipts(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,command_id));
    ${append('skill_signer_keys', 'DELETE')}${append('skill_signer_key_revisions', 'UPDATE', 'DELETE')}${append('skill_signer_receipts', 'UPDATE', 'DELETE')} PRAGMA user_version=68;`,
  [AGENT_STANDING_LEDGER_VERSION]: `CREATE TABLE agent_standings(scope_id TEXT NOT NULL,agent_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),work_class TEXT NOT NULL,
    standing TEXT NOT NULL CHECK(standing IN('candidate','active','redesign-required','retired')),standing_revision INTEGER NOT NULL CHECK(standing_revision>0),record TEXT NOT NULL,
    PRIMARY KEY(scope_id,agent_id,revision,work_class)); CREATE INDEX agent_standings_class ON agent_standings(scope_id,work_class,standing,agent_id);
    CREATE TRIGGER agent_standings_forward_only BEFORE UPDATE ON agent_standings WHEN NEW.scope_id IS NOT OLD.scope_id OR NEW.agent_id IS NOT OLD.agent_id OR NEW.revision IS NOT OLD.revision
      OR NEW.work_class IS NOT OLD.work_class OR NEW.standing_revision IS NOT OLD.standing_revision+1 BEGIN SELECT RAISE(ABORT,'AGENT_CATALOG_APPEND_ONLY'); END;
    CREATE TABLE agent_standing_revisions(scope_id TEXT NOT NULL,agent_id TEXT NOT NULL,revision INTEGER NOT NULL,work_class TEXT NOT NULL,standing_revision INTEGER NOT NULL,record TEXT NOT NULL,
    PRIMARY KEY(scope_id,agent_id,revision,work_class,standing_revision)); CREATE TABLE agent_standing_receipts(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,command_id));
    ${append('agent_standings', 'DELETE')}${append('agent_standing_revisions', 'UPDATE', 'DELETE')}${append('agent_standing_receipts', 'UPDATE', 'DELETE')} PRAGMA user_version=67;`,
  [RECOVERY_CASES_LEDGER_VERSION]: `CREATE TABLE recovery_cases(scope_id TEXT NOT NULL,case_id TEXT NOT NULL,run_id TEXT NOT NULL,task_id TEXT NOT NULL,attempt_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN('open','gated','decided','applied','escalated')),revision INTEGER NOT NULL CHECK(revision>0),record TEXT NOT NULL,PRIMARY KEY(scope_id,case_id));
    CREATE INDEX recovery_cases_task ON recovery_cases(scope_id,run_id,task_id,state);
    CREATE TRIGGER recovery_cases_no_delete BEFORE DELETE ON recovery_cases BEGIN SELECT RAISE(ABORT,'RECOVERY_CASE_APPEND_ONLY'); END;
    CREATE TRIGGER recovery_cases_forward_only BEFORE UPDATE ON recovery_cases WHEN NEW.scope_id IS NOT OLD.scope_id OR NEW.case_id IS NOT OLD.case_id
      OR NEW.run_id IS NOT OLD.run_id OR NEW.task_id IS NOT OLD.task_id OR NEW.attempt_id IS NOT OLD.attempt_id OR NEW.revision IS NOT OLD.revision+1
      OR OLD.state IN('applied','escalated') BEGIN SELECT RAISE(ABORT,'RECOVERY_CASE_APPEND_ONLY'); END;
    PRAGMA user_version=66;`,
  [MEMORY_AUTOMATION_LEDGER_VERSION]: `CREATE TABLE memory_entry_support(scope_id TEXT NOT NULL,entry_id TEXT NOT NULL,support_id TEXT NOT NULL,seq INTEGER NOT NULL,record TEXT NOT NULL,
    PRIMARY KEY(scope_id,support_id),FOREIGN KEY(scope_id,entry_id) REFERENCES memory_entries(scope_id,entry_id));
    CREATE INDEX memory_entry_support_entry ON memory_entry_support(scope_id,entry_id,seq);
    CREATE TABLE memory_extraction_receipts(scope_id TEXT NOT NULL,run_id TEXT NOT NULL,task_id TEXT NOT NULL,attempt_id TEXT NOT NULL,at_ms INTEGER NOT NULL,
    proposed INTEGER NOT NULL CHECK(proposed>=0),record TEXT NOT NULL,PRIMARY KEY(scope_id,run_id,task_id,attempt_id));
    CREATE INDEX memory_extraction_receipts_window ON memory_extraction_receipts(scope_id,at_ms);
    CREATE TABLE memory_extraction_cursors(scope_id TEXT PRIMARY KEY NOT NULL,record TEXT NOT NULL);
    CREATE TABLE memory_evaluations(scope_id TEXT NOT NULL,record_id TEXT NOT NULL,entry_id TEXT NOT NULL,seq INTEGER NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,record_id));
    CREATE INDEX memory_evaluations_entry ON memory_evaluations(scope_id,entry_id,seq);
    CREATE TABLE memory_contests(scope_id TEXT NOT NULL,contest_id TEXT NOT NULL,entry_id TEXT NOT NULL,opened_at_ms INTEGER NOT NULL,record TEXT NOT NULL,resolution TEXT,
    PRIMARY KEY(scope_id,contest_id));
    CREATE INDEX memory_contests_open ON memory_contests(scope_id,entry_id) WHERE resolution IS NULL;
    CREATE INDEX memory_contests_window ON memory_contests(scope_id,opened_at_ms);
    CREATE TRIGGER memory_contests_resolve_once BEFORE UPDATE ON memory_contests WHEN OLD.resolution IS NOT NULL OR NEW.resolution IS NULL OR NEW.record IS NOT OLD.record
      OR NEW.scope_id IS NOT OLD.scope_id OR NEW.contest_id IS NOT OLD.contest_id OR NEW.entry_id IS NOT OLD.entry_id OR NEW.opened_at_ms IS NOT OLD.opened_at_ms
      BEGIN SELECT RAISE(ABORT,'MEMORY_APPEND_ONLY'); END;
    CREATE TABLE memory_purges(scope_id TEXT NOT NULL,purge_id TEXT NOT NULL,entry_id TEXT NOT NULL,content_digest TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,purge_id));
    CREATE INDEX memory_purges_digest ON memory_purges(scope_id,content_digest);
    ${memoryAppend('memory_entry_support', 'UPDATE', 'DELETE')}${memoryAppend('memory_extraction_receipts', 'UPDATE', 'DELETE')}${memoryAppend('memory_evaluations', 'UPDATE', 'DELETE')}
    ${memoryAppend('memory_purges', 'UPDATE', 'DELETE')}${memoryAppend('memory_contests', 'DELETE')}${memoryAppend('memory_extraction_cursors', 'DELETE')}
    DROP TRIGGER memory_entry_revisions_no_update;
    CREATE TRIGGER memory_entry_revisions_tombstone_only BEFORE UPDATE ON memory_entry_revisions WHEN NOT (NEW.scope_id=OLD.scope_id AND NEW.entry_id=OLD.entry_id
      AND NEW.revision=OLD.revision AND json_valid(NEW.record) AND json_valid(OLD.record) AND json_extract(NEW.record,'$.value.content.purged') IS 1
      AND json_extract(OLD.record,'$.value.content.purged') IS NOT 1) BEGIN SELECT RAISE(ABORT,'MEMORY_APPEND_ONLY'); END;
    PRAGMA user_version=65;`,
  [AGENT_CATALOG_LEDGER_VERSION]: `CREATE TABLE agent_definitions(scope_id TEXT NOT NULL,agent_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),parent_id TEXT,seq INTEGER NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,agent_id));
    CREATE TABLE agent_definition_revisions(scope_id TEXT NOT NULL,agent_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),record TEXT NOT NULL,PRIMARY KEY(scope_id,agent_id,revision));
    CREATE TABLE skill_definitions(scope_id TEXT NOT NULL,skill_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),seq INTEGER NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,skill_id));
    CREATE TABLE skill_definition_revisions(scope_id TEXT NOT NULL,skill_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),content_digest TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,skill_id,revision));
    CREATE TABLE agent_catalog_receipts(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN('agent','skill')),item_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),record TEXT NOT NULL,PRIMARY KEY(scope_id,command_id));
    CREATE INDEX agent_definitions_recent ON agent_definitions(scope_id,seq DESC); CREATE INDEX skill_definitions_recent ON skill_definitions(scope_id,seq DESC);
    ${append('agent_definitions', 'DELETE')}${append('skill_definitions', 'DELETE')}${append('agent_definition_revisions', 'UPDATE', 'DELETE')}
    ${append('skill_definition_revisions', 'UPDATE', 'DELETE')}${append('agent_catalog_receipts', 'UPDATE', 'DELETE')} PRAGMA user_version=64;`,
  [WORKER_ASSIGNMENT_LEDGER_VERSION]: 'PRAGMA user_version=62;',
  [MEMORY_JOURNAL_LEDGER_VERSION]: `CREATE TABLE memory_entries(id INTEGER PRIMARY KEY,scope_id TEXT NOT NULL,entry_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
    state TEXT NOT NULL CHECK(state IN('candidate','verified','retired')),seq INTEGER NOT NULL,record TEXT NOT NULL,UNIQUE(scope_id,entry_id));
    CREATE INDEX memory_entries_recent ON memory_entries(scope_id,seq DESC);
    CREATE TRIGGER memory_entries_no_delete BEFORE DELETE ON memory_entries BEGIN SELECT RAISE(ABORT,'MEMORY_APPEND_ONLY'); END;
    CREATE TABLE memory_entry_revisions(scope_id TEXT NOT NULL,entry_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),record TEXT NOT NULL,
    PRIMARY KEY(scope_id,entry_id,revision),FOREIGN KEY(scope_id,entry_id) REFERENCES memory_entries(scope_id,entry_id));
    CREATE TRIGGER memory_entry_revisions_no_update BEFORE UPDATE ON memory_entry_revisions BEGIN SELECT RAISE(ABORT,'MEMORY_APPEND_ONLY'); END;
    CREATE TRIGGER memory_entry_revisions_no_delete BEFORE DELETE ON memory_entry_revisions BEGIN SELECT RAISE(ABORT,'MEMORY_APPEND_ONLY'); END;
    CREATE TABLE memory_command_receipts(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,entry_id TEXT NOT NULL,revision INTEGER NOT NULL,record TEXT NOT NULL,
    PRIMARY KEY(scope_id,command_id));
    CREATE TRIGGER memory_command_receipts_no_update BEFORE UPDATE ON memory_command_receipts BEGIN SELECT RAISE(ABORT,'MEMORY_APPEND_ONLY'); END;
    CREATE TRIGGER memory_command_receipts_no_delete BEFORE DELETE ON memory_command_receipts BEGIN SELECT RAISE(ABORT,'MEMORY_APPEND_ONLY'); END;
    CREATE VIRTUAL TABLE memory_search USING fts5(text,tokenize='unicode61 remove_diacritics 2');
    PRAGMA user_version=61;`,
  // Table rebuild (primary key change); rowids are kept so "latest" stays the producer order. Downgrade = restore the pre-switch backup.
  60: `CREATE TABLE acceptance_metrics_v60(scope_id TEXT NOT NULL,producer_command_id TEXT NOT NULL,run_id TEXT NOT NULL,task_id TEXT NOT NULL,
    attempt_id TEXT NOT NULL,outcome_kind TEXT NOT NULL,record TEXT NOT NULL,superseded_by TEXT,PRIMARY KEY(scope_id,producer_command_id,outcome_kind));
    INSERT INTO acceptance_metrics_v60(rowid,scope_id,producer_command_id,run_id,task_id,attempt_id,outcome_kind,record)
      SELECT rowid,scope_id,producer_command_id,run_id,task_id,attempt_id,outcome_kind,record FROM acceptance_metrics ORDER BY rowid;
    UPDATE acceptance_metrics_v60 AS m SET superseded_by=(SELECT n.producer_command_id FROM acceptance_metrics_v60 n WHERE n.scope_id=m.scope_id AND n.run_id=m.run_id
      AND n.task_id=m.task_id AND n.attempt_id=m.attempt_id AND n.outcome_kind=m.outcome_kind AND n.rowid>m.rowid ORDER BY n.rowid LIMIT 1);
    DROP TABLE acceptance_metrics; ALTER TABLE acceptance_metrics_v60 RENAME TO acceptance_metrics;
    CREATE INDEX acceptance_metrics_attempt ON acceptance_metrics(scope_id,run_id,task_id,attempt_id,outcome_kind);
    CREATE UNIQUE INDEX acceptance_metrics_current ON acceptance_metrics(scope_id,run_id,task_id,attempt_id,outcome_kind) WHERE superseded_by IS NULL;
    PRAGMA user_version=60;`,
  [DISPATCH_FAILURE_LEDGER_VERSION]: `CREATE INDEX runs_terminal ON runs(scope_id)
      WHERE (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.state.kind') END)='terminal';
    CREATE INDEX runs_terminal_attention ON runs(scope_id)
      WHERE (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.state.kind') END)='terminal'
        AND (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.state.outcome') END) IN ('failed','incomplete');
    PRAGMA user_version=79;`,
  76: 'PRAGMA user_version=76;',
  [ATTEMPT_RESOURCE_LEDGER_VERSION]: `CREATE TABLE attempt_resource_receipts(
    scope_id TEXT NOT NULL, attempt_id TEXT NOT NULL, identity TEXT NOT NULL CHECK(json_valid(identity)),
    agent_id TEXT, agent_revision INTEGER, ended_at_ms INTEGER NOT NULL CHECK(ended_at_ms>=0),
    record TEXT NOT NULL CHECK(json_valid(record)), conflicted INTEGER NOT NULL DEFAULT 0 CHECK(conflicted IN (0,1)),
    CHECK((agent_id IS NULL AND agent_revision IS NULL) OR (agent_id IS NOT NULL AND agent_revision IS NOT NULL AND agent_revision>0)),
    PRIMARY KEY(scope_id,attempt_id), FOREIGN KEY(scope_id,attempt_id) REFERENCES dispatches(scope_id,attempt_id));
    CREATE INDEX attempt_resources_agent ON attempt_resource_receipts(scope_id,agent_id,ended_at_ms DESC,attempt_id);
    PRAGMA user_version=${ATTEMPT_RESOURCE_LEDGER_VERSION};`,
  59: 'PRAGMA user_version=59;',
  // Table rebuild (UNIQUE and CHECK change): every row is kept byte for byte with repository 'pre-v58'. Downgrade = restore the pre-switch backup.
  58: `CREATE TABLE workspace_adoptions_v58(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,repository TEXT NOT NULL,target_ref TEXT NOT NULL,
    sequence INTEGER NOT NULL CHECK(sequence>0),kind TEXT NOT NULL CHECK(kind IN('adopt','rollback')),intent TEXT NOT NULL,
    settled INTEGER NOT NULL CHECK(settled IN(0,1,2)),PRIMARY KEY(scope_id,command_id));
    INSERT INTO workspace_adoptions_v58 SELECT scope_id,command_id,'pre-v58',target_ref,sequence,kind,intent,settled FROM workspace_adoptions;
    DROP TABLE workspace_adoptions; ALTER TABLE workspace_adoptions_v58 RENAME TO workspace_adoptions;
    CREATE UNIQUE INDEX workspace_adoptions_sequence ON workspace_adoptions(repository,target_ref,sequence) WHERE settled<2; PRAGMA user_version=58;`,
  // Additive target queue: no backfill invents source custody for historical effects. Restore the pre-switch backup to roll back.
  57: `CREATE TABLE target_queue(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,target_key TEXT NOT NULL,ordinal INTEGER NOT NULL CHECK(ordinal>0),
    revision INTEGER NOT NULL CHECK(revision>=0),state TEXT NOT NULL,record TEXT NOT NULL,
    PRIMARY KEY(scope_id,command_id),UNIQUE(target_key,ordinal));
    CREATE INDEX target_queue_open ON target_queue(target_key,ordinal) WHERE state NOT IN('settled','cancelled','expired','parked');
    CREATE TABLE target_queue_events(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,revision INTEGER NOT NULL,record TEXT NOT NULL,
    PRIMARY KEY(scope_id,command_id,revision),FOREIGN KEY(scope_id,command_id) REFERENCES target_queue(scope_id,command_id));
    CREATE TRIGGER target_queue_events_no_update BEFORE UPDATE ON target_queue_events BEGIN SELECT RAISE(ABORT,'QUEUE_APPEND_ONLY'); END;
    CREATE TRIGGER target_queue_events_no_delete BEFORE DELETE ON target_queue_events BEGIN SELECT RAISE(ABORT,'QUEUE_APPEND_ONLY'); END;
    PRAGMA user_version=57;`,
  55: `CREATE TABLE model_invocation_plan_usage(scope_id TEXT NOT NULL,invocation_id TEXT NOT NULL,record TEXT NOT NULL,digest TEXT NOT NULL,
    PRIMARY KEY(scope_id,invocation_id));
    CREATE TRIGGER model_invocation_plan_usage_no_update BEFORE UPDATE ON model_invocation_plan_usage BEGIN SELECT RAISE(ABORT,'PLAN_USAGE_APPEND_ONLY'); END;
    CREATE TRIGGER model_invocation_plan_usage_no_delete BEFORE DELETE ON model_invocation_plan_usage BEGIN SELECT RAISE(ABORT,'PLAN_USAGE_APPEND_ONLY'); END;
    PRAGMA user_version=55;`,
  53: `CREATE TABLE run_proposals(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,proposal_id TEXT NOT NULL,run_id TEXT NOT NULL,
    revision INTEGER NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,command_id),UNIQUE(scope_id,proposal_id));
    CREATE TABLE run_proposal_receipts(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,revision INTEGER NOT NULL,record TEXT NOT NULL,
    PRIMARY KEY(scope_id,command_id,revision));
    CREATE TRIGGER run_proposal_receipts_no_update BEFORE UPDATE ON run_proposal_receipts BEGIN SELECT RAISE(ABORT,'RUN_PROPOSAL_APPEND_ONLY'); END;
    CREATE TRIGGER run_proposal_receipts_no_delete BEFORE DELETE ON run_proposal_receipts BEGIN SELECT RAISE(ABORT,'RUN_PROPOSAL_APPEND_ONLY'); END;
    PRAGMA user_version=53;`,
  51: `CREATE TABLE acceptance_metrics(scope_id TEXT NOT NULL, producer_command_id TEXT NOT NULL, run_id TEXT NOT NULL,
    task_id TEXT NOT NULL, attempt_id TEXT NOT NULL, outcome_kind TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY(scope_id,producer_command_id));
    CREATE INDEX acceptance_metrics_attempt ON acceptance_metrics(scope_id,run_id,task_id,attempt_id,outcome_kind); PRAGMA user_version=51;`,
  50: `CREATE INDEX model_invocation_spend_unreconciled_holds ON model_invocation_spend_reservations(scope_id,invocation_id COLLATE BINARY)
    WHERE json_extract(record,'$.disposition.state')='held' AND json_extract(record,'$.reconciliation') IS NULL;
    PRAGMA user_version=50;`,
  // 44 (execution pool hold, K5): `migrateExecutionPoolHolds` in migration-v44.ts, dispatched below like v43.
  // 43 (ledger model catalog, WORKER-CURRENCY-1): `migrateModelCatalog` in migration-v43.ts, dispatched below like v41.
  // 41 (audit events, general Core audit port): `migrateAuditEvents` in migration-v41.ts, dispatched below like v39.
  // T3 L2 CONFIG-APPROVAL: a policy `require-approval` on a config write opens a `config-change` approval. As in v40, SQLite cannot widen a
  // CHECK in place: `approvals` is rebuilt row for row (every task, tool-call and operation row and its sealed snapshot unchanged), the v40
  // indexes are recreated and config changes get their own (scope, digest) index.
  48: `CREATE TABLE approvals_v48(scope_id TEXT NOT NULL,approval_id TEXT NOT NULL,subject_kind TEXT NOT NULL CHECK(subject_kind IN('task','agent-tool-call','operation','config-change')),
    run_id TEXT,task_id TEXT,action_digest TEXT NOT NULL,revision INTEGER NOT NULL,snapshot TEXT NOT NULL,current INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(scope_id,approval_id),CHECK((subject_kind='task')=(run_id IS NOT NULL AND task_id IS NOT NULL)));
    INSERT INTO approvals_v48(scope_id,approval_id,subject_kind,run_id,task_id,action_digest,revision,snapshot,current)
      SELECT scope_id,approval_id,subject_kind,run_id,task_id,action_digest,revision,snapshot,current FROM approvals;
    DROP TABLE approvals; ALTER TABLE approvals_v48 RENAME TO approvals;
    CREATE UNIQUE INDEX approvals_current_action ON approvals(scope_id,run_id,task_id,action_digest) WHERE current=1 AND subject_kind='task';
    CREATE UNIQUE INDEX approvals_current_tool_call ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='agent-tool-call';
    CREATE UNIQUE INDEX approvals_current_operation ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='operation';
    CREATE UNIQUE INDEX approvals_current_config_change ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='config-change';
    PRAGMA user_version=48;`,
  // C12 G1: catalog operation approvals. SQLite cannot widen a CHECK in place, so `approvals` is rebuilt row for row (every task and
  // tool-call row and its sealed snapshot unchanged), the v38 indexes are recreated and operations get their own (scope, digest) index.
  40: `CREATE TABLE approvals_v40(scope_id TEXT NOT NULL,approval_id TEXT NOT NULL,subject_kind TEXT NOT NULL CHECK(subject_kind IN('task','agent-tool-call','operation')),
    run_id TEXT,task_id TEXT,action_digest TEXT NOT NULL,revision INTEGER NOT NULL,snapshot TEXT NOT NULL,current INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(scope_id,approval_id),CHECK((subject_kind='task')=(run_id IS NOT NULL AND task_id IS NOT NULL)));
    INSERT INTO approvals_v40(scope_id,approval_id,subject_kind,run_id,task_id,action_digest,revision,snapshot,current)
      SELECT scope_id,approval_id,subject_kind,run_id,task_id,action_digest,revision,snapshot,current FROM approvals;
    DROP TABLE approvals; ALTER TABLE approvals_v40 RENAME TO approvals;
    CREATE UNIQUE INDEX approvals_current_action ON approvals(scope_id,run_id,task_id,action_digest) WHERE current=1 AND subject_kind='task';
    CREATE UNIQUE INDEX approvals_current_tool_call ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='agent-tool-call';
    CREATE UNIQUE INDEX approvals_current_operation ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='operation';
    PRAGMA user_version=40;`,
  // Terminal agent turns (T-L3): one row per (scope, turn) — the durable identity a replay or reconnect meets — and one row per
  // settled tool call as an audit projection (effectful tools will reference their C11 intent from it).
  // C12: operation-keyed approvals. Task approvals keep their columns and index; agent tool calls bind (scope, action digest).
  38: `CREATE TABLE approvals_v38(scope_id TEXT NOT NULL,approval_id TEXT NOT NULL,subject_kind TEXT NOT NULL CHECK(subject_kind IN('task','agent-tool-call')),
    run_id TEXT,task_id TEXT,action_digest TEXT NOT NULL,revision INTEGER NOT NULL,snapshot TEXT NOT NULL,current INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(scope_id,approval_id),CHECK((subject_kind='task')=(run_id IS NOT NULL AND task_id IS NOT NULL)));
    INSERT INTO approvals_v38(scope_id,approval_id,subject_kind,run_id,task_id,action_digest,revision,snapshot,current)
      SELECT scope_id,approval_id,'task',run_id,task_id,action_digest,revision,snapshot,current FROM approvals;
    DROP TABLE approvals; ALTER TABLE approvals_v38 RENAME TO approvals;
    CREATE UNIQUE INDEX approvals_current_action ON approvals(scope_id,run_id,task_id,action_digest) WHERE current=1 AND subject_kind='task';
    CREATE UNIQUE INDEX approvals_current_tool_call ON approvals(scope_id,action_digest) WHERE current=1 AND subject_kind='agent-tool-call';
    PRAGMA user_version=38;`,
  37: `CREATE TABLE agent_turns(scope_id TEXT NOT NULL,turn_id TEXT NOT NULL,principal_key TEXT NOT NULL,request_digest TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('running','finished')),record TEXT NOT NULL,PRIMARY KEY(scope_id,turn_id));
    CREATE TABLE agent_turn_tool_calls(scope_id TEXT NOT NULL,turn_id TEXT NOT NULL,round INTEGER NOT NULL CHECK(round>=1),
    call_index INTEGER NOT NULL CHECK(call_index>=0),record TEXT NOT NULL,PRIMARY KEY(scope_id,turn_id,round,call_index),
    FOREIGN KEY(scope_id,turn_id) REFERENCES agent_turns(scope_id,turn_id)); PRAGMA user_version=37;`,
  // Allocation without a lifetime total (owner 2026-09-25, local terminal profile): max_calls may be NULL, meaning no lifetime cap;
  // concurrency (max_in_flight) stays mandatory. SQLite cannot drop NOT NULL in place, so the parent table and its only child
  // (allocation checkpoints, v19) are rebuilt row for row with deferred foreign keys; renaming the parent rewrites the child's
  // reference to the final name.
  36: `PRAGMA defer_foreign_keys=ON;
    CREATE TABLE model_invocation_allocations_v36(scope_id TEXT NOT NULL,allocation_id TEXT NOT NULL,
    max_calls INTEGER CHECK(max_calls IS NULL OR max_calls>0),max_in_flight INTEGER NOT NULL,lifetime_calls INTEGER NOT NULL,in_flight INTEGER NOT NULL,
    record TEXT NOT NULL,PRIMARY KEY(scope_id,allocation_id));
    INSERT INTO model_invocation_allocations_v36(scope_id,allocation_id,max_calls,max_in_flight,lifetime_calls,in_flight,record)
      SELECT scope_id,allocation_id,max_calls,max_in_flight,lifetime_calls,in_flight,record FROM model_invocation_allocations;
    CREATE TABLE model_invocation_allocation_checkpoints_v36(scope_id TEXT NOT NULL,allocation_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK(revision>=1),digest TEXT NOT NULL,PRIMARY KEY(scope_id,allocation_id),
      FOREIGN KEY(scope_id,allocation_id) REFERENCES model_invocation_allocations_v36(scope_id,allocation_id));
    INSERT INTO model_invocation_allocation_checkpoints_v36(scope_id,allocation_id,revision,digest)
      SELECT scope_id,allocation_id,revision,digest FROM model_invocation_allocation_checkpoints;
    DROP TABLE model_invocation_allocation_checkpoints;
    DROP TABLE model_invocation_allocations;
    ALTER TABLE model_invocation_allocations_v36 RENAME TO model_invocation_allocations;
    ALTER TABLE model_invocation_allocation_checkpoints_v36 RENAME TO model_invocation_allocation_checkpoints; PRAGMA user_version=36;`,
  // Sealed worker-reported event logs (B09): artifact receipt of the redacted events plus the deterministic summary.
  35: `CREATE TABLE worker_event_logs(scope_id TEXT NOT NULL,attempt_id TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,attempt_id)); PRAGMA user_version=35;`,
  // Generic effect intents (C11): one row per operation command; sequence orders intents per external target record.
  34: `CREATE TABLE effect_intents(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,target_kind TEXT NOT NULL,target_id TEXT NOT NULL,
    sequence INTEGER NOT NULL CHECK(sequence>0),idempotency_key_hash TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN('claimed','settled','unknown','refused')),
    record TEXT NOT NULL,PRIMARY KEY(scope_id,command_id),UNIQUE(scope_id,idempotency_key_hash),UNIQUE(target_kind,target_id,sequence)); PRAGMA user_version=34;`,
  // Branch adoption/rollback intents. sequence is the per-target fence; state 0 = claimed (Git effect may be pending), 1 = settled.
  33: `CREATE TABLE workspace_adoptions(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,target_ref TEXT NOT NULL,
    sequence INTEGER NOT NULL CHECK(sequence>0),kind TEXT NOT NULL CHECK(kind IN('adopt','rollback')),intent TEXT NOT NULL,
    settled INTEGER NOT NULL CHECK(settled IN(0,1)),PRIMARY KEY(scope_id,command_id),UNIQUE(target_ref,sequence)); PRAGMA user_version=33;`,
  32: `CREATE TABLE workspace_deliveries(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,
    intent TEXT NOT NULL,delivered INTEGER NOT NULL CHECK(delivered IN(0,1)),PRIMARY KEY(scope_id,command_id)); PRAGMA user_version=32;`,
  31: `CREATE TABLE approvals(scope_id TEXT NOT NULL,approval_id TEXT NOT NULL,run_id TEXT NOT NULL,
    task_id TEXT NOT NULL,action_digest TEXT NOT NULL,revision INTEGER NOT NULL,snapshot TEXT NOT NULL,current INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(scope_id,approval_id));
    CREATE UNIQUE INDEX approvals_current_action ON approvals(scope_id,run_id,task_id,action_digest) WHERE current=1;
    CREATE TABLE approval_receipts(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,operation TEXT NOT NULL,fingerprint TEXT NOT NULL,
    snapshot TEXT NOT NULL,PRIMARY KEY(scope_id,command_id));
    CREATE TABLE approval_outbox(scope_id TEXT NOT NULL,approval_id TEXT NOT NULL,revision INTEGER NOT NULL,
    snapshot TEXT NOT NULL,PRIMARY KEY(scope_id,approval_id,revision)); PRAGMA user_version=31;`,
  30: `CREATE TABLE workspace_integrations(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,intent TEXT NOT NULL,manifest TEXT,
    PRIMARY KEY(scope_id,command_id)); PRAGMA user_version=30;`,
  // Immutable host-produced workspace patch receipt in the existing dispatch record.
  29: 'PRAGMA user_version=29;',
  // Explicit named artifact selectors in task inputs and pinned supervisor bindings.
  28: 'PRAGMA user_version=28;',
  // Named output-file declarations and retained artifact references.
  27: 'PRAGMA user_version=27;',
  // Optional Task input declarations and pinned Docker read-only input bindings.
  26: 'PRAGMA user_version=26;',
  25: `CREATE TABLE run_execution_intents(scope_id TEXT NOT NULL,run_id TEXT NOT NULL,actor_id TEXT NOT NULL,
    issuer TEXT NOT NULL,subject TEXT NOT NULL,admitted_at INTEGER NOT NULL,command_id TEXT NOT NULL,
    PRIMARY KEY(scope_id,run_id), UNIQUE(scope_id,command_id));
    CREATE INDEX run_execution_intents_actor ON run_execution_intents(actor_id,issuer,subject,scope_id,run_id);
    CREATE TABLE task_evaluation_observations(scope_id TEXT NOT NULL,run_id TEXT NOT NULL,attempt_id TEXT NOT NULL,
    attempt_revision INTEGER NOT NULL CHECK(attempt_revision>0),PRIMARY KEY(scope_id,run_id,attempt_id,attempt_revision));
    INSERT INTO task_evaluation_observations
      SELECT DISTINCT scope_id,json_extract(command,'$.evaluation.identity.runId'),json_extract(command,'$.evaluation.identity.attemptId'),
      json_extract(command,'$.evaluation.attemptRevision') FROM run_receipts
      WHERE json_extract(command,'$.action')='apply-task-evaluation';
    PRAGMA user_version=25;`,
  // Partial reservation semantics: older writers/readers must not open this ledger.
  24: 'PRAGMA user_version=24;',
  23: 'PRAGMA user_version=23;',
  1: `CREATE TABLE attempts(scope_id TEXT NOT NULL, attempt_id TEXT NOT NULL, revision INTEGER NOT NULL,
    snapshot TEXT NOT NULL, PRIMARY KEY(scope_id, attempt_id));
    CREATE TABLE attempt_receipts(scope_id TEXT NOT NULL, command_id TEXT NOT NULL, command TEXT NOT NULL,
    snapshot TEXT NOT NULL, PRIMARY KEY(scope_id, command_id)); PRAGMA user_version=1;`,
  2: 'CREATE TABLE dispatches(scope_id TEXT NOT NULL, attempt_id TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY(scope_id, attempt_id)); PRAGMA user_version=2;',
  3: `CREATE TABLE runs(scope_id TEXT NOT NULL, run_id TEXT NOT NULL, revision INTEGER NOT NULL, snapshot TEXT NOT NULL, policy TEXT NOT NULL, PRIMARY KEY(scope_id,run_id));
    CREATE TABLE run_receipts(scope_id TEXT NOT NULL, command_id TEXT NOT NULL, command TEXT NOT NULL, snapshot TEXT NOT NULL, PRIMARY KEY(scope_id,command_id)); PRAGMA user_version=3;`,
  4: 'CREATE TABLE execution_pools(pool_id TEXT PRIMARY KEY NOT NULL, policy TEXT NOT NULL); PRAGMA user_version=4;',
  [CANCELLATION_DELIVERY_LEDGER_VERSION]: 'CREATE TABLE cancellation_deliveries(scope_id TEXT NOT NULL,attempt_id TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,attempt_id)); PRAGMA user_version=7;',
  9: 'CREATE TABLE run_workspace_custody(scope_id TEXT NOT NULL,run_id TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,run_id)); PRAGMA user_version=9;',
  10: `CREATE TABLE service_shutdown_commands(scope_id TEXT NOT NULL,service_id TEXT NOT NULL,command_id TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,service_id,command_id));
    CREATE TABLE service_shutdown_outcomes(scope_id TEXT NOT NULL,service_id TEXT NOT NULL,command_id TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(scope_id,service_id,command_id)); PRAGMA user_version=10;`,
  11: `CREATE TABLE installation_ownership(singleton INTEGER PRIMARY KEY NOT NULL CHECK(singleton=1),record TEXT NOT NULL); PRAGMA user_version=11;`,
  12: 'PRAGMA user_version=12;',
  13: `CREATE TABLE model_activations(scope_id TEXT NOT NULL,provider_id TEXT NOT NULL,provider_version INTEGER NOT NULL,
    model_id TEXT NOT NULL,model_version INTEGER NOT NULL,revision INTEGER NOT NULL,record TEXT NOT NULL,
    PRIMARY KEY(scope_id,provider_id,provider_version,model_id,model_version));
    CREATE TABLE model_activation_receipts(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,record TEXT NOT NULL,
    PRIMARY KEY(scope_id,command_id)); PRAGMA user_version=13;`,
  14: `CREATE TABLE model_invocation_allocations(scope_id TEXT NOT NULL,allocation_id TEXT NOT NULL,
    max_calls INTEGER NOT NULL,max_in_flight INTEGER NOT NULL,lifetime_calls INTEGER NOT NULL,in_flight INTEGER NOT NULL,
    record TEXT NOT NULL,PRIMARY KEY(scope_id,allocation_id));
    CREATE TABLE model_invocations(scope_id TEXT NOT NULL,command_id TEXT NOT NULL,invocation_id TEXT NOT NULL,allocation_id TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('claimed','responded','unknown')),record TEXT NOT NULL,
    PRIMARY KEY(scope_id,invocation_id),UNIQUE(scope_id,command_id));
    CREATE INDEX model_invocations_allocation_state ON model_invocations(scope_id,allocation_id,state);
    PRAGMA user_version=14;`,
  22: `CREATE TABLE provider_spend_audits(sequence INTEGER PRIMARY KEY AUTOINCREMENT,scope_id TEXT NOT NULL,
    budget_id TEXT NOT NULL,budget_revision INTEGER NOT NULL,command_id TEXT NOT NULL,record TEXT NOT NULL,digest TEXT NOT NULL,
    UNIQUE(scope_id,command_id));
    CREATE INDEX provider_spend_audits_budget_latest
      ON provider_spend_audits(scope_id,budget_id,budget_revision,sequence DESC);
    PRAGMA user_version=22;`,
});
export function requireLedgerVersion(db: DatabaseSync, minimum: number) {
  const version = db.prepare('PRAGMA user_version').get()?.user_version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < minimum || version > CURRENT_LEDGER_VERSION) throw new AttemptStoreError('ATTEMPT_STORE_VERSION');
  return version;
}
/** Caller owns BEGIN IMMEDIATE / rollback. Never migrate from read-only surface composition. `companyId` owns the v39 backfill:
 * the upgrading service passes its configured company; other callers get the config default, the value an unconfigured
 * installation resolves. */
export function migrateLedger(db: DatabaseSync, mode: 'allow' | 'forbid', profiles?: SupervisorProfileValidator,
  companyId: string = getConfigFieldDefault('company').id): void {
  const version = requireLedgerVersion(db, 0);
  if (mode === 'forbid' && version !== CURRENT_LEDGER_VERSION) throw new AttemptStoreError('ATTEMPT_STORE_VERSION');
  // Older custody validators inspect the current Run shape. Prove and convert old eligibility
  // before those validators, inside the same transaction; never skip their independent checks.
  if (version >= 3 && version < IMMEDIATE_ELIGIBILITY_LEDGER_VERSION) migrateImmediateEligibility(db);
  const codeSteps: Readonly<Record<number, () => void>> = {
    [EFFECT_DECLARATION_LEDGER_VERSION]: () => migrateEffectDeclaration(db), [PREVIOUS_WORK_LEDGER_VERSION]: () => migratePreviousWork(db),
    [RUN_LIST_LEDGER_VERSION]: () => { registerRunListWriter(db); migrateRunList(db); },
    [WORKER_RESTART_LEDGER_VERSION]: () => migrateWorkerRestartApprovals(db), [LOOKUP_INDEX_LEDGER_VERSION]: () => migrateLedgerIndexes(db), [CAPACITY_RESOURCE_LEDGER_VERSION]: () => migrateCapacityResources(db), [PROVIDER_SPEND_PERIOD_LEDGER_VERSION]: () => migrateProviderSpendPeriods(db), 5: () => requireLedgerV5Custody(db), 6: () => requireLedgerV6ProfileCompatibility(db, profiles),
    8: () => requireLedgerV8ExecutionRegistry(db), 15: () => migrateModelInvocationEvidence(db), 16: () => migrateModelInvocationContents(db),
    17: () => migrateModelInvocationPurge(db), 18: () => migrateModelInvocationControl(db), 19: () => migrateModelAllocationCheckpoints(db),
    20: () => migrateProviderSpend(db), 21: () => migrateProviderReportedSpend(db), [SCOPE_REGISTRY_LEDGER_VERSION]: () => migrateScopeRegistry(db, companyId),
    [AUDIT_EVENT_LEDGER_VERSION]: () => migrateAuditEvents(db), [ADOPTION_VERIFICATION_LEDGER_VERSION]: () => migrateAdoptionVerification(db),
    [MODEL_CATALOG_LEDGER_VERSION]: () => migrateModelCatalog(db), [POOL_HOLD_LEDGER_VERSION]: () => migrateExecutionPoolHolds(db),
    [RUN_PARKING_LEDGER_VERSION]: () => migrateRunParking(db), [DECISION_PORT_LEDGER_VERSION]: () => migrateDecisionPort(db),
    [POOL_CAPACITY_LEDGER_VERSION]: () => migratePoolCapacity(db), 49: () => migrateMeasuredTariffSpend(db),
    [EFFECT_PRODUCER_LEDGER_VERSION]: () => migrateEffectProducerIndex(db) };
  if (Object.keys(codeSteps).some(key => Object.hasOwn(migrations, key))) throw new AttemptStoreError('ATTEMPT_STORE_VERSION');
  for (let next = version + 1; next <= CURRENT_LEDGER_VERSION; next++) {
    if (next === 52) { migrateRunCreateApprovals(db); continue; }
    // Code-owned steps: each runs, then the version is recorded, in this one transaction.
    const step = codeSteps[next];
    if (step) { step(); db.exec(`PRAGMA user_version=${next};`); continue; }
    if (next === AUDIT_CHECKPOINT_LEDGER_VERSION) { migrateAuditCheckpoints(db); continue; }
    if (next === 54) { migrateQuotaWaits(db); continue; }
    const sql = migrations[next];
    if (!sql) throw new AttemptStoreError('ATTEMPT_STORE_VERSION');
    if (next === RUN_PROPOSAL_LEDGER_VERSION || next === MEMORY_AUTOMATION_LEDGER_VERSION || next === RECOVERY_CASES_LEDGER_VERSION || next === AGENT_STANDING_LEDGER_VERSION || next === SIGNER_KEY_LEDGER_VERSION || next === CATALOG_EVOLUTION_LEDGER_VERSION
      || next === CATALOG_SUGGESTION_LEDGER_VERSION || next === HUB_CLIENT_LEDGER_VERSION || next === ATTEMPT_RESOURCE_LEDGER_VERSION || next === DISPATCH_FAILURE_LEDGER_VERSION || next === BUILTIN_PACKAGE_LEDGER_VERSION) {
      // A previous version cannot contain proposal objects. Refuse a contradictory
      // schema; never silently adopt an existing table or bypass append-only triggers.
      try { db.exec(sql); } catch { throw new AttemptStoreError('ATTEMPT_STORE_VERSION'); }
    } else db.exec(sql);
  }
}
