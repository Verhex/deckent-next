import type { ModelInspectionSnapshot } from '#composition/core/model-inspection/index.js';
import type { ClaudeRateLimit } from '#capabilities/index.js';
import { resolveConfiguredModelUse, modelUseNative } from '#composition/core/model-use/index.js';
import { createSiwcResponsesPort, SIWC_INFERENCE, siwcResponsesDefinitionSchema, createNativeCliHeadlessPort, isNativeCliHeadlessAdapter, shellSandboxCapabilities } from '#adapters/index.js';
import { withConfiguredSiwcModel } from '#composition/core/siwc/index.js';
import { isDeepStrictEqual } from 'node:util';
import { createOpenRouterOpenAiPricedNative, OpenRouterPricingError, PROVIDER_CONNECT_REGISTRY, openSqliteModelCatalogReader } from '#adapters/index.js';
import { ModelInvocationError, modelInvocationProfileSchema, PROVIDER_SPEND_SCOPE_BUDGET_ID, type ModelBindingDefinition, type ModelInvocationProfile } from '#domain/index.js';
import { modelInvocationProfileDigest, subscriptionActor, OAuthConnectionError, ProviderSpendError, providerSpendLocalZeroTariff, checkModelInvocationCapacity, type ModelInvocationNativePort, type ModelInvocationSpendingAuthority, type ModelInvocationSpendingInput } from '#engine/index.js';
import { createOpenAiChatPricedNative, isOpenAiChatHttpAdapter, parseOpenAiChatHttpDefinition, createOpenRouterPricedNative, OPENROUTER_CHAT_HTTP_ADAPTER_ID, OPENROUTER_CHAT_HTTP_ADAPTER_VERSION, parseOpenRouterChatDefinition, type OpenRouterPricedNative, fetchOpenRouterTariff, createOpenRouterTariffCache, type OpenRouterMetadataObservation, providerSpendingConfiguredBudget, openSqliteProviderSpendAccountReader, createAnthropicMessagesPricedNative, parseAnthropicMessagesDefinition, createDecisionHttpNativePort, decisionHttpAdapter, parseDecisionHttpDefinition, quoteDecisionHttpOperatorTariff, ANTHROPIC_MESSAGES_HTTP_ADAPTER_ID, ANTHROPIC_MESSAGES_HTTP_ADAPTER_VERSION, type AnthropicMessagesPricedNative, localPrefixCacheSalt } from '#adapters/index.js';
import { ErrorRegistry, getConfigKnownSecrets, globalStateRoot, inspectNativeStateCustody, type ConfigLoadOptions, type TrustedClock } from '#platform/index.js';
import { admitInvocationCredential, scopedInvocationCredentialResolver } from './credential.js';
import { createCatalogTariffLookup } from '#engine/index.js';
import type { loadInvocationContext } from './context.js';

export async function readHeadlessGovernedUse(profile: ModelInvocationProfile, options: ConfigLoadOptions): Promise<'outside-installation' | null> {
  if (!isNativeCliHeadlessAdapter(profile.adapter)) return null;
  const custody = await inspectNativeStateCustody(profile.adapter.definition, options.env);
  return custody === 'outside-installation' ? custody : null;
}
import { invocationEffectAuthority } from './authority.js';
/** Internal agent transport, bound to one exact profile and invocation; never accepted from a wire request. */
export interface ModelInvocationNativeBinding {
  readonly profileDigest: string;
  readonly port: ModelInvocationNativePort;
  recheck(): Promise<void>;
  admit(signal?: AbortSignal): Promise<void>;
}
/** One tariff per (endpoint, model, tag, CA) for the process lifetime of the freshness window: calls inside it make no metadata request. The fetcher is resolved per miss. */
const tariffCache = createOpenRouterTariffCache((options, now, signal) => fetchOpenRouterTariff(options, now, signal));
// A shared acquisition knows only the remote route. Attribute a refusal to the caller's own catalog row.
function refuseTariff(error: unknown, reference: ModelInvocationProfile['reference']): never {
  if (!(error instanceof OpenRouterPricingError) || error.code === 'METADATA_CANCELLED') throw error;
  if (error.code === 'PRIVACY_UNAVAILABLE') throw new ProviderSpendError('PROVIDER_SPEND_DATA_POLICY_REFUSED');
  if (error.code === 'METADATA_UNAVAILABLE' || error.code === 'METADATA_TIMEOUT' || error.code === 'STALE_TARIFF' || error.code === 'ENDPOINT_UNAVAILABLE')
    throw new ProviderSpendError('PROVIDER_SPEND_TARIFF_UNAVAILABLE');
  throw new ProviderSpendError('PROVIDER_SPEND_TARIFF_INVALID', undefined, reference);
}
type InvocationNativeContext = Awaited<ReturnType<typeof loadInvocationContext>>;
/** S3-5: a headless CLI runs in the bubblewrap realm this environment's service measured (launcher under its global state root). */
export const configuredBubblewrap = (options: ConfigLoadOptions = {}) => async () => (await shellSandboxCapabilities(globalStateRoot(options.env ?? process.env))).bubblewrap;
/** VLLM-CACHE-SALT: the installation's own salt secret (created on first use in an older installation), never the integrity key. */
const installationCacheSalt = (context: InvocationNativeContext, scopeId: string) => localPrefixCacheSalt(context.layout, scopeId, context.config.approvals.keyFile, true);
/** One invocation-scoped registry owns the exact OpenRouter native/quote pair. Metadata acquisition is unauthenticated and completes before pure preparation; credential resolution remains send-only. Tariff acquisition, preparation, quote and send read one trusted clock: the host wall may step backwards between them (I40), and the platform floor, not raw Date.now, keeps them ordered within this process. */
export function createConfiguredModelInvocationNative(context: InvocationNativeContext, options: ConfigLoadOptions, clock: TrustedClock, readOnly = false, agent?: ModelInvocationNativeBinding, snapshot?: ModelInspectionSnapshot, onPaidUsage?: (limit: ClaudeRateLimit, signal?: AbortSignal) => Promise<void>) {
  const now = () => clock.sample().wallMs, isolation = configuredBubblewrap(options);
  const catalogTariff = createCatalogTariffLookup(async () => openSqliteModelCatalogReader(await context.path(), { busyTimeoutMs: context.config.storage.sqlite.busyTimeoutMs }));
  // The scope's ledger account wins (governed create/revision, stage 1); a configured budget alone opens the first account; neither: unavailable.
  const budgetFor = async (scopeId: string, config?: Readonly<Record<string, unknown>>) => {
    const configured = providerSpendingConfiguredBudget(config ?? await context.freshConfig(), scopeId), reader = await openSqliteProviderSpendAccountReader(await context.path(), { busyTimeoutMs: context.config.storage.sqlite.busyTimeoutMs });
    try {
      const snapshot = await reader.loadSnapshot({ schemaVersion: 1, scopeId, budgetId: configured?.budgetId ?? PROVIDER_SPEND_SCOPE_BUDGET_ID, budgetRevision: configured?.revision ?? 1 });
      const current = snapshot.checkpoint?.account.budget, only = current && configured ? null : current ?? configured;
      if (!current || !configured) { if (!only) throw new ProviderSpendError('PROVIDER_SPEND_UNAVAILABLE'); return only; }
      if (current.budgetId !== configured.budgetId || current.currency !== configured.currency || current.revision < configured.revision)
        throw new ProviderSpendError('PROVIDER_SPEND_CONFLICT');
      return current;
    } finally { reader.close(); }
  };
  // Lead 2026-10-10 (E2 1a): every operator tariff passes currency validation; the literal-loopback exemption waives money only, never validation.
  const exempt = async (scopeId: string, quote: { currency: string }) => { const budget = await budgetFor(scopeId).catch((error: unknown) => {
    if (error instanceof ProviderSpendError && error.code === 'PROVIDER_SPEND_UNAVAILABLE') return null; throw error; });
    if (quote.currency !== (budget?.currency ?? PROVIDER_CONNECT_REGISTRY.profileDefaults.currency)) throw new ProviderSpendError('PROVIDER_SPEND_CONFLICT'); return null; };
  let selected: { profile: ModelInvocationProfile; priced: OpenRouterPricedNative | ReturnType<typeof createOpenRouterOpenAiPricedNative>; cell: { observation?: OpenRouterMetadataObservation } } | undefined;
  let anthropic: { profile: ModelInvocationProfile; priced: AnthropicMessagesPricedNative } | undefined;
  let openai: ReturnType<typeof createOpenAiChatPricedNative> | undefined;
  const originals = new WeakMap<ModelInvocationNativePort, ModelInvocationNativePort>();
  const rawNatives = Object.freeze({
    resolve(profileInput: ModelInvocationProfile): ModelInvocationNativePort | null {
      const profile = modelInvocationProfileSchema.parse(profileInput);
      if (agent) {
        if (!isNativeCliHeadlessAdapter(profile.adapter) || modelInvocationProfileDigest(profile) !== agent.profileDigest) throw new ModelInvocationError('MODEL_INVOCATION_PROFILE_CONFLICT');
        return agent.port;
      }

      if (profile.adapter.id === SIWC_INFERENCE.adapter.id && profile.adapter.version === SIWC_INFERENCE.adapter.version) {
        const definition = siwcResponsesDefinitionSchema.parse(profile.adapter.definition);
        if (!isDeepStrictEqual(definition.owner, subscriptionActor(context.principal).owner)) throw new OAuthConnectionError('OAUTH_CONNECTION_DENIED');
        return createSiwcResponsesPort({ now, lease: (id, signal) => withConfiguredSiwcModel(context.config.projectRoot, profile, context.principal, options, 'lease',
          (app, caller) => app.lease(id, caller, signal)) });
      }
          // 1b: the call's known secrets also redact a CLI's stderr summary (the evidence of an incomplete turn).
      if (isNativeCliHeadlessAdapter(profile.adapter)) return createNativeCliHeadlessPort({ now, isolation, knownSecrets: getConfigKnownSecrets(context.config), ...(onPaidUsage ? { onPaidUsage } : {}), paidExtraUsage: context.config.models.headless.paidExtraUsage });
      if(profile.adapter.id===decisionHttpAdapter.id&&profile.adapter.version===decisionHttpAdapter.version){
        const definition=parseDecisionHttpDefinition(profile.adapter.definition); return createDecisionHttpNativePort({resolveCredential:scopedInvocationCredentialResolver(context,profile,definition.authentication,options)});
      }
      if (profile.adapter.id === ANTHROPIC_MESSAGES_HTTP_ADAPTER_ID && profile.adapter.version === ANTHROPIC_MESSAGES_HTTP_ADAPTER_VERSION) {
        const definition = parseAnthropicMessagesDefinition(profile.adapter.definition);
        const priced = createAnthropicMessagesPricedNative({ resolveCredential: scopedInvocationCredentialResolver(context, profile, definition.authentication, options, readOnly ? snapshot : undefined), catalogTariff });
        anthropic = { profile, priced }; return priced.native;
      }
      if (isOpenAiChatHttpAdapter(profile.adapter)) {
        const definition = parseOpenAiChatHttpDefinition(profile.adapter.definition);
        if (definition.tariff.kind === 'openrouter-endpoint') {
          const cell: { observation?: OpenRouterMetadataObservation } = {}, priced = createOpenRouterOpenAiPricedNative({
            currentObservation: () => { if (!cell.observation) throw new ProviderSpendError('PROVIDER_SPEND_UNAVAILABLE'); return cell.observation; },
            now, resolveCredential: scopedInvocationCredentialResolver(context, profile, definition.authentication, options, readOnly ? snapshot : undefined) });
          selected = { profile, priced, cell }; return priced.native;
        }
        openai = createOpenAiChatPricedNative({ resolveCredential: scopedInvocationCredentialResolver(context, profile, definition.authentication, options, readOnly ? snapshot : undefined), catalogTariff,
          cacheSalt: scopeId => readOnly ? localPrefixCacheSalt(context.layout, scopeId, context.config.approvals.keyFile, false) : installationCacheSalt(context, scopeId) }); return openai.native;
      }
      if (profile.adapter.id !== OPENROUTER_CHAT_HTTP_ADAPTER_ID || profile.adapter.version !== OPENROUTER_CHAT_HTTP_ADAPTER_VERSION) return null;
      const definition = parseOpenRouterChatDefinition(profile.adapter.definition); const cell: { observation?: OpenRouterMetadataObservation } = {};
      const priced = createOpenRouterPricedNative({
        currentObservation: () => { if (!cell.observation) throw new ProviderSpendError('PROVIDER_SPEND_UNAVAILABLE'); return cell.observation; },
        now, resolveCredential: scopedInvocationCredentialResolver(context, profile, definition.transport.authentication, options),
      });
      selected = { profile, priced, cell }; return priced.native;
    },
    // PRE-8 v2 credential-source decision: for the headless CLI it is the preflight (version, flags, login kind; no model call), typed and before
    // any claim; read-only views never spawn it.
    admit: async (profile: ModelInvocationProfile, signal?: AbortSignal) => {
      await resolveConfiguredModelUse(context.config.projectRoot, profile, context.principal, options, readOnly ? snapshot : undefined);
      if (agent) { await agent.recheck(); return agent.admit(signal); }
      if (profile.adapter.id === SIWC_INFERENCE.adapter.id) {
        const definition = siwcResponsesDefinitionSchema.parse(profile.adapter.definition);
        return withConfiguredSiwcModel(context.config.projectRoot, profile, context.principal, options, 'inspect', async (app, caller) => { await app.inspectForLease(definition.connectionId, caller); }, readOnly ? snapshot : undefined)
          .catch((error: unknown) => {
            if (error instanceof OAuthConnectionError && error.code === 'OAUTH_CONNECTION_REFRESH_TOO_EARLY') throw ErrorRegistry.createError(error.code);
            if (error instanceof OAuthConnectionError && error.code === 'SIWC_STORE_NOT_PERSONAL' && error.reason === 'binding-changed') {
              throw ErrorRegistry.createError(error.code, { params: { reason: error.reason } });
            }
            throw error;
          });
      }
      return isNativeCliHeadlessAdapter(profile.adapter)
        ? readOnly ? undefined : createNativeCliHeadlessPort({ now, isolation }).preflight(profile, signal) : admitInvocationCredential(context, profile, options, readOnly ? snapshot : undefined);
    },
    async acquire(input: { readonly profile: ModelInvocationProfile; readonly definition: ModelBindingDefinition; readonly native: ModelInvocationNativePort }, signal?: AbortSignal): Promise<void> {
      const openaiDefinition = isOpenAiChatHttpAdapter(input.profile.adapter) ? parseOpenAiChatHttpDefinition(input.profile.adapter.definition) : null;
      const metadataTariff = openaiDefinition?.tariff.kind === 'openrouter-endpoint' ? openaiDefinition.tariff : null;
      if (input.profile.adapter.id !== OPENROUTER_CHAT_HTTP_ADAPTER_ID && !metadataTariff) return;
      const current = selected;
      if (!current || (originals.get(input.native) ?? input.native) !== current.priced.native || !isDeepStrictEqual(input.profile, current.profile)) throw new ProviderSpendError('PROVIDER_SPEND_CONFLICT');
      // Reject absent/revoked scope authority before the metadata network effect.
      await budgetFor(input.profile.scopeId, await invocationEffectAuthority(context, input.profile)(signal));
      const definition = metadataTariff ? { ...metadataTariff, transport: openaiDefinition! } : parseOpenRouterChatDefinition(input.profile.adapter.definition);
      const acquisition = { endpoint: definition.metadataEndpoint, modelId: input.definition.model.nativeId, endpointTag: definition.endpointTag,
        ...definition.metadataLimits, ...(definition.transport.tls ? { caPem: definition.transport.tls.caPem } : {}) };
      const observation = readOnly ? tariffCache.peek(acquisition, now())
        : await tariffCache.get(acquisition, now, signal).catch((error: unknown) => refuseTariff(error, input.profile.reference));
      if (!observation) throw new ProviderSpendError('PROVIDER_SPEND_TARIFF_UNCACHED');
      current.cell.observation = observation;
    },
  });
  const spending: ModelInvocationSpendingAuthority = Object.freeze({
    checkCapacity: (spending: Awaited<ReturnType<ModelInvocationSpendingAuthority['authorize']>>) => checkModelInvocationCapacity(async () => openSqliteProviderSpendAccountReader(await context.path(), { busyTimeoutMs: context.config.storage.sqlite.busyTimeoutMs }), spending),
    async authorize(input: ModelInvocationSpendingInput) {
      if(input.profile.adapter.id===decisionHttpAdapter.id&&input.profile.adapter.version===decisionHttpAdapter.version){
        const quote=quoteDecisionHttpOperatorTariff(input), budget=providerSpendLocalZeroTariff(input.profile,quote)?await exempt(input.command.scopeId,quote):await budgetFor(input.command.scopeId); return Object.freeze({budget,quote});
      }
      if (isOpenAiChatHttpAdapter(input.profile.adapter)) {
        if (parseOpenAiChatHttpDefinition(input.profile.adapter.definition).tariff.kind === 'openrouter-endpoint') {
          if (!selected || !isDeepStrictEqual(input.profile, selected.profile)) throw new ProviderSpendError('PROVIDER_SPEND_UNAVAILABLE');
          const budget = await budgetFor(input.command.scopeId); return Object.freeze({ budget, quote: selected.priced.quote(input) });
        }
        // Operator-declared tariff: the same scope budget, reservation and ledger settlement as priced providers;
        // only a literal zero tariff on a literal loopback endpoint (PROVIDER-LOCALITY) skips the budget and reservation.
        if (!openai) throw new ProviderSpendError('PROVIDER_SPEND_UNAVAILABLE');
        const quote = openai.quote(input), budget = providerSpendLocalZeroTariff(input.profile, quote) ? await exempt(input.command.scopeId, quote) : await budgetFor(input.command.scopeId);
        return Object.freeze({ budget, quote });
      }
      if (input.profile.adapter.id === ANTHROPIC_MESSAGES_HTTP_ADAPTER_ID && input.profile.adapter.version === ANTHROPIC_MESSAGES_HTTP_ADAPTER_VERSION) {
        // Published tariff from the profile: the same scope budget and reservation as priced providers (settlement limit: review.md, checkpoint A).
        if (!anthropic || !isDeepStrictEqual(input.profile, anthropic.profile)) throw new ProviderSpendError('PROVIDER_SPEND_UNAVAILABLE');
        const budget = await budgetFor(input.command.scopeId); return Object.freeze({ budget, quote: anthropic.priced.quote(input) });
      }
      const current = selected;
      if (!current || input.profile.adapter.id !== OPENROUTER_CHAT_HTTP_ADAPTER_ID
        || !isDeepStrictEqual(input.profile, current.profile)) throw new ProviderSpendError('PROVIDER_SPEND_UNAVAILABLE');
      const budget = await budgetFor(input.command.scopeId); return Object.freeze({ budget, quote: current.priced.quote(input) });
    },
  });
  const natives = { ...rawNatives, resolve(profile: ModelInvocationProfile) { const raw = rawNatives.resolve(profile); if (!raw) return null; const port = agent ? { ...raw, async send(...args: Parameters<ModelInvocationNativePort['send']>) { await agent.recheck(); return raw.send(...args); } } : raw; const guarded = modelUseNative(context.config.projectRoot, profile, context.principal, options, port, readOnly ? snapshot : undefined); originals.set(guarded, port); return guarded; } };
  return Object.freeze({ natives, spending });
}
