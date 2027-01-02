import { rollbackNotice } from '#surfaces/core/run-result/index.js';
import type { Locale } from '#platform/index.js';
import type { RunView } from '#engine/index.js';
import { deliveryTargetKey, type DeliveryTarget } from '#surfaces/core/delivery-port/index.js';
import WINDOW from './window.json' with { type: 'json' };

/** What /deliver lists first: every result that waits for this person's answer (`pending`: this session's open windows; an unfinished delivery; a ticket
 * whose next step is the person's: the part's newest one awaits confirmation or stopped), then the newest ones up to the registry's `recentRows`. Everything else stays reachable in `older`, set-aside results last.
 * `runs`: newest first, as the read model lists them. */
export function foldDeliveries(targets: readonly DeliveryTarget[], runs: readonly RunView[], pending: readonly string[], locale: Locale = 'en'): { readonly blocked: readonly string[]; readonly shown: readonly DeliveryTarget[]; readonly older: readonly DeliveryTarget[] } {
  const place = new Map<string, number>(), held = new Set(pending), answers = new Set<string>();
  const blocked: string[] = [];
  runs.forEach((run, index) => {
    if (place.has(run.runId)) return; // The first view of a Run wins: callers pass the fresh read model before the session's own.
    place.set(run.runId, index);
    const notice = rollbackNotice(run, locale);
    if (notice) blocked.push(notice);
    // In submission order: a newer ticket that is not the person's takes the part off the top.
    for (const ticket of run.targetQueue?.records ?? []) answers[ticket.responsibility === 'human' ? 'add' : 'delete'](deliveryTargetKey(ticket.identity));
  });
  const newest = targets.filter(target => target.setAside === undefined).sort((one, other) => (place.get(one.runId) ?? 0) - (place.get(other.runId) ?? 0));
  const waits = (target: DeliveryTarget) => target.recovery !== undefined || held.has(target.key) || answers.has(target.key);
  const rest = newest.filter(target => !waits(target));
  return { blocked, shown: [...newest.filter(waits), ...rest.slice(0, WINDOW.recentRows)], older: [...rest.slice(WINDOW.recentRows), ...targets.filter(target => target.setAside !== undefined)] };
}

export async function pickWaiting(shown: readonly DeliveryTarget[], older: readonly DeliveryTarget[], signal: AbortSignal,
  pick: (targets: readonly DeliveryTarget[], more: number) => Promise<string | null>) {
  let picked: DeliveryTarget | undefined = shown.length === 1 && !older.length ? shown[0] : undefined;
  while (!picked && !signal.aborted) {
    const choice = await pick(shown, older.length);
    if (choice === null) return undefined;
    picked = shown[Number(choice)];
    if (!picked) { const from = await pick(older, 0); if (from !== null) picked = older[Number(from)]; } // Esc there goes back to the first list
  }
  return picked;
}
