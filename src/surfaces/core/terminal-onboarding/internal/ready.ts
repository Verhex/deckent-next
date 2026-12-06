import { ErrorRegistry } from '#platform/index.js';
import { isWorkerActivationGap } from '#domain/index.js';
import type { SetupStage } from '#engine/index.js';
import type { OnboardingPort, OnboardingPresentation, OnboardingUi } from './contract.js';

/** Owner 139: a kind whose registry is written and that waits only for its subscription models (or consent) is repaired from /provider; its stage
 * names that step. It is not a pending ready write, so the pool is still set up and the card never dead-ends. */
const repairable = (stage: SetupStage | undefined) => stage?.state === 'blocked' && stage.reason.code === 'setup.work.workerMissing'
  && isWorkerActivationGap(String(stage.reason.params?.['code'] ?? ''));
/** Reobserve each owner after every write, including a relaunch after a partial ready card. */
export async function settleOnboardingReady(port: OnboardingPort, ui: OnboardingUi, refresh: () => Promise<OnboardingPresentation>,
  confirmProfile: (preview: Awaited<ReturnType<NonNullable<OnboardingPort['previewProfile']>>>) => Promise<boolean>, confirmed = false) {
  for (const id of ['execution:worker-settings', 'work:kind', 'work:pool']) {
    const fresh = await refresh(), current = fresh.snapshot.plan.stages.find(row => row.id === id);
    if (current?.state === 'done' && !current.operation || id === 'work:kind' && repairable(current)) continue;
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
    const after = await refresh(), settled = after.snapshot.plan.stages.find(row => row.id === id);
    if (id === 'work:kind' && repairable(settled)) continue;
    if (settled?.state !== 'done' || settled.operation) throw ErrorRegistry.createError('WORKER_SETUP_PENDING', { params: { phase: 'awaiting-confirmation' } });
  }
  return true;
}
