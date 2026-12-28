import registry from './idle-pace.json' with { type: 'json' };

/** The longest a service loop or a ledger follower with nothing to do goes without a full, freshly authorized pass; a change is noticed sooner. */
export const IDLE_PACE: Readonly<{ maxIdleMs: number }> = Object.freeze(registry);
/** `mark`: another value once the ledger, the configuration or the policy changed. `open`: a record still waits for the service, a worker or a deadline; asked only when nothing changed. */
export type ServiceActivity = Readonly<{ mark: string; open: () => boolean }>;
/** `pending`: the loop itself is not done (a page, a backoff or a turn is open). */
export type PacedWait = (milliseconds: number, signal: AbortSignal, pending?: boolean) => Promise<void>;

/**
 * The wait between two passes of one loop. It ends after the loop's own interval as before, unless nothing is open and nothing changed since the last
 * pass began: such a pass would repeat the last one, so the wait goes on and looks again every interval, `maxIdleMs` long at most. An activity that
 * cannot be read counts as work. No answer of a pass is kept, so every pass and every effect still reads its authority fresh.
 */
export function createPacedWait(activity: () => ServiceActivity | null, sleep: (milliseconds: number, signal: AbortSignal) => Promise<void>,
  maxIdleMs: number = IDLE_PACE.maxIdleMs): PacedWait {
  let passMark: string | null = null;
  return async (milliseconds, signal, pending = false) => {
    for (let waited = 0; ; ) {
      const step = waited === 0 ? milliseconds : Math.min(milliseconds, maxIdleMs - waited);
      await sleep(step, signal);
      waited += step;
      const now = activity(), quiet = !pending && now !== null && now.mark === passMark && !now.open();
      passMark = now?.mark ?? null;
      if (signal.aborted || !quiet || waited >= maxIdleMs) return;
    }
  };
}
