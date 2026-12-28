import type { DatabaseSync } from 'node:sqlite';
import { EFFECT_OPEN_STATE_SQL } from '#adapters/core/sqlite-ledger/index.js';

/** The value of a JSON column, `NULL` where the record is not JSON. */
const field = (column: string, path: string) => `(CASE WHEN json_valid(${column}) THEN json_extract(${column},'${path}') END)`;
/** A Run whose cancelled worker is proven gone, its slot freed and only its outcome unknown (domain `runAwaitsOutcomeDecision`): it waits for a person, no process
 * and no deadline is left. Anything else about it, or a field that is missing, keeps it open. */
const awaitsPerson = (snapshot: string) => `coalesce((SELECT ${field(snapshot, '$.state.kind')}='running' AND ${field(snapshot, '$.cancelRequested')}=1 AND count(*)>0
  AND count(*)=sum(CASE json_extract(t.value,'$.phase') WHEN 'reconciling' THEN json_extract(t.value,'$.workerCustody.state')='released' WHEN 'accepted' THEN 1 WHEN 'failed' THEN 1 WHEN 'cancelled' THEN 1 WHEN 'skipped' THEN 1 ELSE 0 END)
  AND sum(json_extract(t.value,'$.phase')='reconciling')>0 AND count(coalesce(json_extract(t.value,'$.unreconciledExitDeadline'),json_extract(t.value,'$.decision.deadline')))=0
  FROM json_each(CASE WHEN json_valid(${snapshot}) THEN ${snapshot} ELSE '{}' END,'$.progress') t),0)`;
/** Every record a service loop, a worker or a person still has to finish. A state no list names, or a damaged record of a worker, counts as open. */
const OPEN_RECORDS = [
  // The text of the `runs_nonterminal` index: closed Runs' snapshots are never read, and the loops themselves pass over a Run without a state.
  `runs WHERE ${field('snapshot', '$.state.kind')}!='terminal' AND NOT ${awaitsPerson('snapshot')}`,
  `dispatches d WHERE ${field('record', '$.terminal')} IS NULL AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.scope_id=d.scope_id AND r.run_id=${field('d.record', '$.request.identity.runId')}
    AND ${awaitsPerson('r.snapshot')})`,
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
 * open records when asked, once a version. A waiting approval stops being work once a pass began after its own expiry. */
export function ledgerActivity(db: DatabaseSync) {
  let last: { version: number; open: boolean; until: number } | undefined;
  return (): Readonly<{ version: number; open: (since: number) => boolean }> => {
    const version = Number(db.prepare('PRAGMA data_version').get()!.data_version);
    return { version, open: since => {
      if (last?.version !== version) last = { version, open: OPEN_RECORDS.some(rows => db.prepare(`SELECT 1 FROM ${rows} LIMIT 1`).get() !== undefined),
        until: Number(db.prepare(DEADLINE).get()?.until ?? 0) };
      return last.open || last.until > since;
    } };
  };
}
