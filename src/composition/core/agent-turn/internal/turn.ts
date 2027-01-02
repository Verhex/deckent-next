import { workSecretContext } from '#composition/core/secrets/index.js';
import { ACTIVE_WORK_NOTE_MARK as SESSION_NOTE_MARK, CHAT_STOP_NOTE } from '#domain/index.js';
import { agentToolResult, agentToolArgumentsDigest, uncertainToolRepeat } from '#engine/index.js';
import { aiProposalRequester, textOnlyModelInvocationRequest, canonicalTurnRequest as canonical, classifyProviderRejection, chatTurnRoundFailureState, fitChatTurnResult, freshModelInvocationCancelled, freshModelInvocationDiagnostic, modelInvocationProfileDigest, isolatesAsSubscription } from '#engine/index.js';
export { chatTurnRoundFailureState } from '#engine/index.js';
import { randomUUID } from 'node:crypto';
import { personWitness } from '#composition/core/scoped-request/index.js';
import { CHAT_LOCAL_OPERATIONS, executionRegistrySchema, NATIVE_CLI_HEADLESS_ADAPTER_ID, chatTurnCancellationSchema, chatTurnCommandSchema, chatTurnSteerSchema, mcpStartNoticeSchema, CHAT_TURN_RESULT_NOTICES, CHAT_TURN_STEER_LINES,
  type ChatTurnCommand, type ModelInvocationProfile,
  type ModelInvocationContentDescriptor, type ChatTurnNotice, type ChatTurnSteerResult, type AgentToolApprovalSettlement, type BrainPlanCommand, type BrainPlanObserver, type AgentToolClass, type AgentToolOutcome, type AgentToolSpec, type AgentTurnMessage,
  agentToolCardCallSchema, AI_PROPOSAL_REGISTRY, type AgentToolCardCall, type AgentTurnStreamEvent, type ChatTurnCancellationResult, type ChatTurnResult, type JsonObject, type ModelInvocationCommand, type PersonStep } from '#domain/index.js';
import { SessionStanding, SessionApprovalAnswers, agentCallPermissionMode, agentToolApprovalSummary, agentCompactionInstruction, AGENT_TURN_ANSWER_MAX_BYTES, AgentToolPolicyAuthorization, AgentTurnStoreError, admitFullAccessTurn,
  agentCompactionTranscript, agentToolApprovalFacts, agentToolUndo, agentTurnAdmission, settleAgentToolApproval, configuredInvocationProfiles, boundApprovalPreview, prepareApprovalPreview, createTurnDecisionCapabilities, parseAgentCompactionSummary,
  renderAgentTurnSystemPrompt, directWorkToolSpecs, SESSION_STATE_TOOL_SPEC, DECKENT_TOOL_NAME, deckentToolSpec, deckentStepMessages, typedWords, terminalDeliveryOrder, AI_PROPOSAL_TOOL_SPECS, agentSessionSnapshot, agentSessionStateText, requestAgentToolApproval, requestToolResultApproval, replayMayHaveEffects, runDurableAgentTurn, withAgentTurnSystemPrompt, projectModelIngressField, type AgentRoundOutcome, type AgentTurnPorts, type TurnDecisionCapabilities,
  ModelInvocationPolicyAuthorization, type ModelCapacityNotice, type ModelInvocationDelivery, type RunPlanningResult } from '#engine/index.js';
import { liveEnvironment, DeckentError, headlessDiagnosticIdentifier, isHeadlessDiagnosticCode, t, messageText, workTurnNote, turnCauseText, getConfigKnownSecrets, redactForDecision, joinedSecrets, ErrorRegistry, LOCALES, prepareProductDirectory, resolveLocale, sha256, SystemTrustedClock, type ConfigLoadOptions, type Locale, type ResolvedConfig } from '#platform/index.js';
import { agentMcpToolScope, agentGlobalStateRoots, terminalTextChatFamilies, agentTurnWriteFloor, isSelfSourceProject, agentAuthorityPaths, agentProductStateDeny, agentShellSandboxLayout, sealedRootEntryRefused, agentWorkspaceDeny, createWorkspaceReadTools, WORKSPACE_READ_TOOL_SPECS, CHAT_EDIT_TOOL_SPECS, withWorkspaceFileToken, openLocalIntegrityAuthority, openSqliteApprovalStore, openSqliteAgentTurnStore, OPENAI_CHAT_COMPLETIONS_FAMILY, ANTHROPIC_MESSAGES_FAMILY,
  OPENAI_CHAT_ENABLE_THINKING_CAPABILITY, OPENAI_CHAT_TOOL_CALLS_CAPABILITY, openScratchSession, projectEditArea, readTerminalChatConfig, readTerminalDirectWork, readTerminalResponseStyle, effectiveTerminalOutputCap, readTerminalScratchConfig,
  readTerminalFetchConfig, FETCH_URL_TOOL_SPEC, HOST_SHELL_RUN_OPERATION, NETWORK_FETCH_OPERATION, PROPOSE_MCP_SERVER_TOOL_SPEC, SYSTEM_FETCH_TRANSPORT, readTerminalShellConfig, installationShellCapabilities, RUN_SHELL_TOOL_SPEC, SCRATCH_TOOL_SPECS, scratchSessionKey, createScratchActivity,
  withMcpPrincipal, withLocalPrincipalChannel, localPrincipalPeer, isWriteApprovalFloored, isSelfSourceWriteFloored, shippedShellSandboxes, McpClientPool, type HttpFetchTransport, type LocalPeerIdentity,
  sandboxWriteSetRoot, dropFullPreview, keepFullPreview, ServiceFrameError, type RuntimeServiceTurnChannel, type ScratchActivity, type ShellSandboxFactory, type WorkspaceEditArea, type WorkspaceReadView } from '#adapters/index.js';
import { createAgentShell } from './shell.js';
import { withNativeChatInvocation, nativeResultIsWhole, nativeChatReasonText, nativeChatPreflightReason, type NativeChatRuntime } from './native.js';
import { toolEffectSettled, SAME_TURN_CHALLENGE_PREFIX, type ClaudeRateLimit, type NativeAgentExecution } from '#capabilities/index.js';
import { createAgentFetch } from './fetch.js';
import { createAgentMcp } from './mcp.js';
import { createMcpProposals } from './mcp-propose.js';
import { createAgentProposals, type AgentProposalViews } from '#composition/core/same-turn-planning/index.js';
import { createChatSameTurnPlanning, type CreateServiceSameTurnPlanning } from '#composition/core/same-turn-planning/index.js';
import { createAgentCallApprovals, describeAgentCall } from './call-approvals.js';
import { createModelWaitNotice, invokePeerConfiguredAgentModel, notifyNativePaidUsage, invokePeerConfiguredFeatureModel, loadPeerInvocationContext, measurePeerConfiguredModel, inspectPeerConfiguredModelInvocation, type RuntimeModelInvocationHost } from '#composition/core/model-invocation/index.js';
import { inspectModelBinding } from '#composition/core/provider-catalog/index.js';
import { terminalModelHere, inspectNativeChat, inspectNativeChatForVerification, hasRetainedSubscriptionFailure, readRetainedSubscriptionFailure, subscriptionRejectionError } from '#composition/core/terminal-chat/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { watchTurnConnection } from './connection-watch.js';
import { createAgentFileEdits } from './edits.js';
import { createAgentCallDecisions, withAgentAudit } from './mode.js';
import { withRefusalAuditLoss, type LocalRefusal } from './refusal-audit.js';
import { nativeCliAgent, extractOpenAiChatTextFromInvocation, openAiChatMessageFromInvocation, openAiChatNativeMessages, openAiChatPromptUpperBound, openAiProviderRefusal, providerRequestDiagnosis,
  openAiChatUsageFromInvocation } from '#adapters/index.js';
/** Service-owned state of running turns: cancellation by the starting principal, service stop, the scratch custody (areas they hold are never
 * swept), and how `fetch_url` reaches the network (the system transport; only an in-process test passes another). */
export interface RuntimeChatTurnHost {
  readonly model: RuntimeModelInvocationHost;
  readonly deliverySentence?: (scope: string, peer: LocalPeerIdentity, person: ChatTurnStart['witness']['principal'], words: string, turnId: string) => Promise<import('#engine/index.js').DeliverySentence | null>;
  readonly nativeAgent?: NativeChatRuntime;
  readonly signal: AbortSignal;
  readonly running: Map<string, { readonly principalKey: string; readonly controller: AbortController; readonly steer: TurnSteer }>;
  readonly scratch: ScratchActivity;
  readonly fetchTransport: HttpFetchTransport;
  /** S9/S11: the sandbox providers a shell call may pick, in preference order (bubblewrap, then Landlock); only an in-process test passes another list. */
  readonly shellSandboxes: ShellSandboxFactory;
  /** MCP-CLIENT: the owner's local MCP servers, started by the turns that need them and closed with the service. */
  readonly mcp: McpClientPool;
  /** B1: one-time decision capabilities of the running turns' cards (service memory; every decision of this service reads them). */ readonly decisions: TurnDecisionCapabilities; readonly answers: SessionApprovalAnswers;
  /** alpha.64 B: the service's plan application `propose_work` runs (the CLI host binds it; absent: the tool is not offered). */ readonly planWork?: PlanServiceRun; /** The proposal card and choice views the CLI host lends (absent: the proposal tools answer unavailable). */ readonly proposalViews?: () => Promise<AgentProposalViews>;
  readonly planSameTurn?: CreateServiceSameTurnPlanning;
  /** Owner 379: the `deckent` tool's operations (the CLI host binds them; absent: the tool is not offered). */ readonly chatOperations?: CreateChatOperations;
  /** B6: a same-turn plan that ended unsettled, for the service log (ids and the recorded reason only; never model content). */
  readonly onPlanningRefused?: (event: Readonly<{ turnId: string; invocationId: string | null; reason: string | null }>) => void;
  readonly signRefusalTarget?: (target: { readonly installationId: string; readonly companyId: string; readonly scopeId: string;
    readonly invocationId: string; readonly reference: NonNullable<ChatTurnCommand['reference']>; readonly descriptor: ModelInvocationContentDescriptor },
    authority: import('#platform/index.js').IntegrityAuthority) => NonNullable<Extract<import('#domain/index.js').AuditSubject, { kind: 'access-refusal-summary' }>['target']['identity']>;
}
/** The service's own plan call (`planServiceRun`): the same application as /do, its Brain call through the given invoke. */
export type PlanServiceRun = (root: string, input: BrainPlanCommand, options: ConfigLoadOptions, invoke: (command: ModelInvocationCommand, signal?: AbortSignal) => Promise<Awaited<ReturnType<typeof invokePeerConfiguredFeatureModel>>>, signal?: AbortSignal,
  /** v31 (/do parity): the plan's progress (planning, a Brain quota wait), as `/do` observes it; absent: a quota refusal is the typed refusal at once. */ observe?: BrainPlanObserver,
  checkPackageCard?: import('#engine/index.js').RunPackageCardCheck) => Promise<RunPlanningResult>;
/** The `deckent` tool of one turn: which operations both the AI actor and `person` may use now, the decision of a call and its answer. */
export type CreateChatOperations = (input: { readonly projectRoot: string; readonly options: ConfigLoadOptions; readonly peer: LocalPeerIdentity; readonly scopeId: string;
  readonly person: Awaited<ReturnType<typeof loadPeerInvocationContext>>['principal']; readonly reference: NonNullable<ChatTurnCommand['reference']>; readonly language: Locale;
  /** v36: only for a client whose terminal opens windows for the person: what the person typed for this turn, and the way a checked step reaches that terminal. */
  readonly steps?: { readonly deliver?: import('#engine/index.js').DeliverySentence; readonly cardWindows?: ChatTurnCommand['cardWindows']; readonly words: string; readonly previous?: string; request(callId: string, named: boolean, step: PersonStep): void } }) => Readonly<{
  openCard?(signal: AbortSignal, complete: boolean): Promise<string | undefined>; offered(): Promise<readonly AgentToolSpec[]>; authorize(args: Record<string, unknown> | undefined): Promise<{ readonly decision: 'allow' | 'deny'; readonly revision: string }>;
  execute(args: Record<string, unknown>, signal: AbortSignal, callId: string): Promise<AgentToolOutcome> }>;
export function createRuntimeChatTurnHost(model: RuntimeModelInvocationHost, signal: AbortSignal, scratch = createScratchActivity(),
  fetchTransport: HttpFetchTransport = SYSTEM_FETCH_TRANSPORT, shellSandboxes: ShellSandboxFactory = shippedShellSandboxes, mcpMaxServers?: number, nativeAgent?: NativeChatRuntime, planWork?: PlanServiceRun, proposalViews?: () => Promise<AgentProposalViews>, planSameTurn?: CreateServiceSameTurnPlanning,
  signRefusalTarget?: RuntimeChatTurnHost['signRefusalTarget'], onPlanningRefused?: RuntimeChatTurnHost['onPlanningRefused'], chatOperations?: CreateChatOperations, deliverySentence?: RuntimeChatTurnHost['deliverySentence']): RuntimeChatTurnHost {
  void installationShellCapabilities().catch(() => undefined); // Start once with the service; turns await the same bounded observation (BWRAP-SELECT: launcher under the global state root).
  return Object.freeze({ model, ...(deliverySentence ? { deliverySentence } : {}), ...(nativeAgent ? { nativeAgent } : {}), ...(planWork ? { planWork } : {}),
    ...(signRefusalTarget ? { signRefusalTarget } : {}), ...(onPlanningRefused ? { onPlanningRefused } : {}), ...(planSameTurn ? { planSameTurn } : {}), ...(chatOperations ? { chatOperations } : {}), ...(proposalViews ? { proposalViews } : {}), signal, running: new Map(), scratch, fetchTransport, shellSandboxes, mcp: new McpClientPool(signal, mcpMaxServers ? { maxServers: mcpMaxServers } : {}), decisions: createTurnDecisionCapabilities(), answers: new SessionApprovalAnswers(signal) });
}
/** v30: a running turn's steered lines; `closed` once the loop ended, so a later line is `not-running` (never accepted and lost). `room`: the
 * result bytes the steer ids may take — a line is accepted only while every accepted id still fits it, returned whole (Astra 2882). */
interface TurnSteer { readonly pending: { readonly steerId: string; readonly content: string }[]; readonly joined: string[]; readonly seen: Set<string>; closed: boolean;
  readonly room: number }
const resultBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
/** Serialized size of the steer ids as the result carries them; one array is the largest split of the same ids. */
const steerBytes = (ids: readonly string[]) => resultBytes({ joined: [], returned: ids });

const principalKeyOf = (principal: { readonly issuer: string; readonly subject: string }) => sha256(`agent-turn-principal:1\0${principal.issuer}\0${principal.subject}`);
const runningKey = (scopeId: string, turnId: string) => `${scopeId}\0${turnId}`;
/** Compaction command id: the n-th compaction of a turn is one governed invocation, never billed twice on replay. */
export const chatTurnCompactionCommandId = (scopeId: string, turnId: string, sequence: number) => sha256(`turn-compact:1\0${scopeId}\0${turnId}\0${sequence}`);
/** MODES-3: a turn launched in full access is admitted only on the company grant, and recorded before anything runs (no record, no turn; a
 * refusal is recorded when it can be). */
async function admitFullAccess(context: Awaited<ReturnType<typeof loadPeerInvocationContext>>, command: { readonly scopeId: string; readonly turnId: string;
  readonly sessionId?: string | undefined }, clock: SystemTrustedClock, subscription: boolean): Promise<void> {
  const admission = admitFullAccessTurn(await context.policy.load(), { principal: context.principal, scopeId: command.scopeId, turnId: command.turnId,
    sessionId: command.sessionId ?? null, eventId: randomUUID(), atMs: clock.sample().wallMs });
  const recorded = await withAgentAudit(context, audit => audit.record(admission.event)).then(() => true, () => false);
  if (!admission.allowed) throw ErrorRegistry.createError('PERMISSION_MODE_DENIED', { params: { mode: 'full-access', ...(subscription ? { hint: 'subscription' } : {}) } });
  if (!recorded) throw ErrorRegistry.createError('AUDIT_UNAVAILABLE');
}
export function chatTurnApprovalPreview(tool: string, args: Record<string, unknown>): string { return projectModelIngressField(boundApprovalPreview(`${tool} ${JSON.stringify(args, null, 2)}`)).modelText; }
/** alpha.59 L6: the declared class of each built-in agent tool (the same specs the turn offers), for the terminal's presentation only — the
 * tool line groups consecutive read-class calls. MCP tools (`mcp__…` wire names) are not built in and stay unknown (null), so never grouped. */
const BUILTIN_TOOL_CLASSES: ReadonlyMap<string, AgentToolClass> = new Map([...WORKSPACE_READ_TOOL_SPECS, ...CHAT_EDIT_TOOL_SPECS, RUN_SHELL_TOOL_SPEC, ...SCRATCH_TOOL_SPECS,
  FETCH_URL_TOOL_SPEC, PROPOSE_MCP_SERVER_TOOL_SPEC, SESSION_STATE_TOOL_SPEC, deckentToolSpec([]), ...AI_PROPOSAL_TOOL_SPECS].map(spec => [spec.name, spec.toolClass]));
export const builtinAgentToolClass = (name: string): AgentToolClass | null => BUILTIN_TOOL_CLASSES.get(name) ?? null;
/** Round command id (Astra 2074 D3): the same turn and round is the same governed invocation, so a replay never bills twice. */
export const chatTurnRoundCommandId = (scopeId: string, turnId: string, round: number) => sha256(`turn-round:1\0${scopeId}\0${turnId}\0${round}`);
type ChatTurnStart = { readonly deliver?: import('#engine/index.js').DeliverySentence; readonly capacity: ModelCapacityNotice; readonly command: ChatTurnCommand; readonly witness: Awaited<ReturnType<typeof loadPeerInvocationContext>>;
  readonly config: ResolvedConfig; readonly reference: ChatTurnCommand['reference']; readonly profile: ModelInvocationProfile | undefined };
/** One governed terminal turn: authenticated peer, fresh policy and tools; the engine owns execution.
 * Required events drain before further work; disconnect, own-principal cancellation and stop abort the turn. */
export async function runPeerConfiguredChatTurn(projectRoot: string, input: unknown, peer: LocalPeerIdentity, options: ConfigLoadOptions,
  delivery: ModelInvocationDelivery, host: RuntimeChatTurnHost, channel: RuntimeServiceTurnChannel & { readonly answersNoCard?: boolean }): Promise<ChatTurnResult> {
  const parsed = chatTurnCommandSchema.safeParse(input);
  // v32: the session language is honoured only as a supported locale of the catalog (the contract checks its shape).
  if (!parsed.success || parsed.data.language !== undefined && !(LOCALES as readonly string[]).includes(parsed.data.language)) throw new AgentTurnStoreError('AGENT_TURN_INVALID');
  const command = parsed.data, witness = await loadPeerInvocationContext(projectRoot, command.scopeId, options, peer, 'write');
  const words = typedWords(command.messages, SESSION_NOTE_MARK);
  const deliver = command.personSteps && command.cardWindows?.deliveries && terminalDeliveryOrder(words, command.cardWindows.typedDelivery) && command.messages.at(-2)?.role !== 'user' && await personWitness(projectRoot, options, peer).attest() && await host.deliverySentence?.(command.scopeId, peer, witness.principal, words, command.turnId).catch(() => null);
  const config = witness.config;
  // T4 MODEL-SWITCH/S19, T4-B D1: a session pin wins over project/default/config; a refused pin never falls back.
  const reference = command.reference ?? (await terminalModelHere(projectRoot, options)).choice?.reference ?? readTerminalChatConfig(config)?.reference;
  const profile = configuredInvocationProfiles(config).find(profile => profile.scopeId === command.scopeId && JSON.stringify(profile.reference) === JSON.stringify(reference));
  const language = resolveLocale(command.language, options.env ?? process.env, config.language);
  const capacity = createModelWaitNotice(language, text => channel.emit({ kind: 'tool.output', callId: command.turnId, stream: 'stderr', text }));
  const loaded = { ...(deliver ? { deliver } : {}), command, witness, config, reference, profile, capacity };
  if (profile?.adapter.id === NATIVE_CLI_HEADLESS_ADAPTER_ID) {
    const observed = await inspectNativeChat(profile, host.nativeAgent);
    const start = async (controller?: AbortController) => {
      let readiness = observed;
      let diagnostic = observed.diagnostic;
      let execution = readiness.state === 'ready' ? readiness.execution : null;
      if (readiness.state === 'unknown' && host.nativeAgent?.preflight) {
        const preflightSignal = AbortSignal.any([host.signal, channel.signal, ...(controller ? [controller.signal] : [])]);
        try {
          await host.nativeAgent.preflight(profile, preflightSignal, capacity);
          ({ execution, readiness } = await inspectNativeChatForVerification(profile, host.nativeAgent));
          diagnostic = readiness.diagnostic;
        } catch (error) {
          diagnostic = error instanceof DeckentError && isHeadlessDiagnosticCode(error.code) ? error : undefined;
          if (preflightSignal.aborted) {
            const notice = diagnostic?.params?.['check'] === 'cancelled' ? undefined : diagnostic?.localize?.(language).message;
            if (notice && !channel.signal.aborted) channel.emit({ kind: 'text', text: notice + '\n' });
            return runChatTurn(projectRoot, loaded, peer, options, delivery, host, channel, undefined, controller, notice);
          }
          execution = null; readiness = { state: 'unavailable', reason: nativeChatPreflightReason(error) };
        }
      }
      if (execution && readiness.state !== 'ready') {
        channel.emit({ kind: 'text', text: (diagnostic?.localize?.(language).message ?? t('headless.agent.readiness.verifying', {}, language)) + '\n' });
        await channel.drained();
      }
      if (execution && host.nativeAgent) return withMcpPrincipal(() => runChatTurn(projectRoot, loaded, peer, options,
        delivery, host, channel, { profile, execution, witness: witness.principal }, controller));
      const reason = readiness.state === 'ready' ? 'NATIVE_AGENT_CAPABILITY_UNSEALED' : readiness.reason;
      const notice = diagnostic?.params?.['check'] === 'cancelled' ? undefined : diagnostic?.localize?.(language).message;
      channel.emit({ kind: 'text', text: (notice ?? nativeChatReasonText(reason, language, readiness.state === 'unknown')) + '\n' });
      await channel.drained();
      return runChatTurn(projectRoot, loaded, peer, options, delivery, host, channel, undefined, controller, notice);
    };
    if (observed.state !== 'unknown' || !host.nativeAgent?.preflight) return start();
    const key = runningKey(command.scopeId, command.turnId);
    if (host.running.has(key)) return start();
    const controller = new AbortController();
    // Use the existing cancellation owner while probing; steering is explicitly unavailable until admission.
    host.running.set(key, { principalKey: principalKeyOf(witness.principal), controller,
      steer: { pending: [], joined: [], seen: new Set(), closed: true, room: 0 } });
    try { return await start(controller); }
    finally { if (host.running.get(key)?.controller === controller) host.running.delete(key); }
  }
  return runChatTurn(projectRoot, loaded, peer, options, delivery, host, channel);
}

async function runChatTurn(projectRoot: string, loaded: ChatTurnStart, peer: LocalPeerIdentity, options: ConfigLoadOptions,
  delivery: ModelInvocationDelivery, host: RuntimeChatTurnHost, channel: RuntimeServiceTurnChannel & { readonly answersNoCard?: boolean },
  native?: { readonly profile: import('#domain/index.js').ModelInvocationProfile; readonly execution: NativeAgentExecution; readonly witness: Awaited<ReturnType<typeof loadPeerInvocationContext>>['principal'] }, controller?: AbortController,
  preflightNotice?: string): Promise<ChatTurnResult> {
  const { command, config, reference, profile, capacity } = loaded;
  const clock = new SystemTrustedClock(); // Native execution authenticates the AI actor separately from the person who witnessed the turn.
  const context = await workSecretContext(native ? await loadPeerInvocationContext(projectRoot, command.scopeId, options, peer, 'write') : loaded.witness, options);
  const fullAccess = command.fullAccess === true;
  if (fullAccess) await admitFullAccess(context, command, clock, !!native);
  const configuredChat = readTerminalChatConfig(config);
  if (!configuredChat) throw ErrorRegistry.createError('TERMINAL_CHAT_NOT_CONFIGURED');
  if (!reference) throw ErrorRegistry.createError('TERMINAL_CHAT_NOT_CONFIGURED');
  const chat = { ...configuredChat, maxCompletionTokens: effectiveTerminalOutputCap(config, command.scopeId, reference) };
  const binding = await inspectModelBinding(projectRoot, reference, options);
  if (binding.status !== 'declared') throw ErrorRegistry.createError('TERMINAL_CHAT_MODEL_NOT_DECLARED', { params: { model: `${reference.providerId}/${reference.modelId}@${reference.modelVersion}` } });
  const declares = (id: string) => binding.definition.model.protocols.some(protocol => (protocol.family === OPENAI_CHAT_COMPLETIONS_FAMILY || protocol.family === ANTHROPIC_MESSAGES_FAMILY)
    && protocol.capabilities.some(capability => capability.id === id && capability.version === 1 && capability.state === 'supported'));
  const toolCapable = native !== undefined || profile?.adapter.id !== NATIVE_CLI_HEADLESS_ADAPTER_ID && declares(OPENAI_CHAT_TOOL_CALLS_CAPABILITY);
  const runtime = native && host.nativeAgent;
  const pin = native && runtime ? await runtime.resolveModelUse(native.profile, context.principal, { action: 'pin' }) : null;
  if (native && (!pin || !runtime)) throw ErrorRegistry.createError('PROJECT_ATTACHMENT_DENIED');
  const recheckNative = async () => { if (native && runtime && pin) await runtime.resolveModelUse(native.profile, context.principal, { action: 'recheck', pin }); };
  // Catalog evidence that the served template reads `enable_thinking` (TL-C D8): the compaction call then runs without thinking.
  const thinkingSwitch = declares(OPENAI_CHAT_ENABLE_THINKING_CAPABILITY);
  // v16 `reasoning: 'off'`: every round without thinking. A model that cannot switch is refused by name before anything is claimed or sent (never ignored silently); `/reasoning on` turns the request back to the model's default.
  if (command.reasoning === 'off' && !thinkingSwitch) throw ErrorRegistry.createError('AGENT_TURN_REASONING_UNSUPPORTED');
  const roundThinking = command.reasoning === 'off' ? { chat_template_kwargs: { enable_thinking: false } } : {};
  // TL-B D3: `terminal.chat.readResultMaxBytes` reaches the adapter (field default 65_536 = adapter default).
  const workspace = toolCapable ? await createWorkspaceReadTools(projectRoot, { deny: agentWorkspaceDeny(projectRoot, context.layout, fullAccess, options.env), limits: { maxResultBytes: chat.readResultMaxBytes } }) : null;
  // A call the owner did not approve sees the write floor read-only in a sandbox; in full access only the configuration file stays so.
  const selfSource = await isSelfSourceProject(projectRoot), authority = agentAuthorityPaths(projectRoot, context.layout), writeFloor = agentTurnWriteFloor(authority, fullAccess, selfSource);
  // SCR-A: the conversation's scratch area (the caller's own subtree of the layout's `scratch` resource); `scratch_write` is its edit area. The area is held from before it is opened until the turn ends (Astra 2149): every exit below releases it in `finally`.
  const scratch = workspace ? await openScratchSession(await prepareProductDirectory(context.layout, 'scratch'), scratchSessionKey({ scopeId: command.scopeId, principal: context.principal,
    turnId: command.turnId, ...(command.sessionId ? { sessionId: command.sessionId } : {}) }), readTerminalScratchConfig(config), host.scratch,
    { maxResultBytes: chat.readResultMaxBytes }) : null;
  const key = runningKey(command.scopeId, command.turnId);
  const cancel = controller ?? new AbortController();
  const connection = watchTurnConnection(peer);
  const signal = AbortSignal.any([channel.signal, cancel.signal, host.signal, connection.signal]);
  // B1: each card of this turn (tool call, MCP trust) gets a one-time capability for this principal and peer process, sent only on this turn's stream; settled → revoked.
  const emitApproval = (event: Extract<AgentTurnStreamEvent, { kind: 'approval.requested' | 'approval.settled' }>) => channel.emit(event.kind === 'approval.settled' ? (host.decisions.revoke(command.scopeId,
    event.approvalId), event) : { ...event, decisionCapability: host.decisions.mint({ scopeId: command.scopeId, approvalId: event.approvalId, principal: native?.witness ?? context.principal, peerPid: peer.pid, expiresAt: event.expiresAt }, clock.sample().wallMs) });
  let store: Awaited<ReturnType<typeof openSqliteAgentTurnStore>> | null = null, registered = false, flushPolicy: (() => Promise<boolean>) | null = null;
  let flushRefusals: ReturnType<typeof createAgentCallDecisions>['flushRefusals'] | undefined;
  try {
    // FETCH: egress `none` (the default) builds no fetch at all — no tool, no transport use; the prompt then says fetch_url is not offered (and, v6, no network at all unless the shell's posture reaches it).
    const fetchSettings = readTerminalFetchConfig(config), fetcher = scratch && fetchSettings.egress !== 'none' ? createAgentFetch({ settings: fetchSettings,
      transport: host.fetchTransport, scratch, peer, context, scopeId: command.scopeId, turnId: command.turnId }) : null;
    // MCP-CLIENT: the scoped registry files; a server nobody decided on asks now (first-use trust cards), trusted ones offer their pinned tools.
    // MCP-SANDBOX-PATHS: a server that could not be decided or started is named by a typed notice of the result (v30; never in `note`).
    // D1 (245a) and Astra 4019 a: a routed turn offers no MCP tool, so it opens no MCP server either (no trust card, no discovery, no process start).
    // Owner 379 (amends 245/245a): the registry alone routes nothing; `terminal.directWork: false` does. Read once here, so the offer and every call of
    // this turn share one decision (a tool that is not offered is refused before the loop).
    const workers = executionRegistrySchema.safeParse(config.admission?.registry).success, routed = workers && !readTerminalDirectWork(config); // workers: the complement of RUN_ADMISSION_NOT_CONFIGURED
    let mcpNotices: readonly ChatTurnNotice[] = [];
    const mcp = workspace && !routed ? await createAgentMcp({ onNotices: notices => { mcpNotices = notices; }, pool: host.mcp, projectRoot, options, resultMaxBytes: chat.readResultMaxBytes, peer, context, scopeId: command.scopeId,
      turnId: command.turnId, ...(command.sessionId ? { sessionId: command.sessionId } : {}), signal, emit: emitApproval, sandboxes: host.shellSandboxes(agentShellSandboxLayout(projectRoot, context.layout, workspace.scope, fullAccess ? isWriteApprovalFloored : writeFloor, false, null, options.env ?? process.env)), cwd: workspace.scope.root }) : null;
    const mcpTools = agentMcpToolScope(mcp, !!profile && isolatesAsSubscription(profile));
    mcpNotices = [...mcpNotices, ...mcpTools.notices];
    // LANG-CRASH (prompt v5): the reply language is the person's locale — the session's language (v32), else the service's environment, then the
    // configured language. Both plan paths of `propose_work` (the service's plan call and the same-turn Brain) are asked in it and seal their card's
    // summary in it: their shared planning input carries it the /do way (the planner and the proposal admission read DECKENT_LANGUAGE).
    const language = resolveLocale(command.language, options.env ?? process.env, context.config.language);
    const planOptions = { ...options, env: liveEnvironment(options.env ?? process.env, { DECKENT_LANGUAGE: language }) };
    const sameTurn = native && runtime && host.planSameTurn && host.proposalViews
      ? createChatSameTurnPlanning({ root: projectRoot, options: planOptions, actor: context, witness: loaded.witness, peer, profile: native.profile,
        signal, locale: language, turnId: command.turnId, bridgeMaxBytes: runtime.limits.replayMaxBytes, create: host.planSameTurn, recheck: recheckNative,
        observe(receipt, policyRevision) {
          const role = 'stored-invocation-response', { installationId } = context, signer = host.signRefusalTarget;
          const { invocationId, scopeId } = receipt.claim, descriptor = receipt.outcome?.state === 'responded' ? receipt.outcome.content : null;
          decisions.observe({ basis: 'retained-response-authority', reason: 'POLICY_DENIED', role, operationClass: 'read',
            ...(installationId && descriptor && signer ? { keyed: authority => ({ invocationId, target: { role, identity: signer({
              installationId, companyId: context.config.company.id, scopeId, invocationId, reference: receipt.request.reference, descriptor,
            }, authority) } }) } : {}) }, policyRevision);
        } }) : null;
    // L1 item 5: the model may propose an MCP server; its own window asks the person in every mode, and only a yes adds it (untrusted).
    const proposals = workspace ? createMcpProposals({ projectRoot, options, context, scopeId: command.scopeId, turnId: command.turnId, signal, emit: emitApproval,
      proposer: `model ${reference.modelId}`, locale: language }) : null;
    // alpha.64 B + C (owner S4/S5): work and setting proposals, decided and applied as the AI actor in both loops; the person's card decides.
    const agentProposals = workspace ? createAgentProposals({ projectRoot, options, peer, known: getConfigKnownSecrets(context.config), scopeId: command.scopeId, turnId: command.turnId, signal, locale: language, sameTurn, directWork: workers && !routed, ...(host.proposalViews ? { views: host.proposalViews } : {}),
      recordWorkIntent: async (id, disposition, reason) => store!.recordWorkIntent(command.scopeId, command.turnId, id, language, disposition,
        disposition && await openLocalIntegrityAuthority(context.layout, context.config.approvals.keyFile).catch(() => undefined), reason),
      emit: event => event.kind === 'work' || event.kind === 'text' ? channel.emit(event) : emitApproval(event),
      ...(host.planWork ? { plan: (plan, planSignal, observe, checkPackageCard) => host.planWork!(projectRoot, plan, planOptions, (invocation, invokeSignal) => invokePeerConfiguredFeatureModel(projectRoot, invocation, peer, options, undefined, host.model,
        undefined, invokeSignal ?? planSignal), planSignal, observe, checkPackageCard) } : {}) }) : null;
    // Owner 379: deckent's own state, read by the model itself; decided per operation for the AI actor and the person, in both loops.
    const previous = command.messages.at(-2);
    const operations = workspace && host.chatOperations ? host.chatOperations({ projectRoot, options, peer, scopeId: command.scopeId, person: native?.witness ?? context.principal, reference, language,
      ...(command.personSteps ? { steps: { ...(loaded.deliver ? { deliver: (ids, signal) => withLocalPrincipalChannel(undefined, () => loaded.deliver!(ids, signal), peer) } : {}), cardWindows: command.cardWindows, ...(previous?.role === 'assistant' && !previous.toolCalls.length ? { previous: previous.content } : {}), words: typedWords(command.messages, SESSION_NOTE_MARK), request: (callId: string, named: boolean, step: PersonStep) => channel.emit({ kind: 'person-step', callId, named, step }) } } : {}) }) : null;
    // NATIVE-BAGLAM: `session_state` is offered only where policy allows it now (decided like every call; never a default grant).
    const toolAuthority = new AgentToolPolicyAuthorization(context.policy), candidates: readonly AgentToolSpec[] = workspace ? [...workspace.specs, ...CHAT_EDIT_TOOL_SPECS, RUN_SHELL_TOOL_SPEC, ...SCRATCH_TOOL_SPECS,
      ...(fetcher ? [FETCH_URL_TOOL_SPEC] : []), ...mcpTools.specs, PROPOSE_MCP_SERVER_TOOL_SPEC, ...(await agentProposals?.offered() ?? []), ...(await operations?.offered() ?? []), ...(await toolAuthority.decide(SESSION_STATE_TOOL_SPEC, command.scopeId, context.principal) === 'allow' ? [SESSION_STATE_TOOL_SPEC] : [])] : [];
    const wholeResult = (text: string) => !native || nativeResultIsWhole(native.profile.protocol.family, text, getConfigKnownSecrets(context.config));
    const editsIn = (area: WorkspaceEditArea | null | undefined, project = false) => area ? createAgentFileEdits({ area, context, peer, scopeId: command.scopeId, turnId: command.turnId, locale: language,
      ...(project ? { tokens: true, authority, ...(mcp ? { launched: mcp.launched } : {}), selfSource: selfSource && !fullAccess ? isSelfSourceWriteFloored : () => false } : {}) }) : null;
    // A file a trusted MCP server starts runs with it: a change of one asks like the rest of the floor (full access keeps only the configuration file).
    const turnFloor = mcp && !fullAccess ? (rel: string) => writeFloor(rel) || mcp.launched(rel) : writeFloor;
    const sandboxLayout = workspace && agentShellSandboxLayout(projectRoot, context.layout, workspace.scope, turnFloor, fullAccess, scratch?.dir ?? null, options.env ?? process.env);
    const edits = editsIn(workspace && sandboxLayout && projectEditArea(workspace.scope, sandboxLayout.hardFloor.editDenied), true), scratchEdits = editsIn(scratch?.writes), editsOf = (name: string) => name === 'scratch_write' ? scratchEdits : edits;
    // D1 (owner 245, 245a): with the worker registry configured and direct work closed (owner 379), a change the chat would make goes to the worker plan card (propose_work). A tool whose
    // operation is write or irreversible and not chat-local (CHAT_LOCAL_OPERATIONS: scratch, fetch) is not offered; MCP tools reach external systems
    // through no Core descriptor, so they are routed too (fail closed). Without a registry the chat keeps every tool (the "Run here" path).
    const effectOf = (tool: AgentToolSpec): Readonly<{ id: string; effectClass: string }> | 'external' | null => {
      const edit = tool.toolClass === 'edit' ? editsOf(tool.name) : null;
      if (edit) return { id: edit.operation.id, effectClass: edit.effectClass };
      if (tool.toolClass === 'shell') return { id: HOST_SHELL_RUN_OPERATION.operation.id, effectClass: HOST_SHELL_RUN_OPERATION.effectClass };
      if (fetcher !== null && tool.name === FETCH_URL_TOOL_SPEC.name) return { id: NETWORK_FETCH_OPERATION.operation.id, effectClass: NETWORK_FETCH_OPERATION.effectClass };
      return tool.toolClass === 'mcp' || tool.toolClass === 'edit' ? 'external' : null;
    };
    const routedOut = (tool: AgentToolSpec) => { const effect = effectOf(tool);
      return effect === 'external' || (effect !== null && ['write', 'irreversible'].includes(effect.effectClass) && !CHAT_LOCAL_OPERATIONS.includes(effect.id)); };
    const admitted = routed ? candidates.filter(tool => !routedOut(tool)) : candidates;
    const shell = workspace && sandboxLayout ? createAgentShell({ scope: { ...workspace.scope, editDenied: sandboxLayout.hardFloor.editDenied }, context, peer, scopeId: command.scopeId, turnId: command.turnId, channel, language,
      config: readTerminalShellConfig(config), scratch, ...(profile ? { profile } : {}), globalStateRoots: agentGlobalStateRoots([options.env ?? process.env, process.env]), productState: agentProductStateDeny(projectRoot, context.layout, options.env), fullAccess, authority, selfSource: selfSource && !fullAccess, writeFloor: fullAccess ? isWriteApprovalFloored : turnFloor, ...(mcp ? { launched: mcp.launched } : {}), writeSetRoot: () => sandboxWriteSetRoot(projectRoot, context.layout, options.env ?? process.env),
      sandboxes: host.shellSandboxes(sandboxLayout), sealed: sealedRootEntryRefused(projectRoot, sandboxLayout.hardFloor) }) : null;
    const principalKey = principalKeyOf(context.principal);
    const profileWindow = profile?.contextWindowTokens ?? null;
    // W3-CI-FIX: only the streaming adapters (OpenAI chat, Anthropic messages) take a streamed round; another family (the priced
    // OpenRouter adapter accepts `stream: false` only) gets one non-streamed round, and the answer arrives with the governed result.
    const roundStream = !profile || profile.protocol.family === OPENAI_CHAT_COMPLETIONS_FAMILY || profile.protocol.family === ANTHROPIC_MESSAGES_FAMILY
      ? { stream: true, stream_options: { include_usage: true } } : { stream: false };
    const textTransport = profile && (profile.adapter.id === NATIVE_CLI_HEADLESS_ADAPTER_ID || terminalTextChatFamilies.includes(profile.protocol.family));
    // Without tool declarations the provider rejects native tool history. Frame the public transcript as data, keeping streaming.
    const shapeRequest = (request: JsonObject) => textTransport ? textOnlyModelInvocationRequest(request) : request;
    /** The one governed command of a round: measured and sent identically (the count is of exactly what is sent). */
    const roundCommand = (round: number, messages: readonly AgentTurnMessage[], declared: readonly AgentToolSpec[]): ModelInvocationCommand => ({
      schemaVersion: 1, commandId: chatTurnRoundCommandId(command.scopeId, command.turnId, round),
      scopeId: command.scopeId, reference, catalogRevision: binding.catalogRevision, expectedBinding: binding.binding,
      nativeRequest: shapeRequest({ model: binding.definition.model.nativeId, messages: openAiChatNativeMessages(withAgentTurnSystemPrompt(messages, systemPrompt), profile ? { scopeId: command.scopeId, reference, profileDigest: modelInvocationProfileDigest(profile) } : undefined), max_completion_tokens: chat.maxCompletionTokens,
        ...roundStream, ...roundThinking,
        ...(declared.length ? { tools: declared.map(tool => ({ type: 'function', function: { name: tool.name, description: tool.description,
          parameters: tool.inputSchema } })), tool_choice: 'auto' } : {}) } as unknown as JsonObject) });
    const mcps = (tool: AgentToolSpec) => mcp !== null && tool.toolClass === 'mcp' && mcp.owns(tool.name);
    const describe = (tool: AgentToolSpec, args: Record<string, unknown>) => mcps(tool) ? mcp!.display(tool.name) : describeAgentCall(tool, args);
    /** T2-FOLLOWUP: what the card may say about undoing the call (by what it is) and, for a shell call, its structured posture. */
    const cardFacts = (tool: AgentToolSpec, args: Record<string, unknown>, facts: { readonly risk: { readonly source: string; readonly cell?: string } | null }) => {
      const kind = tool.toolClass === 'shell' && shell ? 'shell' as const : tool.toolClass === 'edit' ? 'edit' as const : fetches(tool) ? 'fetch' as const : mcps(tool) ? 'mcp' as const
        : tool.toolClass === 'read' ? 'read' as const : null;
      const posture = kind === 'shell' ? shell!.postureFacts(tool.name, args) : null;
      return { ...(kind ? { undo: agentToolUndo(kind, facts.risk?.source === 'cell' ? facts.risk.cell ?? null : null, kind === 'mcp' ? mcp!.hints(tool.name) : null) } : {}),
        ...(posture ? { posture } : {}) };
    };
    /** Astra 2431: the card's fields as data from the producer that planned the call; every text through the same display projection as the
     * preview. A field the event bound cannot carry is left out (the card then shows the producer's preview whole, never a cut field). */
    const cardCall = (tool: AgentToolSpec, args: Record<string, unknown>): { readonly call?: AgentToolCardCall } => {
      const shown = (text: string) => projectModelIngressField(text).modelText;
      const raw = tool.toolClass === 'shell' && shell ? shell.cardCall(tool.name, args) : editsOf(tool.name)?.cardCall(tool.name, args) ?? (fetches(tool) ? fetcher!.cardCall(args)
        : mcps(tool) ? ((entry) => entry ? { kind: 'mcp' as const, server: entry.server, tool: entry.tool } : undefined)(mcp!.entry(tool.name)) : undefined);
      if (!raw) return {};
      const projected: AgentToolCardCall = raw.kind === 'shell' ? { ...raw, command: shown(raw.command), reason: shown(raw.reason) } : raw.kind === 'edit' ? { ...raw, path: shown(raw.path) }
        : raw.kind === 'fetch' ? { ...raw, url: shown(raw.url), host: shown(raw.host) } : { ...raw, server: shown(raw.server), tool: shown(raw.tool) };
      return agentToolCardCallSchema.safeParse(projected).success ? { call: projected } : {};
    };
    const approvals = createAgentCallApprovals({ context, clock, scopeId: command.scopeId, turnId: command.turnId, describe });
    // One permission decision per call (T-L4 slice 4a): strict policy, floor raise and permission-mode lowering, again at the effect.
    const uncertain = uncertainToolRepeat(command.messages, agentToolArgumentsDigest);
    const decisions = createAgentCallDecisions({ uncertain, context, clock, scopeId: command.scopeId, turnId: command.turnId, edits: editsOf, shell, approvals, fetch: fetcher, mcp, fullAccess, ...(native ? { person: native.witness } : {}), standing: { memory: host.answers.memory, session: SessionStanding.sessionKey(command.scopeId, context.principal, command.sessionId ?? command.turnId) } }); flushPolicy = decisions.flush; flushRefusals = decisions.flushRefusals;
    // NATIVE-BAGLAM: the descriptive session snapshot over one fresh policy snapshot (mode, thinking, model facts, each tool's effect now); the prompt states it, `session_state` returns it fresh; a native turn's mode is the witnessed person's (R5c).
    const posture = shell && admitted.some(tool => tool.toolClass === 'shell') ? await shell.posture() : null, sessionOf = async () => { const policy = await context.policy.load().catch(() => null); return agentSessionSnapshot({ policy, principal: native?.witness ?? context.principal, scopeId: command.scopeId, sessionId: command.sessionId ?? null, fullAccess, tools: admitted, shell: posture,
      thinking: command.reasoning === 'off' ? 'off' : thinkingSwitch ? 'on' : 'model-default', model: { ...reference, nativeId: binding.definition.model.nativeId, protocols: binding.definition.model.protocols }, decide: (tool, cell, shellInput) => agentProposals?.owns(tool.name) ? agentProposals.authorize(tool).then(decided => decided.decision) : operations && tool.name === DECKENT_TOOL_NAME ? operations.authorize(undefined).then(decided => decided.decision) : decisions.probe(policy, tool, cell, shellInput) }); };
    // REV-376 P2: with no usable direct change tool, propose_work is described as the way for every change, as the prompt says.
    const session = await sessionOf(), tools = workers && !routed ? directWorkToolSpecs(admitted, session) : admitted;
    // The service's model-facing instructions (TL-C D4) join the client's system text in every sent round; the digest binds them, so a turn id replayed after the prompt changed is a conflict, never an answer to another prompt.
    const systemPrompt = renderAgentTurnSystemPrompt({ projectRoot, layout: context.layout, tools, scratch: scratch && { dir: scratch.dir, retentionDays: scratch.limits.retentionDays },
      model: { ...reference, nativeId: binding.definition.model.nativeId }, language, outputLimitTokens: chat.maxCompletionTokens,
      network: fetcher && { allowedHosts: fetchSettings.allowedHosts, others: fetchSettings.egress === 'approval' ? 'ask' : 'refused' }, mcp: routed ? null : mcpTools.prompt,
      // v6 PROMPT-POSTURE: the shell's posture from the realm its calls resolve (the shell owns it), apart from fetch_url.
      shell: posture, session, responseStyle: readTerminalResponseStyle(config),
      // CHAT-ROUTE: the registry's agent entry runs the CLI with its own tools off (its only tools are this turn's, through the bridge), so the prompt says how changes happen.
      bridgedCli: !!native && nativeCliAgent(native.profile.protocol.family) !== null, ...(routed ? { routeToWorker: true } : workers ? { directWork: true } : {}),
      // v15 B7: the CLI's own turn writes the plan after propose_work's result; the system prompt says so (a tool result alone was read as data).
      ...(sameTurn ? { planInTurn: { challengePrefix: SAME_TURN_CHALLENGE_PREFIX } } : {}) });
    const requestDigest = sha256(`chat-turn-request:1\0${canonical({ messages: command.messages, ...(command.cardWindows?.typedDelivery ? { typedDelivery: true } : {}), reference, catalogRevision: binding.catalogRevision,
      binding: binding.binding, ...(native ? { native: { execution: native.execution, modelUse: pin } } : {}), maxCompletionTokens: chat.maxCompletionTokens, tools: tools.map(tool => `${tool.name}@${tool.version}`), systemPrompt: sha256(systemPrompt),
      ...(command.reasoning ? { reasoning: command.reasoning } : {}), ...(command.sessionId ? { sessionId: command.sessionId } : {}), ...(fullAccess ? { fullAccess } : {}) })}`);
    const fetches = (tool: AgentToolSpec) => fetcher !== null && tool.name === FETCH_URL_TOOL_SPEC.name;
    store = await openSqliteAgentTurnStore(await context.path(), context.config.storage.sqlite, 'forbid');
    registered = !host.running.has(key) || host.running.get(key)?.controller === cancel;
    // v30 (tema L6): MCP notices as data, at the protocol's bound; `note` keeps only the turn's own note (and a failed policy record).
    const notices = mcpNotices.flatMap(notice => { const parsed = mcpStartNoticeSchema.safeParse(notice); return parsed.success ? [parsed.data] : []; }).slice(0, CHAT_TURN_RESULT_NOTICES);
    // The largest result before any steer id, answer or note (every count at its bound): what steer admission leaves room for.
    const floor = resultBytes({ schemaVersion: 1, turnId: command.turnId, finish: 'error', reason: 'provider-error', note: null, rounds: Number.MAX_SAFE_INTEGER, toolCalls: Number.MAX_SAFE_INTEGER,
      answer: null, answerBytes: Number.MAX_SAFE_INTEGER, replayed: false, recorded: false, notices, steer: { joined: [], returned: [] } });
    const deliveredPaidNotices = new Set<string>();
    const onPaidUsage = (limit: ClaudeRateLimit, lineSignal?: AbortSignal) => notifyNativePaidUsage(limit, language, host.model, `${peer.uid}:${peer.pid}`, command.scopeId, async text => {
      channel.emit({ kind: 'text', text });
      if (!await channel.drained()) throw new Error('notice-not-delivered');
      signal.throwIfAborted(); lineSignal?.throwIfAborted();
      deliveredPaidNotices.add(text);
    }, AbortSignal.any([signal, ...(lineSignal ? [lineSignal] : [])]));
    const pluginNotices = new Set<string>(), cliNotices = new Set<string>(), keptBack = new Set<string>(), secretKept = new Set<string>(), steer: TurnSteer = { pending: [], joined: [], seen: new Set(), closed: false, room: delivery.maxResultBytes - floor + steerBytes([]) };
    if (registered) host.running.set(key, { principalKey: principalKeyOf(native?.witness ?? context.principal), controller: cancel, steer });
    const invocationContent = async (result: Awaited<ReturnType<typeof invokePeerConfiguredFeatureModel>>) =>
      (await withLocalPrincipalChannel(undefined, () => inspectPeerConfiguredModelInvocation(projectRoot, { schemaVersion: 2, scopeId: command.scopeId,
        invocationId: result.receipt.claim.invocationId, reference: result.receipt.request.reference, includeResponseContent: true }, peer, options), localPrincipalPeer()));
    const mayReadReturnedRefusal = (target: { scopeId: string; reference: ModelInvocationCommand['reference'] }) =>
      withLocalPrincipalChannel(undefined, async () => {
        const reader = await loadPeerInvocationContext(projectRoot, target.scopeId, options, peer, 'read');
        const authorization = new ModelInvocationPolicyAuthorization(reader.policy);
        await authorization.authorize('inspect', target, reader.principal);
        await authorization.authorize('inspect-content', target, reader.principal);
        return true;
      }, localPrincipalPeer()).catch(() => false);
    const executed = new Set<string>(); let acted = false; // executed: calls handed to their tool; acted: a direct tool of this turn may have changed something (P2-1)
    const diagnosisText = (failure: DeckentError | string) => {
      if (typeof failure === 'string') return failure;
      const message = failure.localize?.(language).message ?? failure.message;
      return executed.size > 0 && failure.code === 'TERMINAL_CHAT_REJECTED' && failure.params?.['refusal'] === 'quota'
        ? `${t('headless.chat.quotaAfterTools', {}, language)} ${message}` : message;
    };
    const diagnosticReason = (failure: DeckentError | string | null): ChatTurnResult['reason'] => {
      if (!failure || typeof failure === 'string') return undefined;
      if (failure.code === 'HEADLESS_LOGIN_REQUIRED' || failure.code === 'NATIVE_AGENT_LOGIN_REQUIRED') return 'login-required';
      if (failure.code === 'SIWC_SERVICE_UNAVAILABLE') return 'provider-error';
      if (failure.code === 'HEADLESS_LOGIN_BUSY' && (failure.params?.['holder'] === 'slots' || failure.params?.['holder'] === 'ledger-conflict')) return 'provider-error';
      if (failure.code !== 'TERMINAL_CHAT_REJECTED') return undefined;
      const refusal = failure.params?.['refusal'];
      if (refusal === 'quota' || refusal === 'siwc-quota') return 'provider-quota';
      return refusal === 'login-required' || refusal === 'provider-error' ? refusal : undefined;
    };
    // The native loop can still be joining an earlier tool call when the provider result returns.
    const failedRound = (state: string, failure: DeckentError | string | null, reason?: ChatTurnResult['reason']): Extract<AgentRoundOutcome, { status: 'failed' }> =>
      failure ? { status: 'failed', state, ...(reason ? { reason } : {}), get diagnosis() { return diagnosisText(failure); } }
        : { status: 'failed', state, ...(reason ? { reason } : {}) };
    // Owner decision 2026-12-19 (narrows F-R1): the last round ended on a fresh "provider unreachable, nothing sent" diagnosis.
    let unreached = false;
    const invokeRound = async ({ round, messages, tools: declared }: Parameters<AgentTurnPorts['invokeRound']>[0],
      onDelta: Parameters<AgentTurnPorts['invokeRound']>[1], roundSignal: AbortSignal,
      agent?: Parameters<Parameters<typeof withNativeChatInvocation>[1]>[0]): Promise<AgentRoundOutcome> => {
        unreached = false;
        await channel.drained();
        const invocation = roundCommand(round, messages, declared);
        let shownText = '', shownReasoning = '';
        const reasonText = (reason?: Parameters<typeof nativeChatReasonText>[0] | null, check?: string | null) =>
          reason ? nativeChatReasonText(reason, language, false, true, check) : null;
        const returnedDiagnosis = () => {
          const returned = agent?.returnedRefusal();
          return !returned ? null : 'body' in returned
            ? subscriptionRejectionError(returned.body, true)
            : reasonText(returned.reason, returned.check);
        };
        let result: Awaited<ReturnType<typeof invokePeerConfiguredFeatureModel>>;
        try {
          // The round's result stays inside the service (bounded by the profile's response limit); no transport delivery applies.
          const show: Parameters<AgentTurnPorts['invokeRound']>[1] = delta => {
            if (sameTurn?.planning.active) return;
            if (delta.kind === 'text') shownText += delta.text; else shownReasoning += delta.text;
            onDelta(delta);
          };
          const boundAgent = agent && sameTurn ? { ...agent, port: { ...agent.port, claimed(receipt: import('#domain/index.js').ModelInvocationReceipt) {
            sameTurn.claim(invocation, receipt);
            agent.port.claimed?.(receipt);
          } } } : agent;
          result = boundAgent ? await invokePeerConfiguredAgentModel(projectRoot, invocation, peer, options, host.model, show, roundSignal, boundAgent, text => { pluginNotices.add(text); }, capacity)
            : await invokePeerConfiguredFeatureModel(projectRoot, invocation, peer, options, undefined, host.model, show, roundSignal,
              async text => { channel.emit({ kind: 'text', text }); if (!await channel.drained()) throw new Error('notice-not-delivered'); }, capacity); // Host notice bypasses the provider-prefix accumulator and model history.
        } catch (error) {
          const failure = queryFailure(error), returned = returnedDiagnosis();
          const full = failure.code === 'HEADLESS_LOGIN_BUSY' && failure.params?.['holder'] === 'slots' && headlessDiagnosticIdentifier(failure.code, failure.params);
          if (full && !roundSignal.aborted) channel.emit({ kind: 'tool.output', callId: command.turnId, stream: 'stderr', text: full });
          const nativeCode = agent?.refusal();
          const refusal = reasonText(nativeCode, agent?.refusalCheck()) ?? (returned && await mayReadReturnedRefusal(invocation) ? returned : null);
          const diagnosis = refusal ?? (isHeadlessDiagnosticCode(failure.code)
            ? ErrorRegistry.get(failure.code, language, failure.params ?? { check: 'diagnostic-unverified' })?.message : null);
          const explain = failure.code === 'OAUTH_CONNECTION_REFRESH_TOO_EARLY' || failure.code === 'PROVIDER_SPEND_TARIFF_UNCACHED'
            || failure.code === 'PROVIDER_SPEND_TARIFF_UNAVAILABLE' || failure.code === 'PROVIDER_SPEND_TARIFF_INVALID'
            || (failure.code === 'SIWC_STORE_NOT_PERSONAL' && failure.params?.['reason'] === 'binding-changed');
          const state = explain ? failure.localize?.(language).message ?? failure.message : failure.code;
          return failedRound(roundSignal.aborted ? 'cancelled' : refusal ? diagnosisText(refusal) : state, diagnosis ?? null,
            nativeCode === 'NATIVE_AGENT_LOGIN_REQUIRED' ? 'login-required' : diagnosticReason(failure) ?? diagnosticReason(refusal));
        }
        for (const name of agent?.notices() ?? []) cliNotices.add(name); // owner 2026-11-05: the turn's note, never a pause
        const nativeCode = agent?.refusal(), refusalReason = reasonText(nativeCode, agent?.refusalCheck());
        const outcome = result.receipt.outcome;
        const subscriptionDiagnosis = async () => {
          const returned = result.replayed ? null : returnedDiagnosis();
          if (!hasRetainedSubscriptionFailure(result) && !returned) return null;
          try {
            const inspected = await invocationContent(result);
            if (!inspected.invocation || inspected.contentStatus === 'purged') return null;
            const retained = readRetainedSubscriptionFailure(result, inspected.responseContent);
            return retained ?? returned;
          } catch (error) {
            const { code } = queryFailure(error);
            // A fresh adapter check may supplement a temporarily unavailable read only under inspection authority.
            return returned && (code === 'MODEL_INVOCATION_UNAVAILABLE' || code === 'MODEL_INVOCATION_OUTCOME_UNKNOWN' || code === 'QUERY_UNEXPECTED_FAILURE')
              && await mayReadReturnedRefusal(invocation) ? returned : null;
          }
        };
        if (freshModelInvocationCancelled(result) || outcome?.state === 'not-sent') {
          const diagnosis = refusalReason ?? (outcome?.state === 'unknown' && returnedDiagnosis() ? await subscriptionDiagnosis() : null);
          return failedRound('cancelled', diagnosis);
        }
        if (refusalReason) return failedRound(refusalReason, null, nativeCode === 'NATIVE_AGENT_LOGIN_REQUIRED' ? 'login-required' : undefined);
        const fresh = freshModelInvocationDiagnostic(result);
        if (fresh?.localize) { unreached = fresh.code === 'OPENAI_CHAT_UNREACHABLE'; return { ...failedRound('unknown', fresh.localize(language).message, diagnosticReason(fresh)), unreached }; }
        if (!outcome) return { status: 'failed', state: 'pending' };
        if (outcome.state !== 'responded') {
          if (sameTurn?.planning.active) {
            // B6: a message over the per-message cap ends planning with its own cause (the plan was longer than this turn allows).
            if (outcome.state === 'rejected' && outcome.evidence.reason === 'response-limit' && sameTurn.planning.pin) sameTurn.planning.abandon(sameTurn.planning.pin, 'output-truncated');
            return { status: 'failed', state: 'BRAIN_SAME_TURN_REFUSED' };
          }
          const evidence = outcome.state === 'rejected' || outcome.state === 'unknown' ? outcome.evidence : null;
          const retainedDiagnosis = await subscriptionDiagnosis();
          // A provider quota rejection of the CLI subscription keeps its typed reason (the tool-call limit does not replace it).
          if (retainedDiagnosis) return failedRound(outcome.state, retainedDiagnosis, outcome.state === 'rejected' ? diagnosticReason(retainedDiagnosis) : undefined);
          if (outcome.state === 'unknown' && result.receipt.profile.adapter.id === NATIVE_CLI_HEADLESS_ADAPTER_ID
            && (!evidence || evidence.adapter.id === NATIVE_CLI_HEADLESS_ADAPTER_ID && evidence.adapter.version === result.receipt.profile.adapter.version
              && evidence.reason === 'interrupted'))
            return { status: 'failed', state: 'unknown', diagnosis: t('agent.turn.failure.causeUndetermined', {}, language) };
          const rejection = evidence && classifyProviderRejection(evidence);
          const limited = rejection === 'rate-limit' || rejection === 'spend-limit' || rejection === 'limit-reached';
          if (evidence?.adapter.id === 'openai-chat-http' && (evidence.httpStatus === 400 || rejection === 'limit-reached')) {
            const diagnosis = providerRequestDiagnosis(profile);
            if (rejection === 'limit-reached') {
              // Retained vendor content is read through the inspect-content policy only to classify the limit (a typed kind); its text is never shown.
              const inspected = await inspectPeerConfiguredModelInvocation(projectRoot, { schemaVersion: 2, scopeId: command.scopeId,
                invocationId: result.receipt.claim.invocationId, reference, includeResponseContent: true }, peer, options).catch(() => null);
              const body = inspected?.responseContent?.kind === 'response-body' ? inspected.responseContent.data : null;
              return { status: 'failed', reason: 'provider-quota', state: chatTurnRoundFailureState({ ...outcome,
                evidence: { ...evidence, body: { ...evidence.body, ...(body ? { data: body } : {}) } } } as typeof outcome, diagnosis.rejectionCodes) };
            }
            // Lead 2026-10-10 (E2, P1): a provider's rejection body never reaches the person or the turn; only the provider and HTTP status are named. The body stays in the governed retained-content record (inspect-content policy, redacted inspection).
            const provider = diagnosis.labelKey ? messageText(diagnosis.labelKey, language) ?? t('tui.provider.unknown', {}, language)
              : t('tui.provider.unknown', {}, language);
            return { status: 'failed', reason: 'provider-error', state: [t('tui.provider.badRequestUnknown', { provider }, language), diagnosis.migration
              ? t('tui.provider.badRequestMigration', {}, language) : t('tui.provider.badRequestProfile', {}, language)].join(' ') };
          }
          // A refused API key alone says nothing about an interactive sign-in.
          return failedRound(chatTurnRoundFailureState(outcome), null, limited ? 'provider-quota'
            : evidence?.reason === 'http-status' && evidence.httpStatus !== null ? 'provider-error' : undefined);
        }
        const refusal = sameTurn?.planning.active ? null : openAiProviderRefusal(result.response);
        if (refusal) return { status: 'failed', state: t('tui.openai.refusal', { message: refusal.message }, language) };
        const message = openAiChatMessageFromInvocation(result);
        if (!message) return { status: 'failed', state: 'unreadable' };
        const counted = openAiChatUsageFromInvocation(result);
        const usage = counted ? { promptTokens: counted.promptTokens, completionTokens: counted.completionTokens } : null;
        for (const text of deliveredPaidNotices) pluginNotices.add(text);
        if (sameTurn?.planning.active) {
          sameTurn.keep(result);
          return { status: 'responded', content: '', reasoning: '', toolCalls: message.toolCalls, finish: typeof message.finish === 'string' ? message.finish : 'unknown',
            ...(message.providerStop ? { providerStop: message.providerStop } : {}), usage };
        }
        // What was shown is always a prefix of the governed result; anything else ends the turn, never merged.
        if (!message.content.startsWith(shownText) || !message.reasoning.startsWith(shownReasoning)) return { status: 'failed', state: 'stream-mismatch' };
        if (message.reasoning.length > shownReasoning.length) onDelta({ kind: 'reasoning', text: message.reasoning.slice(shownReasoning.length) });
        if (message.content.length > shownText.length) onDelta({ kind: 'text', text: message.content.slice(shownText.length) });
        return { status: 'responded', content: message.content, reasoning: message.reasoning, toolCalls: message.toolCalls,
          ...(message.continuation ? { continuation: message.continuation } : {}), ...(message.providerStop ? { providerStop: message.providerStop } : {}),
          finish: typeof message.finish === 'string' ? message.finish : 'unknown',
          usage };
      };
    const ports: AgentTurnPorts = {
      invokeRound,
      ...(sameTurn && agentProposals ? { planning: sameTurn.planning, finishPlanning: agentProposals.finishSameTurn } : {}),
      ...(native && runtime ? { invokeAgent: (input: Parameters<NonNullable<AgentTurnPorts['invokeAgent']>>[0],
        onDelta: Parameters<AgentTurnPorts['invokeRound']>[1], agentSignal: AbortSignal) => withNativeChatInvocation({ runtime, profile: native.profile, onLoginWait: capacity, onPaidUsage, paidExtraUsage: config.models.headless.paidExtraUsage,
          execution: native.execution, session: input.session, signal: agentSignal, knownSecrets: getConfigKnownSecrets(context.config), recheck: recheckNative,
          markToolLimitReached: input.markToolLimitReached },
        binding => invokeRound(input, onDelta, agentSignal, binding)) } : {}),
      contextFailure: () => channel.signal.reason instanceof ServiceFrameError && channel.signal.reason.code === 'SERVICE_FRAME_LIMIT'
        ? 'RUNTIME_CHAT_EVENT_TOO_LARGE' : null, serviceStopping: () => host.signal.aborted && !cancel.signal.aborted, // BeUser M-10
      ...(agentProposals && { workCommand: agentProposals.workCommand }),
      hostNote: () => [preflightNotice, keptBack.size ? t('desktop.chat.resultKept', { tool: [...keptBack].join(', ') }, language) : null, secretKept.size ? t('terminal.turn.resultSecret', { tool: [...secretKept].join(', ') }, language) : null, ...pluginNotices, ...(cliNotices.size ? [t('headless.agent.cliNotices', { events: [...cliNotices].join(', ') }, language)] : [])].filter(Boolean).join(' ') || null,
      // An edit is also the `workspace.file.write` operation, a shell command `host.shell.run`: the stricter of both decisions holds;
      // the write floor and the shell tiers raise allow in every mode; a permission mode lowers only a company-eligible cell (slice 4a).
      // alpha.64: the proposal tools are decided by the AI actor's v20 rules; the turn's `policy-turn` record names them like every other call.
      authorize: (tool, args, call) => agentProposals?.owns(tool.name) || operations && tool.name === DECKENT_TOOL_NAME ? (tool.name === DECKENT_TOOL_NAME ? operations!.authorize(args) : agentProposals!.authorize(tool)).then(decided => { decisions.proposal(tool, args, call, decided); return decided.decision; }) : decisions.authorize(tool, args, call),
      refusal: decisions.coordinatorRefusal,
      async settled({ call, tool, argsDigest, status }) {
        if (tool?.toolClass !== 'shell' && argsDigest && status === 'ok') uncertain.resolved(call.name, argsDigest);
      },
      denied(tool, args) {
        const cell = native && tool.toolClass === 'edit' ? decisions.cell(tool, args) : null, offered = tools.some(each => each.name === AI_PROPOSAL_REGISTRY.tools.work);
        return cell === 'edit-authority' ? 'only the person changes this configuration file; use propose_setting or tell the person'
          : cell === 'edit-floor' || cell === 'edit-self-source' ? `this file can run or steer other tools without the person noticing, so a subscription chat does not change it directly; ${offered ? 'propose the change with propose_work, the person decides on its card' : 'ask the person to make this change'}` : null;
      },
      async prepare(tool, args) {
        if ((tool.toolClass === 'shell' && shell) || (tool.toolClass === 'edit' && editsOf(tool.name)) || fetches(tool) || mcps(tool)) return decisions.prepare(tool, args);
        return { ok: true };
      },
      async requestApproval({ round, index, call, tool, args, argsDigest, target, personDenied, purpose }, approvalSignal) {
        const known = getConfigKnownSecrets(context.config), held = purpose.kind !== 'show-result' ? null : known.spans(purpose.text).length > 0 || joinedSecrets(purpose.text, known) !== null ? secretKept : channel.answersNoCard ? keptBack : null;
        if (held) { held.add(tool.name); return 'policy-deny'; } // A saved secret anywhere in the whole text (before any cut or copy) is never offered; Desktop cannot answer a result card: never wait for it
        // A result card answers for its result alone: no session offer, no call facts, and its allow never reaches the effect gate. Its preview is made before the card, so a failed one leaves no card open.
        const result = purpose.kind === 'show-result' ? purpose : null, journal = openSqliteApprovalStore(await context.path(), context.config.storage.sqlite);
        // Once a card was requested it is always settled: `unsettled` when the wait failed (the request may stay pending, it permits nothing).
        let answer: { wait(): Promise<void>; close(): void } | null = null;
        let requested: { readonly approvalId: string } | null = null, settlement: AgentToolApprovalSettlement = 'unsettled', kept: string | null = null;
        try {
          // A producer of approvals, like Run reservation: the integrity key is created on first use (decisions only read it).
          const integrity = await openLocalIntegrityAuthority(context.layout, context.config.approvals.keyFile, true), policy = await context.policy.load();
          const callSubject = approvals.subject({ round, index }, tool, target, argsDigest), started = clock.sample(), now = started.wallMs;
          const { id, issuer, subject } = tool.name === PROPOSE_MCP_SERVER_TOOL_SPEC.name || agentProposals?.owns(tool.name) ? aiProposalRequester(context.principal) : context.principal, facts = agentToolApprovalFacts(policy, command.scopeId, result ? null : decisions.cell(tool, args));
          const repeat = !result && uncertain(tool.name, argsDigest), asked = { scopeId: command.scopeId, requester: { id, issuer, subject }, facts, policyRevision: policy.revision, createdAt: now, expiresAt: now + context.config.approvals.requestTtlMs }, diff = result ? result.text : editsOf(tool.name)?.preview(tool.name, args);
          const bounded = await prepareApprovalPreview((diff !== undefined ? diff : (tool.toolClass === 'shell' ? shell?.previewText(tool.name, args, false) : fetches(tool) ? fetcher?.preview(args)
            : mcps(tool) ? mcp!.preview(tool.name, args) : undefined)) ?? chatTurnApprovalPreview(tool.name, args), diff !== undefined ? async text => kept = await keepFullPreview(context.layout, JSON.stringify([command.scopeId, command.turnId, round, index, purpose.kind]), text) : null, { redact: text => redactForDecision(text, known).text, known, crlf: diff !== undefined, ...(result ? {} : { args }) }), unshown = !result && !bounded.text, resource = unshown ? '—' : callSubject.resource; // A call no text can show safely opens a card without a yes: its sealed empty preview refuses every allow
          const record = result ? requestToolResultApproval(journal.store, integrity, { ...asked, subject: { ...callSubject, purpose: 'show-result', resultDigest: result.resultDigest, shownDigest: result.shownDigest, displayRule: result.displayRule },
            summary: agentToolApprovalSummary({ tool: tool.name, resource, argsDigest, cell: null, selfSourceReason: '' }) }) : requestAgentToolApproval(journal.store, integrity, { ...asked, subject: callSubject, ...(unshown ? { preview: { schemaVersion: 1, argsDigest, text: '', cut: null } } : {}),
            summary: (repeat ? t('terminal.turn.unknown', {}, language) + '\n' : '') + agentToolApprovalSummary({ tool: tool.name, resource, argsDigest, cell: decisions.cell(tool, args), selfSourceReason: decisions.cell(tool, args) === 'edit-self-source' ? t('terminal.approval.selfSource',
              { path: resource, mode: fullAccess ? 'full-access' : agentCallPermissionMode(policy, native?.witness ?? context.principal, command.scopeId) }, language) : '' }) });
          const offer = repeat || result || unshown ? null : await decisions.sessionOffer(tool, args);
          if (offer) answer = host.answers.register({ record, principal: native?.witness ?? context.principal, peerPid: peer.pid,
            session: SessionStanding.sessionKey(command.scopeId, context.principal, command.sessionId ?? command.turnId), key: offer.key, signal: approvalSignal, clock, started,
            remember: (valid, refused) => decisions.remember(tool, args, { round, index }, call.id, record.request.approvalId, { valid, refused }) });
          emitApproval({ kind: 'approval.requested', callId: call.id, approvalId: record.request.approvalId, revision: record.revision, risk: facts.risk?.source === 'cell' ? facts.risk.cell : null,
            requiredAssurance: facts.requiredAssurance, summary: record.request.summary, preview: projectModelIngressField(bounded.text).modelText,
            expiresAt: record.request.expiresAt, ...(answer && offer ? { standing: { scopes: ['session'] as const, pattern: offer.pattern } } : {}), ...(result ? { purpose: result.kind } : { ...cardFacts(tool, args, facts), ...(unshown ? {} : cardCall(tool, args)) }), ...(bounded.cut ? { previewCut: bounded.cut } : {}) });
          requested = { approvalId: record.request.approvalId };
          // DENY-WORDING (lead 2026-10-07): policy may refuse an allow; the owner's settlement stays allow.
          // APPROVER-NOTE: the helper carries the owner's note only while that decision still holds.
          return await settleAgentToolApproval(journal.store, integrity, record, clock, approvalSignal, started, { ...(personDenied ? { personDenied } : {}),
            recheck: async () => { await answer?.wait(); return await toolAuthority.decide(tool, command.scopeId, context.principal, mcps(tool) ? mcp?.server(tool.name) ?? undefined : undefined) !== 'deny'; },
            refused: () => { if (!result) decisions.refusedAfterApproval(tool, args, { round, index, callId: call.id }, policy.revision); },
            allowed: approval => { if (!result) approvals.allowed({ round, index }, approval); }, settled: outcome => { settlement = outcome; },
          });
        } finally {
          answer?.close(); journal.close();
          if (kept) await dropFullPreview(kept);
          if (requested) emitApproval({ kind: 'approval.settled', callId: call.id, approvalId: requested.approvalId, outcome: settlement });
        }
      },
      async summarize({ sequence, messages: older }, summarySignal) {
        const diagnosed = (failure: DeckentError) => {
          if (!isHeadlessDiagnosticCode(failure.code)) return null;
          if (failure.code === 'HEADLESS_PREFLIGHT_FAILED' && failure.params?.['check'] === 'cancelled') return { cancelled: true as const };
          const diagnosis = ErrorRegistry.get(failure.code, language, failure.params ?? { check: 'diagnostic-unverified' })?.message;
          if (!diagnosis) return null;
          return { diagnosis: failure.code === 'HEADLESS_LOGIN_REQUIRED' && failure.params?.['reason'] === 'reported-signed-out'
            ? `${diagnosis} ${t('agent.turn.outcome.compactionSignIn', {}, language)}` : diagnosis };
        };
        try {
          await recheckNative();
          // Summary input is bounded in bytes (a UTF-8 byte is never fewer than one token): 40% of the known window, else 32k.
          const transcript = agentCompactionTranscript(older, Math.floor(0.4 * (profileWindow ?? 32_768)));
          const invocation: ModelInvocationCommand = { schemaVersion: 1, commandId: chatTurnCompactionCommandId(command.scopeId, command.turnId, sequence),
            scopeId: command.scopeId, reference, catalogRevision: binding.catalogRevision, expectedBinding: binding.binding,
            nativeRequest: { model: binding.definition.model.nativeId, messages: [{ role: 'system', content: agentCompactionInstruction(language) },
              { role: 'user', content: transcript }], max_completion_tokens: chat.maxCompletionTokens, stream: false,
            ...(thinkingSwitch ? { chat_template_kwargs: { enable_thinking: false } } : {}) } as unknown as JsonObject };
          const result = await invokePeerConfiguredFeatureModel(projectRoot, invocation, peer, options, undefined, host.model, undefined, summarySignal);
          const outcome = result.receipt.outcome;
          if (outcome?.state === 'responded') return parseAgentCompactionSummary(extractOpenAiChatTextFromInvocation(result)) ?? 'unreadable';
          if (freshModelInvocationCancelled(result) || outcome?.state === 'not-sent') return { cancelled: true as const };
          const fresh = freshModelInvocationDiagnostic(result);
          if (fresh) return diagnosed(fresh);
          if (!hasRetainedSubscriptionFailure(result)) return null;
          const failure = readRetainedSubscriptionFailure(result, (await invocationContent(result).catch(() => null))?.responseContent);
          return failure ? { diagnosis: diagnosisText(failure) } : null;
        } catch (error) { return diagnosed(queryFailure(error)); }
      },
      async measure({ round, messages, tools: declared }, measureSignal) {
        const invocation = roundCommand(round, messages, declared);
        // Only the provider's own count is a count; a transport's byte estimate falls through to this turn's own tagged upper bound.
        const measured = native ? null : await measurePeerConfiguredModel(projectRoot, invocation, peer, options, measureSignal, 'feature').catch(() => null);
        const counted = measured?.quality === 'provider-count' ? measured : null;
        const windows = [profileWindow, counted?.windowTokens ?? null].filter((value): value is number => value !== null);
        const windowTokens = windows.length ? Math.min(...windows) : null;
        if (counted) return { promptTokens: counted.promptTokens, windowTokens, quality: 'provider-count' as const };
        return { promptTokens: openAiChatPromptUpperBound(invocation.nativeRequest), windowTokens, quality: 'upper-bound' as const };
      },
      describe,
      async execute(tool, args, toolSignal, callId, execution) {
        executed.add(`${execution.round}/${execution.index}`);
        await channel.drained();
        await recheckNative();
        if (!workspace) return agentToolResult({ status: 'error' as const, text: `[deckent] ${tool.name}: error=unknown-tool` }, 'session');
        if (tool.name === SESSION_STATE_TOOL_SPEC.name) return { status: 'ok', text: agentSessionStateText(await sessionOf()) };
        if ((tool.toolClass === 'edit' && editsOf(tool.name)) || (tool.toolClass === 'shell' && shell)) {
          const outcome = await decisions.execute(tool, args, execution, callId, (gate, authority, writes, track) => tool.toolClass === 'edit'
            ? editsOf(tool.name)!.apply(tool.name, args, execution, gate).then(done => {
              // Owner 379: the person sees what an edit changed also when no card showed it, through the card preview's own projection; never part of the model's result.
              const wrote = done.status === 'ok' && editsOf(tool.name) === edits, change = wrote ? edits?.change(tool.name, args) : undefined;
              if (wrote) acted = true;
              if (change) channel.emit({ kind: 'tool.output', callId, stream: 'stdout', text: change });
              return done;
            }) : (acted ||= !shell!.tier(tool.name, args)?.startsWith('read'), shell!).apply(tool.name, args, toolSignal, callId, execution, gate, authority, writes, track));
          // An exited shell command can have a definite result even with a nonzero exit code.
          if (tool.toolClass === 'shell' && outcome.cleanup !== 'unverified' && toolEffectSettled(outcome)) {
            uncertain.resolved(tool.name, agentToolArgumentsDigest(tool.name, args));
          }
          return outcome;
        }
        const observe = (observation: LocalRefusal) => decisions.observeCall(tool, args, { ...execution, callId }, observation);
        if (fetches(tool)) return decisions.execute(tool, args, execution, callId, (gate, _authority, _writes, _track, report) => fetcher!.apply(args, toolSignal, execution, gate, report));
        if (mcps(tool)) return decisions.execute(tool, args, execution, callId, (gate, _authority, _writes, _track, report) => (acted = true, mcp!).apply(tool.name, args, toolSignal, execution, gate, report));
        if (operations && tool.name === DECKENT_TOOL_NAME) { decisions.ranAllowed(tool, args, execution, callId); return operations.execute(args, toolSignal, callId); }
        if (proposals?.owns(tool.name)) return proposals.apply(args);
        if (agentProposals?.owns(tool.name)) { decisions.ranAllowed(tool, args, execution, callId); return agentProposals.apply(tool.name, args, callId); }
        let read: WorkspaceReadView | null = null;
        decisions.ranAllowed(tool, args, execution, callId); return scratch?.reads(tool.name) ? scratch.read(tool.name, args, toolSignal) : workspace.execute(tool.name, args, toolSignal,
          reason => observe({ basis: 'workspace-read-guard', reason, role: 'workspace-path', operationClass: 'read' }), view => { read = view; }).then(done => {
          // Text the model gets marked (hidden characters) was not seen as it is in the file.
          return tool.name === 'read_file' && done.status === 'ok' ? { ...done, text: withWorkspaceFileToken(done.text, read, wholeResult(done.text) && projectModelIngressField(done.text).disposition === 'unchanged') } : done;
        });
      },
      // v30 steer: the engine takes a line only at its model-call boundary; taking is synchronous, so a line joins once or stays pending.
      steer: { pending: () => [...steer.pending], join: steerId => { const at = steer.pending.findIndex(line => line.steerId === steerId);
        if (steer.closed || at < 0) return false; steer.pending.splice(at, 1); steer.joined.push(steerId); return true; },
        close: () => { steer.closed = true; return { joined: [...steer.joined], returned: steer.pending.map(line => line.steerId) }; } },
      now: () => clock.sample().wallMs, recordIngress: async notice => { if (notice.disposition === 'unchanged') return; const { revision: policyRevision } = await context.policy.load(); const atMs = clock.sample().wallMs; await withAgentAudit(context, audit => audit.record({ schemaVersion: 1, eventId: sha256(`model-ingress:1\0${command.scopeId}\0${command.turnId}\0${notice.fieldDigest}\0${notice.codePoints}\0${atMs}`), scopeId: command.scopeId, principal: { issuer: context.principal.issuer, subject: context.principal.subject }, policyRevision, atMs, subject: { kind: 'model-ingress', fieldDigest: notice.fieldDigest, projectedDigest: notice.projectedDigest, decodedDigest: notice.decodedDigest, codePoints: notice.codePoints, disposition: notice.disposition } })); },
    };
    const result = await runDurableAgentTurn({ claim: { scopeId: command.scopeId, turnId: command.turnId, principalKey, requestDigest, claimedAtMs: clock.sample().wallMs },
      drained: () => channel.drained(),
      messages: deckentStepMessages(command.messages, tools), tools, ...(native ? { nativeSession: { schemaVersion: 1 as const, turnId: command.turnId, generation: 1, tools, approvalTtlMs: context.config.approvals.requestTtlMs } } : {}), signal, language, emit: event => { if (event.kind !== 'done') channel.emit(event); },
      admission: agentTurnAdmission(chat.maxCompletionTokens, context.config.service.inputMaxBytes, chat.compactionThresholdTokens), fullAccess,
      approverNoteMaxChars: context.config.approvals.approverNoteMaxChars }, store, ports);
    steer.closed = true; // a replayed turn never ran the loop: its stored ids answer, nothing is accepted now
    // D1 (owner 245) and F-R1: a routed turn whose same-turn plan failed, or that ended in an error or with no answer, is never a dead end: after
    // its cause, one next step names /do with the person's own last message (B7 F2), else the plan's request.
    // A replay retains the note but not the tools' live admission state. Never invent a new request after a possible write.
    const work = agentProposals?.workCommand();
    const mayHaveRun = !!work || (result.replayed && replayMayHaveEffects(result));
    const unplanned = !mayHaveRun && result.finish === 'error' ? agentProposals?.unsettledPlanIntent?.() : null;
    if (unplanned) host.onPlanningRefused?.({ turnId: command.turnId, invocationId: sameTurn?.invocationId ?? null, reason: sameTurn?.planning.refusal ?? null });
    // B7 F2: the /do line names only what the person typed, without the terminal's session note.
    const last = command.messages.at(-1)!.content, noteAt = last.indexOf(SESSION_NOTE_MARK);
    const asked = noteAt >= 0 ? last.slice(0, noteAt) : last;
    const own = asked.trim() ? asked : null;
    // B9 (real Codex asked "Do you want me to propose …?" and stopped): a routed turn that offered the work tool and ended with no tool call at all
    // ends with the same /do step in the person's words; the turn's own tool-call count is the signal, never a reading of the text.
    const unproposed = routed && result.finish === 'stop' && result.toolCalls === 0 && tools.some(tool => tool.name === AI_PROPOSAL_REGISTRY.tools.work);
    // Owner decision 2026-12-19: a turn ended by a fresh "provider unreachable" diagnosis names no /do step (/do plans with the same saved model;
    // the diagnosis already names its own step). Every other error, empty answer and the B9 no-tool-call ending keep the step.
    const doRequest = host.signal.aborted || unreached || mayHaveRun ? null : unplanned ? own ?? unplanned : routed && !channel.signal.aborted && (result.finish === 'error' || !result.answer?.trim() || unproposed) ? own : null;
    // Astra 4019 b: a plan the person declined on its card says so and still ends with the /do step, to plan it again in their own words. A card
    // closed by the turn's cancel names the cancel as its cause (proposals); a turn the person cancels with no plan open ends with no step.
    const declined = !mayHaveRun && !doRequest && !channel.signal.aborted && agentProposals?.declinedPlanIntent?.() ? own ?? agentProposals.declinedPlanIntent() : null;
    const line = (request: string) => request.replace(/[\s\p{Cc}]+/gu, ' ').trim().slice(0, 240);
    // Owner 379 (amends 267/4019 b for open direct work): the person goes on in this chat, never through /do. After direct work in this turn only the rest is asked for again.
    const nextStep = workers && !routed ? (doRequest ?? declined)?.trim() ? acted ? t('brain.sameTurn.partlyHere', {}, language) : declined ? t('brain.sameTurn.declinedHere', {}, language) : t('brain.sameTurn.refusedHere', {}, language) : null
      : doRequest?.trim() ? t('brain.sameTurn.refusedDo', { request: line(doRequest) }, language)
      : declined?.trim() ? t('brain.sameTurn.declinedDo', { request: line(declined) }, language) : null;
    if (result.replayed) await channel.drained();
    const answer = result.answer;
    const answerBytes = answer === null ? 0 : Buffer.byteLength(answer, 'utf8');
    const policyRecorded = await flushPolicy?.(); flushPolicy = null;
    const auditOnly = policyRecorded === false && work && !result.note;
    const closing = auditOnly ? workTurnNote('audit', work.commandId, language) : result.note;
    const audit = policyRecorded === false && !auditOnly
      ? mayHaveRun ? turnCauseText('audit', language) : t('agent.policyTurn.auditFailed', {}, language) : null;
    const said = audit ? [audit, closing].filter(Boolean).join(' ') : closing;
    const stopped = host.signal.aborted && !cancel.signal.aborted && result.finish === 'error' && !result.replayed;
    const note = stopped ? CHAT_STOP_NOTE + (said ?? turnCauseText('stopped', language)) : nextStep ? [said, nextStep].filter(Boolean).join('\n') : said; // the cause first, the one next step last
    // The answer came as text events; the result repeats it only while the whole serialized result (JSON escaping included) fits the delivery.
    const fitted = fitChatTurnResult(Object.freeze({ schemaVersion: 1, turnId: command.turnId, finish: result.finish, ...(result.finish === 'error' ? { reason: result.reason ?? 'unknown' as const } : {}), note, rounds: result.rounds, toolCalls: result.toolCalls,
      answer: answerBytes <= AGENT_TURN_ANSWER_MAX_BYTES ? answer : null, answerBytes, replayed: result.replayed, recorded: result.recorded, notices, steer: result.steer }),
    delivery.maxResultBytes);
    if (await flushRefusals?.() === 'refusal-audit-loss') return withRefusalAuditLoss(fitted, closing, policyRecorded === false, language, delivery.maxResultBytes);
    const cardNote = result.replayed && command.cardWindows?.typedDelivery ? t('terminal.deliveryOrder.replay', {}, language) : !result.replayed && !signal.aborted && policyRecorded !== false && await operations?.openCard?.(signal, result.finish === 'stop' && !!answer?.trim() && (!loaded.deliver || result.recorded && !steer.seen.size));
    return cardNote ? fitChatTurnResult({ ...fitted, note: [fitted.note, cardNote].filter(Boolean).join('\n') }, delivery.maxResultBytes) : fitted;
  } finally {
    /* S5 D1: the turn's `policy-turn` record, however the turn ends. */ await flushPolicy?.(); await flushRefusals?.(); connection.stop();
    if (registered) host.running.delete(key);
    scratch?.release();
    store?.close();
  }
}

/** Cancels a running turn of the same principal at once; another principal's turn or an unknown id is `not-running`. */
export async function cancelPeerConfiguredChatTurn(projectRoot: string, input: unknown, peer: LocalPeerIdentity, options: ConfigLoadOptions,
  host: RuntimeChatTurnHost): Promise<ChatTurnCancellationResult> {
  const parsed = chatTurnCancellationSchema.safeParse(input);
  if (!parsed.success) throw new AgentTurnStoreError('AGENT_TURN_INVALID');
  const context = await loadPeerInvocationContext(projectRoot, parsed.data.scopeId, options, peer, 'write');
  const running = host.running.get(runningKey(parsed.data.scopeId, parsed.data.turnId));
  if (!running || running.principalKey !== principalKeyOf(context.principal)) return Object.freeze({ schemaVersion: 1, turnId: parsed.data.turnId, state: 'not-running' });
  running.controller.abort();
  return Object.freeze({ schemaVersion: 1, turnId: parsed.data.turnId, state: 'cancelling' });
}
/** v30 steer: queues one person line for the same principal's running turn (the engine adds it at its next model-call boundary). Another
 * principal's turn, an unknown, cancelled or finished one is `not-running`; past the per-turn bound `full`; a repeated id is the same line. */
export async function steerPeerConfiguredChatTurn(projectRoot: string, input: unknown, peer: LocalPeerIdentity, options: ConfigLoadOptions,
  host: RuntimeChatTurnHost): Promise<ChatTurnSteerResult> {
  const parsed = chatTurnSteerSchema.safeParse(input);
  if (!parsed.success) throw new AgentTurnStoreError('AGENT_TURN_INVALID');
  const { turnId, steerId, content } = parsed.data, context = await loadPeerInvocationContext(projectRoot, parsed.data.scopeId, options, peer, 'write');
  const running = host.running.get(runningKey(parsed.data.scopeId, turnId)), steer = running?.steer;
  const state = !running || !steer || running.principalKey !== principalKeyOf(context.principal) || steer.closed || running.controller.signal.aborted ? 'not-running'
    : steer.seen.has(steerId) ? 'queued' : steer.seen.size >= CHAT_TURN_STEER_LINES || steerBytes([...steer.seen, steerId]) > steer.room ? 'full'
    : (steer.seen.add(steerId), steer.pending.push({ steerId, content }), 'queued');
  return Object.freeze({ schemaVersion: 1, turnId, steerId, state });
}
