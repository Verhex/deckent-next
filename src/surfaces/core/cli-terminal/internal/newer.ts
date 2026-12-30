import { nativeCliHeadlessDefinitionSchema } from '#capabilities/index.js';
import { NATIVE_CLI_HEADLESS_ADAPTER_ID, orderCatalogFamilies, packagedSubscriptions, type CatalogModel } from '#domain/index.js';
import { configuredInvocationProfiles, isRetiredCatalogModel, type ModelCatalogInspection } from '#engine/index.js';
import { ErrorRegistry, globalConfigOptions, t, type ConfigLoadOptions, type Locale, type ResolvedConfig } from '#platform/index.js';
import type { ModelOffer, ModelOfferRequest } from '#surfaces/core/terminal-panels/index.js';
import type { TerminalLaunchContext } from './context.js';

export function subscriptionOffers(root: string, scopeId: string, host: Pick<TerminalLaunchContext, 'providerConnect' | 'openModelInspection'>, options: ConfigLoadOptions, locale: Locale) {
  const dismissed = new Set<string>();
  function candidates(config: ResolvedConfig, catalog: ModelCatalogInspection, wanted?: ModelOfferRequest, consent?: string) {
    const found = new Map<string, { kind: string; model: CatalogModel; sourceId: string; executable: string; configDir: string; bound: boolean }>();
    if (!host.openModelInspection || catalog.scopeId !== scopeId) return found;
    const profiles = configuredInvocationProfiles(config).filter(row => row.scopeId === scopeId);
    const now = Date.now();
    for (const channel of catalog.channels) {
      if (wanted?.channelId && wanted.channelId !== channel.channelId) continue;
      if (channel.access !== 'allowed' || channel.activation?.state === 'inactive') continue;
      const kind = host.providerConnect?.kinds.find(k => k.available && k.headlessLogin && k.billing === 'subscription' && (k.catalogProviderId ?? k.id) === channel.channelId);
      if (!kind) continue;
      const seed = packagedSubscriptions().find(p => p.id === channel.channelId && p.version === channel.providerVersion);
      if (!seed) continue;
      const entry = (model: CatalogModel) => channel.models.find(row => row.modelId === model.nativeId);
      const login = (model: CatalogModel) => {
        const registered = entry(model)?.model;
        if (registered && (registered.id !== model.id || registered.version !== model.version || registered.nativeId !== model.nativeId)) return undefined;
        const profile = profiles.find(({ reference: r }) => r.providerId === seed.id && r.providerVersion === seed.version && r.modelId === model.id && r.modelVersion === model.version);
        if (!profile) return null;
        if (profile.adapter.id !== NATIVE_CLI_HEADLESS_ADAPTER_ID || !('billingAxis' in profile) || profile.billingAxis !== 'subscription') return undefined;
        const definition = nativeCliHeadlessDefinitionSchema.safeParse(profile.adapter.definition).data;
        return definition?.sourceBinding && definition.sourceBinding.scopeId !== scopeId ? undefined : definition;
      };
      // The existing consent card follows a successful connect. Its model can already be active.
      if (consent) {
        const model = seed.models.find(row => JSON.stringify([kind.id, row.nativeId]) === consent);
        const active = model && entry(model), selected = model && login(model);
        if (model && selected && active?.chatState === 'active' && active.activation?.state !== 'inactive' && !isRetiredCatalogModel(active, now))
          found.set(consent, { kind: kind.id, model, sourceId: model.nativeId, executable: selected.executable, configDir: selected.configDir, bound: true });
        continue;
      }
      const ordered = orderCatalogFamilies(seed.models.filter(model => model.familyId).map(model => ({ channelId: seed.id, model })));
      const seen = new Set<string>();
      for (const { model: current } of ordered) {
        if (!current.familyId || !current.generation || seen.has(current.familyId)) continue;
        const base = entry(current);
        if (!base || base.chatState === 'inactive' || base.activation?.state === 'inactive' ||
          !(base.chatState === 'active' || channel.activation?.state === 'active' && base.activation?.state === 'active')) continue;
        const source = login(current);
        if (!source) continue;
        if (base.activation?.state === 'active') seen.add(current.familyId);
        const [major, minor] = current.generation;
        for (const { model } of ordered) {
          if (model.familyId !== current.familyId || !model.generation) continue;
          if (model.generation[0] < major || model.generation[0] === major && model.generation[1] <= minor) break;
          if (wanted?.nativeId && model.nativeId !== wanted.nativeId) continue;
          const row = entry(model), existing = login(model), key = JSON.stringify([kind.id, model.nativeId]);
          if (found.has(key)) break;
          if ((!wanted && dismissed.has(key)) || row?.activation?.state === 'inactive' || row?.chatState === 'inactive') continue;
          if (existing && row && row.activation !== null) continue;
          if (isRetiredCatalogModel({ model }, now) || row && isRetiredCatalogModel(row, now)) continue;
          if (existing === undefined || existing && (existing.configDir !== source.configDir || existing.executable !== source.executable)) continue;
          found.set(key, { kind: kind.id, model, sourceId: current.nativeId, executable: source.executable, configDir: source.configDir, bound: Boolean(existing) });
          break;
        }
      }
    }
    return found;
  }
  async function current(signal?: AbortSignal, wanted?: ModelOfferRequest, consent?: string) {
    const selected = await globalConfigOptions(options);
    const snapshot = await host.openModelInspection!(root, scopeId, selected, signal);
    try {
      if (!snapshot.host.inspectModelCatalog || !snapshot.config['provider_invocation_profiles']) return new Map<string, never>();
      const catalog = await snapshot.host.inspectModelCatalog(root, { schemaVersion: 1, scopeId }, selected);
      return candidates(snapshot.config, catalog, wanted, consent);
    } finally { snapshot.dispose(); }
  }
  const present = (rows: ReturnType<typeof candidates>): ModelOffer[] => Array.from(rows, ([key, { kind, model, sourceId, executable, configDir, bound }]) => {
    const name = 'displayName' in model && model.displayName || model.nativeId;
    return { kind, nativeId: model.nativeId, label: t('tui.model.newer', { model: name }, locale), notice: t('tui.model.newNotice', { model: name }, locale),
      dismiss: () => dismissed.add(key),
      question: t('tui.model.newQuestion', { model: model.nativeId, source: sourceId }, locale), hints: t('tui.model.newKeys', {}, locale),
      async login(consent = false) {
        const fresh = (await current(undefined, { nativeId: model.nativeId }, consent ? key : undefined)).get(key);
        if (!fresh || fresh.executable !== executable || fresh.configDir !== configDir || fresh.bound !== (consent || bound))
          throw ErrorRegistry.createError('MODEL_ACTIVATION_REVISION_CONFLICT');
        return { executable, configDir };
      } };
  });
  return { from: (config: ResolvedConfig, catalog: ModelCatalogInspection) => present(candidates(config, catalog)),
    read: async (signal?: AbortSignal, wanted?: ModelOfferRequest) => host.openModelInspection && host.providerConnect ? present(await current(signal, wanted)) : [] };
}
