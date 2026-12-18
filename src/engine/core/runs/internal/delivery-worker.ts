import type { AttemptIdentity } from '#domain/index.js';
import type { DispatchApplication } from '#engine/core/dispatch/index.js';
import { AuthenticationError } from '#engine/core/authentication/index.js';
import { isAuthorizationRefusal } from '#platform/index.js';
import { PolicyAuthorizationError } from '#engine/core/policy/index.js';
import { cancellationDeliveryLimitsSchema, type CancellationDeliveryStore, type CancellationDeliveryLimits } from '#engine/core/cancellation-delivery/index.js';
import type { RunCancellationDispatchStore, RunCancellationOutcome } from './cancellation.js';
import type { RunCancellationSettlementStore } from './settlement.js';

/** One delivery authority shared by explicit commands and restart recovery. */
export class CancellationDeliveryWorker {
  private readonly limits: CancellationDeliveryLimits;
  constructor(private readonly store: RunCancellationDispatchStore & CancellationDeliveryStore & Partial<RunCancellationSettlementStore>,
    private readonly dispatch: Pick<DispatchApplication, 'cancel' | 'authorizeCancellation'>,
    limits: CancellationDeliveryLimits, private readonly runtime: { now(): number; token(): string }) {
    this.limits = cancellationDeliveryLimitsSchema.parse(limits);
  }
  async deliver(identity: AttemptIdentity, credential?: unknown, onFailure?: (error: unknown) => void): Promise<RunCancellationOutcome> {
    let status: RunCancellationOutcome['status']; let delivery: RunCancellationOutcome['delivery'];
    try {
      const record = await this.store.loadCancellationDispatch(identity);
      if (!record) status = 'not-dispatched';
      else {
        await this.dispatch.authorizeCancellation(record.request, credential);
        const input = { identity, token: this.runtime.token(), now: this.runtime.now(), limits: this.limits };
        const claimed = await this.store.claimCancellationDelivery(input);
        let persisted = claimed.record;
        if (claimed.acquired) {
          let outcome: 'terminal' | 'prevented' | 'unresolved' | 'denied' | 'unavailable';
          try { outcome = (await this.dispatch.cancel(record.request, credential)).kind; }
          catch (error) { onFailure?.(error); outcome = error instanceof AuthenticationError || (error instanceof PolicyAuthorizationError
            && isAuthorizationRefusal(error.code, { include: ['policy-denied', 'approval-unsupported', 'scope-unknown'] })) ? 'denied' : 'unavailable'; }
          persisted = await this.store.finishCancellationDelivery({ ...input, now: this.runtime.now(), outcome });
        }
        status = persisted.state === 'terminal' || persisted.state === 'prevented' ? persisted.state : persisted.lastOutcome ?? 'unresolved';
        delivery = Object.freeze({ state: persisted.state, attempts: persisted.attempts, nextEligibleAt: persisted.state === 'claimed' ? persisted.claimUntil : persisted.nextEligibleAt });
      }
    } catch (error) {
      onFailure?.(error);
      status = error instanceof AuthenticationError || (error instanceof PolicyAuthorizationError
        && isAuthorizationRefusal(error.code, { include: ['policy-denied', 'approval-unsupported', 'scope-unknown'] })) ? 'denied' : 'unavailable';
    }
    // Durable intent plus recorded terminal evidence settle the bound task; a failed settlement never changes the delivery status.
    let settlement: RunCancellationOutcome['settlement'];
    if (this.store.settleCancelledAttempt && ['not-dispatched', 'terminal', 'prevented'].includes(status)) {
      try { settlement = await this.store.settleCancelledAttempt(identity); } catch (error) { onFailure?.(error); }
    }
    return Object.freeze({ attemptId: identity.attemptId, taskId: identity.taskId, status, ...(delivery ? { delivery } : {}), ...(settlement ? { settlement } : {}) });
  }
}
