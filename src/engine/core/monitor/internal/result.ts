import type { ResultBrief, RunView } from '#engine/core/runs/index.js';
import type { MonitorRun, MonitorDeliveryState } from './contract.js';
import type { MonitorLedgerRun } from './evidence.js';

type Receipt = NonNullable<MonitorLedgerRun['deliveryReceipts']>[number];
export type DeliveryStatus = NonNullable<RunView['deliveryStatus']>;
/** Recompute the furthest visible step after authorization; a hidden later receipt never controls the summary. */
export function aggregateDelivery(receipts: readonly Receipt[]): ResultBrief['runDelivery'] {
  const rank = (state: MonitorDeliveryState) => state === 'rolled-back' ? 2 : state === 'rolling-back' ? 5 : ['integrating', 'integrated'].includes(state) ? 1 : ['delivering', 'delivered'].includes(state) ? 3 : 4;
  let latest: Receipt | undefined;
  for (const value of receipts) if (!value.superseded && (!latest || rank(value.receipt.state) >= rank(latest.receipt.state))) latest = value;
  return latest ? Object.freeze({ ...latest.receipt, receipts: Object.freeze(receipts.map(value => value.receipt)) }) : null;
}

const settled = new Set(['delivered', 'adopting', 'adopted', 'rolling-back']);
export const hasDeliveryReceipt = (receipt: ResultBrief['runDelivery']) => !!receipt && settled.has(receipt.state);
export function taskDeliveryOutlook(work: boolean, receipt: ResultBrief['runDelivery'], recorded: boolean | undefined, changedFiles?: number): ResultBrief['deliveryOutlook'] {
  if (!work || changedFiles === 0) return 'none';
  if (hasDeliveryReceipt(receipt) || receipt?.state === 'rolled-back' && !receipt.commandId) return undefined;
  return recorded === true ? 'awaiting-delivery' : recorded === false ? 'patch-not-prepared' : undefined;
}

type Part = Pick<ResultBrief, 'runDelivery' | 'deliveryOutlook' | 'setAside' | 'verificationFor'>;
export function taskDeliveryStatus(part: Part): DeliveryStatus {
  const receipt = part.runDelivery;
  switch (receipt?.state) {
    case 'delivering': case 'adopting': case 'rolling-back': case 'integrating': return 'unknown';
    case 'rolled-back': return 'rolled-back';
    case 'adopted': return 'delivered';
    case 'delivered': return 'application' in receipt && receipt.application === 'reference-only' ? 'reference-only' : 'delivered';
  }
  if (part.verificationFor) return 'none';
  if (part.setAside) return 'set-aside';
  return part.deliveryOutlook ?? 'unknown';
}

/** Count only the accepted tasks' own current receipts. Integration prepares a candidate, not a delivery. */
export function deliverySummary(parts: readonly (Part | undefined)[]): DeliveryStatus {
  const states = new Set<DeliveryStatus>();
  for (const part of parts) {
    if (!part) return 'unknown';
    states.add(taskDeliveryStatus(part));
  }
  states.delete('none');
  if (states.has('unknown')) return 'unknown';
  if (states.has('delivered')) return states.size > 1 ? 'partial' : 'delivered';
  if (states.has('patch-not-prepared')) return 'patch-not-prepared';
  if (states.has('awaiting-delivery')) return 'awaiting-delivery';
  if (states.has('reference-only')) return 'reference-only';
  if (states.has('rolled-back')) return 'rolled-back';
  return states.has('set-aside') ? 'set-aside' : parts.length ? 'none' : 'unknown';
}

export function runDeliveryStatus(run: Pick<RunView, 'state' | 'tasks' | 'deliveryStatus'>): DeliveryStatus | undefined {
  if (run.state?.kind !== 'terminal' || run.state.outcome !== 'completed') return undefined;
  return run.deliveryStatus ?? deliverySummary((run.tasks ?? []).filter(task => task.phase === 'accepted').map(task => task.resultBrief));
}

/** Older monitor snapshots carry only the aggregate receipt and any remaining outlook. */
export function monitorDeliveryStatus(run: MonitorRun): DeliveryStatus | undefined {
  if (run.state !== 'accepted') return undefined;
  if (run.deliveryStatus) return run.deliveryStatus;
  const receipt = run.delivery ?? null;
  const remaining = { deliveryOutlook: run.deliveryOutlook, setAside: run.deliverySetAside, runDelivery: null };
  return receipt && (run.deliveryOutlook === 'awaiting-delivery' || run.deliveryOutlook === 'patch-not-prepared') && ['delivered', 'adopted'].includes(receipt.state)
    ? deliverySummary([{ runDelivery: receipt }, remaining]) : taskDeliveryStatus({ ...remaining, runDelivery: receipt });
}
