import { lstat } from 'node:fs/promises';
import { isCodedError,
  DeckentError, ErrorRegistry, isHeadlessDiagnosticIdentifier, isSandboxViewDiagnostic, loadConfig, productResourcePath, resolveGlobalScopePaths, normalizeGlobalScopePlatform, getSystemProfile, describeWorkerRecommendation, getConfigMetadata,
  detectHostMemory, detectEnvironment, resolveLocalOsPrincipal, assertActorAssurance, principalToActor, resolveLocale, assessNodeSupport, NODE_ENGINE_RANGE, t, terminalSafeText,
  type ConfigLoadOptions,
} from '#platform/index.js';
import { executionRegistrySchema, NATIVE_CODING_TEMPLATE_ADAPTER_ID } from '#domain/index.js';
import { activeWorkerModels, configuredInvocationProfiles, configServiceState, hasCapacityRoom } from '#engine/index.js';
import { firstJobKind, DOCTOR_NATIVE_PLUGIN_SCAN, DOCTOR_BACKUP_PASSPHRASE_SECRET, DOCTOR_RETIREMENT_STATES, doctorChecks, doctorReadinessChecks, doctorCounts, doctorNeedsAttention, renderDoctorChecks, renderDoctorReport, type DoctorCheck, type DoctorCheckFacts } from '#surfaces/core/doctor/index.js';
import { assessPoolReadiness, poolReadinessLines } from '#surfaces/core/cli-admin/index.js';
import { modelRetirementWarnings, scopeHasMeteredModel, spendPeriodLines } from '#surfaces/core/cli-models/index.js';
import { cliMode } from '#surfaces/core/cli-human/index.js';
import { workerApprovalsWaiting } from '#surfaces/core/cli-approval/index.js';
import type { KernelCommandContext } from './context.js';
import type { KernelCall } from './kernel.js';
import { offerDoctorFixes } from './doctor-fix.js';

type DoctorConfig = Awaited<ReturnType<typeof loadConfig>>;

/** Facts only the grouped view needs: each is read-soft (a failed read is "not tested"), secret names only, never a value. */
async function checkFacts(root: string, config: DoctorConfig, context: KernelCommandContext, options: ConfigLoadOptions, toolchainsRequested: boolean,
  poolReadiness: Awaited<ReturnType<typeof assessPoolReadiness>>, locale: import('#platform/index.js').Locale): Promise<DoctorCheckFacts> {
  const scopeId = (config.terminal as { scopeId?: string } | undefined)?.scopeId ?? null;
  const providerSpending = context.inspectProviderSpendAccount && scopeId ? await context.inspectProviderSpendAccount(root,
    { schemaVersion: 1, scopeId, current: true }, options).catch(() => null) : null;
  // BeUser r-rest 3: "no API budget yet" is said only when the scope has a metered model connection; subscription and local work never need one.
  const metered = scopeHasMeteredModel(configuredInvocationProfiles(config), scopeId);
  const budgetPeriodText = providerSpending ? providerSpending.checkpoint ? spendPeriodLines(providerSpending, locale).join(' ')
    : metered ? t('climodels.spending.none', { scope: scopeId! }, locale) : null : null;
  const identity = (config as Record<string, unknown>)['identity'] as { profile?: { id?: unknown } } | undefined;
  const names = context.listSecretNames ? await context.listSecretNames(root, options).then(view => view.names, () => null) : null;
  const catalog = context.inspectModelCatalog && scopeId ? await context.inspectModelCatalog(root, { schemaVersion: 1, scopeId }, options).catch(() => null) : null;
  const recoveryMode = context.inspectRecoveryMode && scopeId ? await context.inspectRecoveryMode(root, { schemaVersion: 1, scopeId }, options).catch(() => null) : null;
  const recoveryRollout = context.inspectRecoveryRollout && scopeId && recoveryMode && recoveryMode.recovery !== 'off'
    ? await context.inspectRecoveryRollout(root, { schemaVersion: 1, scopeId }, options).catch(() => null) : null;
  const roles = context.inspectModelRoles && scopeId ? await context.inspectModelRoles(root, { schemaVersion: 1, scopeId }, options).catch(() => null) : null;
  const executionEnvironment = context.inspectExecutionEnvironment ? await context.inspectExecutionEnvironment(options.env ?? process.env).catch(() => null) : null;
  const docker = config.execution?.docker, workerImage = docker && executionEnvironment?.state === 'done' && context.inspectWorkerImage
    ? await context.inspectWorkerImage({ executable: docker.executable, imageId: docker.imageId, timeoutMs: docker.controlTimeoutMs, outputBytes: docker.outputBytes }).catch(() => 'unknown' as const) : null;
  // PRE-8 v2: the one inventory (names only): used keys without a grant, undeclared project keys, declared keys not stored, used keys stored nowhere.
  const inventory = context.inspectSecretInventory && scopeId ? await context.inspectSecretInventory(root, { scopeId, all: false }, options).catch(() => null) : null;
  // KER-17: a grant finding names the MCP servers that need the key (personal-file `$DECK:`), so the next step is the one grant command.
  const mcpUsers = (name: string) => inventory?.rows.find(row => row.name === name && row.vault === 'main')?.usedBy.filter(user => user.startsWith('mcp:')).map(user => user.slice(4)) ?? [];
  const secretUse = inventory === null ? null : [...inventory.findings.map(finding => ({ kind: finding.kind, name: finding.name, ...finding.kind === 'grant-required' && mcpUsers(finding.name).length ? { servers: mcpUsers(finding.name).join(', ') } : {} })),
    ...inventory.rows.filter(row => row.vault === 'main' && row.usedBy.length > 0 && row.presence === 'missing' && row.grant.state === 'granted').map(row => ({ kind: 'not-stored' as const, name: row.name }))];
  let progressionRuns: DoctorCheckFacts['progressionRuns'] = null;
  const unreadableRuns: { runId: string; code: string }[] = [];
  if (scopeId && context.inspectSurfaceRunIds && context.inspectRun) {
    // A closed Run has no progression to report, and each inspection is a full authorized service read.
    const ids = await context.inspectSurfaceRunIds(root, scopeId, options, undefined, 'unfinished').catch(() => null);
    if (ids) {
      progressionRuns = [];
      for (const runId of ids.slice(0, ((config.terminal ?? getConfigMetadata().find(row => row.key === 'terminal')?.defaultValue) as { maxTrackedRuns?: number } | undefined)?.maxTrackedRuns)) {
        const data = await context.inspectRun(root, { schemaVersion: 1, scopeId, runId }, options)
          .catch((error: unknown) => { unreadableRuns.push({ runId, code: String((error as { code?: unknown } | null)?.code ?? 'UNKNOWN') }); return null; });
        progressionRuns.push({ run: data?.run ?? { scopeId, runId, revision: 0 }, ...(data?.progression ? { progression: data.progression } : {}) });
      }
    }
  }
  const monitor = await context.inspectMonitor?.(root, options, { schemaVersion: 1, install: 'current' }).catch(() => null);
  const pool = 'pool' in poolReadiness ? poolReadiness.pool : undefined;
  const observedPool = monitor?.installs.find(install => install.id === 'current' && install.status === 'available')?.pools.find(row => row.poolId === pool?.poolId);
  const registry = executionRegistrySchema.safeParse(config.admission?.registry).data;
  const selected = registry?.kinds.find(row => row.kind === firstJobKind)?.profile;
  const profile = registry?.profiles.find(row => row.id === selected?.id && row.version === selected.version);
  const templateDocker = profile?.adapter.id === NATIVE_CODING_TEMPLATE_ADAPTER_ID && !profile.parameters['worker'];
  const parameters = profile?.parameters as { imageId?: unknown; docker?: { imageId?: unknown } } | undefined;
  const selectedImage = templateDocker ? parameters?.docker?.imageId : parameters?.imageId;
  const firstWorkerImage = typeof selectedImage !== 'string' ? templateDocker ? 'unmeasured' : null
    : selectedImage === docker?.imageId ? 'configured' : templateDocker ? 'kind' : 'unmeasured';
  return {
    progressionRuns, unreadableRuns,
    poolHeld: observedPool?.held,
    poolHasRoom: observedPool?.capacity != null && observedPool.executionCapacity != null && observedPool.executing !== undefined
      ? hasCapacityRoom({ executionSlots: observedPool.executionCapacity, inFlightSlots: observedPool.capacity },
        { execution: observedPool.executing, inFlight: observedPool.inFlight })
      : undefined,
    firstWorkerImage,
    policyFileAbsent: !scopeId && await lstat(productResourcePath(config.productLayout, 'policy'))
      .then(() => false, (error: NodeJS.ErrnoException) => error.code === 'ENOENT'),
    executionPermission: scopeId ? await context.inspectExecutionPermission?.(root, scopeId, options).catch(() => null) ?? null : null,
    workerReadiness: context.inspectWorkerReadiness && scopeId ? await context.inspectWorkerReadiness(root, scopeId, options, firstJobKind).catch(() => null) : null,
    permitCoverage: await context.inspectPermitCoverage?.(root, options).catch(() => null) ?? null,
    workerKinds: context.inspectWorkerKinds ? await context.inspectWorkerKinds(root, options).catch(() => null) : null,
    codingRepository: context.inspectCodingRepository ? await context.inspectCodingRepository(root, options).catch(() => null) : null,
    egress: await egressFacts(root, config, context, options),
    providerSpending, budgetPeriodText,
    modelConnections: await Promise.all(configuredInvocationProfiles(config)
      .filter(profile => profile.scopeId === scopeId && profile.protocol.family === 'openai-chat-completions').map(async profile => {
        const binding = await context.inspectModelBinding?.(root, profile.reference, options).catch(() => null);
        const capability = binding?.status === 'declared' ? binding.definition.model.protocols.find(protocol => protocol.family === profile.protocol.family && protocol.version === profile.protocol.version)?.capabilities.find(row => row.id === 'tool-calls' && row.version === 1) : null;
        return { profile: profile.id, tools: capability?.state === 'supported' ? 'available' as const : capability?.state === 'unsupported' ? 'none' as const : 'unknown' as const,
          stale: binding != null && (binding.status !== 'declared' || binding.binding.digest !== profile.bindingDigest) };
      })),
    catalogDiagnostics: context.inspectCatalogMonitor && scopeId ? await context.inspectCatalogMonitor(root, scopeId, options).catch(() => null) : null,
    scopeId, toolchainsRequested, poolStatus: poolReadiness.status, poolDamaged: 'code' in poolReadiness && poolReadiness.code === 'RUN_STORE_CORRUPT', toolchainUpdateEnabled: config.toolchains.update.mode !== 'off',
    firstJob: { execution: !!docker && workerImage !== 'missing', registry: !!config.admission?.registry, connection: !!config.execution && !docker }, // I-S7: the first-job steps doctor names
    imageId: docker?.imageId ?? null, executionEnvironment, workerImage,
    identityProfile: typeof identity?.profile?.id === 'string' ? { state: 'selected', id: identity.profile.id } : { state: 'missing' },
    backupPassphraseStored: names === null ? null : names.includes(DOCTOR_BACKUP_PASSPHRASE_SECRET),
    retiringModels: catalog === null ? null : retiringModels(catalog, config.models.retirementWarningDays), secretUse,
    recoveryMode, recoveryRollout,
    attachmentFolders: context.inspectAttachmentFolders ? await context.inspectAttachmentFolders(root, options).catch(() => null) : null,
    nativePlugins: context.inspectNativePlugins && scopeId ? await context.inspectNativePlugins(root, scopeId, DOCTOR_NATIVE_PLUGIN_SCAN, options).catch(() => null) : null,
    pendingRoleModels: roles === null ? null : roles.models.filter(entry => entry.state === 'pending').map(entry => ({ modelId: entry.modelId, channelId: entry.channelId })),
    siwcConnections: context.inspectSiwcConnections && scopeId ? await context.inspectSiwcConnections(root, scopeId, options).catch(() => null) : null,
    workerModels: catalog === null ? null : activeWorkerModels(catalog),
    // A5: a worker's tool approval (origin worker-tool-call, subject agent-tool-call) holds the pool slot while it waits; plan cards and chat tool
    // approvals do not. The same approval records `run inspect` reads; the monitor view carries no origin.
    approvalsWaiting: scopeId && context.listApprovals ? await workerApprovalsWaiting(context.listApprovals, root, { env: options.env ?? process.env }, scopeId).catch(() => undefined) : undefined,
    // BeUser D-05: Runs parked with a typed failure code (progression failures, the crash-loop breaker), read from the ledger without the service.
    stuckRuns: monitor?.installs.flatMap(install => install.runs)
      .flatMap(run => {
        const code = run.blocker?.code === 'parked' ? run.blocker.detail : null;
        // B3: a progression park whose task is still active with a started attempt: its outcome is unknown and it holds a pool slot.
        const unknownAttempt = (run.tasks ?? []).some(task => task.phase === 'active' && task.lastAttempt?.startedAtMs != null);
        // 246a: a slot the person's cancel freed on a machine proof: the outcome stays unknown, nothing holds a slot (its own row below).
        if ((run.tasks ?? []).some(task => task.custodyDisposition === 'released')) return [];
        return code && (/^[A-Z][A-Z0-9_]+$/u.test(code) || isHeadlessDiagnosticIdentifier(code)) ? [{ runId: run.runId, scopeId: run.scopeId, code, ...(unknownAttempt ? { unknownAttempt } : {}) }] : [];
      }) ?? null,
    // Law 5: the Runs whose tasks hold a pool slot (active or reconciling, not released), named when the first worker waits for a slot.
    slotHolders: monitor?.installs.flatMap(install => install.runs).filter(run => !['accepted', 'failed', 'cancelled'].includes(run.state)
      && (run.tasks ?? []).some(task => (task.phase === 'active' || task.phase === 'reconciling') && task.custodyDisposition !== 'released')).map(run => run.runId) ?? null,
    releasedRuns: monitor?.installs.flatMap(install => install.runs).filter(run => !['accepted', 'failed', 'cancelled'].includes(run.state) && (run.tasks ?? []).some(task => task.custodyDisposition === 'released'))
      .map(run => ({ runId: run.runId, scopeId: run.scopeId })) ?? null,
    // F-R1: the chat's tool surface as `deckent terminal status` reads it (null: no chat model configured or unreadable); F7-5: with the time of a
    // verification that only aged out.
    ...await (async () => {
      const plan = context.describeTerminalChatPlan ? await context.describeTerminalChatPlan(root, options, scopeId ?? undefined).catch(() => null) : null;
      return { chatTools: plan?.reference ? plan.tools ?? null : null, ...plan?.reference && plan.toolsVerifiedAtMs !== undefined ? { chatToolsVerifiedAtMs: plan.toolsVerifiedAtMs } : {} };
    })(),
    headlessLogins: context.readHeadlessLogins && scopeId ? await context.readHeadlessLogins({ profiles: configuredInvocationProfiles(config) }, scopeId, options).catch(() => null) : null,
  };
}

/** BeUser S-11: the outbound routes the configuration names (hosts and names only): model endpoints, chat web fetch, MCP servers, the toolchain check. */
async function egressFacts(root: string, config: DoctorConfig, context: KernelCommandContext, options: ConfigLoadOptions): Promise<NonNullable<DoctorCheckFacts['egress']>> {
  const host = (value: unknown) => { try { return typeof value === 'string' ? new URL(value).hostname : null; } catch { return null; } };
  const profiles = configuredInvocationProfiles(config);
  const models = profiles.map(profile => { const at = host(profile.adapter?.definition?.endpoint);
    return { name: terminalSafeText(String(profile.adapter?.id ?? profile.id ?? '-')), host: at === null ? null : terminalSafeText(at), local: at !== null && ['127.0.0.1', '[::1]', '::1', 'localhost'].includes(at) }; });
  const fetch = ((config as Record<string, unknown>)['terminal'] as { fetch?: { egress?: unknown; allowedHosts?: unknown } } | undefined)?.fetch;
  const listed = context.runMcpCommand ? await context.runMcpCommand(root, { verb: 'list', health: false }, options, async () => null).catch(() => null) as { servers?: { name: string; transport?: string; command?: string; realm?: string | null }[] } | null : null;
  return { models, fetch: { mode: typeof fetch?.egress === 'string' ? fetch.egress : 'none', hosts: Array.isArray(fetch?.allowedHosts) ? fetch.allowedHosts.map(item => terminalSafeText(String(item))) : [] },
    toolchainCheck: config.toolchains.currency.mode === 'off' ? null : host(config.toolchains.currency.registryEndpoint),
    mcp: listed?.servers ? listed.servers.map(server => ({ name: terminalSafeText(server.name), host: server.transport === 'http' ? host(server.command) : null, realm: server.realm ?? null })) : null };
}

/** Active models past `active` in the catalog lifecycle, joined (J2e, delta C-MODELS-for-C-DOCTOR) with the `models` table's own warning rule: a
 * switched-on model whose retirement day is within `models.retirementWarningDays` (config field, law 6), so doctor and `deckent models` agree. */
function retiringModels(catalog: NonNullable<Awaited<ReturnType<NonNullable<KernelCommandContext['inspectModelCatalog']>>>>, days: number) {
  const byState = catalog.channels.flatMap(channel => channel.access === 'denied' ? [] : channel.models
    .filter(entry => entry.activation?.state === 'active' && DOCTOR_RETIREMENT_STATES.includes(entry.model.lifecycle.state))
    .map(entry => ({ modelId: entry.modelId, channelId: channel.channelId, state: entry.model.lifecycle.state,
      date: entry.model.lifecycle.retiredOn ?? entry.model.lifecycle.retireNotBefore ?? null })));
  const seen = new Set(byState.map(item => `${item.channelId}/${item.modelId}`));
  const byDay = modelRetirementWarnings(catalog, Date.now(), days).filter(warning => !seen.has(`${warning.channelId}/${warning.modelId}`))
    .map(warning => ({ modelId: warning.modelId, channelId: warning.channelId, state: warning.daysLeft <= 0 ? 'retired' : 'deprecated', date: warning.day }));
  return [...byState, ...byDay];
}

/** One measurement: the collected report (`--json`), shared health counts and the grouped rows the person reads. */
async function measure(call: KernelCall, context: KernelCommandContext) {
  const { args, root, env } = call;
  // C-DOCTOR: doctor only reads. A corrupt project config is reported (CONFIG_FILE_INVALID), never "healed" (rewritten) by a health check.
  let options: ConfigLoadOptions = { ...call.options, heal: false };
  const config = await loadConfig(root, options).catch((error: unknown) => {
    // A setting that names a key of a closed store must not hide the report that says why it is closed: every row then reads without secrets.
    if (!isCodedError(error, 'SECRET_STORE_TRUST_REQUIRED')) throw error;
    options = { ...options, secretResolver: async () => undefined }; return loadConfig(root, options);
  });
  call.locale = resolveLocale(args.language, env, config.language); call.mode = config.output_mode;
  const locale = call.locale;
  context.onLocale?.(locale);
  const platform = normalizeGlobalScopePlatform(process.platform, env), host = getSystemProfile();
  const principal = resolveLocalOsPrincipal('cli');
  assertActorAssurance(principalToActor(principal), 'doctor', config.enforce_principal_assurance);
  // Explicit opt-in only: default doctor stays network-free; the report never updates, rebuilds or activates a worker.
  if (args.toolchains && !context.inspectToolchainCurrency) throw ErrorRegistry.createError('CLI_USAGE');
  const toolchains = args.toolchains ? await context.inspectToolchainCurrency!(root, options) : undefined;
  // SCR-B: a local, soft read (no template, no policy file, or an unsafe/custom one -> null); never blocks doctor.
  const policyScope = (config.terminal as { scopeId?: string } | undefined)?.scopeId;
  const policyAdministration = context.inspectPolicyAdministration && policyScope
    ? await context.inspectPolicyAdministration(root, { schemaVersion: 1, scopeId: policyScope }, options).catch(() => null) : null;
  const auditIntegrity = context.verifyAudit && policyScope ? await context.verifyAudit(root, { schemaVersion: 1, scopeId: policyScope }, options).catch(() => ({ schemaVersion: 1 as const, scopeId: policyScope, status: 'unknown' as const, reason: 'unavailable' as const, head: null, checkpoint: null })) : null;
  const ownerBaseline = policyScope && context.inspectOwnerBaseline ? await context.inspectOwnerBaseline(root, policyScope, options).catch(() => null) : null;
  const policyTemplate = context.inspectPolicyTemplate ? await context.inspectPolicyTemplate(root, options) : null;
  // SESSION-RESULT-LIMIT-2026-09-28: unconditional like policyTemplate (nobody was looking at the line-mode/MCP path
  // before this); [] when unwired or every declared profile fits. Read-only, network-free, never blocks doctor.
  const modelInvocationDelivery = context.assessModelInvocationDelivery
    ? await context.assessModelInvocationDelivery(root, options) : [];
  // SECRET-K1: additive; null when unwired. The configuration is read for the selection only (no reference resolved for this report).
  const secretStore = context.inspectSecretStore ? await context.inspectSecretStore(root, options) : null;
  // REALM-NOTICE: additive; null when unwired. The measurement itself is bounded and never throws (a failed probe reads `unknown`).
  const shellRealm = context.inspectShellRealm ? await context.inspectShellRealm(root, options) : null;
  const imageRefresh = context.inspectToolchainRefresh ? await context.inspectToolchainRefresh(root, options).catch(() => null) : null;
  // Read-soft: whether the running service still uses the restart-apply configuration now on disk (null when it cannot be asked).
  const serviceConfig = await configServiceState(root, options, context.describeRuntimeService), imageBuilding = serviceConfig === 'stale' && await (context as { runningImageBuild?: (root: string, options: ConfigLoadOptions) => Promise<boolean> }).runningImageBuild?.(root, options).catch(() => false) === true;
  const installationBinding = context.inspectInstallationBinding ? await context.inspectInstallationBinding(root, options) : null;
  const recoveryFiles = context.inspectRecoveryFiles ? await context.inspectRecoveryFiles(root, options).catch(() => null) : null;
  const poolReadiness = await assessPoolReadiness(root, context, options, config.admission, (config.terminal as { scopeId?: string } | undefined)?.scopeId);
  const startability = context.inspectInstallationStartability ? await context.inspectInstallationStartability(root, { ...options, env: { ...env, DECKENT_LANGUAGE: locale } }) : null;
  const node = assessNodeSupport(process.version, NODE_ENGINE_RANGE);
  const data = { schemaVersion: 2, scope: 'kernel', platform, host: { ...host, workerBasis: describeWorkerRecommendation(host.freeMemMB, host.cpuCores) }, hostMemory: detectHostMemory(), environment: detectEnvironment(env),
    paths: resolveGlobalScopePaths(platform, env), principal,
    company: { companyId: config.company.id }, node, auditIntegrity, startability, poolReadiness, ownerBaseline, policyTemplate, policyAdministration, modelInvocationDelivery, secretStore, shellRealm, imageRefresh, installationBinding, serviceConfig, recoveryFiles,
    ...(toolchains ? { toolchains } : {}), ...(imageBuilding ? { imageBuilding } : {}) };
  const facts = await checkFacts(root, config, context, options, args.toolchains, poolReadiness, locale);
  const toolchainImagePins = toolchains && context.inspectToolchainImagePins ? await context.inspectToolchainImagePins(root, options).catch(() => null) : null;
  const checks = [...doctorChecks(data, { ...facts, toolchainImagePins, showLocalHeadlessPaths: cliMode(context, args.json).mode === 'interactive' }, locale)];
  const permission = await context.gitDeliveryPermission?.(root, options).catch(() => null);
  if (permission) checks.push({ group: 'work', id: 'work.gitPermission', state: 'warning', text: ErrorRegistry.createError('PATCH_UNSAFE', { params: { ...permission, reason: 'git-directory-write' }, locale }).message, next: permission.command });
  if (await context.inspectLegacyProjectInstructions?.(root).catch(() => false)) checks.push({ group: 'setup', id: 'instructions.legacy', state: 'warning',
    text: t('setup.instructions.legacy', {}, locale), next: t('setup.instructions.legacyNext', {}, locale) });
  // BeUser D-04/ZEY-02: missing founder cells are a warning with the card's exact command, never a green row (pool hold, operations need them).
  if (ownerBaseline && ['plan', 'current'].includes(ownerBaseline.status)) checks.push(ownerBaseline.missing ? { group: 'security', id: 'owner-baseline', state: 'warning',
    text: t('doctor.check.ownerBaseline.missing', { count: ownerBaseline.missing }, locale), next: t('doctor.check.ownerBaseline.next', { scope: policyScope! }, locale) }
    : { group: 'security', id: 'owner-baseline', state: 'ok', text: t('cli.init.ownerBaseline.doctor', { count: 0 }, locale) });
  // Optional, additive: a Brain login's re-read sandbox argument-count refusal (code, safe counts and the row's own sentence); absent otherwise.
  // The connection is a registry kind id; the profile id (any identity string, possibly path-shaped) is not carried.
  const headlessLoginRefusals = (facts.headlessLogins ?? []).flatMap(login => login.diagnostic instanceof DeckentError && isSandboxViewDiagnostic(login.diagnostic)
    ? [{ ...(login.connection ? { connection: login.connection } : {}), code: login.diagnostic.code,
      params: login.diagnostic.params, message: login.diagnostic.localize?.(locale).message ?? login.diagnostic.message }] : []);
  return { data: { ...data, status: doctorNeedsAttention(checks) ? 'degraded' as const : 'ready' as const,
    summary: { ...doctorCounts(checks), checks: doctorReadinessChecks(facts, checks, locale) }, providerSpending: facts.providerSpending ?? null, codingRepository: facts.codingRepository ?? null, workerKinds: facts.workerKinds ?? null,
    ...(headlessLoginRefusals.length ? { headlessLoginRefusals } : {}) }, checks, config, options };
}

/** I-S3: `deckent init`'s final check reads the same measurement as the grouped view (read-only, heal:false), never printing or offering a fix:
 * any error row → errors, else warnings or untested rows marked needsAttention → warnings, else ok. Untested optional checks do not count as pending. */
export async function doctorVerdict(root: string, context: KernelCommandContext, options: ConfigLoadOptions): Promise<{ state: 'ok' | 'warnings' | 'errors'; pending: number; items: readonly string[];
  /** Owner 379 (additive): the counted checks in words and the scope they were measured in, for the chat's own answer (it cuts them to its AI actor's rights). */
  scopeId: string | null; rows: readonly Readonly<Pick<DoctorCheck, 'id' | 'state' | 'text' | 'next' | 'run'>>[] }> {
  const env = options.env ?? process.env, call: KernelCall = { args: { positionals: ['doctor'], json: true, global: false, dryRun: false, toolchains: false, verbose: false },
    root, env, options: { env }, locale: 'en', mode: 'json', output: () => undefined };
  const { checks, config } = await measure(call, context);
  const counted = checks.filter(check => check.state === 'warning' || check.state === 'error' || check.needsAttention === true), pending = counted.length;
  // Walk B7 F5 (additive): the ids of the counted checks, so setup's closing line can say which ones are offered next.
  return { state: checks.some(check => check.state === 'error') ? 'errors' : pending ? 'warnings' : 'ok', pending, items: counted.map(check => check.id),
    scopeId: (config.terminal as { scopeId?: string } | undefined)?.scopeId ?? null, rows: counted.map(({ id, state, text, next, run }) => ({ id, state, text, ...(next ? { next } : {}), ...(run ? { run } : {}) })) };
}

/**
 * `deckent doctor`: the read-only installation report, grouped (Kurulum / Güvenlik / Çalışma / Araçlar) with one next step per warning;
 * internals behind `--verbose`, the collected report and shared health counts with `--json`. On a person's terminal a fixable row is offered as
 * a card and applied only through an existing product operation after the person confirms; pipe, agent and `--json` callers are never asked.
 */
export async function doctorCommand(call: KernelCall, context: KernelCommandContext): Promise<void> {
  const { args, output } = call;
  const [command] = args.positionals;
  if (command !== 'doctor' || args.positionals.length !== 1 || args.global || args.dryRun) throw ErrorRegistry.createError('CLI_USAGE');
  const show = (measured: Awaited<ReturnType<typeof measure>>) => output(measured.data, result => {
    const pool = measured.data.poolReadiness.status;
    const grouped = renderDoctorChecks(measured.checks, call.locale, measured.data.summary.checks, pool === 'unconfigured' || pool === 'missing');
    return args.verbose ? [grouped, '', t('doctor.details', {}, call.locale),
      renderDoctorReport(result, result.poolReadiness ? poolReadinessLines(result.poolReadiness, call.locale) : [], call.locale,
        { status: false, imageId: measured.config.execution?.docker?.imageId ?? null })].join('\n') : grouped;
  });
  let measured = await measure(call, context);
  show(measured);
  if (measured.data.startability?.status === 'blocked') throw ErrorRegistry.createError('INSTALLATION_NOT_STARTABLE');
  if (args.json || call.mode === 'json') return;
  // Each applied fix is followed by a fresh measurement; each registry fix is offered at most once per call (bounded).
  await offerDoctorFixes({ checks: () => measured.checks, locale: call.locale, root: call.root, options: measured.options, config: measured.config, context,
    remeasure: async () => { measured = await measure(call, context); show(measured); } });
}
