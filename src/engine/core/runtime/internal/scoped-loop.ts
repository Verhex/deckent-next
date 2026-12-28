import { persistedInteger, identitySchema } from '#domain/index.js';
import { z } from 'zod';
import type { PacedWait } from '#engine/core/idle-pace/index.js';

const interval = () => persistedInteger().positive().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
const optionsSchema = z.strictObject({ scopeIds: z.array(identitySchema).min(1), pollIntervalMs: interval(), failureBackoffMs: interval() });
export type ScopedRuntimeLoopOptions = Readonly<z.infer<typeof optionsSchema>>;
/** The one options check of the cancellation, model-cancellation and reconciliation loops: each names its own refusal. */
export function parseScopedLoopOptions(options: ScopedRuntimeLoopOptions, invalid: () => Error): ScopedRuntimeLoopOptions {
  const parsed = optionsSchema.safeParse(options);
  if (!parsed.success || new Set(parsed.data.scopeIds).size !== parsed.data.scopeIds.length) throw invalid();
  return { ...parsed.data, scopeIds: [...parsed.data.scopeIds] };
}
export interface ScopedRuntimeLoopClock { now(): number }
export type ScopedRuntimeLoopWait = PacedWait;
interface ScopedRuntimeLoopObserver<Command, Result> {
  onPage(command: Command, result: Result): void | Promise<void>;
  onError(command: Command, error: unknown): void | Promise<void>;
}
interface ScopedRuntimeLoopContract<Command, Result> {
  command(scopeId: string, cursor: string | null): Command;
  nextCursor(result: Result): string | null;
  unavailable(result: Result): boolean;
}

/** One bounded page per eligible scope per cycle; abort stops new pages but never abandons an active page. */
export class ScopedRuntimeLoop<Command, Result> {
  private readonly cursors = new Map<string, string | null>();
  private readonly retryNotBefore = new Map<string, number>();
  private running: Promise<void> | null = null;
  constructor(private readonly drain: (command: Command) => Promise<Result>, private readonly wait: ScopedRuntimeLoopWait,
    private readonly clock: ScopedRuntimeLoopClock, private readonly observer: ScopedRuntimeLoopObserver<Command, Result>,
    private readonly options: ScopedRuntimeLoopOptions, private readonly contract: ScopedRuntimeLoopContract<Command, Result>,
    private readonly runningError: () => Error) {
    for (const scopeId of options.scopeIds) this.cursors.set(scopeId, null);
  }
  async run(signal: AbortSignal): Promise<void> {
    if (this.running) throw this.runningError();
    const work = this.drainUntilStopped(signal); this.running = work;
    try { await work; } finally { this.running = null; }
  }
  private retryLater(scopeId: string): void {
    this.cursors.set(scopeId, null);
    this.retryNotBefore.set(scopeId, this.clock.now() + this.options.failureBackoffMs);
  }
  private async drainUntilStopped(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      for (const scopeId of this.options.scopeIds) {
        if (signal.aborted) break;
        if ((this.retryNotBefore.get(scopeId) ?? 0) > this.clock.now()) continue;
        const command = this.contract.command(scopeId, this.cursors.get(scopeId) ?? null);
        let result: Result;
        try { result = await this.drain(command); }
        catch (error) { this.retryLater(scopeId); await this.observer.onError(command, error); continue; }
        if (this.contract.unavailable(result)) this.retryLater(scopeId);
        else { this.cursors.set(scopeId, this.contract.nextCursor(result)); this.retryNotBefore.delete(scopeId); }
        await this.observer.onPage(command, result);
      }
      if (!signal.aborted) await this.wait(this.options.pollIntervalMs, signal, this.retryNotBefore.size > 0 || [...this.cursors.values()].some(Boolean));
    }
  }
}
