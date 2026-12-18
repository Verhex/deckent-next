import type { RunView } from '#engine/index.js';
import type { RunControlAction } from './workline-ledger.js';

/** Display only; the service rechecks state and policy at the confirmed revision. */
export function runControlActions(run: RunView): readonly RunControlAction[] {
  if (run.state.kind === 'terminal' || run.cancellationRequested) return [];
  if (run.state.kind !== 'parked') return ['hold'];
  const restart = run.state.reason === 'worker-approval-expired' && run.workerApprovalWaits?.find(w => w.status === 'awaiting-decision');
  const held = run.state.reason === 'operator-hold' || run.state.operatorHold !== undefined;
  return [...(held ? [] : ['hold' as const]), ...(held || restart && !restart.blocked && !restart.renewalId || run.state.reason === 'progression-failed' || run.state.reason === 'environment-not-ready' ? ['resume' as const] : []), 'close'];
}
/** L3: a Run parked because a dependency failed cannot continue; closing it does not establish that retrying is safe. */
export const runNeedsClose = (run: RunView): boolean => run.state.kind === 'parked' && run.state.reason === 'dependency-failed' && !run.cancellationRequested;
/** B3: a Run parked after a progression failure with a dispatch for an active task and a counted slot: the attempt's outcome is unknown and it
 * keeps a pool slot; 246a: only the person's cancel frees it, on a machine proof (an older Run without one keeps it, after a cancel too). Display only. */
export const runHoldsUnknownAttempt = (run: RunView): boolean => run.state.kind === 'parked' && run.state.reason === 'progression-failed'
  && run.pool?.activeDispatch === true && run.tasks.some(task => task.phase === 'active') && (run.pool?.occupancy?.execution ?? 0) > 0;
/** 246a: a Run whose attempt slot the person's cancel freed on a machine proof: its outcome stays unknown. Display only. */
export const runReleasedUnknownAttempt = (run: RunView): boolean => run.state?.kind !== 'terminal' && (run.tasks ?? []).some(task => task.custodyDisposition === 'released');
