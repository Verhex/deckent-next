import type { DatabaseSync } from 'node:sqlite';
import { agentTurnWorkIntentSchema, brainRunId, isRunIntent, type PreviousWork, type RunProposalEnvelope } from '#engine/index.js';
import { ERROR_CODES, ErrorRegistry, isUnconfirmedAdmission } from '#platform/index.js';
import { decodeLedgerRunSnapshot } from '#adapters/core/sqlite-ledger/index.js';

const uncertainReasons = JSON.stringify(ERROR_CODES.filter(isUnconfirmedAdmission));

// v1 stores a scalar, v2 an array. A later, ordinary job cannot hide an older interrupted turn.
function interrupted(db: DatabaseSync, scope: string, command: string) {
  return db.prepare(`SELECT json_extract(t.record,'$.workIntent') AS intent, j.value AS id
    FROM agent_turns t JOIN json_each(t.record,
      CASE WHEN json_extract(t.record,'$.workIntent.schemaVersion')=1 THEN '$.workIntent.commandId' ELSE '$.workIntent.commands' END) j
    LEFT JOIN run_proposals p ON p.scope_id=t.scope_id AND p.command_id=j.value
    WHERE t.scope_id=? AND j.value<>? AND (p.command_id IS NULL OR (json_extract(p.record,'$.status')='accepted'
      AND json_extract(t.record,'$.outcome.finish') IN ('error','cancelled','length')))
    ORDER BY t.rowid DESC,j.key DESC`).iterate(scope, command);
}

// An unanswered card alone is not evidence of a lost admission. Compare only recorded, nonempty input summaries.
function candidates(db: DatabaseSync, scope: string, command: string, summary?: string) {
  return db.prepare(`SELECT p.command_id FROM run_proposals p LEFT JOIN approvals a
    ON a.scope_id=p.scope_id AND a.approval_id=json_extract(p.record,'$.approval.approvalId')
    WHERE p.scope_id=? AND p.command_id<>? AND (json_extract(p.record,'$.status')='recorded'
    OR (json_extract(p.record,'$.status')='pending' AND json_extract(a.snapshot,'$.decision.decision')='allow')
    OR (json_extract(p.record,'$.status')='rejected' AND json_extract(p.record,'$.reason') IN (SELECT value FROM json_each(?)))
    OR (json_extract(p.record,'$.status')='accepted' AND json_extract(p.record,'$.proposal.source.contribution.inputSummary')=?))
    ORDER BY p.rowid DESC`).iterate(scope, command, uncertainReasons, summary || null);
}

export function previousWork(db: DatabaseSync, scope: string, command: string,
  read: (db: DatabaseSync, scope: string, id: string) => RunProposalEnvelope | null, summary?: string): PreviousWork[] {
  const found = new Map<string, PreviousWork>();
  const add = (id: string, directRun?: string) => {
    if (found.has(id)) return;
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
      agentTurnWorkIntentSchema.parse(JSON.parse(String(turn.intent)));
      add(String(turn.id));
    }
    for (const row of candidates(db, scope, command, summary)) add(String(row.command_id));
    const active = db.prepare(`SELECT run_id FROM runs WHERE scope_id=? AND substr(list_v1,1,instr(list_v1,':')-1)
      NOT IN ('closed','failed') ORDER BY list_order DESC LIMIT 1`).get(scope);
    if (active) {
      // New admissions have an indexed execution intent. Older jobs have only the creation receipt.
      const receipt = db.prepare('SELECT command_id FROM run_execution_intents WHERE scope_id=? AND run_id=?').get(scope, active.run_id!)
        ?? db.prepare(`SELECT command_id FROM run_receipts WHERE scope_id=? AND json_extract(command,'$.action')='create-run'
        AND json_extract(command,'$.identity.runId')=? ORDER BY rowid DESC LIMIT 1`).get(scope, active.run_id!);
      if (!receipt) throw ErrorRegistry.createError('RUN_STORE_CORRUPT');
      if (receipt.command_id !== command) add(String(receipt.command_id), String(active.run_id));
    }
    return [...found.values()];
  } catch {
    throw ErrorRegistry.createError('RUN_PROPOSAL_STORE_UNAVAILABLE');
  }
}
