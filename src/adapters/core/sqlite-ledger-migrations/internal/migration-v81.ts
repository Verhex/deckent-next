import type { DatabaseSync } from 'node:sqlite';
import { agentTurnWorkCommand, AttemptStoreError } from '#engine/index.js';

// A partial or contradictory close cannot clear an interrupted command.
const normal = `t.state='finished' AND json_type(t.record,'$.finishedAtMs') IS 'integer'
  AND json_extract(t.record,'$.outcome.finish') IS 'stop'`;

// v80 did not write workIntent. A reopened running turn may still receive its finish after upgrade.
function indexLegacyCalls(db: DatabaseSync) {
  const insert = db.prepare(`INSERT INTO work_turns
    SELECT ?,?,?,p.command_id IS NULL OR json_extract(p.record,'$.status')='accepted',1
    FROM (SELECT 1) LEFT JOIN run_proposals p ON p.scope_id=? AND p.command_id=?
    WHERE p.command_id IS NULL OR (?=0 AND json_extract(p.record,'$.status') NOT IN ('rejected','cancelled')) ON CONFLICT DO NOTHING`);
  for (const row of db.prepare(`SELECT c.scope_id,c.turn_id,json_extract(c.record,'$.callId') AS call,
    CASE WHEN ${normal} AND json_extract(c.record,'$.status')!='cancelled' THEN 1 ELSE 0 END AS normal FROM agent_turn_tool_calls c JOIN agent_turns t USING(scope_id,turn_id)
    WHERE CASE WHEN json_valid(c.record) AND json_valid(t.record) THEN json_extract(c.record,'$.tool')='propose_work'
      AND json_extract(c.record,'$.status') IN ('ok','error','cancelled') AND json_extract(t.record,'$.workIntent') IS NULL END`).iterate()) {
    const command = agentTurnWorkCommand(String(row.scope_id), String(row.turn_id), String(row.call));
    insert.run(row.scope_id!, row.turn_id!, command, row.scope_id!, command, row.normal!);
  }
}

export function migratePreviousWork(db: DatabaseSync) {
  const commands = (row: 't' | 'NEW') => `json_each(CASE WHEN json_valid(${row}.record) THEN ${row}.record END,
    CASE WHEN json_valid(${row}.record) AND json_extract(${row}.record,'$.workIntent.schemaVersion')=1
      THEN '$.workIntent.commandId' ELSE '$.workIntent.commands' END)`;
  const turns = `INSERT INTO work_turns
    SELECT t.scope_id,t.turn_id,j.value,
      (p.command_id IS NULL OR json_extract(p.record,'$.status')='accepted'),0 FROM agent_turns t
    JOIN ${commands('t')} j
    LEFT JOIN run_proposals p ON p.scope_id=t.scope_id AND p.command_id=j.value
    WHERE (p.command_id IS NULL OR (json_extract(p.record,'$.status') NOT IN ('rejected','cancelled')
      AND NOT (${normal})))`;
  // The current card is authoritative even if the proposal still points at its predecessor.
  const pending = `INSERT INTO work_pending
    SELECT p.scope_id,p.command_id,a.approval_id,json_extract(a.snapshot,'$.decision.commandId')
    FROM approvals a JOIN run_proposals p ON a.scope_id=p.scope_id AND p.command_id=json_extract(a.snapshot,'$.request.subject.commandId')
    WHERE a.subject_kind='run-create' AND a.current=1 AND json_extract(a.snapshot,'$.decision.decision')='allow'
      AND json_extract(p.record,'$.status') IN ('recorded','pending')`;
  // A scope revision is a change detector only. It cannot acknowledge or authorize work.
  const bump = `INSERT INTO work_revision VALUES(NEW.scope_id,1)
    ON CONFLICT(scope_id) DO UPDATE SET revision=revision+1;`;
  // Proposals precede their cards. Linking one cannot create or consume its decision.
  const refresh = `${bump}
    DELETE FROM work_pending WHERE scope_id=NEW.scope_id AND command_id=NEW.command_id
      AND json_extract(NEW.record,'$.status') NOT IN ('recorded','pending');
    DELETE FROM work_turns WHERE scope_id=NEW.scope_id AND command_id=NEW.command_id
      AND (json_extract(NEW.record,'$.status') IN ('rejected','cancelled') OR EXISTS
        (SELECT 1 FROM agent_turns t WHERE t.scope_id=work_turns.scope_id AND t.turn_id=work_turns.turn_id
          AND ${normal} AND CASE WHEN work_turns.legacy=1 THEN NOT EXISTS (
            SELECT 1 FROM agent_turn_tool_calls c WHERE c.scope_id=t.scope_id AND c.turn_id=t.turn_id
              AND json_extract(c.record,'$.tool')='propose_work' AND json_extract(c.record,'$.status')='cancelled')
          ELSE work_turns.command_id IN (SELECT value FROM ${commands('t')}) END));
    UPDATE work_turns SET candidate=(json_extract(NEW.record,'$.status') IS 'accepted')
      WHERE scope_id=NEW.scope_id AND command_id=NEW.command_id;`;
  try {
    db.exec(`CREATE TABLE work_turns(scope_id TEXT,turn_id TEXT,command_id TEXT,candidate INTEGER NOT NULL,legacy INTEGER NOT NULL,PRIMARY KEY(scope_id,turn_id,command_id)) STRICT;
      CREATE INDEX work_interrupted ON work_turns(scope_id,command_id) WHERE candidate=1;
      CREATE INDEX work_turn_command ON work_turns(scope_id,command_id);
      CREATE TABLE work_pending(scope_id TEXT,command_id TEXT,approval_id TEXT NOT NULL,decision_id TEXT NOT NULL,PRIMARY KEY(scope_id,command_id)) STRICT;
      CREATE TABLE work_revision(scope_id TEXT PRIMARY KEY,revision INTEGER NOT NULL) STRICT;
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
      CREATE TRIGGER work_turn_insert AFTER INSERT ON agent_turns
        WHEN CASE WHEN json_valid(NEW.record) THEN json_extract(NEW.record,'$.workIntent') IS NOT NULL END BEGIN ${bump} ${turns} AND t.rowid=NEW.rowid; END;
      CREATE TRIGGER work_turn_update AFTER UPDATE OF record,state ON agent_turns
        WHEN EXISTS (SELECT 1 FROM work_turns WHERE scope_id=NEW.scope_id AND turn_id=NEW.turn_id)
          OR CASE WHEN json_valid(NEW.record) THEN json_extract(NEW.record,'$.workIntent') IS NOT NULL END BEGIN
        ${bump}
        -- Reindex commands still present. A missing or accepted proposal cannot prove refusal.
        DELETE FROM work_turns WHERE scope_id=OLD.scope_id AND turn_id=OLD.turn_id AND legacy=0
          AND (candidate=0 OR command_id IN (SELECT value FROM ${commands('NEW')}));
        ${turns} AND t.rowid=NEW.rowid; END;
      CREATE TRIGGER work_turn_delete BEFORE DELETE ON agent_turns
        WHEN EXISTS (SELECT 1 FROM work_turns WHERE scope_id=OLD.scope_id AND turn_id=OLD.turn_id)
        BEGIN SELECT RAISE(ABORT,'indexed work requires its turn'); END;
      CREATE TRIGGER work_proposal_insert AFTER INSERT ON run_proposals BEGIN ${refresh} END;
      CREATE TRIGGER work_proposal_update AFTER UPDATE OF record ON run_proposals BEGIN ${refresh} END;
      CREATE TRIGGER work_allow AFTER UPDATE OF snapshot,current ON approvals WHEN NEW.subject_kind='run-create'
        AND json_extract(NEW.snapshot,'$.decision.decision')='allow' BEGIN
        ${bump}
        DELETE FROM work_pending WHERE scope_id=NEW.scope_id AND command_id=json_extract(NEW.snapshot,'$.request.subject.commandId');
        ${pending} AND a.rowid=NEW.rowid;
        INSERT INTO work_shown SELECT NEW.scope_id,value,json_extract(NEW.snapshot,'$.request.subject.commandId'),NEW.approval_id
          FROM json_each(NEW.snapshot,'$.request.previousWork.shown') WHERE true ON CONFLICT DO NOTHING;
      END;`);
    indexLegacyCalls(db);
  } catch { throw new AttemptStoreError('ATTEMPT_STORE_VERSION'); }
}
