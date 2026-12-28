import { localNativeAgentReadinessSchema, nativeAgentReasonText, type NativeAgentReadiness } from '#capabilities/index.js';
import { headlessDiagnostic, headlessGovernedUseText, t, type ConfigLoadOptions, type DeckentError, type Locale } from '#platform/index.js';
import type { ModelPanelView, ProviderPanelPort } from '#surfaces/core/terminal-panels/index.js';
import type { ProviderPanelHost, ProviderWindowPort, SubscriptionReadinessPort } from './context.js';
import presentation from './presentation.json' with { type: 'json' };

type LocalReadiness = NativeAgentReadiness & { readonly diagnostic?: DeckentError };
const unknown = (): LocalReadiness => ({ state: 'unknown', reason: 'NATIVE_AGENT_CAPABILITY_UNSEALED',
  diagnostic: headlessDiagnostic('HEADLESS_PREFLIGHT_FAILED', { check: 'agent-readiness-verifier-unavailable' }) });
export function subscriptionReadinessText(value: LocalReadiness, locale: Locale, connection?: string): string {
  if (value.state === 'ready') return t('headless.agent.readiness.ready', {}, locale);
  if (value.governedUse) { // A verified diagnosis that arrived with the outside sign-in directory is shown with it.
    const { text, next } = headlessGovernedUseText(locale, connection), diagnosis = value.diagnostic?.localize?.(locale).message;
    return diagnosis ? `${text} ${diagnosis} ${next}` : `${text} ${next}`;
  }
  // Owner (beta.2.2): nothing is verified at connect; a connection not verified yet for this scope and model is verified on first use.
  if (value.state === 'unknown' && !value.diagnostic && (presentation.firstUseReasons as readonly string[]).includes(value.reason)) return t('headless.agent.readiness.firstUse', {}, locale);
  const reason = value.diagnostic?.localize?.(locale).message ?? nativeAgentReasonText(value.reason, locale, value.state === 'unknown');
  return value.state === 'unknown' ? t('headless.agent.readiness.unknown', { reason }, locale) : t('headless.agent.readiness.unavailable', { reason }, locale);
}
/** The same readiness in a few words, for a list row. */
function readinessState(value: LocalReadiness, locale: Locale): string {
  if (value.state === 'ready') return t('tui.model.row.ready', {}, locale);
  const firstUse = !value.governedUse && !value.diagnostic && (presentation.firstUseReasons as readonly string[]).includes(value.reason);
  return firstUse ? t('tui.model.row.firstUse', {}, locale) : t('tui.model.row.unknown', {}, locale);
}
/** The host owns K7's scoped observation read. No inspection can mint a seal or refresh a login. */
export function subscriptionReadinessPort(root: string, scopeId: string, host: ProviderPanelHost, options: ConfigLoadOptions): SubscriptionReadinessPort {
  const inspectMany: SubscriptionReadinessPort['inspectMany'] = async (surface, references) => {
    if (!host.inspectSubscriptionReadiness) return references.map(unknown);
    if (!references.length) return [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const values = await Promise.race([host.inspectSubscriptionReadiness(root, { scopeId, surface, references }, options),
        new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), presentation.readinessInspectionMs); })]);
      return references.map((_, index) => {
        const parsed = localNativeAgentReadinessSchema.safeParse(values?.[index]);
        return parsed.success ? parsed.data : unknown();
      });
    } catch { return references.map(() => ({ state: 'unknown', reason: 'NATIVE_AGENT_ENVIRONMENT_REFUSED' })); }
    finally { if (timer !== undefined) clearTimeout(timer); }
  };
  return {
    recognizes: reference => Boolean(host.providerConnect?.kinds.some(kind => kind.headlessLogin && (kind.catalogProviderId ?? kind.id) === reference.providerId)),
    inspectMany,
    async inspect(surface, reference) { return (await inspectMany(surface, [reference]))[0]!; },
  };
}
/** `/model` keeps the existing catalog/activation owner, adding the same subscription prerequisite read as `/provider`. */
export async function subscriptionModelView(view: ModelPanelView, provider: ProviderPanelPort | Pick<ProviderWindowPort, 'subscriptionReadiness'> | undefined, locale: Locale): Promise<ModelPanelView> {
  if (view.subscriptionChecked) return view;
  const port = (provider as ProviderWindowPort | undefined)?.subscriptionReadiness;
  if (!port) return view;
  const logins = view.choices.filter(choice => port.recognizes(choice.reference)), readiness = await port.inspectMany('chat', logins.map(choice => choice.reference));
  return { ...view, choices: view.choices.map(choice => {
    const at = logins.indexOf(choice); if (at < 0) return choice;
    const text = subscriptionReadinessText(readiness[at]!, locale, choice.reference.providerId);
    const refused = readiness[at]!.state === 'unavailable';
    return { ...choice, detail: text, ...(refused ? {} : { state: readinessState(readiness[at]!, locale) }), blocked: choice.blocked ?? (refused ? text : null) }; // unknown stays selectable: the guarded first turn verifies it
  }) };
}
