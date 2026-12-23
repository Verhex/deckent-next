import { CodedError } from '#platform/index.js';
import type { CancellationRecoveryCommand } from '#engine/core/runs/index.js';
import { parseScopedLoopOptions, ScopedRuntimeLoop, type ScopedRuntimeLoopOptions } from './scoped-loop.js';

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type CancellationRuntimeLoopOptions = ScopedRuntimeLoopOptions;
export type CancellationRecoveryPageResult = Readonly<{ nextAfterAttemptId: string | null;
  outcomes?: readonly Readonly<{ outcome: Readonly<{ status: string }> }>[] }>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type CancellationRecoveryDrain = (command: CancellationRecoveryCommand) => Promise<CancellationRecoveryPageResult>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface CancellationRuntimeLoopObserver {
  onPage(command: CancellationRecoveryCommand, result: CancellationRecoveryPageResult): void | Promise<void>;
  onError(command: CancellationRecoveryCommand, error: unknown): void | Promise<void>;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type CancellationRuntimeWait = (milliseconds: number, signal: AbortSignal) => Promise<void>;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface CancellationRuntimeClock { now(): number }
export class CancellationRuntimeLoopError extends CodedError {
  constructor(override readonly code: 'CANCELLATION_RUNTIME_LOOP_OPTIONS' | 'CANCELLATION_RUNTIME_LOOP_RUNNING') { super(code); this.name = 'CancellationRuntimeLoopError'; }
}

/** Trusted host lifecycle helper: drains at most one recovery page per scope per cycle. */
export class CancellationRuntimeLoop {
  private readonly loop: ScopedRuntimeLoop<CancellationRecoveryCommand, CancellationRecoveryPageResult>;
  constructor(drain: CancellationRecoveryDrain, wait: CancellationRuntimeWait,
    clock: CancellationRuntimeClock, observer: CancellationRuntimeLoopObserver, options: CancellationRuntimeLoopOptions) {
    this.loop = new ScopedRuntimeLoop(drain, wait, clock, observer, parseScopedLoopOptions(options, () => new CancellationRuntimeLoopError('CANCELLATION_RUNTIME_LOOP_OPTIONS')), {
      command: (scopeId, afterAttemptId) => ({ schemaVersion: 1, scopeId, afterAttemptId }),
      nextCursor: result => result.nextAfterAttemptId,
      // Individual delivery failures remain visible; they must not starve later pages.
      // Page/transport failures throw and retain the shared loop's scope backoff.
      unavailable: () => false,
    }, () => new CancellationRuntimeLoopError('CANCELLATION_RUNTIME_LOOP_RUNNING'));
  }
  run(signal: AbortSignal): Promise<void> { return this.loop.run(signal); }
}
