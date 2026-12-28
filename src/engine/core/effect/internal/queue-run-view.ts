import type { VerifiedPrincipal, TargetQueueRecord, TargetDisplay } from '#domain/index.js';
import { queueTerminal } from '#domain/index.js';
import type { DispatchIdentityAuthorization } from '#engine/core/dispatch/index.js';
import type { TargetQueueStore } from './target-queue.js';
import { projectTargetQueue, type QueueExitReconciliation } from './queue-view.js';
/** A Run's tickets as the Run view shows them, in the order they were submitted (`ordinal` counts per target only): the last one of a part is its current one. */
export async function observeRunQueue(rowsInput: readonly TargetQueueRecord[], queue: Pick<TargetQueueStore, 'ahead'>, limit: number,
  principal: VerifiedPrincipal, authorization: DispatchIdentityAuthorization, display: TargetDisplay, exitReconciliation?: QueueExitReconciliation) {
    const rows = rowsInput, records = [];
    for (const record of rows.slice(0, limit).sort((one, other) => one.request.submittedAt - other.request.submittedAt || one.ordinal - other.ordinal)) {
      await authorization.authorizeIdentity('read-output', record.request.identity, principal);
      const ahead = (queue.ahead?.(record, limit) ?? []);
      for (const entry of ahead) await authorization.authorizeIdentity('read-output', entry.request.identity, principal);
      records.push(projectTargetQueue(record, display, Date.now(), queueTerminal(record.state) || ahead.length >= limit ? null : ahead.length + 1, undefined, undefined, exitReconciliation));
    }
    return { records, truncated: rows.length > limit };
}

export const queueObservationReadLimit = (limit: number) => limit + 1;
