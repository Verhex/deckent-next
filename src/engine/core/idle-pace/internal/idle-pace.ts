import registry from './idle-pace.json' with { type: 'json' };

/** The longest a service loop or a ledger follower with nothing to do goes without a full, freshly authorized pass; a change is noticed sooner. */
export const IDLE_PACE: Readonly<{ maxIdleMs: number }> = Object.freeze(registry);
/** `mark`: another value once the ledger, the configuration or the policy changed. `open`: a record still waits for the service, a worker or a deadline that
 * no pass has met since `since` (when the last pass began); asked only when nothing changed. */
export type ServiceActivity = Readonly<{ mark: string; open: (since: number) => boolean }>;
/** `pending`: the loop itself is not done (a page, a backoff or a turn is open). `dueInMs`: how long until a step the loop does by the clock, not by a change. */
export type PacedWait = (milliseconds: number, signal: AbortSignal, pending?: boolean, dueInMs?: number) => Promise<void>;

/**
 * The wait between two passes of one loop. It ends after the loop's own interval as before, unless nothing is open and nothing changed since the last
 * pass began: such a pass would repeat the last one, so the wait goes on and looks again every interval, `maxIdleMs` long at most and never past
 * the loop's next timed step. An activity that cannot be read, now or when its open records are asked, counts as work; it never rejects the wait. No answer of a pass is kept, so every pass and every effect still reads its authority fresh.
 */
export function createPacedWait(activity: () => ServiceActivity | null, sleep: (milliseconds: number, signal: AbortSignal) => Promise<void>,
  maxIdleMs: number = IDLE_PACE.maxIdleMs): PacedWait {
  let passMark: string | null = null, passAt = -Infinity;
  /** This look's mark (`null`: unknown) and whether the last pass still stands for it. */
  const look = (): { mark: string | null; quiet: boolean } => {
    try { const now = activity(); return { mark: now?.mark ?? null, quiet: now !== null && now.mark === passMark && !now.open(passAt) }; }
    catch { return { mark: null, quiet: false }; }
  };
  return async (milliseconds, signal, pending = false, dueInMs = Infinity) => {
    const limit = Math.min(maxIdleMs, dueInMs);
    for (let waited = 0; ; ) {
      // A loop that is not done (a failed pass among them) keeps its interval, so a step that stays due cannot spin.
      const step = waited === 0 ? pending ? milliseconds : Math.min(milliseconds, dueInMs) : Math.min(milliseconds, limit - waited);
      await sleep(step, signal);
      waited += step;
      const { mark, quiet } = look();
      passMark = mark;
      if (signal.aborted || pending || !quiet || waited >= limit) { passAt = Date.now(); return; }
    }
  };
}
