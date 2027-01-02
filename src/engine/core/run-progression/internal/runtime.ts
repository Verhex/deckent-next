import { persistedInteger } from '#domain/index.js';
import { ErrorRegistry, getConfigFieldDefault } from '#platform/index.js';
import type { ProgressionCursor } from './journal.js';
import { RunProgressionFailure, type RunProgressionTurn } from './turn.js';
type Page = Readonly<{ items: readonly ProgressionCursor[]; next: ProgressionCursor | null }>;
/** A scope the discovery left out because it is not this installation's own (pinned to another company, or not registered). */
type SkippedProgressionScope = Readonly<{ scopeId: string; reason: 'foreign' | 'unregistered' }>;
interface RunLifecycleRuntimeOperations {
  discover(after: ProgressionCursor | null, dueAfter: ProgressionCursor | null, now: number): Promise<{ page: Page; due: Page; skipped?: readonly SkippedProgressionScope[] }>;
  advance(query: ProgressionCursor, signal: AbortSignal): ReturnType<RunProgressionTurn['advance']>;
  /** Read-only selection of the same session admission; never retries a policy denial or starts work. */
  canResume?(query: ProgressionCursor): Promise<boolean>;
  /** Maintenance for a still-open turn. May only enforce observer exit evidence deadlines. */
  checkExitDeadlines?(query: ProgressionCursor, signal: AbortSignal): Promise<void>;
  expire(query: ProgressionCursor): Promise<void>;
  park?(query: ProgressionCursor, error: unknown): Promise<'parked' | 'changed'>;
}
interface RunLifecycleRuntimeObserver {
  onRun?(query: ProgressionCursor, result: Awaited<ReturnType<RunProgressionTurn['advance']>>): void | Promise<void>;
  onError?(query: ProgressionCursor | null, error: unknown): void | Promise<void>;
  /** Typed note, once per scope while the loop lives: the scope is skipped by discovery and never advanced here. */
  onScopeSkipped?(scope: SkippedProgressionScope): void | Promise<void>;
}
/** Bounded concurrent Run turns, retained across discovery polls and drained on shutdown.
 * A failing Run backs off on its own (`failureBackoffMs`); other Runs keep their turns. Only a failed discovery pauses the whole loop.
 * Parked Runs only enter the deadline page; each page retains its own fair cursor. No queued page backlog.
 */
export class RunLifecycleRuntimeLoop {
  private running = false;
  private readonly concurrency: number;
  private readonly inFlight = new Map<string, { query: ProgressionCursor; work: Promise<void> }>();
  private readonly retryNotBefore = new Map<string, number>();
  private readonly failures = new Map<string, { revision: number | null; count: number }>();
  private readonly suspended = new Set<string>();
  private readonly parkUnavailable = new Set<string>();
  /** Read-only service-session state; reading cannot resume a suspended Run. */
  observation(query: ProgressionCursor) { const key = this.key(query); return { suspended: this.suspended.has(key), parkUnavailable: this.parkUnavailable.has(key) }; }
  private readonly failureLimit: number;
  private readonly notedScopes = new Set<string>();
  constructor(private readonly operations: RunLifecycleRuntimeOperations, private readonly observer: RunLifecycleRuntimeObserver,
    private readonly settings: { pollIntervalMs: number; failureBackoffMs: number; maxConcurrentRuns?: number; maxConsecutiveFailures?: number }, private readonly now: () => number = Date.now,
    private readonly pace: (milliseconds: number, signal: AbortSignal, pending: boolean) => Promise<void> = wait) {
    this.failureLimit = persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).parse(settings.maxConsecutiveFailures ?? getConfigFieldDefault('runRuntime').maxConsecutiveFailures);
    this.concurrency = persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).parse(settings.maxConcurrentRuns ?? 1);
  }
  private key(query: ProgressionCursor) { return JSON.stringify([query.scopeId, query.runId]); }
  private async report(query: ProgressionCursor | null, error: unknown) {
    // An observer failure cannot lose custody or terminate unrelated Run turns.
    try { await this.observer.onError?.(query, error); } catch { /* Reporting has no execution authority. */ }
  }
  private async failed(query: ProgressionCursor, error: unknown) {
    const key = this.key(query), revision = error instanceof RunProgressionFailure ? error.revision : null;
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
    // A closed secret source blocks preparation, not the Run itself. The next turn repeats every authorization.
    if (typeof code === 'string' && /^(?:DECK_FILE_INVALID|SECRET_STORE_(?:CORRUPT|UNSAFE|UNAVAILABLE|TRUST_REQUIRED|BUSY)|SECRET_HELPER_(?:FAILED|TIMEOUT|OUTPUT_LIMIT|DENIED|INVALID)|SECRET_PROJECT_VAULT_(?:CLAIMED|OWNERSHIP_LOST|OWNER_UNOBSERVABLE))$/u.test(code)) {
      // Even a service tuned to poll every millisecond waits at least the standard polling interval.
      this.retryNotBefore.set(key, this.now() + Math.max(this.settings.failureBackoffMs, getConfigFieldDefault('runRuntime').pollIntervalMs));
      await this.report(query, error); return;
    }
    if (code === 'RUN_PROGRESSION_SESSION_UNVERIFIED') {
      this.suspended.add(key); this.retryNotBefore.set(key, this.now() + this.settings.failureBackoffMs);
      await this.report(query, error); return;
    }
    if (code === 'RUN_PROGRESSION_REPROPOSE_REQUIRED' || code === 'RUN_PROGRESSION_AUTHORITY_REQUIRED') {
      this.suspended.add(key); this.retryNotBefore.delete(key); await this.report(query, error); return;
    }
    const denied = error instanceof RunProgressionFailure && error.actorClass === 'ai'
      && (code === 'POLICY_DENIED' || code === 'POLICY_APPROVAL_UNSUPPORTED');
    const prior = this.failures.get(key), count = denied ? this.failureLimit : prior?.revision === revision ? prior.count + 1 : 1;
    this.failures.set(key, { revision, count });
    await this.report(query, error);
    if (count < this.failureLimit) { this.retryNotBefore.set(key, this.now() + this.settings.failureBackoffMs); return; }
    this.suspended.add(key); this.retryNotBefore.delete(key);
    try {
      if (!this.operations.park) throw ErrorRegistry.createError('RUN_PROGRESSION_PARK_UNAVAILABLE');
      const outcome = await this.operations.park(query, error);
      this.suspended.delete(key); this.failures.delete(key); this.parkUnavailable.delete(key);
      this.retryNotBefore.set(key, this.now() + this.settings.failureBackoffMs);
      if (outcome === 'parked') await this.report(query, ErrorRegistry.createError('RUN_PROGRESSION_PARKED'));
    } catch (parkError) {
      this.parkUnavailable.add(key);
      await this.report(query, parkError);
      await this.report(query, ErrorRegistry.createError('RUN_PROGRESSION_PARK_UNAVAILABLE'));
      // No policy bypass or repeated dispatch while durable parking is unavailable. Restore policy/storage and restart the driver.
    }
  }
  private backedOff(query: ProgressionCursor) { return (this.retryNotBefore.get(this.key(query)) ?? 0) > this.now(); }
  private async noteSkipped(skipped: readonly SkippedProgressionScope[] | undefined) {
    for (const scope of skipped ?? []) {
      if (this.notedScopes.has(scope.scopeId)) continue;
      this.notedScopes.add(scope.scopeId);
      try { await this.observer.onScopeSkipped?.(scope); } catch { /* A note has no execution authority. */ }
    }
  }
  async run(signal: AbortSignal) {
    if (this.running) throw new Error('RUN_RUNTIME_ALREADY_RUNNING');
    this.running = true;
    let cursor: ProgressionCursor | null = null, dueCursor: ProgressionCursor | null = null, backoffUntil = 0; // backoffUntil: failed discovery only
    try {
      await wait(this.settings.pollIntervalMs, signal);
      while (!signal.aborted) {
        if (backoffUntil > this.now()) { await wait(backoffUntil - this.now(), signal); continue; }
        try {
          const { page, due, skipped } = await this.operations.discover(cursor, dueCursor, this.now());
          for (const [key, until] of this.retryNotBefore) if (until <= this.now() && !this.suspended.has(key)) this.retryNotBefore.delete(key);
          await this.noteSkipped(skipped);
          // The page cursor advances only past Runs this poll actually visited: a page met with a full bound is re-read next poll (Fable R1).
          const previous: ProgressionCursor | null = cursor;
          cursor = page.next; dueCursor = due.next;
          // A full page or a full turn bound must not hide a stuck executor. Visit the bounded open set
          // serially on the existing poll, without starting a second turn or dropping the original drain.
          if (this.operations.checkExitDeadlines) for (const { query } of this.inFlight.values()) {
            if (signal.aborted) break;
            try { await this.operations.checkExitDeadlines(query, signal); }
            catch (error) { await this.report(query, error); }
          }
          for (const query of due.items) {
            if (signal.aborted) break;
            if (this.inFlight.has(this.key(query))) continue;
            try { await this.operations.expire(query); }
            catch (error) { await this.report(query, error); }
          }
          // A failed turn backs off, then parks only its own Run at the configured bound; the driver and every other Run keep going.
          let visited: ProgressionCursor | null = null;
          for (const query of page.items) {
            if (signal.aborted || this.inFlight.size >= this.concurrency) {
              cursor = visited ?? previous;
              break;
            }
            visited = query;
            const key = this.key(query);
            if (this.inFlight.has(key) || this.backedOff(query)) continue;
            if (this.suspended.has(key)) {
              if (!this.retryNotBefore.has(key)) continue;
              this.retryNotBefore.set(key, this.now() + this.settings.failureBackoffMs);
              try { if (!await this.operations.canResume?.(query)) continue; }
              catch (error) {
                const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
                if (code === 'RUN_PROGRESSION_REPROPOSE_REQUIRED' || code === 'RUN_PROGRESSION_AUTHORITY_REQUIRED') this.retryNotBefore.delete(key);
                await this.report(query, error); continue;
              }
              this.suspended.delete(key); this.retryNotBefore.delete(key);
            }
            const work = Promise.resolve().then(async () => {
              try {
                let result: Awaited<ReturnType<RunProgressionTurn['advance']>>;
                try { result = await this.operations.advance(query, signal); }
                catch (error) { if (signal.aborted) await this.report(query, error); else await this.failed(query, error); return; }
                this.retryNotBefore.delete(key); this.failures.delete(key);
                try { await this.observer.onRun?.(query, result); }
                catch (error) { await this.report(query, error); }
              } finally {
                this.inFlight.delete(key);
              }
            });
            this.inFlight.set(key, { query, work });
          }
        } catch (error) {
          cursor = null; dueCursor = null;
          backoffUntil = Math.max(backoffUntil, this.now() + this.settings.failureBackoffMs);
          await this.report(null, error);
        }
        if (!signal.aborted) await this.pace(Math.max(this.settings.pollIntervalMs, backoffUntil - this.now()), signal,
          Boolean(cursor ?? dueCursor) || backoffUntil > this.now() || this.inFlight.size + this.retryNotBefore.size + this.suspended.size > 0);
      }
    } finally { await Promise.allSettled([...this.inFlight.values()].map(entry => entry.work)); this.running = false; this.failures.clear(); this.suspended.clear(); this.retryNotBefore.clear(); this.parkUnavailable.clear(); }
  }
}
function wait(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve(); };
    const timer = setTimeout(finish, milliseconds); signal.addEventListener('abort', finish, { once: true });
  });
}
