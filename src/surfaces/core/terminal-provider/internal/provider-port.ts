import type { SecretProjectTarget } from '#engine/index.js';
import { modelConnectLines, staleActivationLines, workerChannelText } from '#surfaces/core/work-labels/index.js';
import { connectBindingNotes, connectWorkerFacts, connectWorkerNote } from '#surfaces/core/cli-models/index.js';
import { randomUUID } from 'node:crypto';
import { globalConfigOptions, isCodedError, DeckentError, ErrorRegistry, loadConfig, messageText, terminalSafeText, t, type ConfigLoadOptions, type Locale } from '#platform/index.js';
import type { ModelConnectCommand, ModelConnectResult, ModelReference } from '#domain/index.js';
import { configuredInvocationProfiles, isUnknownSecretChange, buildInferenceServingPlan, modelInvocabilityText, readInferenceServingProfile } from '#engine/index.js';
import type { PanelLine, ProviderConnectOutcome, ProviderConnectRequest, ProviderModelOutcome, ProviderModelRequest, ProviderPanelKind, ProviderPanelPort, ProviderSecretGrantPort } from '#surfaces/core/terminal-panels/index.js';
import { storeReviewText } from '#surfaces/core/cli-kit/index.js';
import type { ProviderConnectKindView, ProviderConnectProbeView, ProviderPanelHost, ProviderWindowPort, SubscriptionReadinessPort } from './context.js';
import { subscriptionPort } from './subscription-port.js';
import { providerDisplayName, providerKindLabel } from './provider-label.js';
import { subscriptionReadinessPort, subscriptionReadinessText } from './readiness.js';
import presentation from './presentation.json' with { type: 'json' };
/** The words of a kind: its catalog key comes with the adapter's data (an unknown key from newer data keeps the kind's id). */
function kindLabel(kind: ProviderConnectKindView | undefined, id: string, locale: Locale): string {
  return kind ? providerKindLabel(kind, locale) : id;
}
/** The check's typed outcome in words (the secret lane's rejection kinds, then unreachable / unexpected). */
export function providerOutcomeWord(probe: ProviderConnectProbeView, locale: Locale): string {
  switch (probe.outcome) {
    // A provider without a free read (T4-B: Z.ai): nothing was sent.
    case 'ok': return probe.httpStatus === null && probe.key === 'unverified' ? t('tui.provider.outcome.okNoCheck', {}, locale) : probe.key === 'verified' ? t('tui.provider.outcome.ok', {}, locale) : probe.key === 'none' ? t('tui.provider.outcome.okNoKey', {}, locale)
      : t('tui.provider.outcome.okUnverified', {}, locale);
    case 'credential-rejected': return t('tui.provider.outcome.credentialRejected', {}, locale);
    case 'access-denied': return t('tui.provider.outcome.accessDenied', {}, locale);
    case 'spend-limit': return t('tui.provider.outcome.spendLimit', {}, locale);
    case 'rate-limit': return t('tui.provider.outcome.rateLimit', {}, locale);
    case 'limit-reached': return t('tui.provider.outcome.limitReached', {}, locale);
    case 'unreachable': return t('tui.provider.outcome.unreachable', {}, locale);
    default: return t('tui.provider.outcome.unexpected', { status: probe.httpStatus ?? '-' }, locale);
  }
}
function endpointWord(reason: string, locale: Locale): string {
  switch (reason) {
    case 'url-credentials': return t('tui.provider.endpoint.credentials', {}, locale);
    case 'url-query': return t('tui.provider.endpoint.query', {}, locale);
    case 'url-insecure-remote': return t('tui.provider.endpoint.insecureRemote', {}, locale);
    case 'url-scheme-refused': return t('tui.provider.endpoint.scheme', {}, locale);
    default: return t('tui.provider.endpoint.invalid', {}, locale);
  }
}
const credentialRefs = (config: Record<string, unknown>, scopeId: string): readonly string[] => {
  const profiles = configuredInvocationProfiles(config);
  return profiles.flatMap(profile => {
    const value = profile as { scopeId?: unknown; adapter?: { definition?: { authentication?: { credentialRef?: unknown } } } };
    const ref = value.adapter?.definition?.authentication?.credentialRef;
    return value.scopeId === scopeId && typeof ref === 'string' ? [ref] : [];
  });
};
/**
 * Who can read a stored key, in the same words `doctor` uses for each Core backend (SECRET-AT-REST 1c); another backend (or one not read yet)
 * gets the general note, which the secret lane may replace (`tui.panel.provider.transparency`).
 */
function custodyText(backend: string, locale: Locale): string {
  if (backend === '-') return t('tui.panel.provider.storeUnresolved', {}, locale);
  if (backend === 'core.secret-store.env@1') return t('doctor.secretStore.custody.env', {}, locale).trim();
  if (backend === 'core.secret-store.file@1') return t('doctor.secretStore.custody.file', {}, locale).trim();
  if (backend === 'core.secret-store.encrypted-file@1') return t('doctor.secretStore.custody.encryptedFile', {}, locale).trim();
  return t('tui.panel.provider.transparency', { backend }, locale);
}

type Host = ProviderPanelHost
  & { observeSetup?: (root: string, options: ConfigLoadOptions) => Promise<{ observation: { families?: Readonly<Record<string, unknown>> } }> };
async function workerReadiness(host: Host, root: string, scopeId: string, options: ConfigLoadOptions, channelId: string, locale: Locale) { // BeUser D-05b
  const channel = (await host.inspectModelCatalog?.(root, { schemaVersion: 1, scopeId }, options).catch(() => null))?.channels.find(row => row.channelId === channelId);
  return channel?.access === 'allowed' && channel.channel.kind === 'native-cli' && channel.channel.cli ? workerChannelText(channel.channel.cli, channel.activation?.state === 'active',
    (await host.observeSetup?.(root, options).catch(() => null))?.observation.families ?? null, locale) : null;
}
/** A role-only CLI subscription serves the Brain (planning, BeUser); an opted-in terminal text family uses ordinary chat readiness. A role-only family refuses by protocol
 * (MODEL_INVOCATION_UNAVAILABLE), which is its expected state, never "unavailable". Any other refusal keeps its own words. */
const brainOnly = (kind: ProviderConnectKindView | undefined, rows: readonly Readonly<{ invocable: boolean; reason: { code: string } | null }>[]) =>
  Boolean(kind?.headlessLogin) && !kind?.terminalTextChat && rows.length > 0 && rows.every(row => !row.invocable && row.reason?.code === 'MODEL_INVOCATION_UNAVAILABLE');
const PULL = 'pull:available';
/** R1a: "connect all" names what a subscription offers, never priced (API) models. */
const pullLabel = (kind: ProviderConnectKindView | undefined, locale: Locale) => kind?.billing === 'subscription' ? t('tui.provider.pull.subscription', {}, locale) : t('tui.provider.pull', {}, locale);
const SEED = 'seed:', DECLARED = 'ref:', LEGACY = 'legacy:';
/** A model's provider is the connection's catalog provider, or the connection id plus an address digest. */
const providesModel = (kind: Pick<ProviderConnectKindView, 'id' | 'catalogProviderId'>, providerId: string) => providerId === kind.catalogProviderId || new RegExp(`^${kind.id}-[0-9a-f]{32}$`, 'u').test(providerId);
const referenceKey = (reference: ModelReference) => `${reference.providerId}@${reference.providerVersion}/${reference.modelId}@${reference.modelVersion}`;
/**
 * The terminal `/provider` window's port (T4 PROVIDER-CONNECT). It lists the kinds the host's adapter data names, the key name each is kept
 * under (names only: values are never read back) and how many of this scope's invocation profiles name that key. Connect runs the free check
 * and, only when it passes, sends the key to the installation's secret store through the runtime service (`setSecret`: policy cell `secret`,
 * audited, never the value). The key is never echoed, logged, audited, put in a returned row or in the environment; no worker sees it. Binding
 * models to the key stays the governed catalog/profile path (open owner decision): the result names the next step instead.
 */
/** Model connections of this terminal waiting for an approval: the same choice continues under its command id (display state, never authority). */
const pendingConnections = new Map<string, Readonly<{ commandId: string; connectionId?: string }>>(), PENDING_CONNECTIONS_KEPT = 32, answered = new Set<string>(); // AYSE-R2-05: providers whose server answered this session
/** The request's own entry only: a connect with another consent, account or workspace neither uses nor drops it. */
const keepPending = (key: string, waits: Readonly<{ commandId: string; connectionId?: string }> | null) => {
  if (waits) pendingConnections.set(key, waits); else pendingConnections.delete(key);
  while (pendingConnections.size > PENDING_CONNECTIONS_KEPT) pendingConnections.delete(pendingConnections.keys().next().value!);
};
type DeclaredConnectionModel = Readonly<{ id: string; label: string; detail: string; family: readonly string[] }>;
async function connectionModelRows(kind: ProviderConnectKindView, connect: NonNullable<Host['providerConnect']>, enabled: boolean,
  declared: readonly DeclaredConnectionModel[], locale: Locale): Promise<ProviderPanelKind['models']> {
  if (!enabled || !kind.connectFamily) return [];
  if (kind.pull === 'available') return [{ id: PULL, label: pullLabel(kind, locale), detail: '' }];
  if (kind.seeded && connect.seedModels) return (await connect.seedModels(kind.id).catch(() => [])).map(model => ({ id: `${SEED}${model.nativeId}`,
    label: model.displayName, detail: model.nativeId, ...(model.priced === false ? { blocked: kind.id === 'zai-cn-api'
      ? t('tui.provider.model.currencyUnsupported', {}, locale) : t('tui.provider.model.priceUnverified', {}, locale) } : {}) }));
  return declared.filter(model => model.family.includes(kind.connectFamily!)).map(({ id, label, detail }) => ({ id, label, detail }));
}
function discoveryPort(root: string, scopeId: string, connect: NonNullable<Host['providerConnect']>, selected: () => ConfigLoadOptions, locale: Locale):
  Pick<ProviderPanelPort, 'listModels'> {
  if (!connect.discoverModels) return {};
  return { async listModels(kind, endpoint) {
    return (await connect.discoverModels!(root, scopeId, kind, endpoint, selected())).map(model => ({ id: `${SEED}${model.nativeId}`,
      label: model.displayName, detail: model.nativeId, ...(model.priced ? {} : { blocked: t('tui.provider.model.priceRequired', {}, locale) }) }));
  } };
}
/** What a connection made usable, its own reference first (the window offers the first one that can be used now). */
const connectedModels = (result: ModelConnectResult): Readonly<{ models?: readonly ModelReference[] }> => result.status !== 'connected' ? {}
  : { models: [result.reference, ...(result.models ?? []).flatMap(row => row.state === 'connected' && row.reference ? [row.reference] : [])] };
const pulledOutcome = (pull: Pick<ProviderConnectOutcome, 'models' | 'workspaces'> | undefined) => ({ ...(pull?.workspaces ? { workspaces: pull.workspaces } : {}), ...(pull?.models ? { models: pull.models } : {}) });
export function providerPanelPort(root: string, scopeId: string, host: Host & { providerConnect: NonNullable<Host['providerConnect']> }, options: ConfigLoadOptions, locale: Locale,
  errorText: (error: unknown) => string, secretGrant?: ProviderSecretGrantPort, onboarding = false): ProviderWindowPort {
  const supplied = options;
  let consentTarget: SecretProjectTarget | undefined;
  const connect = host.providerConnect; let backend = '-', isolation: unknown = null; // PV 2a: the last isolation refusal read for the list
  const measureIsolation = async () => isolation = connect.isolationRefusal && connect.kinds.some(kind => kind.headlessLogin) ? await connect.isolationRefusal(options).catch((error: unknown) => error) : null;
  const unstored = (unknown: boolean, name: string) => unknown ? t('tui.provider.key.unknown', { name }, locale) : t('tui.provider.key.notStored', {}, locale);
  // The selection of the last refresh, read at each call: a readiness read never follows the name to another folder.
  const selectedReadiness = () => subscriptionReadinessPort(root, scopeId, host, options);
  const subscriptionReadiness: SubscriptionReadinessPort = { recognizes: reference => selectedReadiness().recognizes(reference),
    inspectMany: (surface, references) => selectedReadiness().inspectMany(surface, references), inspect: (surface, reference) => selectedReadiness().inspect(surface, reference) };
  const kindOf = (id: string): ProviderConnectKindView | undefined => connect.kinds.find(kind => kind.id === id);
  const connectErrorText = (error: unknown) => [
    error instanceof DeckentError && error.code === 'MODEL_CONNECT_NO_AVAILABLE' ? error.localize?.(locale).message ?? errorText(error) : errorText(error),
    ErrorRegistry.localHeadlessPathDetail(error, locale)].filter(Boolean).join('\n');
  const refs = async () => credentialRefs(await loadConfig(root, options) as Record<string, unknown>, scopeId);
  /** The connect's worker note from the facts read after the connect (unreadable configuration: null, no claim about work kinds). */
  const workerNote = async (result: ModelConnectResult) => {
    const facts = await loadConfig(root, { ...options, heal: false }).then(config => connectWorkerFacts(config, result)).catch(() => null), note = connectWorkerNote(result, facts, locale, onboarding);
    return [...(note ? [note] : []), ...connectBindingNotes(facts, locale)];
  };
  /** `connected`: the governed connection's own status (R2b), never inferred from the tone of a readiness row. */
  const pullModels = async (kind: ProviderConnectKindView, endpoint: string | null, lines: PanelLine[], workspaceRequired: boolean):
    Promise<Readonly<{ connected: boolean; models?: readonly ModelReference[]; workspaces?: readonly Readonly<{ id: string; name: string }>[] }>> => {
    if (!host.connectModel || kind.pull !== 'available' || !kind.connectFamily) return { connected: false };
    try {
      const workspaces = workspaceRequired && connect.workspaces ? await connect.workspaces(root, scopeId, kind.id, endpoint, options) : [];
      if (workspaces.length > 1) return { connected: false, workspaces };
      if (workspaceRequired && !workspaces.length) { lines.push({ label: '', text: t('tui.workspace.required', {}, locale), tone: 'warning' }); return { connected: false }; }
      const result = await host.connectModel(root, { schemaVersion: 1, commandId: `provider-${randomUUID()}`, scopeId, connection: kind.id, endpoint,
        model: { pull: 'available' }, ...(workspaces[0] ? { workspaceId: workspaces[0].id } : {}) }, options);
      lines.push(...modelConnectLines(result, kindLabel(kind, kind.id, locale), locale, kind.billing, await workerNote(result)).filter(row => row.text !== t('tui.provider.model.next', {}, locale))); for (const model of result.models ?? []) if (model.reference) answered.add(model.reference.providerId);
      const reading = await host.inspectInvocableModels?.(root, scopeId, options);
      const usable = reading?.models.find(row => row.availability.invocable && result.models?.some(model => model.reference && referenceKey(model.reference) === referenceKey(row.reference)));
      const done = { connected: result.status === 'connected', ...connectedModels(result) };
      if (kind.headlessLogin && kind.terminalTextChat && result.status === 'connected') {
        const readiness = await subscriptionReadiness.inspect('chat', result.reference);
        lines.push({ label: '', text: subscriptionReadinessText(readiness, locale, kind.id), tone: readiness.state === 'unavailable' || readiness.state !== 'ready' && readiness.governedUse ? 'warning' : 'success' }); return done;
      }
      const worker = usable ? null : await workerReadiness(host, root, scopeId, options, result.reference.providerId, locale);
      if (worker) { lines.push({ label: '', text: worker }); return done; }
      if (!usable && result.status === 'connected' && brainOnly(kind, (reading?.models ?? []).filter(row => result.models?.some(model => model.reference && referenceKey(model.reference)
        === referenceKey(row.reference))).map(row => row.availability))) { lines.push({ label: '', text: t('tui.provider.login.brainOnly', {}, locale), tone: 'success' }); return done; }
      lines.push({ label: '', text: usable ? t('tui.provider.model.next', {}, locale) : t('tui.provider.pull.blocked', { reason: result.status === 'approval-pending' ? result.approval?.approvalId ?? '-' : result.budget?.state === 'missing' ? t('tui.budget.missing', { scope: scopeId }, locale) : t('tui.provider.unavailable', {}, locale) }, locale), tone: usable ? 'success' : 'warning' });
      return done;
    } catch (error) { lines.push({ label: '', text: connectErrorText(error), tone: 'warning' }); return { connected: false }; }
  };
  /** One governed `models.connect` of a chosen model; PV: a CLI subscription also names its login dir and the person's delegated-use choice. */
  async function connectChosen(request: ProviderModelRequest, extra: Pick<ModelConnectCommand, 'cli' | 'delegate'> = {}): Promise<Readonly<{ outcome: ProviderModelOutcome; result: ModelConnectResult | null; observationFailed?: true }>> {
    const kind = kindOf(request.kind), label = kindLabel(kind, request.kind, locale);
    const choice = request.model === PULL ? { pull: 'available' as const } : request.model.startsWith(SEED) ? { nativeId: request.model.slice(SEED.length) } : (() => {
      const match = /^([^@/]+)@(\d+)\/([^@/]+)@(\d+)$/u.exec(request.model.slice(DECLARED.length));
      return match ? { reference: { providerId: match[1]!, providerVersion: Number(match[2]), modelId: match[3]!, modelVersion: Number(match[4]) } } : null;
    })();
    const shown = request.model === PULL ? pullLabel(kind, locale) : 'nativeId' in (choice ?? {}) ? (choice as { nativeId: string }).nativeId : request.model.slice(DECLARED.length);
    const refused = (text: string, phase?: unknown) => ({ result: null,
      failureState: phase === 'before-profile-write' ? 'not-applied' as const : phase === 'profile-written' ? 'applied-unverified' as const : 'unknown' as const, outcome: { connected: false, title: t('tui.provider.model.refused', { model: shown }, locale),
      lines: [{ label: t('tui.provider.model.field.model', {}, locale), text: `${label} · ${shown}` }, ...text.split('\n').map(line => ({ label: t('tui.provider.field.check', {}, locale), text: line, tone: 'warning' as const }))],
      summary: t('tui.provider.model.refused', { model: shown }, locale), approvalId: null } });
    if (!choice) return refused(t('tui.provider.unavailable', {}, locale), 'before-profile-write');
    // A connection waiting for approval continues under the same command id (its config approval names it); anything else is a new command.
    const pendingKey = JSON.stringify([scopeId, request, extra]);
    const command: ModelConnectCommand = { schemaVersion: 1, commandId: pendingConnections.get(pendingKey)?.commandId ?? randomUUID(), scopeId, connection: request.kind,
      endpoint: request.endpoint, ...(request.workspaceId ? { workspaceId: request.workspaceId } : {}), model: choice as ModelConnectCommand['model'], ...extra };
    let result: ModelConnectResult;
    try { result = await host.connectModel!(root, command, options); } catch (error) {
      keepPending(pendingKey, null);
      // PRE-8 v2: a main-vault key without a grant goes back to the window, which offers the first-use card.
      if (isCodedError(error, 'SECRET_GRANT_REQUIRED')) throw error;
      return refused(request.model === PULL && ['MODEL_CONNECT_MODEL_UNKNOWN', 'MODEL_CONNECT_NO_AVAILABLE'].includes(String((error as { code?: unknown } | null)?.code)) ? `${t('tui.provider.pull.none', { kind: label }, locale)} ${connectErrorText(error)}` : connectErrorText(error), error instanceof DeckentError ? error.params?.['connectPhase'] : undefined); // BeUser M-01: nothing to connect, then the typed cause; never an internal id
    }
    keepPending(pendingKey, result.status === 'approval-pending' ? { commandId: command.commandId } : null);
    // Walk A5 #7: a pull is named by its connection and what it connected, never by the menu action that started it.
    const named = request.model === PULL && result.status === 'connected' ? t('tui.provider.pull.connectedName', { kind: label, count: result.models?.filter(model => model.state === 'connected').length ?? 0 }, locale) : shown;
    const partial = result.models?.some(row => row.state !== 'connected') ? t('models.connect.pull.names',
      { models: result.models.filter(row => row.state === 'connected').map(row => terminalSafeText(row.nativeId)).join(', ') }, locale) : '';
    const lines = modelConnectLines(result, named === shown ? `${label} · ${shown}` : named, locale, kind?.billing, await workerNote(result));
    let reading;
    try { reading = result.status === 'connected' ? await host.inspectInvocableModels?.(root, scopeId, options) : null; }
    catch (error) {
      // The mutation already returned success. A failed observation must never turn it into an old consent result or trigger another write.
      const summary = t('tui.provider.login.appliedUnverified', {}, locale);
      const warnings = lines.filter(row => row.label === '' && row.tone === 'warning');
      return { result, observationFailed: true, outcome: { connected: true, title: summary, summary, approvalId: null,
        lines: [...(result.cli?.governedUse ? lines : [...warnings, ...staleActivationLines(result, locale)]), { label: '', text: summary, tone: 'warning' },
          { label: t('tui.provider.field.check', {}, locale), text: errorText(error), tone: 'warning' }] } };
    }
    const candidates = reading?.models.filter(row => referenceKey(row.reference) === referenceKey(result.reference) || result.models?.some(model => model.reference && referenceKey(model.reference) === referenceKey(row.reference))) ?? [];
    const prerequisite = result.status === 'connected' && kind?.headlessLogin && kind.terminalTextChat
      ? await subscriptionReadiness.inspect('chat', result.reference) : null;
    const governedLimit = prerequisite && prerequisite.state !== 'ready' && prerequisite.governedUse;
    const usable = candidates.some(row => row.availability.invocable) && !governedLimit && (!prerequisite || prerequisite.state !== 'unavailable');
    // PV: the readiness read is the terminal chat's (its protocol families); a CLI subscription connects for the Brain, whose check ran isolated at connect.
    const unavailable = prerequisite && (prerequisite.state === 'unavailable' || governedLimit) ? subscriptionReadinessText(prerequisite, locale, request.kind) : brainOnly(kind, candidates.map(row => row.availability)) ? t('tui.provider.login.brainOnly', {}, locale)
      : t('tui.provider.pull.blocked', { reason: candidates[0] ? modelInvocabilityText(candidates[0].availability, locale) : t('tui.provider.unavailable', {}, locale) }, locale);
    const brain = !usable && brainOnly(kind, candidates.map(row => row.availability));
    // Walk A7 E7-2: inside onboarding the next card offers the chat model itself, so the window does not also send the person to /model.
    if (result.status === 'connected' && !(usable && onboarding)) lines.push({ label: '', text: usable ? t('tui.provider.model.next', {}, locale) : unavailable, tone: usable || brain ? 'success' : 'warning' });
    return { result, outcome: result.status === 'connected'
      ? { connected: true, ...(usable ? connectedModels(result) : {}), settled: usable && !partial && !result.notCarried.length && !result.staleActivations?.length, title: t('tui.provider.model.connected', { model: named }, locale), lines, approvalId: null,
        summary: [partial, !usable ? unavailable : result.notCarried.length + (result.staleActivations?.length ?? 0) // K4: a model left at an older revision needs activation too
          ? t('tui.provider.model.summaryNotCarried', { model: named, count: result.notCarried.length + (result.staleActivations?.length ?? 0) }, locale)
          : onboarding ? t('tui.provider.model.summaryOnboarding', { model: named }, locale) : t('tui.provider.model.summary', { model: named }, locale)].filter(Boolean).join(' ') }
      : { connected: false, title: t('tui.provider.model.pending', { model: shown }, locale), lines, summary: t('tui.provider.model.summaryPending', { model: shown }, locale),
        approvalId: result.approval?.approvalId ?? null } };
  }
  return {
    locale,
    subscriptionReadiness,
    ...(host.reviewStore ? { async reviewStore(ask: Parameters<NonNullable<ProviderWindowPort['reviewStore']>>[0], intent) {
      return await host.reviewStore!(root, scopeId, options, review => {
        const card = storeReviewText(review, locale);
        return ask({ title: card.title, lines: [{ label: '', text: card.target }, { label: '', text: card.warning, tone: 'warning' },
          ...card.guide.map(text => ({ label: '', text }))], prompt: t('store.trust.prompt', {}, locale) });
      }, intent) !== 'cancelled';
    } } : {}),
    ...(host.siwc && host.inspectSecretStore ? { async inspectCustody() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const store: Readonly<{ backend: string; personalCustody?: Readonly<{ status: 'ready' | 'store' | 'untested' | 'refused'; reason?: string; path?: string; mode?: string; folder?: 'root' | 'parent' }> }> | null = await Promise.race([host.inspectSecretStore!(root, options), new Promise<null>(resolve => {
          timer = setTimeout(() => resolve(null), presentation.custodyInspectionMs); timer.unref();
        })]);
        const custody = store?.personalCustody;
        if (custody?.status === 'ready') return { id: host.siwc!.connection, reason: null };
        if (custody?.status !== 'refused' && custody?.status !== 'store') return null;
        const { status, ...params } = custody;
        return { id: host.siwc!.connection, reason: ErrorRegistry.createError(status === 'store' ? 'OAUTH_CONNECTION_STORE_REQUIRED' : 'SIWC_STORE_NOT_PERSONAL', { locale, params }).message };
      } catch { return null; } finally { clearTimeout(timer); }
    } } : {}),
    ...(host.siwc ? { siwc: { connection: host.siwc.connection, locale, async execute(request, presentation) {
      const key = JSON.stringify([scopeId, host.siwc!.connection, request.delegate ?? [], request.apiContinuation ?? null]), kept = request.newAccount ? undefined : pendingConnections.get(key);
      const waits = request.operation === 'connect' && kept && (!request.connectionId || request.connectionId === kept.connectionId) ? kept : {};
      const run = () => host.siwc!.execute(root, { ...request, ...waits, scopeId }, options, presentation);
      if (request.operation !== 'connect') return run();
      const result = await run().catch((error: unknown) => { keepPending(key, null); throw error; });
      keepPending(key, result.models?.status === 'approval-pending' ? { commandId: result.models.commandId, ...(result.connectionId ? { connectionId: result.connectionId } : {}) } : null);
      return result;
    } } } : {}),
    ...(secretGrant ? { secretGrant } : {}),
    ...(host.prepareMainSecret ? { async prepareKey(kind: string, endpoint: string | null) {
      consentTarget = undefined;
      const custody = await host.prepareMainSecret!(root, scopeId, options);
      if (custody.state !== 'ready') throw ErrorRegistry.createError(custody.code ?? 'SECRET_STORE_UNAVAILABLE', {
        params: { ...custody, backend: custody.backend ?? '-', path: custody.path ?? '', scope: scopeId, reason: custody.reason ?? '' } });
      backend = custody.backend ?? '-';
      consentTarget = await host.inspectSecretTarget?.(root, scopeId, options);
      const project = terminalSafeText(consentTarget?.anchor.projectRoot ?? root);
      const grant = Boolean(consentTarget && host.connectProviderSecret && await secretGrant?.offer());
      const name = connect.secretName?.(kind, endpoint) ?? kindOf(kind)?.secretName ?? '-';
      return { grant, lines: [{ label: t('tui.provider.field.key', {}, locale), text: grant ? t('tui.provider.key.projectUse', { project }, locale) : t('tui.provider.key.adminGrant', { project, scope: scopeId, name }, locale) },
        ...(consentTarget && consentTarget.workingFolder !== consentTarget.anchor.projectRoot ? [{ label: '', text: consentTarget.anchor.repository ? t('secret.project.sharedWorktrees', { workingFolder: terminalSafeText(consentTarget.workingFolder) }, locale)
          : t('secret.project.workingFolder', { workingFolder: terminalSafeText(consentTarget.workingFolder) }, locale) }] : []),
        { label: t('tui.provider.field.storage', {}, locale), text: custodyText(backend, locale), tone: 'muted' as const }] };
    } } : {}),
    kindLabel: id => kindLabel(kindOf(id), id, locale),
    provides: (id, reference) => providesModel(kindOf(id) ?? { id }, reference.providerId),
    async inspect(progress, signal, unmeasured = false) {
      const checking = t('tui.model.checking', {}, locale), title = t('tui.panel.provider.title', {}, locale);
      const checkingRows: ProviderPanelKind[] = connect.kinds.filter(kind => kind.headlessLogin || (kind.presentation !== 'hidden' && kind.presentation !== 'beta')).map(kind => ({
        id: kind.id, label: kindLabel(kind, kind.id, locale), detail: checking, blocked: checking, keyName: kind.secretName, keyStored: false,
        endpointEditable: kind.endpointEditable, endpointDefault: kind.endpointDefault, keyRequired: kind.keyRequired, endpointChoices: [], models: [], modelBlocked: checking }));
      await progress?.({ title, kinds: [...checkingRows], notes: [] });
      options = await globalConfigOptions(supplied);
      const opening = await host.openModelInspection?.(root, scopeId, options, signal), reads = { ...host, ...opening?.host };
      try {
        const displayReadiness = subscriptionReadinessPort(root, scopeId, reads, options);
        const notes: string[] = [];
        let names: readonly string[] | null = null;
        if (host.listSecretNames) {
          try { const listed = await host.listSecretNames(root, options); names = listed.names; backend = listed.backend; }
          catch (error) { notes.push(isCodedError(error, 'SECRET_STORE_UNSUPPORTED') ? t('tui.provider.note.storeEnv', {}, locale) : t('tui.provider.note.storeUnlisted', { reason:
            error instanceof DeckentError && error.code === 'SECRET_STORE_TRUST_REQUIRED'
              ? ErrorRegistry.createError(error.code, { locale, params: { ...error.params, scope: scopeId } }).message : errorText(error) }, locale)); } // env store: plain, non-blocking (BeUser 3t)
        }
        let named: readonly string[] = [], served: string | null = null;
        try {
          const config = opening?.config ?? await loadConfig(root, options) as Record<string, unknown>;
          named = credentialRefs(config, scopeId);
          // The installation's own inference server (inference_serving), when configured: the first address offered (owner 2026-10-08, D3).
          try { const profile = readInferenceServingProfile(config); served = profile ? buildInferenceServingPlan(profile).openaiBaseUrl : null; } catch { served = null; }
        } catch (error) { notes.push(t('tui.provider.note.profilesUnread', { reason: errorText(error) }, locale)); }
        /** The kind's address list: the configured server, the kind's known addresses (adapter data), the provider's default; one row per base. */
        const choicesOf = (kind: ProviderConnectKindView) => {
          if (!kind.endpointEditable) return [];
          const rows = [...(served ? [{ id: 'configured', label: t('tui.provider.endpoint.choice.configured', {}, locale), url: served }] : []),
            ...kind.endpointChoices.map(choice => ({ id: choice.id, label: messageText(choice.labelKey, locale) ?? choice.id, url: choice.url })),
            ...(kind.endpointDefault ? [{ id: 'default', label: t('tui.provider.endpoint.choice.default', {}, locale), url: kind.endpointDefault }] : [])];
          const seen = new Set<string>();
          return rows.flatMap(row => {
            const checked = connect.endpoint(row.url);
            if (!checked.ok || seen.has(checked.base)) return [];
            seen.add(checked.base);
            return [{ ...row, url: checked.base }];
          });
        };
        // T4-B: what each kind can connect — its seed's models (exact ids), or the declared catalog models speaking its protocol family.
        let declared: readonly DeclaredConnectionModel[] = [];
        if (reads.inspectDeclaredModels && host.connectModel) {
          try {
            const inspection = await reads.inspectDeclaredModels(root, options);
            if (inspection.status === 'declared') declared = inspection.catalog.providers.flatMap(provider => provider.models.map(model => {
              const key = referenceKey({ providerId: provider.id, providerVersion: provider.version, modelId: model.id, modelVersion: model.version });
              return { id: `${DECLARED}${key}`, label: model.id, detail: key, family: model.protocols.map(protocol => protocol.family) };
            }));
          } catch { declared = []; }
        }
        const models = new Map(await Promise.all(connect.kinds.map(async kind => [kind.id,
          await connectionModelRows(kind, connect, Boolean(host.connectModel), declared, locale)] as const)));
        // PV 2a: a CLI subscription that runs only isolated is disabled with its reason on a host without usable isolation (refusal card on Enter).
        // It runs programs on this host, so a window the chat opened leaves it until the person's first choice.
        if (unmeasured) isolation = null; else await measureIsolation();
        const isolationReason = isolation instanceof DeckentError ? ErrorRegistry.describe(isolation, locale)?.message ?? t('tui.provider.isolation.blocked', {}, locale)
          : t('tui.provider.isolation.blocked', {}, locale);
        const reading = await reads.inspectInvocableModels?.(root, scopeId, options), catalogView = await reads.inspectModelCatalog?.(root, { schemaVersion: 1, scopeId }, options).catch(() => null); // M-28 tail: a worker-only CLI channel's count
        const off = (model: NonNullable<typeof reading>['models'][number]) => { // R8e: the catalog row the kind's count reads, never a second source
          const channel = catalogView?.channels.find(row => row.access === 'allowed' && row.channelId === model.reference.providerId);
          const entry = channel?.access === 'allowed' ? channel.models.find(item => item.modelId === model.nativeId) : undefined;
          return entry !== undefined && entry.activation?.state !== 'active';
        };
        const open = (reading?.models ?? []).filter(model => displayReadiness.recognizes(model.reference) && !off(model)), readiness = await displayReadiness.inspectMany('chat', open.map(model => model.reference));
        const rows = (reading?.models ?? []).map(model => {
          const login = displayReadiness.recognizes(model.reference), closed = login && off(model);
          const kind = connect.kinds.find(kind => kind.catalogProviderId === model.reference.providerId);
          return { model, login, off: closed, text: closed ? t('tui.model.state.off', {}, locale)
            : login ? subscriptionReadinessText(readiness[open.indexOf(model)]!, locale, kind?.id ?? model.reference.providerId)
            : model.availability.invocable && answered.has(model.reference.providerId) ? t('tui.provider.model.answered', {}, locale)
            : brainOnly(kind, [model.availability]) ? t('tui.provider.login.brainOnlyNote', {}, locale) : modelInvocabilityText(model.availability, locale) };
        });
        const kinds: ProviderPanelKind[] = await Promise.all(connect.kinds.filter(kind => kind.headlessLogin || (kind.presentation !== 'hidden' && kind.presentation !== 'beta')).map(async kind => {
          const keyName = kind.secretName, stored = keyName !== null && names !== null && names.includes(keyName), using = keyName ? named.filter(ref => ref === keyName).length : 0;
          // A keyless server's models are this kind's own (its seed provider, or the kind id plus the address digest): "connected", never "not connected".
          const linked = kind.keyRequired ? 0 : (reading?.models ?? []).filter(model => providesModel(kind, model.reference.providerId)).length;
          // R8e: the count is the channel's active catalog models; the notes below mark the others "Off" from the same rows.
          const active = catalogView?.channels.find(row => row.access === 'allowed' && row.channelId === (kind.catalogProviderId ?? kind.id)), on = active && active.access === 'allowed' ? active.models.filter(model => model.activation?.state === 'active').length : 0;
          const stateDetail = !kind.available ? '' : keyName === null ? (on ? t('tui.provider.state.models', { count: on }, locale) : '-') : !kind.keyRequired && (linked || names === null) ? (linked ? t('tui.provider.state.models', { count: linked }, locale) : t('tui.provider.state.notConnected', {}, locale)) : names === null ? t('tui.provider.state.unknown', { name: keyName }, locale) // AYSE-R2-05: a keyless server never shows the key store
            : stored ? t('tui.provider.state.stored', { name: keyName, count: using }, locale) : linked ? t('tui.provider.state.models', { count: linked }, locale) : t('tui.provider.state.notConnected', {}, locale);
          const join = (lead: string) => stateDetail && stateDetail !== '-' ? `${lead} · ${stateDetail}` : lead; // BeUser r-rest 4: no dangling "· -"
          const detail = kind.terminalTextChat ? join(t('tui.provider.login.ownSubscriptionNote', {}, locale)) : stateDetail;
          let grantBlocked: string | null = null, grantRequired = false;
          if (stored && host.connectProviderSecret && secretGrant?.check) { try { await secretGrant.check(keyName!); } catch (error) {
            grantBlocked = errorText(error); grantRequired = isCodedError(error, 'SECRET_GRANT_REQUIRED');
          } }
          // A key-only registry kind explains its unavailable model binding. OpenRouter v5 now lists its seeded models.
          const pending = kind.available && kind.connectFamily === null && keyName !== null ? t('tui.provider.state.modelsNextSlice', {}, locale) : null;
          const row: ProviderPanelKind = { id: kind.id, billing: kind.billing ?? 'metered', label: kindLabel(kind, kind.id, locale), detail: kind.terminalTextChat ? detail : kind.presentation === 'beta' ? join(t('tui.provider.beta', {}, locale)) : kind.billing === 'subscription' && kind.available ? join(t('tui.provider.billing.subscription', {}, locale)) : detail,
            blocked: !kind.available ? `${t('tui.provider.unavailable', {}, locale)} ${t('siwc.card.apiKey', {}, locale)}` : kind.headlessLogin && isolation ? isolationReason : null, keyName, keyStored: stored, grantRequired,
            endpointEditable: kind.endpointEditable, endpointDefault: kind.endpointDefault, keyRequired: kind.keyRequired, endpointChoices: choicesOf(kind),
            models: models.get(kind.id) ?? [], discoversModels: Boolean(kind.connectFamily && !kind.seeded && connect.discoverModels), ...(pending ? { pendingNote: pending } : {}), ...(on || linked || stored ? { connected: true as const } : {}),
            // A vendor key must be stored before a model is bound to it (the generic row's name depends on the address chosen next: checked on connect).
            modelBlocked: kind.keyRequired && keyName !== null ? grantBlocked ?? (!stored ? t('tui.provider.model.needsKey', {}, locale) : null) : null };
          const at = checkingRows.findIndex(row => row.id === kind.id); checkingRows[at] = row;
          progress?.({ title, kinds: [...checkingRows], notes: [...notes] });
          return row;
        }));
        // (c) A key kept under a name no row uses any more (T4-A's shared OpenAI-compatible slot): warned, removable, never used.
        for (const legacy of connect.legacyKeys ?? []) {
          if (names === null || !names.includes(legacy.secretName)) continue;
          const target = kindLabel(kindOf(legacy.moveTo), legacy.moveTo, locale);
          notes.push(t('tui.provider.legacy.note', { name: legacy.secretName, kind: target }, locale));
          kinds.push({ id: `${LEGACY}${legacy.secretName}`, label: t('tui.provider.legacy.label', { name: legacy.secretName }, locale), detail: t('tui.provider.legacy.detail', { kind: target }, locale),
            blocked: null, keyName: legacy.secretName, keyStored: true, endpointEditable: false, endpointDefault: null, keyRequired: true, endpointChoices: [], models: [], modelBlocked: null,
            legacy: true });
        }
        if (!host.setSecret) notes.push(t('tui.provider.note.noStore', {}, locale));
        if (reading?.models.some(model => model.availability.reason?.code === 'PROVIDER_SPEND_UNAVAILABLE')) notes.push(t('tui.budget.missing', { scope: scopeId }, locale));
        // R3c: one note per subscription login (its models share the readiness words); a model whose words differ keeps its own; other models one note each.
        const groups = new Map<string, typeof rows>();
        for (const row of rows) { const key = row.login ? `${row.model.reference.providerId}\n${row.text}` : referenceKey(row.model.reference); groups.set(key, [...groups.get(key) ?? [], row]); }
        notes.push(...[...groups.values()].map(group => {
          const { model, login, text } = group[0]!, name = providerDisplayName(model.reference.providerId, connect, locale);
          const whole = login && !group[0]!.off && group.length === rows.filter(row => row.login && !row.off && row.model.reference.providerId === model.reference.providerId).length;
          return whole ? `${name} · ${t('tui.provider.state.models', { count: group.length }, locale)}: ${text}` : `${name} / ${group.map(row => row.model.nativeId).join(', ')}: ${text}`;
        }));
        return { title: t('tui.panel.provider.title', {}, locale), kinds, notes, ...(reading ? { invocableModels: reading.models } : {}) };
      } finally { opening?.dispose(); }
    },
    endpoint(kind, text) {
      const checked = connect.endpoint(text);
      return checked.ok ? { ok: true, base: checked.base, check: `${checked.base}${kindOf(kind)?.probePath ?? ''}` } : { ok: false, reason: endpointWord(checked.reason, locale) };
    },
    ...discoveryPort(root, scopeId, connect, () => options, locale),
    async connect(request: ProviderConnectRequest): Promise<ProviderConnectOutcome> {
      const kind = kindOf(request.kind), label = kindLabel(kind, request.kind, locale);
      const refused = (lines: readonly PanelLine[]): ProviderConnectOutcome => ({ stored: false, title: t('tui.provider.result.refused', { kind: label }, locale), lines });
      if (!kind?.available) return refused([{ label: t('tui.provider.field.check', {}, locale), text: t('tui.provider.unavailable', {}, locale) }]);
      let probe: ProviderConnectProbeView;
      try { probe = await connect.probe({ kind: request.kind, endpoint: request.endpoint, key: request.key }); }
      catch (error) {
        const code = String((error as { code?: unknown })?.code), reason = String((error as { reason?: unknown })?.reason ?? ''), lines: PanelLine[] = [];
        if (code === 'PROVIDER_KIND_UNAVAILABLE' && !kind.secretName && kind.pull === 'available' && kind.connectFamily && host.connectModel) { const pulled = await pullModels(kind, request.endpoint, lines, false); // BeUser M-01: a key-less CLI subscription's Connect is its model connection (its own check names the cause)
          return pulled.connected ? { ...pulledOutcome(pulled), stored: false, title: t('tui.provider.result.ok', { kind: label }, locale), lines } : refused(lines); }
        return refused([{ label: t('tui.provider.field.check', {}, locale), text: code === 'PROVIDER_ENDPOINT_INVALID' ? endpointWord(reason, locale) : code === 'PROVIDER_KEY_REQUIRED' ? t('tui.panel.provider.keyRequired', {}, locale)
          : code === 'PROVIDER_KEY_INSECURE' ? t('models.connect.keyInsecure', {}, locale) : ErrorRegistry.has(code) ? errorText(ErrorRegistry.createError(code)) : t('tui.provider.unavailable', {}, locale), tone: 'warning' }]); // BeUser M-01: the typed cause and its next step, never "Not available yet"
      }
      const check: PanelLine = { label: t('tui.provider.field.check', {}, locale), text: providerOutcomeWord(probe, locale), tone: probe.outcome === 'ok' ? 'success' : 'warning' };
      const where: PanelLine[] = request.endpoint ? [{ label: t('tui.provider.field.endpoint', {}, locale), text: request.endpoint }] : [];
      if (probe.outcome !== 'ok') return refused([check, ...where, { label: t('tui.provider.field.key', {}, locale), text: t('tui.provider.key.notStored', {}, locale) }]);
      const name = connect.secretName?.(request.kind, request.endpoint) ?? kind.secretName;
      let keyLine: PanelLine;
      let stored = false;
      if (request.key === null || name === null) keyLine = { label: t('tui.provider.field.key', {}, locale), text: t('tui.provider.key.none', {}, locale) };
      else if (!host.setSecret && !host.connectProviderSecret) keyLine = { label: t('tui.provider.field.key', {}, locale), text: t('tui.provider.note.noStore', {}, locale), tone: 'warning' };
      else {
        try {
          if (host.connectProviderSecret) {
            const result = await host.connectProviderSecret(root, { scopeId, name, value: request.key, grant: request.grant === true && consentTarget !== undefined, ...(consentTarget ? { target: consentTarget } : {}) }, options);
            stored = result.key.state === 'stored'; backend = result.backend ?? backend;
            const failed = result.custody.state === 'refused' ? result.custody : result.key.state === 'refused' || result.key.state === 'unknown' ? result.key : result.grant;
            const lines: PanelLine[] = [check, ...where, { label: t('tui.provider.field.key', {}, locale),
              text: stored ? t('tui.provider.key.stored', { name, backend }, locale) : unstored(result.key.state === 'unknown', name), tone: stored ? 'success' : 'warning' }];
            if (failed.code) lines.push({ label: t('tui.provider.field.next', {}, locale), text: failed.state === 'admin'
              ? t('tui.provider.key.adminGrant', { project: consentTarget?.anchor.projectRoot ?? root, scope: scopeId, name }, locale)
              : errorText(ErrorRegistry.createError(failed.code, { params: { ...failed, path: failed.path ?? '', scope: scopeId, reason: failed.reason ?? '', client: failed.client ?? '-', service: failed.service ?? '-', name, project: consentTarget?.anchor.projectRoot ?? root, scopeId, backend } })), tone: 'warning' });
            const title = !stored ? t('tui.provider.result.refused', { kind: label }, locale) : result.grant.state === 'granted'
              ? t('tui.provider.result.ok', { kind: label }, locale) : t('tui.provider.result.grantMissing', { kind: label }, locale);
            const pull = stored && result.grant.state === 'granted' ? await pullModels(kind, request.endpoint, lines, probe.workspaceRequired === true) : undefined;
            return { stored, title, lines, ...pulledOutcome(pull), ...(stored ? { keyName: name } : {}) };
          }
          const change = await host.setSecret!(root, { schemaVersion: 1, scopeId, name, value: request.key }, options);
          stored = true; backend = change.backend;
          keyLine = { label: t('tui.provider.field.key', {}, locale), text: t('tui.provider.key.stored', { name, backend: change.backend }, locale), tone: 'success' };
        } catch (error) {
          // A store that cannot write (the environment backend), a policy refusal: the typed reason; nothing else was kept. A lost answer: nobody knows yet.
          keyLine = { label: t('tui.provider.field.key', {}, locale), text: `${unstored(isUnknownSecretChange((error as { code?: unknown }).code), name)} ${errorText(error)}`, tone: 'warning' };
        }
      }
      const ok = stored || request.key === null, pulled = ok && Boolean(host.connectModel) && kind.pull === 'available' && Boolean(kind.connectFamily);
      const lines: PanelLine[] = [check, ...where, keyLine];
      const pull = ok ? await pullModels(kind, request.endpoint, lines, probe.workspaceRequired === true) : undefined;
      // After the pull: a pull reports its own models and next step, so "no model uses the key yet" never contradicts it (FIX8c).
      const using = name ? (await refs().catch(() => [] as readonly string[])).filter(ref => ref === name).length : 0;
      const next = kind.connectFamily === null ? t('tui.provider.state.modelsNextSlice', {}, locale) : probe.workspaceRequired ? t('tui.workspace.required', {}, locale)
        : pulled ? null : using > 0 ? t('tui.provider.next.bound', { count: using }, locale) : t('tui.provider.next.unbound', { name: name ?? '-', scope: scopeId }, locale);
      if (next) lines.splice(2 + where.length, 0, { label: t('tui.provider.field.next', {}, locale), text: next, tone: 'muted' });
      return { ...pulledOutcome(pull), stored, title: ok ? t('tui.provider.result.ok', { kind: label }, locale) : t('tui.provider.result.refused', { kind: label }, locale), lines,
        ...(stored ? { keyName: name } : {}) };
    },
    async disconnect(id) {
      const legacy = id.startsWith(LEGACY) ? (connect.legacyKeys ?? []).find(item => `${LEGACY}${item.secretName}` === id) : undefined;
      const kind = kindOf(id), name = legacy?.secretName ?? kind?.secretName;
      if ((!kind && !legacy) || !name || !host.deleteSecret) return [t('tui.provider.note.noStore', {}, locale)];
      const change = await host.deleteSecret(root, { schemaVersion: 1, scopeId, name }, options);
      const using = (await refs().catch(() => [] as readonly string[])).filter(ref => ref === name).length;
      return [change.removed ? t('tui.provider.disconnected', { name }, locale) : t('tui.provider.notStored', { name }, locale),
        ...(using > 0 ? [t('tui.provider.disconnectedBound', { count: using, name }, locale)] : [])];
    },
    keyName(kind, endpoint) { return connect.secretName?.(kind, endpoint) ?? kindOf(kind)?.secretName ?? null; },
    ...(host.connectModel ? { connectModel: (request: ProviderModelRequest) => connectChosen(request).then(chosen => chosen.outcome) } : {}),
    ...(host.connectModel && connect.login && connect.loginDir ? { subscription: subscriptionPort({ root, policy: host, scopeId, get options() { return options; }, locale, errorText: connectErrorText, connect: { ...connect, login: connect.login, loginDir: connect.loginDir },
      kindLabel: id => kindLabel(kindOf(id), id, locale), refusal: () => isolation, measure: measureIsolation,
      connectModel: async (kind, cli, delegate, offer) => {
        const login = offer ? await offer.login(delegate !== undefined) : cli;
        return connectChosen({ kind, endpoint: null, model: offer ? SEED + offer.nativeId : PULL },
          { ...(login ? { cli: login } : {}), ...(delegate ? { delegate: [...delegate] } : {}) });
      } }) } : {}),
    get transparency(): readonly PanelLine[] {
      return [{ label: t('tui.provider.field.storage', {}, locale), text: custodyText(backend, locale), tone: 'muted' }];
    },
  };
}
