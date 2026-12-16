import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { readWorkerModelPin, type RunSnapshot } from '#domain/index.js';
import { runExecutionPolicySchema, RunStoreError } from '#engine/index.js';
import { decodeLedgerRunSnapshot } from './run-snapshot.js';
import { decodeStored } from './options.js';

// Facts only. In particular a ready root says nothing about current admission or access.
function listKind(run: RunSnapshot) {
  if (run.state.kind === 'terminal') return run.state.outcome === 'failed' || run.state.outcome === 'incomplete' ? 'failed' : 'closed';
  if (run.bindings.length) return 'bound';
  if (run.state.kind === 'parked') return 'parked';
  if (!run.cancelRequested && run.progress.every(task => task.phase === 'pending' && !task.unresolvedEffects && task.eligibility.kind === 'immediate')
    && !run.execution.tasks.some(task => readWorkerModelPin(task.profile.parameters))) return 'ready';
  return 'live';
}

const corrupt = () => new RunStoreError('RUN_STORE_CORRUPT');
export function decodeRunListRow(scopeId: string, runId: string, revision: unknown, raw: unknown, policy: unknown) {
  if (typeof raw !== 'string' || typeof policy !== 'string') throw corrupt();
  const snapshot = decodeLedgerRunSnapshot(raw, scopeId, runId, corrupt, run => run.revision === revision);
  const capacity = snapshot.state.kind === 'terminal' ? undefined : decodeStored(runExecutionPolicySchema, policy, corrupt).capacity;
  const kind = listKind(snapshot);
  const digest = createHash('sha256').update(JSON.stringify([1, kind, scopeId, runId, revision, raw, policy])).digest('hex');
  return { snapshot, capacity, stamp: kind + ':' + digest };
}

// Only SQL writers and migration need this pure function. A foreign connection cannot
// commit a write with stale list facts. Preserve unreadable historical bytes in place.
export function registerRunListWriter(db: DatabaseSync) {
  db.function('deckent_run_list_v1', { useBigIntArguments: true }, (scope, id, revision, snapshot, policy) => {
    if (typeof scope !== 'string' || typeof id !== 'string' || typeof revision !== 'bigint') return '!:';
    try { return decodeRunListRow(scope, id, Number(revision), snapshot, policy).stamp; }
    catch (error) { if (error instanceof RunStoreError) return '!:'; throw error; }
  });
}
