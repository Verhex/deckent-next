import type { PanelLine } from '#surfaces/core/terminal-panels/index.js';
import { modelActivateCommand } from '#surfaces/core/cli-human/index.js';
import type { ModelConnectResult, McpCapabilityPreview, McpCapabilityRequest, McpCapabilityView } from '#domain/index.js';
import { headlessGovernedUseText, t, type ConfigLoadOptions, type Locale, messageText } from '#platform/index.js';

export interface McpCapabilityHandlers {
  listMcpCapabilityScopes(root: string, options: ConfigLoadOptions): Promise<readonly string[]>;
  inspectMcpCapabilities(root: string, scopeId: string, options: ConfigLoadOptions): Promise<McpCapabilityView>;
  changeMcpCapabilities(root: string, input: McpCapabilityRequest, options: ConfigLoadOptions): Promise<McpCapabilityPreview>;
}
/** The complete preview is data, never the administration card's bounded/truncated summary. CLI and terminal show exactly these rows. */
export function mcpCapabilityPreviewLines(view: McpCapabilityPreview, locale: Locale): readonly string[] {
  const rows = view.rules.flatMap(rule => [
    `${view.action === 'grant' ? '+' : '-'} ${rule.id}`,
    t('policy.mcp.rule', { actions: rule.actions === 'all' ? '*' : rule.actions.join(', '), resource: rule.resource.kind,
      ids: rule.resource.ids === 'all' ? '*' : rule.resource.ids.join(', '), scopes: rule.scopes === 'all' ? t('policy.mcp.allScopes', {}, locale) : rule.scopes.join(', ') }, locale),
  ]);
  return [t('policy.mcp.actor', { actor: `${view.principal.issuer}/${view.principal.subject}`, scope: view.scopeId }, locale),
    ...rows, ...(view.remaining ? [t('policy.mcp.remaining', { count: view.remaining }, locale)] : []), t('policy.mcp.digest', { digest: view.digest }, locale),
    ...view.missing.map(reason => mcpCapabilityWords(locale).missing[reason] ?? reason)];
}

/** Registry labels resolve as catalog data; state messages have static i18n keys. Missing extension labels expose the selected id. */
export function mcpCapabilityWords(locale: Locale) {
  return {
    label: (key: string, fallback: string) => messageText(key, locale) ?? fallback,
    state: { 'wider-earlier': t('policy.mcp.state.wider-earlier', {}, locale), none: t('policy.mcp.state.none', {}, locale), partial: t('policy.mcp.state.partial', {}, locale),
      granted: t('policy.mcp.state.granted', {}, locale), conflict: t('policy.mcp.state.conflict', {}, locale) },
    effective: { denied: t('policy.mcp.effective.denied', {}, locale), partial: t('policy.mcp.effective.partial', {}, locale), allowed: t('policy.mcp.effective.allowed', {}, locale) },
    result: { preview: t('policy.mcp.result.preview', {}, locale), applied: t('policy.mcp.result.applied', {}, locale), current: t('policy.mcp.result.current', {}, locale),
      conflict: t('policy.mcp.result.conflict', {}, locale), refused: t('policy.mcp.result.refused', {}, locale) },
    missing: { 'policy-administer': t('policy.mcp.missing.policy-administer', {}, locale), 'approval-decide': t('policy.mcp.missing.approval-decide', {}, locale),
      delegation: t('policy.mcp.missing.delegation', {}, locale) } as Readonly<Record<string, string>>,
  };
}

/** R1a: a subscription has neither a key nor a price list, so its "not in catalog" row never speaks of either. */
function modelConnectPullWords(locale: Locale, subscription = false) {
  return { connected: t('models.connect.pull.connected', { model: '{model}' }, locale), unpriced: t('models.connect.pull.unpriced', { model: '{model}' }, locale),
    notOnKey: t('models.connect.pull.notOnKey', { model: '{model}' }, locale),
    notInCatalog: subscription ? t('models.connect.pull.notInCatalogSubscription', { model: '{model}' }, locale) : t('models.connect.pull.notInCatalog', { model: '{model}' }, locale) };
}

/** K4: another model of this channel still on at an older catalog revision (the connect did not carry it), with the exact step that updates it. */
export const staleActivationLines = (result: ModelConnectResult, locale: Locale): PanelLine[] => (result.staleActivations ?? []).flatMap(({ reference, ...row }) => [
  { label: t('tui.provider.model.field.notCarried', {}, locale), tone: 'warning' as const, text: `${reference.modelId}: ${t('model.invocable.stale', {}, locale)}` },
  { label: '', tone: 'muted' as const, text: modelActivateCommand(reference, { scope: result.scopeId, revision: row.activationRevision, digest: row.bindingDigest, catalog: row.catalogRevision }, locale) }]);
/** The connection's result as the window's rows: the model, what each governed step did, the key's name, spending and the service.
 * PV 2d: `billing` (the registry class of the connection) words a subscription as its CLI login and usage quota, never as a local server. */
/** `worker`: the caller's worker notes for this connect, each its own row (absent: the result's own image wording). */
export function modelConnectLines(result: ModelConnectResult, label: string, locale: Locale, billing?: 'subscription' | 'local' | 'metered', worker?: readonly string[]): PanelLine[] {
  const subscription = billing === 'subscription';
  const limit = result.cli?.governedUse ? headlessGovernedUseText(locale, result.connection) : null;
  const notes = worker ?? (result.worker === 'image-required' ? [t('models.connect.workerImageRequired', {}, locale)] : []);
  const step = (state: string) => state === 'written' ? t('models.connect.step.written', {}, locale) : state === 'present' ? t('models.connect.step.present', {}, locale)
    : t('models.connect.step.skipped', {}, locale);
  return [...(result.models ?? []).map(model => ({ label: '', text: modelConnectPullWords(locale, subscription)[model.state].replace('{model}', model.nativeId) })), { label: t('tui.provider.model.field.model', {}, locale), text: label },
    { label: t('tui.provider.model.field.steps', {}, locale), text: t('models.connect.steps', { catalog: step(result.steps.catalog), declaration: step(result.steps.declaration),
      profile: step(result.steps.profile), activation: step(result.steps.activation), carried: result.steps.carried }, locale), tone: 'muted' },
    { label: t('tui.provider.field.key', {}, locale), text: result.credentialRef === null ? subscription ? t('models.connect.keySubscription', {}, locale) : t('models.connect.keyNone', {}, locale) : result.keyStored === false
      ? t('models.connect.keyMissing', { name: result.credentialRef }, locale) : t('models.connect.key', { name: result.credentialRef }, locale),
    tone: result.keyStored === false ? 'warning' : 'muted' },
    // K5: which other models were carried to the new catalog revision, and which were not (with the typed reason); the system line stays a summary.
    ...(result.carriedModels.length ? [{ label: t('tui.provider.model.field.carried', {}, locale), tone: 'muted' as const,
      text: result.carriedModels.map(reference => reference.modelId).join(', ') }] : []),
    ...(result.notCarried.length ? [{ label: t('tui.provider.model.field.notCarried', {}, locale), tone: 'warning' as const, text: t('models.connect.notCarried', {
      models: result.notCarried.map(item => `${item.reference.modelId} (${item.code})`).join(', ') }, locale) }] : []),
    ...staleActivationLines(result, locale),
    ...(result.tariff === 'unmetered' ? [{ label: t('tui.provider.model.field.spend', {}, locale), text: subscription ? t('models.connect.subscription', {}, locale) : t('models.connect.unmetered', {}, locale),
      tone: subscription ? 'muted' as const : 'warning' as const }] : []),
    ...(result.service === 'stale' ? [{ label: t('tui.provider.model.field.service', {}, locale), text: t('models.connect.restart', {}, locale), tone: 'warning' as const }] : []),
    ...notes.map(text => ({ label: t('tui.provider.model.field.steps', {}, locale), text, tone: 'warning' as const })),
    ...(limit ? [{ label: '', text: t('headless.connect.oneShot', {}, locale) }, { label: '', text: limit.text, tone: 'warning' as const }, { label: '', text: limit.next }] : []),
];
}
