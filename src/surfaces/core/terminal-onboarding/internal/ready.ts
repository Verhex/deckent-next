import { ErrorRegistry, activationLine, type WorkerActivationOutcome } from '#platform/index.js';
import { isWorkerActivationGap } from '#domain/index.js';
import type { SetupStage } from '#engine/index.js';
import type { OnboardingPort, OnboardingPresentation, OnboardingUi } from './contract.js';

/** Owner 139: a kind (or a pool) whose write is done and that waits only for its subscription models (or consent) is repaired from /provider; its
 * stage names that step. It is no pending ready write: the pool is still set up (or already is) and the card never dead-ends. A write that itself
 * failed is never skipped: it is refused before this check, and a stage still `ready` with its operation is not repairable. */
const repairable = (stage: SetupStage | undefined) => stage?.state === 'blocked' && stage.reason.code === 'setup.work.workerMissing'
  && isWorkerActivationGap(String(stage.reason.params?.['code'] ?? ''));
/** Reobserve each owner after every write, including a relaunch after a partial ready card. */
export async function settleOnboardingReady(port: OnboardingPort, ui: OnboardingUi, refresh: () => Promise<OnboardingPresentation>,
  confirmProfile: (preview: Awaited<ReturnType<NonNullable<OnboardingPort['previewProfile']>>>) => Promise<boolean>, confirmed = false,
  /** REVISE 4007/4011: a bound kind whose worker activation waits or failed is shown to the person (every open target, its approval or code and step).
   * The person's answer decides: `later` leaves the written kind and stops here (no pool write, no completion); `exit` ends the session. */
  notify: (lines: readonly string[]) => Promise<'continue' | 'later' | 'exit'> = async () => 'continue',
  /** Walk B6 F5: each part names itself once it is written, so a long wait shows progress instead of a duration promise. */
  written: (id: string) => void = () => undefined): Promise<boolean | 'exit'> {
  for (const id of ['execution:worker-settings', 'work:kind', 'work:pool']) {
    const fresh = await refresh(), current = fresh.snapshot.plan.stages.find(row => row.id === id);
    if (current?.state === 'done' && !current.operation || id !== 'execution:worker-settings' && repairable(current)) continue;
    if (current?.state !== 'ready' || !current.operation) throw ErrorRegistry.createError('WORKER_SETUP_PENDING', { params: { phase: 'awaiting-confirmation' } });
    let stage: SetupStage = current;
    if (current.operation.id === 'work.profile-add') {
      if (!port.previewProfile) throw ErrorRegistry.createError('CODING_TEMPLATE_INPUT_INVALID');
      const preview = await port.previewProfile(current);
      if (!await confirmProfile(preview)) return false;
      stage = { ...current, operation: { ...current.operation, input: { ...current.operation.input, digest: preview.digest, expect: preview.expect } } };
    }
    // `confirmed` (R8b): the person's subscription choice already confirmed these writes, so none asks again.
    const result = id === 'execution:worker-settings' || current.operation.id === 'work.profile-add' || confirmed
      ? await port.apply(stage, fresh.snapshot.configBasis) : await ui.foreground(stage);
    if (result.status !== 'applied') return false;
    if (result.initialRegistryDigest && current.operation.id === 'work.registry'
      && (!current.operation.input['connection'] || fresh.snapshot.observation.profile.selected?.id === 'core:solo')) {
      await ui.verifyInput?.(result.initialRegistryDigest);
    }
    const activation = (result as { workerActivation?: WorkerActivationOutcome }).workerActivation;
    if (activation) {
      const answer = await notify(activationLine(activation, ui.locale).split('\n'));
      if (answer === 'exit') return 'exit';
      if (answer === 'later') return false;
    }
    const after = await refresh(), settled = after.snapshot.plan.stages.find(row => row.id === id);
    if (id !== 'execution:worker-settings' && repairable(settled)) continue;
    if (settled?.state !== 'done' || settled.operation) throw ErrorRegistry.createError('WORKER_SETUP_PENDING', { params: { phase: 'awaiting-confirmation' } });
    written(id);
  }
  return true;
}
