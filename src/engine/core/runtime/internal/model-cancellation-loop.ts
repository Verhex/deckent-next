import { ModelInvocationStoreError, type ModelInvocationCancellationRecoveryCommand,
  type ModelInvocationCancellationRecoveryPage } from '#engine/core/model-invocation/index.js';
import { parseScopedLoopOptions, ScopedRuntimeLoop, type ScopedRuntimeLoopOptions, type ScopedRuntimeLoopClock, type ScopedRuntimeLoopWait } from './scoped-loop.js';

/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export type ModelCancellationRuntimeLoopOptions = ScopedRuntimeLoopOptions;
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface ModelCancellationRuntimeObserver {
  onPage(command: ModelInvocationCancellationRecoveryCommand, result: ModelInvocationCancellationRecoveryPage): void | Promise<void>;
  onError(command: ModelInvocationCancellationRecoveryCommand, error: unknown): void | Promise<void>;
}

/** One bounded model-cancellation page per configured scope; no run/attempt cursor is shared. */
export class ModelCancellationRuntimeLoop {
  private readonly loop: ScopedRuntimeLoop<ModelInvocationCancellationRecoveryCommand, ModelInvocationCancellationRecoveryPage>;
  constructor(drain: (command: ModelInvocationCancellationRecoveryCommand) => Promise<ModelInvocationCancellationRecoveryPage>,
    wait: ScopedRuntimeLoopWait, clock: ScopedRuntimeLoopClock, observer: ModelCancellationRuntimeObserver,
    options: ModelCancellationRuntimeLoopOptions) {
    this.loop = new ScopedRuntimeLoop(drain, wait, clock, observer,
      parseScopedLoopOptions(options, () => new ModelInvocationStoreError('MODEL_INVOCATION_CORRUPT')), {
        command: (scopeId, afterInvocationId) => ({ schemaVersion: 1, scopeId, afterInvocationId }),
        nextCursor: result => result.nextAfterInvocationId,
        // An individual unavailable controller must not starve later durable requests.
        unavailable: () => false,
      }, () => new ModelInvocationStoreError('MODEL_INVOCATION_UNAVAILABLE'));
  }
  run(signal: AbortSignal): Promise<void> { return this.loop.run(signal); }
}
