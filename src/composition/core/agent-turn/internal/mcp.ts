import type { LocalRefusal } from './refusal-audit.js';
import { effectToolError, isRecordedTargetFailure } from './effect-error.js';
import { agentToolResult } from '#engine/index.js';
import { realpath } from 'node:fs/promises';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { PRINCIPAL_EFFECT_PRODUCER, EffectError, type AgentToolOutcome } from '#domain/index.js';
import { EffectApplication, OperationPolicyAuthorization, agentToolApprovalFacts, assertAuthorityWitness, agentToolArgumentsDigest, type EffectApprovalGate } from '#engine/index.js';
import { getConfigKnownSecrets, globalConfigOptions, globalWriterOptions, ManagedFileError, resolveLocale, SystemTrustedClock, t, type ConfigLoadOptions, type Locale } from '#platform/index.js';
import { agentWorkspaceDeny, createLocalPeerSession, localPrincipalChannel, localPrincipalPeer, createWorkspaceReadTools, describeMcpRefusal, describeMcpResult, isWriteApprovalFloored, MCP_TOOL_CALL_OPERATION, MCP_TOOL_TARGET_KIND, mcpInspectSandboxes, McpToolTarget, mcpImportEntry, MCP_SERVER_NAME, mcpLaunchedFiles, mcpSendAuthority, mcpTrustAuditWriter, mcpTurnTools, openTurnMcp, readLocalOsIdentity, readMcpImportSources, runMcpCommand, type LocalPeerIdentity, type McpImportFrom, type McpCallOutcome, type McpClientPool, type McpCommandContext, type McpCommandRequest, type McpLaunchContext, type McpStartNotice } from '#adapters/index.js';
import type { loadPeerInvocationContext } from '#composition/core/model-invocation/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { projectCredentialResolver } from '#composition/core/secrets/index.js'; import { openConfiguredLedger, loadConfiguredScopeContext, personWitness } from '#composition/core/scoped-request/index.js';
import { configuredMcpToolGrants } from '#composition/core/approvals/index.js';
/**
 * The owner-facing text of one MCP start notice (MCP-SANDBOX-PATHS follow-up): the single renderer of the adapter's structured notice, from
 * the catalog (`mcp.start.*`), for `lastStart.text` of `mcp list|get` and `/mcp` and a turn's typed `notices` (v30), in the caller's locale.
 */
export function renderMcpStartNotice(notice: McpStartNotice, locale: Locale): string {
  const { name } = notice;
  if (notice.kind === 'tools-changed') return t('mcp.start.toolsChanged', { name, count: notice.count }, locale);
  if (notice.kind === 'not-recorded') return t('mcp.start.notRecorded', { name }, locale);
  if (notice.kind === 'not-decided') {
    const params = { name, code: [notice.code, notice.detail].filter(Boolean).join(': ') };
    switch (notice.code) {
      case 'SUBSCRIPTION_HOST_MCP_REFUSED': return t('mcp.start.subscriptionHostRefused', { name }, locale);
      case 'MCP_TRUST_STORE_UNAVAILABLE': return t('mcp.start.trustStoreUnavailable', params, locale);
      case 'MCP_SERVER_ENTRY_INVALID': return t('mcp.start.entryInvalid', params, locale);
      case 'secret-reference-in-project-file': return t('mcp.start.projectSecretReference', { name }, locale);
      case 'secret-refused': return t('mcp.start.secretUnavailable', { name }, locale);
      case 'secret-unresolved': return notice.detail ? t('mcp.start.secretMissing', { name, key: notice.detail }, locale) : t('mcp.start.secretMissingKeyUnknown', { name }, locale);
      default: return t('mcp.start.notDecided', params, locale);
    }
  }
  if (notice.kind === 'grant-refused') return t('mcp.start.grantRefused', { name, reason: mcpGrantReasonText(notice.reason, locale) }, locale); if (notice.kind === 'secret-refused') { const params = { name, key: notice.key, scope: notice.scope }; return notice.code === 'SECRET_PROJECT_MISSING' ? t('mcp.start.secretProjectMissing', params, locale) : notice.code === 'DECK_DECLARATION_REQUIRED' ? t('mcp.start.secretUndeclared', params, locale) : notice.code === 'SECRET_PROJECT_IDENTITY_REQUIRED' ? t('mcp.start.secretNoIdentity', params, locale) : t('mcp.start.secretRefused', params, locale); }
  const { failure } = notice, diagnosis = failure.diagnosis;
  const why = diagnosis?.kind === 'path-hidden'
    ? t('mcp.start.failed.pathHidden', { name, path: diagnosis.path, targetSuffix: diagnosis.target ? ` -> ${diagnosis.target}` : '',
      role: diagnosis.role === 'command' ? t('error.MCP_SANDBOX_COMMAND_UNREACHABLE.role.command', {}, locale) : t('error.MCP_SANDBOX_COMMAND_UNREACHABLE.role.argument', {}, locale) }, locale)
    : diagnosis?.kind === 'package-runner' ? t('mcp.start.failed.packageRunner', { name, runner: diagnosis.runner }, locale)
    : diagnosis ? t('mcp.start.failed.containerDaemon', { name, runner: diagnosis.runner }, locale)
    : `${mcpStartFailureText(name, failure.code, locale)} ${t('mcp.start.failed.details', { code: failure.code, detailSuffix: failure.detail ? `: ${failure.detail}` : '' }, locale)}`;
  const next = failure.phase === 'launch' ? t('mcp.start.next.launch', { name }, locale) : t('mcp.start.next.trusted', { name }, locale);
  return `${why} ${next}`;
}
function mcpStartFailureText(name: string, code: string, locale: Locale): string {
  switch (code) {
    case 'MCP_SANDBOX_COMMAND_UNREACHABLE':
    case 'sandbox-unreachable':
    case 'MCP_SANDBOX_UNAVAILABLE':
    case 'sandbox-unavailable': return t('mcp.start.failed.sandbox', { name }, locale);
    case 'list-failed': return t('mcp.start.failed.list', { name }, locale);
    case 'too-many-tools': return t('mcp.start.failed.toolLimit', { name }, locale);
    case 'restart-limit': return t('mcp.start.failed.restartLimit', { name }, locale);
    default: return t('mcp.start.failed.other', { name }, locale);
  }
}
/** Why a trusted server's tools got no policy grant (K1), in the owner's words. */
function mcpGrantReasonText(reason: string, locale: Locale): string {
  if (reason === 'delegation') return t('mcp.grant.reason.delegation', {}, locale);
  if (reason === 'unsupported') return t('mcp.grant.reason.unsupported', {}, locale);
  if (reason === 'administer') return t('mcp.grant.reason.administer', {}, locale);
  if (reason === 'principal') return t('mcp.grant.reason.principal', {}, locale);
  if (reason === 'POLICY_CHANGE_TOO_LARGE') return t('mcp.grant.reason.tooLarge', { reason }, locale);
  return t('mcp.grant.reason.other', { reason }, locale);
}
/** One turn's MCP tools (wiring): first-use trust cards, pinned tools; a call is a C11 effect of Core `mcp.tool.call` (policy again, intent first), never sent twice. */
export async function createAgentMcp(input: { readonly pool: McpClientPool; readonly projectRoot: string; readonly options: ConfigLoadOptions; readonly resultMaxBytes: number;
  readonly peer: LocalPeerIdentity; readonly context: Awaited<ReturnType<typeof loadPeerInvocationContext>>; readonly scopeId: string; readonly turnId: string; readonly sessionId?: string;
  readonly signal: AbortSignal; readonly emit: Parameters<typeof openTurnMcp>[0]['emit']; readonly sandboxes: McpLaunchContext['sandboxes']; readonly cwd: string;
  /** MCP-SANDBOX-PATHS: what could not be decided or started this turn, typed (v30: the result's `notices`, rendered by the surface) — never silent. */
  readonly onNotices?: (notices: readonly McpStartNotice[]) => void }) {
  // The registry, its trust and every later send check belong to the folder this turn selected here.
  input = { ...input, options: await globalConfigOptions(input.options) };
  // Security (MCP pool scope isolation): this turn reaches the service's servers only through the view of its scope and project.
  const { context, scopeId, turnId } = input, pool = input.pool.scoped({ scopeId, cwd: input.cwd }), environment = input.options.env ?? process.env, config = context.config;
  // v30: the notices travel as data; the pool's renderer is only where they are collected (its strings stay unused here).
  const locale = resolveLocale(undefined, environment, config.language), notices: McpStartNotice[] = [];
  const credentials = projectCredentialResolver(context, scopeId, input.options), resolveSecret = (name: string) => credentials.resolve(name); // SECRET-K1 + KER-17: `$DECK:` via the PRE-8 decision (grant)
  // K1: a trust card's yes also writes the answering person's grant for the pinned tools (their own authority; the governed policy chain).
  const registry = { projectRoot: input.projectRoot, layout: context.layout, environment, secret: (name: string) => resolveSecret(name), knownSecrets: getConfigKnownSecrets(config), // P21/F30
    grants: configuredMcpToolGrants(input.projectRoot, scopeId, input.options, context.principal, input.peer) }; // The turn's peer is the person evidence
  const opened = await openTurnMcp({ registry, pool, cwd: input.cwd, sandboxes: input.sandboxes, principal: context.principal, sqlite: config.storage.sqlite,
  keyFile: config.approvals.keyFile, requestTtlMs: config.approvals.requestTtlMs, inputMaxBytes: config.mcp.inputMaxBytes, resultMaxBytes: input.resultMaxBytes, scopeId, turnId, ...(input.sessionId ? { sessionId: input.sessionId } : {}),
  signal: input.signal, emit: input.emit, locale, describeNotice: notice => { notices.push(notice); return ''; }, ledgerPath: () => context.path(), requestPolicy: async () => { const policy = await context.policy.load().catch(() => null); return { revision: String((policy as { revision?: unknown } | null)?.revision ?? 'unknown'), trustFacts: agentToolApprovalFacts(policy, scopeId, null) }; } }); // one snapshot (Sol 2237 R2b)
  if (notices.length) input.onNotices?.(notices);
  if (!opened.settings) return null;
  // MCP-REVOKE: every call re-reads the current registry and trust at its send (the same registry context the turn opened with).
  const { offered } = opened, settings = opened.settings, tools = mcpTurnTools(offered), authority = mcpSendAuthority(registry);
  return { ...tools, /** The project files a trusted server's command or arguments name: they run with the server. */ launched: mcpLaunchedFiles(settings, input.cwd),
    async apply(name: string, args: Record<string, unknown>, signal: AbortSignal, execution: { readonly round: number; readonly index: number },
    gate: EffectApprovalGate, observe?: (decision: LocalRefusal) => void): Promise<AgentToolOutcome> {
    const entry = tools.entry(name);
    if (!entry) return agentToolResult({ status: 'error' as const, text: `[deckent] ${name}: error=unknown-tool` }, 'session');
    const command = tools.command(entry, args, { scopeId, turnId, ...execution, argsDigest: agentToolArgumentsDigest(name, args) }), clock = new SystemTrustedClock();
    let ran: McpCallOutcome | null = null;
    const target = new McpToolTarget({ pool, timeoutMs: entry.timeoutMs, signal, onResult: value => { ran = value; },
      admit: call => authority({ ...call, binding: call.server === entry.server ? entry.binding : null }, reason => observe?.({
        basis: 'mcp-send-trust', reason, role: 'mcp-server', operationClass: 'invoke', operation: MCP_TOOL_CALL_OPERATION.operation, commandId: command.commandId,
      })) });
    const sessions = await createLocalPeerSession(input.peer, context.principal.scopeIds, context.config.approvals.sessionTtlMs, clock);
    const store = await openConfiguredLedger(context, { migration: 'forbid' });
    try {
      await new EffectApplication({ async resolve(ref) { return ref.id === MCP_TOOL_CALL_OPERATION.operation.id && ref.version === 1 ? MCP_TOOL_CALL_OPERATION : null; } },
        { resolve: kind => kind === MCP_TOOL_TARGET_KIND ? target : null }, store, gate, sessions, new OperationPolicyAuthorization(context.policy), clock, { producer: PRINCIPAL_EFFECT_PRODUCER }).execute(command);
    } catch (error) {
      if (!ran) {
        const code = error instanceof EffectError ? error.code : (error as { code?: unknown })?.code;
        return agentToolResult(describeMcpRefusal(entry.display, code), effectToolError(error));
      }
      if (!isRecordedTargetFailure(error)) return agentToolResult(describeMcpRefusal(entry.display, undefined), 'uncertain');
    } finally { store.close(); }
    return ran ? describeMcpResult(ran, entry.display, settings.resultMaxBytes, entry) : describeMcpRefusal(entry.display, 'no-result');
  } };
}
/** `deckent mcp import` (L1 item 2): the servers another MCP client declares, each added untrusted through the registry's own `add` (its audited
 * `reset` included), so an import never carries trust; a name or entry Deckent cannot take is listed with its reason, never renamed. `preview` only lists (`found`). */
type McpConfiguredRequest = McpCommandRequest | { readonly verb: 'import'; readonly from: McpImportFrom; readonly scope?: 'local' | 'user'; readonly names?: readonly string[]; readonly preview?: boolean };
async function importMcpServers(request: Extract<McpConfiguredRequest, { verb: 'import' }>, context: McpCommandContext) {
  const projectKey = await realpath(context.projectRoot).catch(() => context.projectRoot);
  const read = await readMcpImportSources({ ...request, projectRoot: projectKey, projectKeys: [context.projectRoot, projectKey], environment: context.environment });
  const imported: { name: string; scope: string; file: string }[] = [], found: { name: string; scope: string }[] = [], skipped: { name: string | null; file: string; reason: string }[] = read.problems.map(problem => ({ name: null, ...problem }));
  for (const source of read.sources) for (const [name, value] of Object.entries(source.servers)) {
    const converted = MCP_SERVER_NAME.test(name) ? mcpImportEntry(value) : { ok: false as const, reason: 'invalid-name' };
    if (!converted.ok) { skipped.push({ name, file: source.file, reason: converted.reason }); continue; }
    if (request.preview) { found.push({ name, scope: source.scope }); continue; }
    try { await runMcpCommand({ verb: 'add', scope: source.scope, name, entry: converted.entry, approve: false }, context); imported.push({ name, scope: source.scope, file: source.file }); }
    catch (error) { skipped.push({ name, file: source.file, reason: String((error as { code?: unknown })?.code ?? 'failed') }); }
  }
  return { schemaVersion: 1, imported, skipped, ...(request.preview ? { found } : {}) };
}
/** `deckent mcp …` and `/mcp`: the scoped registry files, the trust records (audited, over this project's ledger) and, for `list`/trust decisions, the
 * server started in its realm. `ask` shows a trust card and answers the owner's decision; `locale` is the calling surface's (default: this
 * process's environment, then the configured language). */
export async function runConfiguredMcpCommand(projectRoot: string, request: McpConfiguredRequest, options: ConfigLoadOptions, ask: McpCommandContext['ask'], locale?: Locale, signal?: AbortSignal) {
  options = await (['list', 'get'].includes(request.verb) || 'preview' in request && request.preview ? globalConfigOptions : globalWriterOptions)(options); // the personal registry and its trust belong to the folder selected before any card
  const config = await loadComposedConfig(projectRoot, { ...options, heal: false }), environment = options.env ?? process.env, principal = readLocalOsIdentity();
  const workspace = await createWorkspaceReadTools(projectRoot, { deny: agentWorkspaceDeny(projectRoot, config.productLayout, false, environment) }),
    scopeId = (config as unknown as { terminal?: { scopeId?: string } }).terminal?.scopeId ?? 'installation';
  const shown = locale ?? resolveLocale(undefined, environment, config.language);
  // SEC-1 (owner A48-D5): a trust decision is an authority write. The witness (this process, or the service peer that asked) comes before any card,
  // `--yes` included, and before any start, audit or write; the MCP actor never decides. In-turn cards are already witnessed by `decideApproval`.
  const peer = localPrincipalPeer(), channel = localPrincipalChannel(), witnessed: McpCommandContext['ask'] = async card => {
    await assertAuthorityWitness('mcpTrust', channel, personWitness(projectRoot, options, peer)); return ask(card); }; // Unmarked person, fresh K3 floor
  const context: McpCommandContext = { ...(signal ? { signal } : {}), projectRoot, scopeId, layout: config.productLayout, environment, knownSecrets: getConfigKnownSecrets(config), sandboxes: mcpInspectSandboxes(workspace.scope, isWriteApprovalFloored), principal, ask: witnessed,
    grants: configuredMcpToolGrants(projectRoot, scopeId, options, principal),
    describeNotice: notice => renderMcpStartNotice(notice, shown),
    secret: async name => projectCredentialResolver(await loadConfiguredScopeContext(projectRoot, scopeId, options, 'read'), scopeId, options).resolve(name), limits: { inputMaxBytes: config.mcp.inputMaxBytes, maxServers: config.mcp.maxServers }, // KER-17: as a turn
    audit: mcpTrustAuditWriter({ layout: config.productLayout, sqlite: config.storage.sqlite, keyFile: config.approvals.keyFile, scopeId, principal, policyRevision: 'owner-cli' }) };
  // LANG-CRASH: a managed-file refusal on the way (trust audit over the ledger, the trust directory, e.g. a companion another uid owns inside a
  // sandbox) is the owner's typed, localized error with its diagnosis — never an uncaught exception and crash report. Anything else is unchanged.
  return (request.verb === 'import' ? importMcpServers(request, context) : runMcpCommand(request, context))
    .catch((error: unknown) => { throw error instanceof ManagedFileError ? queryFailure(error) : error; });
}
