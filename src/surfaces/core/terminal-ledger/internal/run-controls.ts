import { isModelCapacityRefusal } from '#surfaces/core/recovery-text/index.js';
import { runHoldsSlot } from '#domain/index.js';
import type { RunView } from '#engine/index.js';
import { shortId, t, type Locale } from '#platform/index.js';
import type { RunControlAction, WorklineLedgerPorts } from './workline-ledger.js';

export function runPoolState(run: RunView) {
  if (runHoldsSlot(run)) return 'occupied';
  if (!run.cancellationRequested && run.pool?.waiting?.some(row => row.reason.code === 'waiting-pool-slot')) return 'waiting';
  return 'idle';
}

export function holdResultText(run: RunView | null | undefined, params: { run: string; command: string; revision: number | string; state: string }, locale: Locale) {
  return run?.state.kind === 'parked' && !runHoldsSlot(run)
    ? t('terminal.runControl.result.holdIdle', params, locale) : t('terminal.runControl.result.hold', params, locale);
}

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
/** What may keep a new model call or worker from a free place, as far as this person may see (the refusal does not say which limit was met): the Runs whose
 * tasks still hold one, each with doctor's own step.
 * Every Run is read through the person's own authorized inspection, so one they may not see is never named; none visible: only that, without an id. */
export async function capacityHolderLines(ports: Pick<WorklineLedgerPorts, 'listRunIds' | 'inspectRun'>, locale: Locale, refusal?: { error: unknown }): Promise<string[]> {
  if (refusal && !isModelCapacityRefusal(refusal.error)) return [];
  const holders: RunView[] = [];
  for (const id of await ports.listRunIds?.('unfinished').catch(() => []) ?? []) {
    const run = await ports.inspectRun(id).catch(() => null);
    // Doctor's own rule for a held slot (cli-observe `slotHolders`), task by task.
    if (run && run.state?.kind !== 'terminal' && runHoldsSlot(run)) holders.push(run);
  }
  if (!holders.length) return [t('run.capacity.holderUnseen', {}, locale)];
  return [t('run.capacity.holders', { count: holders.length }, locale), ...holders.slice(0, CAPACITY_HOLDERS_SHOWN)
    .map(run => t('run.capacity.holder', { scope: run.scopeId, label: shortId(run.runId), run: run.runId }, locale)),
    ...(holders.length > CAPACITY_HOLDERS_SHOWN ? [t('run.capacity.more', { count: holders.length - CAPACITY_HOLDERS_SHOWN }, locale)] : [])];
}
const CAPACITY_HOLDERS_SHOWN = 3;
/** 246a: a Run whose attempt slot the person's cancel freed on a machine proof: its outcome stays unknown. Display only. */
export const runReleasedUnknownAttempt = (run: RunView): boolean => run.state?.kind !== 'terminal' && (run.tasks ?? []).some(task => task.custodyDisposition === 'released');
