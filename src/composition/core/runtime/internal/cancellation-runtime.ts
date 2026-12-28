import { abortableRuntimeWait } from './wait.js';
import { SystemTrustedClock, ErrorRegistry, loadConfig, withBackgroundWrites, type ConfigLoadOptions, type DeckentError } from '#platform/index.js';
import { CancellationRuntimeLoop, type CancellationRecoveryCommand, type CancellationRecoveryPageResult, type PacedWait } from '#engine/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { recoverConfiguredCancellations } from '#composition/core/runs/index.js';

export interface ConfiguredCancellationRuntimeObserver {
  onPage(command: CancellationRecoveryCommand, result: CancellationRecoveryPageResult): void | Promise<void>;
  /** Errors are mapped through queryFailure before this observer sees them. */
  onError(command: CancellationRecoveryCommand, error: DeckentError): void | Promise<void>;
}
/** @deprecated No importer in Core; barrel name kept for one release (Tur 2 Q17). */ export interface ConfiguredCancellationRuntimeInput { readonly signal: AbortSignal; readonly observer: ConfiguredCancellationRuntimeObserver }
/** Runs recovery only for trusted configured scopes. It owns no detached timer or transport lifecycle. */
export async function prepareConfiguredCancellationRuntime(projectRoot: string, observer: ConfiguredCancellationRuntimeObserver,
  options: ConfigLoadOptions = {}, wait: PacedWait = abortableRuntimeWait) {
  const config = await loadConfig(projectRoot, { ...options, heal: false });
  const runtime = config.cancellationRuntime;
  if (!runtime) throw ErrorRegistry.createError('CANCELLATION_NOT_CONFIGURED', { params: { missing: 'cancellationRuntime' } });
  const clock = new SystemTrustedClock();
  const loop = new CancellationRuntimeLoop(async command => {
    try { return (await recoverConfiguredCancellations(projectRoot, command, options, 'require')).recovery; }
    catch (error) { throw queryFailure(error); }
  }, wait, { now: () => clock.sample().monotonicMs }, {
    onPage: observer.onPage,
    async onError(command, error) { await observer.onError(command, queryFailure(error)); },
  }, runtime);
  return Object.freeze({ run: (signal: AbortSignal) => withBackgroundWrites(projectRoot, () => loop.run(signal)) });
}

export async function runConfiguredCancellationRuntime(projectRoot: string, input: ConfiguredCancellationRuntimeInput,
  options: ConfigLoadOptions = {}): Promise<void> {
  const prepared = await prepareConfiguredCancellationRuntime(projectRoot, input.observer, options);
  await prepared.run(input.signal);
}
