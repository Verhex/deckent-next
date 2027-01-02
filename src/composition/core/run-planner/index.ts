import { assertWorkText } from '#capabilities/index.js';
import { workSecretContext } from '#composition/core/secrets/index.js';
import { isDeepStrictEqual } from 'node:util';
import { executionRegistrySchema, WORK_CLASS_WORKER_ROLE, NATIVE_CLI_HEADLESS_ADAPTER_ID, type BrainPlanCommand, type BrainPlanObserver,
  brainPlanCommandInputSchema, type ModelInvocationCommand, type ModelInvocationCancellationCommand, type ModelInvocationReceipt, type ModelInvocationProfile, type RunProposal } from '#domain/index.js';
import { configuredInvocationProfiles, verifiedPrincipal, listRefusedRunRequests, isRunRequestRefusal, runRequestRefusedEvent, intentStartExpectedRevision, BrainPlanApplication, brainQuotaWaitPolicy, brainCorrectionRetries, brainRunId, brainTakesMemory, configuredBrainModel, configuredSameTurnBrainSettings, prepareBrainRegistryPrompt, assertBrainContextFits, inspectAdmissibleWorkerModels, composeModelRolePolicy, brainAssignsWorkers, type ModelInvocationResult, modelInvocationRequestDigest, classifyWorkSpending, providerSpendRemaining, modelInvocationBillingAxis, modelInvocationProfileDigest, ModelInvocationPolicyAuthorization, type ModelInvocationInspection, type SameTurnPlanningInput, type SameTurnPlanningPorts } from '#engine/index.js';
import { ErrorRegistry, isCodedError, getConfigKnownSecrets, prepareProductDirectory, resolveLocale, type ConfigLoadOptions, type ResolvedConfig } from '#platform/index.js';
import { SIWC_INFERENCE, FileBrainQuotaWaitStore, withLocalPrincipalChannel, localPrincipalPeer, extractOpenAiChatTextFromInvocation, openAiChatStoppedAtLength, isNativeCodingTemplate, nativeCodingTemplateWorker, nativeCodingTemplateTurnLimit, openSqliteModelCatalogReader } from '#adapters/index.js';
import { loadConfiguredScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { prepareTerminalChatCommand } from '#composition/core/terminal-chat/index.js';
import { inspectConfiguredModelInvocation, invokeConfiguredFeatureModel, configuredContinuationPin, carryContinuationPin, prepareConfiguredFeatureContinuation, measureConfiguredModel } from '#composition/core/model-invocation/index.js';
import { bindConfiguredTurnProposal, inspectConfiguredRunProposal, proposeConfiguredRun, readConfiguredRunBudget } from '#composition/core/runs/index.js';
import { assertRuntimeServiceBuild, createConfiguredRuntimeClient } from '#composition/core/runtime-service/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { configuredWorkerKinds, isToolchainRefreshInProgress } from '#composition/core/toolchains/index.js';
import { prepareConfiguredPlanningMemory } from '#composition/core/memory/index.js';
import { configuredWorkerSetupFact } from './internal/intent-facts.js';
import { preflightConfiguredRunIntent, transitionConfiguredRunIntent } from './internal/intents.js';
import { gateConfiguredBrainModel } from './internal/model-roles.js';
import type { RunPackageCardCheck } from '#engine/index.js';
export { inspectConfiguredRoleModels, inspectConfiguredBrainModels } from './internal/model-roles.js';
/** SDK application contract. CLI/MCP/Terminal use the same application with the existing runtime invocation transport. `observe`: a caller that
 * shows planning progress (a quota wait, owner Q-H4) passes it; without it a quota refusal is the typed refusal at once. */
export function planConfiguredRun(root: string, input: BrainPlanCommand, options: ConfigLoadOptions = {}, signal?: AbortSignal, observe?: BrainPlanObserver) {
  return plan(root, input, options, (command, signal) => invokeConfiguredFeatureModel(root, command, options, signal), signal, undefined, observe);
}
/** alpha.64 B: the runtime service's own plan (a chat turn's `propose_work`): the same application, its Brain call on the service's model host. */
export const planServiceRun = (root: string, input: BrainPlanCommand, options: ConfigLoadOptions, invoke: (command: ModelInvocationCommand, signal?: AbortSignal) => Promise<ModelInvocationResult>,
  signal?: AbortSignal, observe?: BrainPlanObserver, checkPackageCard?: RunPackageCardCheck) =>
  plan(root, input, options, invoke, signal, (proposal, belowRecommended) => proposeConfiguredRun(root, proposal, options, withBrainNotice(checkPackageCard, belowRecommended)), observe);
const withBrainNotice = (check: RunPackageCardCheck | undefined, belowRecommended: boolean | undefined): RunPackageCardCheck | undefined =>
  check && belowRecommended ? (result, card) => check({ ...result, brainBelowRecommended: true }, card) : check;
/** R9b (owner D3: command model, Brain model, chat model): a surface's `chatModel` enters the command only without a Brain model, before the intent is recorded. */
export async function planRuntimeRun(root: string, input: BrainPlanCommand, options: ConfigLoadOptions = {}, signal?: AbortSignal, observe?: BrainPlanObserver, chatModel?: BrainPlanCommand['reference']) {
  if (chatModel && !input.reference && !configuredBrainModel((await loadComposedConfig(root, options))['brain_planner'])) input = { ...input, reference: chatModel };
  const client = createConfiguredRuntimeClient(root, options);
  return plan(root, input, options, async (command, signal) => {
    const configured = configuredInvocationProfiles(await loadComposedConfig(root, options));
    const profile = configured.find(row => row.scopeId === command.scopeId
      && JSON.stringify(row.reference) === JSON.stringify(command.reference));
    // The Brain is a connected feature, whereas the runtime's generic invokeModel is deliberately a raw operation.
    // Keep the host-only continuation pin and the caller's verified identity on the direct application contract.
    if (profile?.adapter.id === SIWC_INFERENCE.adapter.id || configuredContinuationPin(command)) return invokeConfiguredFeatureModel(root, command, options, signal);
    const cancel = () => { void client.cancelModelInvocation({ schemaVersion: 1, commandId: command.commandId + '-cancel', scopeId: command.scopeId,
      targetCommandId: command.commandId, reference: command.reference, expectedRequestDigest: modelInvocationRequestDigest(command) } satisfies ModelInvocationCancellationCommand).catch(() => undefined); };
    signal?.addEventListener('abort', cancel, { once: true });
    try { if (signal?.aborted) throw ErrorRegistry.createError('BRAIN_CANCELLED'); return await client.invokeModel(command, undefined, signal); }
    finally { signal?.removeEventListener('abort', cancel); }
  }, signal, proposal => client.proposeRun(proposal), observe, false,
  // The proposal would be refused at the end: say so before the Brain is paid for. Any other failure is answered by the request it concerns.
  () => assertRuntimeServiceBuild(root, options, signal).catch((error: unknown) => { if (isCodedError(error, 'RUNTIME_SERVICE_BUILD_MISMATCH')) throw error; }));
}
async function plan(root: string, input: BrainPlanCommand, options: ConfigLoadOptions,
  invoke: (command: ModelInvocationCommand, signal?: AbortSignal) => Promise<ModelInvocationResult>, signal?: AbortSignal,
  propose?: (proposal: RunProposal, brainBelowRecommended?: boolean) => ReturnType<typeof proposeConfiguredRun>, observe?: BrainPlanObserver, starting = false, beforePlanning?: () => Promise<void>) {
  let scoped: Awaited<ReturnType<typeof loadConfiguredScopeContext>> | undefined;
  try {
    const parsed = brainPlanCommandInputSchema.safeParse(input);
    if (!parsed.success) throw ErrorRegistry.createError('BRAIN_INPUT_INVALID');
    input = parsed.data;
    if (!starting) {
      const waiting = await preflightConfiguredRunIntent(root, input, options);
      if (waiting) return waiting;
    }
    await beforePlanning?.();
    await loadComposedConfig(root, options);
    const context = scoped = await workSecretContext(await loadConfiguredScopeContext(root, input.scopeId, options, 'write'), options);
    assertWorkText(input.intent, 'intent', getConfigKnownSecrets(context.config));
    const readBudget = configuredBrainBudget(root, options);
    return await new BrainPlanApplication(verifiedPrincipal(context.principal), {
      subscriptionAdapterIds: new Set([NATIVE_CLI_HEADLESS_ADAPTER_ID, SIWC_INFERENCE.adapter.id]),
      knownSecrets: getConfigKnownSecrets(context.config), remainingBudget: scopeId => readBudget(scopeId).catch(() => null),
      async continueBilling(command, result, notice, signal) {
        let belowRecommended = false;
        const next = await prepareConfiguredFeatureContinuation(root, command, result, options, notice, async next => {
          ({ belowRecommended } = await gateConfiguredBrainModel(await loadConfiguredScopeContext(root, next.scopeId, options, 'read'), next)); }, signal);
        return next && { command: next, belowRecommended };
      },
      admitCorrection: async (from, to) => { carryContinuationPin(from, to); const config = (await loadConfiguredScopeContext(root, to.scopeId, options, 'read')).config, brain = config['brain_planner']; assertBrainContextFits(to, brain, null, null); // Astra R2/R4
        assertBrainContextFits(to, brain, configuredInvocationProfiles(config).find(value => value.scopeId === to.scopeId && JSON.stringify(value.reference) === JSON.stringify(to.reference))?.contextWindowTokens ?? null, await measureConfiguredModel(root, to, options, signal, 'feature')); },
      inspect: query => inspectConfiguredRunProposal(root, query, options), invoke,
      propose: propose ?? (proposal => proposeConfiguredRun(root, proposal, options)), text: extractOpenAiChatTextFromInvocation,
      stoppedAtLength: openAiChatStoppedAtLength,
      // f4: an active quota wait is host state the standalone monitor and MCP inspect_monitor read (state/brain-waits); not evidence.
      quotaWaits: new FileBrainQuotaWaitStore(() => prepareProductDirectory(context.layout, 'brainWaits')),
      // S3-4: the adapter's typed refusal body of a rejected planning call (the subscription CLI names quota, login, credits, guard there). Read only to
      // classify it (a typed refusal, never its text) as the system's check under the person's channel, so an AI actor's plan (`propose_work`) waits too.
      async rejectionBody(result) { const content = (await withLocalPrincipalChannel(undefined, () => inspectConfiguredModelInvocation(root, { schemaVersion: 2, scopeId: result.receipt.request.scopeId,
        invocationId: result.receipt.claim.invocationId, reference: result.receipt.request.reference, includeResponseContent: true }, options), localPrincipalPeer())).responseContent;
      return content?.kind === 'response-body' ? content.data : null; },
      prepare: command => prepareConfiguredBrain(root, options, context, command, readBudget, signal),
    }).plan(input, undefined, signal, observe);
  } catch (error) {
    // BeUser D-08: a refused request (not a cancel) leaves a sealed, redacted audit record a person can find later; recording never masks the refusal.
    const failure = queryFailure(error), c = scoped;
    if (c && isRunRequestRefusal(failure.code)) await withScopeAudit(c, audit => audit.record(runRequestRefusedEvent({ scopeId: input.scopeId, principal: c.principal,
      policyRevision: c.document.revision, commandId: input.commandId, request: input.intent, code: failure.code, atMs: Date.now(), known: getConfigKnownSecrets(c.config) }))).catch(() => undefined);
    throw failure;
  }
}
type ScopeContext = Awaited<ReturnType<typeof loadConfiguredScopeContext>>;
const configuredBrainBudget = (root: string, options: ConfigLoadOptions) =>
  (scopeId: string) => readConfiguredRunBudget(root, scopeId, options).then(value => providerSpendRemaining(value.checkpoint));
type ReadBudget = ReturnType<typeof configuredBrainBudget>;
async function prepareConfiguredBrain(root: string, options: ConfigLoadOptions, context: ScopeContext, command: BrainPlanCommand,
  readBudget: ReadBudget, signal?: AbortSignal, outer?: ModelInvocationCommand, expectedActivation?: number) {
  const configuredRegistry = context.config.admission ? executionRegistrySchema.parse(context.config.admission.registry) : null;
  const unavailableKinds = (await configuredWorkerKinds(context.config)).filter(row => row.reason !== null);
  const usableKinds = configuredRegistry?.kinds.filter(row => !unavailableKinds.some(value => value.kind === row.kind));
  const registry = configuredRegistry && usableKinds ? { ...configuredRegistry, kinds: usableKinds,
    profiles: configuredRegistry.profiles.filter(profile => usableKinds.some(row => row.profile.id === profile.id && row.profile.version === profile.version)) } : null;
  if (!registry) throw ErrorRegistry.createError('RUN_ADMISSION_NOT_CONFIGURED');
  if (!registry.kinds.length) throw ErrorRegistry.createError('WORKER_SETUP_PENDING', { params: { phase: 'awaiting-confirmation',
    ...Object.fromEntries(unavailableKinds.map((kind, index) => [`${kind.reason}.${index}`, kind.kind])) } });
  // R9b (owner D3): the caller's model, else the person's Brain model (project over user), else the chat model; the gate below decides, never a swap.
  const selected = outer ? { command: outer } : await prepareTerminalChatCommand({ projectRoot: root, scopeId: command.scopeId, messages: [], options }, false, command.reference ?? configuredBrainModel(context.config['brain_planner']));
  const gate = await gateConfiguredBrainModel(context, selected.command, expectedActivation); // S2: tier/role + activation, before the budget read or any provider effect
  const configured = configuredInvocationProfiles(context.config);
  const profile = configured.find(value => value.scopeId === command.scopeId
    && JSON.stringify(value.reference) === JSON.stringify(selected.command.reference)) ?? null;
  const spending = classifyWorkSpending({ kind: 'model', profile });
  const requiresTaskBudget = registry.profiles.every(value => !isNativeCodingTemplate(value) && classifyWorkSpending({ kind: 'worker', profile: value }) === 'metered');
  const needsBudget = spending === 'metered' || requiresTaskBudget;
  const budget = needsBudget ? await readBudget(command.scopeId) : null;
  if (needsBudget) {
    if (!budget) throw ErrorRegistry.createError('RUN_PROPOSAL_BUDGET_MISSING');
    if (budget.frozen || budget.remainingMinorUnits <= 0) throw ErrorRegistry.createError('RUN_PROPOSAL_BUDGET_EXCEEDED', { params: { remaining: budget.remainingMinorUnits, currency: budget.currency } });
  }
  const templates = registry.profiles.filter(isNativeCodingTemplate).map(value => ({ profile: { id: value.id, version: value.version }, ...nativeCodingTemplateWorker(value) }));
  let workerModels: Awaited<ReturnType<typeof inspectAdmissibleWorkerModels>> = [];
  if (brainAssignsWorkers(context.config['brain_planner'])) {
    const catalog = await openSqliteModelCatalogReader(await context.path(), { busyTimeoutMs: context.config.storage.sqlite.busyTimeoutMs });
    try { workerModels = await inspectAdmissibleWorkerModels(templates, command.scopeId, catalog, Date.now(),
      { imageRefreshInProgress: await isToolchainRefreshInProgress(root, options), roles: composeModelRolePolicy(context.config['model_roles']), workerRole: WORK_CLASS_WORKER_ROLE }); } finally { catalog.close(); }
  }
  const kinds = registry.kinds.map(row => { const template = templates.find(value => value.profile.id === row.profile.id && value.profile.version === row.profile.version);
    const profile = template ? registry.profiles.find(value => value.id === row.profile.id && value.version === row.profile.version) : undefined;
    return { kind: row.kind, profile: row.profile, type: template ? 'template' as const : 'prepared' as const,
      ...(template ? { provider: template.provider, turnLimit: nativeCodingTemplateTurnLimit(profile!) } : {}) }; });
  // S4B-6: verified memory under the worker's rules (off: nothing read); sealed before the counter's or the model's first HTTP effect.
  const memory = await prepareConfiguredPlanningMemory(context, { scopeId: command.scopeId, runId: brainRunId(command), commandId: command.commandId, intent: command.intent,
    takesMemory: brainTakesMemory(context.config['brain_planner']), workClasses: registry.workClasses });
  const prompt = prepareBrainRegistryPrompt(command, registry, budget,
    context.config['brain_planner'], getConfigKnownSecrets(context.config), { kinds, workerModels, memory: memory.block, language: resolveLocale(undefined, options.env ?? process.env, context.config.language) });
  const prepared = outer ? { command: outer } : await prepareTerminalChatCommand({ projectRoot: root, scopeId: command.scopeId, messages: prompt.messages, options }, false, selected.command.reference, prompt.invocationSettings);
  assertBrainContextFits(prepared.command, context.config['brain_planner'], null, null); // complete byte guard before even the counter's HTTP effect
  await memory.seal(prompt.memory, prompt.contextDigest);
  const measured = outer ? null : await measureConfiguredModel(root, prepared.command, options, signal, 'feature');
  if (signal?.aborted) throw ErrorRegistry.createError('BRAIN_CANCELLED');
  assertBrainContextFits(prepared.command, context.config['brain_planner'], profile?.contextWindowTokens ?? null, measured);
  const note = memory.note();
  return { invocation: prepared.command, prompt, kinds: registry.kinds.map(row => row.kind), unavailableKinds, ...(note ? { planningMemory: note } : {}),
    quotaWait: brainQuotaWaitPolicy(context.config['brain_planner']), correctionRetries: brainCorrectionRetries(context.config['brain_planner']), brainBelowRecommended: gate.belowRecommended };
}
type TurnPlanPorts = Pick<SameTurnPlanningPorts, 'randomBytes' | 'toolResultDigest' | 'readResult' | 'publicText'> & Readonly<{
  root: string; options: ConfigLoadOptions; actor: ScopeContext['principal']; config: ResolvedConfig; profile: ModelInvocationProfile; signal: AbortSignal;
  sharesLogin(profile: ModelInvocationProfile): boolean;
  inspect(receipt: ModelInvocationReceipt): Promise<Pick<ModelInvocationInspection, 'invocation' | 'spending' | 'planUsage'>>;
  settingOrigins(): Promise<Record<'maxCompletionTokens' | 'reasoning', 'project' | 'person' | 'brain-default'>>;
  recheck(): Promise<void>;
}>;
/** The runtime lends only the exact already-started invocation. Preparation and finalization have no second model path. */
export function createServiceSameTurnPlanning(ports: TurnPlanPorts) {
  const { root, options, actor, profile, signal } = ports, { scopeId } = profile;
  const choose = (config: ResolvedConfig) => {
    if (modelInvocationBillingAxis(profile) !== 'subscription') return undefined;
    const selected = configuredBrainModel(config['brain_planner']);
    if (!selected || isDeepStrictEqual(selected, profile.reference)) return null;
    const brain = configuredInvocationProfiles(config).find(row => row.scopeId === scopeId && isDeepStrictEqual(row.reference, selected));
    return brain?.adapter.id === NATIVE_CLI_HEADLESS_ADAPTER_ID && modelInvocationBillingAxis(brain) === 'subscription' && ports.sharesLogin(brain)
      ? selected.modelId : undefined;
  };
  const chosenBrain = choose(ports.config);
  if (chosenBrain === undefined) return null;
  const refuse = () => ErrorRegistry.createError('BRAIN_SAME_TURN_REFUSED');
  const unavailable = async (): Promise<never> => { throw refuse(); };
  const readBudget = configuredBrainBudget(root, options);
  let admission: (() => ReturnType<typeof proposeConfiguredRun>) | undefined;
  let checkPackageCard: RunPackageCardCheck | undefined;
  let known = getConfigKnownSecrets(ports.config);
  let claimed: { invocation: ModelInvocationCommand; receipt: ModelInvocationReceipt } | undefined;
  const settingsFor = async (context: ScopeContext) => {
    // Compare the same plain snapshot that K1 freezes, including sections built with null prototypes.
    const config = structuredClone(context.config['brain_planner'] ?? {});
    return { config, settings: configuredSameTurnBrainSettings(config, await ports.settingOrigins()) };
  };
  const brain = new BrainPlanApplication(verifiedPrincipal(actor), {
    inspect: unavailable, invoke: unavailable, prepare: unavailable, propose: unavailable,
    text: extractOpenAiChatTextFromInvocation, stoppedAtLength: openAiChatStoppedAtLength,
    get knownSecrets() { return known; },
    remainingBudget: id => readBudget(id).catch(() => null),
  });
  const planning = brain.createSameTurnPlanning({ ...ports, text: extractOpenAiChatTextFromInvocation,
    async revalidate(input, receipt) {
      await ports.recheck();
      const context = await loadConfiguredScopeContext(root, scopeId, options, 'read'), invocation = input.prepared.invocation;
      const liveProfile = configuredInvocationProfiles(context.config).find(row => row.scopeId === scopeId && isDeepStrictEqual(row.reference, invocation.reference));
      const auth = await new ModelInvocationPolicyAuthorization({ load: async () => context.document }).authorize('invoke', { scopeId, reference: invocation.reference }, context.principal);
      const gate = await gateConfiguredBrainModel(context, invocation, receipt.activationRevision);
      if (!isDeepStrictEqual(actor, context.principal) || choose(context.config) !== chosenBrain || !liveProfile || modelInvocationProfileDigest(liveProfile) !== receipt.profileDigest
        || !isDeepStrictEqual(auth, receipt.authorization) || gate.belowRecommended !== input.prepared.brainBelowRecommended) return unavailable();
      return { ...input, ...await settingsFor(context) };
    },
    propose(proposal, receipt, assertSource, belowRecommended) {
      signal.throwIfAborted();
      admission = bindConfiguredTurnProposal(root, proposal, options, () => ports.inspect(receipt), assertSource, withBrainNotice(checkPackageCard, belowRecommended));
      return admission();
    },
  });
  return {
    planning, chosenBrain,
    claim(invocation: ModelInvocationCommand, receipt: ModelInvocationReceipt) {
      planning.claimed(invocation, receipt);
      claimed = { invocation, receipt };
    },
    async prepare(command: BrainPlanCommand, call: SameTurnPlanningInput['call'], bounds: SameTurnPlanningInput['bounds']) {
      const pin = planning.pin;
      if (!pin || !claimed) throw refuse();
      try {
        const context = await workSecretContext(await loadConfiguredScopeContext(root, scopeId, options, 'read'), options);
        known = getConfigKnownSecrets(context.config);
        assertWorkText(command.intent, 'intent', known);
        const prepared = await prepareConfiguredBrain(root, options, context, command, readBudget, signal, claimed.invocation, claimed.receipt.activationRevision);
        return await planning.prepare(pin, { command, prepared, call, bounds, ...await settingsFor(context) });
      } catch (error) {
        if (!planning.active) planning.refusePreparation(pin);
        throw error;
      }
    },
    finalize(result: ModelInvocationResult, parentSignal: AbortSignal, check?: RunPackageCardCheck) {
      if (!planning.pin) throw refuse();
      checkPackageCard ??= check;
      return planning.finalize(planning.pin, result, parentSignal);
    },
    admit() { signal.throwIfAborted(); return admission ? admission() : unavailable(); },
  };
}
/** BeUser D-08: the newest refused work requests of one scope (none when the scope has no audit key yet). */
export async function inspectConfiguredRefusedRequests(root: string, scopeId: string, limit: number, options: ConfigLoadOptions = {}) {
  try { const c = await loadConfiguredScopeContext(root, scopeId, options, 'read'); return await withScopeAudit(c, audit => listRefusedRunRequests(audit, scopeId, limit), false, 'read'); }
  catch { return []; }
}
export { transitionConfiguredRunIntent } from './internal/intents.js';
/** Explicit person's start only; ordinary /do replay keeps the durable intent parked/released/starting. */
export async function startConfiguredRunIntent(root: string, intent: import('#engine/index.js').RunIntentRecord, options: ConfigLoadOptions = {}, signal?: AbortSignal) {
  const query = { schemaVersion: 1 as const, scopeId: intent.command.scopeId, commandId: intent.command.commandId, runId: intent.runId };
  const kept = await inspectConfiguredRunProposal(root, query, options);
  if (kept && !('kind' in kept)) return plan(root, intent.command, options, (command, signal) => invokeConfiguredFeatureModel(root, command, options, signal), signal, undefined, undefined, true);
  const start = intent.transitions.find(row => row.action === 'start');
  const previous = start ? { ...intent, revision: intentStartExpectedRevision(start.revision) } : intent;
  await transitionConfiguredRunIntent(root, previous, 'start', start?.commandId ?? `${intent.command.commandId}-start`, options);
  const setup = await configuredWorkerSetupFact(root, intent.command.scopeId, options);
  if (!setup?.ready) throw ErrorRegistry.createError('WORKER_SETUP_PENDING', { params: setup?.params ?? { phase: 'unavailable' } });
  return plan(root, intent.command, options, (command, signal) => invokeConfiguredFeatureModel(root, command, options, signal), signal, undefined, undefined, true);
}
