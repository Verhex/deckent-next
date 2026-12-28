import type { DatabaseSync } from 'node:sqlite';
import { EFFECT_OPEN_STATE_SQL } from '#adapters/core/sqlite-ledger/index.js';

/** The value of a JSON column, `NULL` where the record is not JSON. */
const field = (column: string, path: string) => `(CASE WHEN json_valid(${column}) THEN json_extract(${column},'${path}') END)`;
/** Every record a service loop, a worker or a person still has to finish. A state no list names, or a damaged record of a worker, counts as open. */
const OPEN_RECORDS = [
  // The text of the `runs_nonterminal` index: closed Runs' snapshots are never read, and the loops themselves pass over a Run without a state.
  `runs WHERE ${field('snapshot', '$.state.kind')}!='terminal'`,
  `dispatches WHERE ${field('record', '$.terminal')} IS NULL`,
  `cancellation_deliveries WHERE coalesce(${field('record', '$.state')},'') NOT IN('terminal','prevented','exhausted')`,
  `effect_intents WHERE ${EFFECT_OPEN_STATE_SQL}`,
  "target_queue WHERE state NOT IN('settled','cancelled','expired','parked')",
  "model_invocations WHERE state='claimed'",
  "agent_turns WHERE state<>'finished'",
  "recovery_cases WHERE state NOT IN('applied','escalated')",
  'workspace_integrations WHERE manifest IS NULL',
  'workspace_deliveries WHERE delivered<>1',
  'workspace_adoptions WHERE settled=0',
] as const;
const DEADLINE = `SELECT max(coalesce(${field('snapshot', '$.request.expiresAt')},9e15)) AS until FROM approvals WHERE current=1 AND ${field('snapshot', '$.status')} IS NOT 'decided'
  AND ${field('snapshot', '$.status')} IS NOT 'expired'`;

/** What one ledger connection knows without a pass: `version` moves with every commit of any other connection (`PRAGMA data_version`); `open` reads the
 * open records when asked, once a version. A waiting approval stops being work at its own expiry. */
export function ledgerActivity(db: DatabaseSync) {
  let last: { version: number; open: boolean; until: number } | undefined;
  return (now: number): Readonly<{ version: number; open: () => boolean }> => {
    const version = Number(db.prepare('PRAGMA data_version').get()!.data_version);
    return { version, open: () => {
      if (last?.version !== version) last = { version, open: OPEN_RECORDS.some(rows => db.prepare(`SELECT 1 FROM ${rows} LIMIT 1`).get() !== undefined),
        until: Number(db.prepare(DEADLINE).get()?.until ?? 0) };
      return last.open || last.until > now;
    } };
  };
}
