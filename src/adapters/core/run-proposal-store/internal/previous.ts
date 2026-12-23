import type { DatabaseSync } from 'node:sqlite';
import { agentTurnWorkIntentSchema, brainRunId, isRunIntent, type PreviousWork, type RunProposalEnvelope } from '#engine/index.js';
import { ERROR_CODES, ErrorRegistry, isUnconfirmedAdmission } from '#platform/index.js';
import { decodeLedgerRunSnapshot, isTurnLive } from '#adapters/core/sqlite-ledger/index.js';

const uncertainReasons = JSON.stringify(ERROR_CODES.filter(isUnconfirmedAdmission));

// Only unresolved or non-normal turn commands, never all the turns of a scope.
function interrupted(db: DatabaseSync, scope: string, command: string) {
  return db.prepare(`SELECT w.command_id AS id,w.turn_id,t.state,json_extract(t.record,'$.workIntent') AS intent,
    json_extract(t.record,'$.outcome.finish') AS finish,json_extract(p.record,'$.status') AS status
    FROM work_turns w INDEXED BY work_interrupted CROSS JOIN agent_turns t ON t.scope_id=w.scope_id AND t.turn_id=w.turn_id
    LEFT JOIN run_proposals p ON p.scope_id=w.scope_id AND p.command_id=w.command_id
    WHERE w.candidate=1 AND w.scope_id=? AND w.command_id<>? AND (p.command_id IS NULL OR json_extract(p.record,'$.status')='accepted')`).iterate(scope, command);
}

// Separate indexed ranges avoid walking all accepted jobs or unanswered cards.
function candidates(db: DatabaseSync, scope: string, summary?: string) {
  return db.prepare(`SELECT command_id FROM work_pending WHERE scope_id=?
    UNION ALL SELECT command_id FROM run_proposals INDEXED BY work_status WHERE scope_id=? AND json_extract(record,'$.status')='recorded'
    UNION ALL SELECT command_id FROM run_proposals INDEXED BY work_status WHERE scope_id=? AND json_extract(record,'$.status')='rejected'
      AND json_extract(record,'$.reason') IN (SELECT value FROM json_each(?))
    UNION ALL SELECT command_id FROM run_proposals INDEXED BY work_summary WHERE scope_id=? AND json_extract(record,'$.status')='accepted'
      AND json_extract(record,'$.proposal.source.contribution.inputSummary')=?`).iterate(scope, scope, scope, uncertainReasons, scope, summary || null);
}

export function previousWork(db: DatabaseSync, scope: string, command: string,
  read: (db: DatabaseSync, scope: string, id: string) => RunProposalEnvelope | null, summary?: string, path = ''): PreviousWork[] {
  const found = new Map<string, PreviousWork>();
  const add = (id: string, directRun?: string) => {
    if (id === command || found.has(id)) return;
    const previous = read(db, scope, id);
    if (previous && isRunIntent(previous)) return;
    const runId = previous?.proposal.runId ?? directRun ?? brainRunId({ scopeId: scope, commandId: id });
    if (previous?.status === 'accepted' || directRun) {
      const row = db.prepare('SELECT snapshot,revision FROM runs WHERE scope_id=? AND run_id=?').get(scope, runId);
      const { state } = decodeLedgerRunSnapshot(row?.snapshot, scope, runId, undefined, run => run.revision === row?.revision);
      found.set(id, { commandId: id, runId, status: state.kind === 'terminal' ? 'accepted' : state.kind,
        ...(!previous && { direct: true }), ...(directRun && { informational: true }) });
    } else if (!previous || previous.status === 'recorded' || previous.status === 'pending' || isUnconfirmedAdmission(previous.reason ?? '')) {
      found.set(id, { commandId: id, runId, status: 'unknown' });
    }
  };
  try {
    for (const turn of interrupted(db, scope, command)) {
      const intent = agentTurnWorkIntentSchema.parse(JSON.parse(String(turn.intent)));
      if (turn.status === 'accepted' && turn.state === 'running' && turn.finish === null
        && isTurnLive(path, scope, String(turn.turn_id)) && !(intent.schemaVersion === 2 && intent.commands.includes(command))) continue;
      add(String(turn.id));
    }
    for (const row of candidates(db, scope, summary)) add(String(row.command_id));
    const active = db.prepare(`SELECT run_id FROM runs INDEXED BY work_active WHERE scope_id=? AND substr(list_v1,1,instr(list_v1,':')-1)
      NOT IN ('closed','failed') ORDER BY list_order DESC LIMIT 1`).get(scope);
    if (active) {
      // New admissions have an indexed execution intent. Older jobs have only the creation receipt.
      const receipt = db.prepare('SELECT command_id FROM run_execution_intents WHERE scope_id=? AND run_id=?').get(scope, active.run_id!)
        ?? db.prepare(`SELECT command_id FROM run_receipts INDEXED BY work_create WHERE scope_id=? AND json_valid(command) AND CASE WHEN json_valid(command) THEN json_extract(command,'$.action') END='create-run'
        AND json_extract(command,'$.identity.runId')=? ORDER BY rowid DESC LIMIT 1`).get(scope, active.run_id!);
      if (!receipt) throw ErrorRegistry.createError('RUN_STORE_CORRUPT');
      if (receipt.command_id !== command) add(String(receipt.command_id), String(active.run_id));
    }
    return [...found.values()];
  } catch {
    throw ErrorRegistry.createError('RUN_PROPOSAL_STORE_UNAVAILABLE');
  }
}
