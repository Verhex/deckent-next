import { ErrorRegistry } from '#platform/index.js';
import { fillTemplate } from '#surfaces/core/terminal-render/index.js';
import type { ModelPanelChoice, ModelPanelLabels, ModelPanelPort, ModelPanelReference, PanelNotice } from '#surfaces/core/terminal-panels/index.js';
import type { ProviderWindowPort } from './context.js';
import { subscriptionReadinessText } from './readiness.js';

export const referenceId = (reference: ModelPanelReference): string => `${reference.providerId}@${reference.providerVersion}/${reference.modelId}@${reference.modelVersion}`;

/**
 * The one way a window pins a session model (`/model`'s confirmation and `/provider`'s "use it now"): it is rechecked first, and only a
 * successful governed preparation changes the pin. Null: the window closed meanwhile, nothing was pinned.
 */
export async function pinSessionModel(port: ModelPanelPort, provider: ProviderWindowPort | undefined, choice: ModelPanelChoice, fresh: boolean, words: ModelPanelLabels,
  open: () => boolean): Promise<readonly PanelNotice[] | null> {
  if (provider?.subscriptionReadiness?.recognizes(choice.reference)) {
    const readiness = await provider.subscriptionReadiness.inspect('chat', choice.reference);
    if (readiness.state === 'unavailable') throw ErrorRegistry.createError('TERMINAL_MODEL_SWITCH_REFUSED', { params: { reason: subscriptionReadinessText(readiness, provider.locale ?? 'en', choice.reference.providerId) } });
  }
  const measured = (port.largeContext?.() ?? null) !== null;
  await port.prepare?.(choice, port.reasoning?.());
  if (!open()) return null;
  port.pin(choice, fresh);
  const identity = { model: choice.label, provider: choice.providerLabel ?? choice.group };
  return [{ level: 'info', text: fillTemplate(words.pinned, identity), identity },
    ...(measured ? [{ level: 'info' as const, text: fillTemplate(fresh ? words.switch.freshDone : words.switch.keepDone, { model: choice.label }) }] : [])];
}
