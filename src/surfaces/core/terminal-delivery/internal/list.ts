import type { RunView } from '#engine/index.js';
import { deliveryTargetKey, type DeliveryTarget } from '#surfaces/core/delivery-port/index.js';
import WINDOW from './window.json' with { type: 'json' };

/** What /deliver lists first: every result that waits for this person's answer (`pending`: this session's open windows; an unfinished delivery; a ticket
 * whose next step is the person's: the part's newest one awaits confirmation or stopped), then the newest ones up to the registry's `recentRows`. Everything else stays reachable in `older`, set-aside results last.
 * `runs`: newest first, as the read model lists them. */
export function foldDeliveries(targets: readonly DeliveryTarget[], runs: readonly RunView[], pending: readonly string[]): { readonly shown: readonly DeliveryTarget[]; readonly older: readonly DeliveryTarget[] } {
  const place = new Map<string, number>(), held = new Set(pending), answers = new Set<string>();
  runs.forEach((run, index) => {
    if (place.has(run.runId)) return; // The first view of a Run wins: callers pass the fresh read model before the session's own.
    place.set(run.runId, index);
    // In submission order: a newer ticket that is not the person's takes the part off the top.
    for (const ticket of run.targetQueue?.records ?? []) answers[ticket.responsibility === 'human' ? 'add' : 'delete'](deliveryTargetKey(ticket.identity));
  });
  const newest = targets.filter(target => target.setAside === undefined).sort((one, other) => (place.get(one.runId) ?? 0) - (place.get(other.runId) ?? 0));
  const waits = (target: DeliveryTarget) => target.recovery !== undefined || held.has(target.key) || answers.has(target.key);
  const rest = newest.filter(target => !waits(target));
  return { shown: [...newest.filter(waits), ...rest.slice(0, WINDOW.recentRows)], older: [...rest.slice(WINDOW.recentRows), ...targets.filter(target => target.setAside !== undefined)] };
}
