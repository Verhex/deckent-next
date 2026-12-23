import type { DatabaseSync } from 'node:sqlite';
import { ApprovalError } from '#domain/index.js';
import { workMember, brainRunId, isRunIntent, type PreviousWork, type RunProposalEnvelope } from '#engine/index.js';
import { ERROR_CODES, ErrorRegistry, isUnconfirmedAdmission } from '#platform/index.js';
import { decodeLedgerRunSnapshot, isTurnLive } from '#adapters/core/sqlite-ledger/index.js';

const uncertainReasons = JSON.stringify(ERROR_CODES.filter(isUnconfirmedAdmission));

// A missing receipt alone cannot establish absence if the other atomic writes disagree.
export function hasRunEvidence(db: DatabaseSync, scope: string, command: string, runId: string) {
  return !!db.prepare(`SELECT 1 FROM run_receipts WHERE scope_id=? AND command_id=?
    UNION ALL SELECT 1 FROM run_execution_intents WHERE scope_id=? AND command_id=?
    UNION ALL SELECT 1 FROM runs WHERE scope_id=? AND run_id=? LIMIT 1`).get(scope, command, scope, command, scope, runId);
}

// Only unresolved or non-normal turn commands, never all the turns of a scope.
function interrupted(db: DatabaseSync, scope: string, command: string) {
  return db.prepare(`SELECT w.command_id AS id,w.turn_id,t.state,p.run_id,p.revision
    FROM work_turns w INDEXED BY work_interrupted CROSS JOIN agent_turns t ON t.scope_id=w.scope_id AND t.turn_id=w.turn_id
    LEFT JOIN run_proposals p ON p.scope_id=w.scope_id AND p.command_id=w.command_id
    WHERE w.candidate=1 AND w.scope_id=? AND w.command_id<>? `).iterate(scope, command);
}

// Separate indexed ranges avoid walking all accepted jobs or unanswered cards.
function candidates(db: DatabaseSync, scope: string, summary?: string) {
  return db.prepare(`SELECT w.command_id,p.run_id,p.revision,w.approval_id,w.decision_id
    FROM work_pending w CROSS JOIN run_proposals p USING(scope_id,command_id) WHERE w.scope_id=?
    UNION ALL SELECT command_id,run_id,revision,NULL,NULL FROM run_proposals INDEXED BY work_status WHERE scope_id=? AND json_extract(record,'$.status')='recorded'
    UNION ALL SELECT command_id,run_id,revision,NULL,NULL FROM run_proposals INDEXED BY work_status WHERE scope_id=? AND json_extract(record,'$.status')='rejected'
      AND json_extract(record,'$.reason') IN (SELECT value FROM json_each(?))
    UNION ALL SELECT command_id,run_id,revision,NULL,NULL FROM run_proposals INDEXED BY work_summary WHERE scope_id=? AND json_extract(record,'$.status')='accepted'
      AND json_extract(record,'$.proposal.source.contribution.inputSummary')=?`).iterate(scope, scope, scope, uncertainReasons, scope, summary || null);
}

export function previousWork(db: DatabaseSync, scope: string, command: string,
  read: (db: DatabaseSync, scope: string, id: string) => RunProposalEnvelope | null, summary?: string, path = '',
  seen?: (member: string) => boolean): PreviousWork[] {
  const found: PreviousWork[] = [], checked = new Set([command]);
  const add = (id: string, runId: string, occurrence: PreviousWork['occurrence'], info = false) => {
    if (checked.has(id)) return;
    checked.add(id);
    const identity = { commandId: id, runId, occurrence };
    if (!info && seen?.(workMember(scope, identity))) return;
    const previous = read(db, scope, id);
    if (previous && isRunIntent(previous)) return;
    if (previous?.status === 'accepted' || info) {
      const row = db.prepare('SELECT snapshot,revision FROM runs WHERE scope_id=? AND run_id=?').get(scope, runId);
      const { state } = decodeLedgerRunSnapshot(row?.snapshot, scope, runId, undefined, run => run.revision === row?.revision);
      found.push({ ...identity, status: state.kind === 'terminal' ? 'accepted' : state.kind,
        ...(!previous && { direct: true }), ...(info && { informational: true }) });
    } else if (!previous || previous.status === 'recorded' || previous.status === 'pending' || isUnconfirmedAdmission(previous.reason ?? '')) {
      const unlinked = previous?.status === 'recorded' && !hasRunEvidence(db, scope, id, runId);
      found.push({ ...identity, status: 'unknown', ...(unlinked && { unlinked: true }) });
    }
  };
  try {
    for (const turn of interrupted(db, scope, command)) {
      const turnId = String(turn.turn_id), id = String(turn.id);
      if (turn.run_id && turn.state === 'running' && isTurnLive(path, scope, turnId)
        && !db.prepare('SELECT 1 FROM work_turns WHERE scope_id=? AND turn_id=? AND command_id=?').get(scope, turnId, command)) continue;
      add(id, turn.run_id ? String(turn.run_id) : brainRunId({ scopeId: scope, commandId: id }),
        ['turn', turnId, turn.revision === null ? 'intent' : Number(turn.revision)]);
    }
    for (const row of candidates(db, scope, summary)) add(String(row.command_id), String(row.run_id), row.approval_id
      ? ['decision', String(row.approval_id), String(row.decision_id)] : ['proposal', Number(row.revision)]);
    const active = db.prepare(`SELECT run_id FROM runs INDEXED BY work_active WHERE scope_id=? AND substr(list_v1,1,instr(list_v1,':')-1)
      NOT IN ('closed','failed') ORDER BY list_order DESC LIMIT 1`).get(scope);
    if (active) {
      // New admissions have an indexed execution intent. Older jobs have only the creation receipt.
      const receipt = db.prepare('SELECT command_id FROM run_execution_intents WHERE scope_id=? AND run_id=?').get(scope, active.run_id!)
        ?? db.prepare(`SELECT command_id FROM run_receipts INDEXED BY work_create WHERE scope_id=? AND json_valid(command) AND CASE WHEN json_valid(command) THEN json_extract(command,'$.action') END='create-run'
        AND json_extract(command,'$.identity.runId')=? ORDER BY rowid DESC LIMIT 1`).get(scope, active.run_id!);
      if (!receipt) throw ErrorRegistry.createError('RUN_STORE_CORRUPT');
      if (receipt.command_id !== command) add(String(receipt.command_id), String(active.run_id), [], true);
    }
    return found;
  } catch (error) {
    if (error instanceof ApprovalError) throw error;
    throw ErrorRegistry.createError('RUN_PROPOSAL_STORE_UNAVAILABLE');
  }
}
