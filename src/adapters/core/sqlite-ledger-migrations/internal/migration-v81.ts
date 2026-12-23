import type { DatabaseSync } from 'node:sqlite';
import { AttemptStoreError } from '#engine/index.js';

// Expand each turn once. Keep a stopped turn only until its command has a receipt.
// A pending proposal becomes uncertain only between Allow and its admission receipt.
export function migratePreviousWork(db: DatabaseSync) {
  const turns = `INSERT INTO work_turns
    SELECT t.scope_id,t.turn_id,j.value,
      (p.command_id IS NULL OR json_extract(p.record,'$.status')='accepted') FROM agent_turns t
    JOIN json_each(CASE WHEN json_valid(t.record) THEN t.record END,
      CASE WHEN json_valid(t.record) AND json_extract(t.record,'$.workIntent.schemaVersion')=1
        THEN '$.workIntent.commandId' ELSE '$.workIntent.commands' END) j
    LEFT JOIN run_proposals p ON p.scope_id=t.scope_id AND p.command_id=j.value
    WHERE (p.command_id IS NULL OR (json_extract(p.record,'$.status') NOT IN ('rejected','cancelled')
      AND json_extract(t.record,'$.outcome.finish') IS NOT 'stop'))`;
  const pending = `INSERT INTO work_pending
    SELECT p.scope_id,p.command_id FROM run_proposals p JOIN approvals a
      ON a.scope_id=p.scope_id AND a.approval_id=json_extract(p.record,'$.approval.approvalId')
    WHERE json_extract(p.record,'$.status')='pending' AND json_extract(a.snapshot,'$.decision.decision')='allow'`;
  const refresh = `DELETE FROM work_pending WHERE scope_id=NEW.scope_id AND command_id=NEW.command_id;
    ${pending} AND p.rowid=NEW.rowid;
    DELETE FROM work_turns WHERE scope_id=NEW.scope_id AND command_id=NEW.command_id
      AND (json_extract(NEW.record,'$.status') IN ('rejected','cancelled') OR EXISTS
        (SELECT 1 FROM agent_turns t WHERE t.scope_id=work_turns.scope_id AND t.turn_id=work_turns.turn_id
          AND json_extract(t.record,'$.outcome.finish')='stop'));
    UPDATE work_turns SET candidate=(json_extract(NEW.record,'$.status') IS 'accepted')
      WHERE scope_id=NEW.scope_id AND command_id=NEW.command_id;`;
  try {
    db.exec(`CREATE TABLE work_turns(scope_id TEXT,turn_id TEXT,command_id TEXT,candidate INTEGER NOT NULL,PRIMARY KEY(scope_id,turn_id,command_id)) STRICT;
      CREATE INDEX work_interrupted ON work_turns(scope_id,command_id) WHERE candidate=1;
      CREATE INDEX work_turn_command ON work_turns(scope_id,command_id);
      CREATE TABLE work_pending(scope_id TEXT,command_id TEXT,PRIMARY KEY(scope_id,command_id)) STRICT;
      CREATE TABLE work_sets(scope_id TEXT,digest TEXT,members TEXT NOT NULL,PRIMARY KEY(scope_id,digest)) STRICT;
      CREATE TABLE work_shown(scope_id TEXT,member TEXT,command_id TEXT,approval_id TEXT NOT NULL,
        PRIMARY KEY(scope_id,member,command_id)) STRICT;
      CREATE INDEX work_status ON run_proposals(scope_id,json_extract(record,'$.status'),json_extract(record,'$.reason'));
      CREATE INDEX work_summary ON run_proposals(scope_id,json_extract(record,'$.proposal.source.contribution.inputSummary'))
        WHERE json_extract(record,'$.status')='accepted';
      CREATE INDEX work_active ON runs(scope_id,list_order DESC) WHERE substr(list_v1,1,instr(list_v1,':')-1) NOT IN ('closed','failed');
      CREATE INDEX work_create ON run_receipts(scope_id,json_extract(command,'$.identity.runId')) WHERE json_valid(command)
        AND CASE WHEN json_valid(command) THEN json_extract(command,'$.action') END='create-run';
      ${turns}; ${pending};
      CREATE TRIGGER work_turn_insert AFTER INSERT ON agent_turns BEGIN ${turns} AND t.rowid=NEW.rowid; END;
      CREATE TRIGGER work_turn_update AFTER UPDATE OF record ON agent_turns BEGIN
        DELETE FROM work_turns WHERE scope_id=OLD.scope_id AND turn_id=OLD.turn_id;
        ${turns} AND t.rowid=NEW.rowid; END;
      CREATE TRIGGER work_turn_delete AFTER DELETE ON agent_turns BEGIN
        DELETE FROM work_turns WHERE scope_id=OLD.scope_id AND turn_id=OLD.turn_id; END;
      CREATE TRIGGER work_proposal_insert AFTER INSERT ON run_proposals BEGIN ${refresh} END;
      CREATE TRIGGER work_proposal_update AFTER UPDATE OF record ON run_proposals BEGIN ${refresh} END;
      CREATE TRIGGER work_allow AFTER UPDATE OF snapshot ON approvals WHEN NEW.subject_kind='run-create'
        AND json_extract(NEW.snapshot,'$.decision.decision')='allow' BEGIN
        ${pending} AND p.scope_id=NEW.scope_id AND p.command_id=json_extract(NEW.snapshot,'$.request.subject.commandId')
          AND a.approval_id=NEW.approval_id ON CONFLICT DO NOTHING;
        INSERT INTO work_shown SELECT NEW.scope_id,value,json_extract(NEW.snapshot,'$.request.subject.commandId'),NEW.approval_id
          FROM json_each(NEW.snapshot,'$.request.previousWork.shown') WHERE true ON CONFLICT DO NOTHING;
      END;`);
  } catch { throw new AttemptStoreError('ATTEMPT_STORE_VERSION'); }
}
