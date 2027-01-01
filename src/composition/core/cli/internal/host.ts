import { directoryPermissionCard } from '#surfaces/index.js';
import { changeConfiguredPackageAllowance, configuredGitDeliveryPermission } from '#composition/core/workspace-patch/index.js';
import { openConfiguredModelInspection } from './model-inspection.js';
import { openSqliteModelInvocationReader } from '#adapters/index.js';
import { isPackageScopeAdministrator, verifiedPrincipal, ModelInvocationInspectionApplication, ModelInvocationPolicyAuthorization } from '#engine/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { heldByRequiredBackup, loadConfiguredScopeAuthority, loadConfiguredScopeContext, configuredAttachmentStore, personWitness } from '#composition/core/scoped-request/index.js';
import { captureAttachmentLocation, captureLocalInteractiveTerminal, inspectFilesystemIdentity } from '#adapters/index.js';
import { hasInstalledSubscriptionWorkerCli, nativeCliAgent } from '#adapters/index.js';
import { lstat } from 'node:fs/promises';
import { SIWC_INFERENCE, SIWC_USAGE_SUMMARY, providerDiscoveryChannel, workingTreeChanges } from '#adapters/index.js';
import { executeConfiguredHub, inspectFirstPackage, readFirstPackageText, installFirstPackage, trustFirstPackagePublisher } from '#composition/core/hub/index.js';
import { inspectConfiguredBrainModels, inspectConfiguredRefusedRequests, planRuntimeRun } from '#composition/core/run-planner/index.js';
import { inspectRuntimeServiceBuild, inspectInstallationStartability, readAutonomyShadows, createConfiguredRuntimeClient, admitConfiguredSecretSet, checkConfiguredGlobalFolder, setConfiguredSecret, switchConfiguredSecretStore, configuredTargetQueueTerminal, invokeRuntimeModel, runRuntimeChatTurn, cancelRuntimeChatTurn, steerRuntimeChatTurn, findRuntimeWorkspaceFiles, attachRuntimeWorkspaceFile, inspectRuntimeModelInvocation, purgeRuntimeModelInvocationContent, cancelRuntimeModelInvocation, inspectRuntimeProviderSpendAccount, auditRuntimeProviderSpendAccount, manageRuntimeProviderSpend } from '#composition/core/runtime-service/index.js';
import { configuredProjectInstructions, inspectLegacyProjectInstructions } from '#composition/core/project-instructions/index.js';
import { executeConfiguredBackup, inspectConfiguredBackupSets, inspectConfiguredRecoveryFiles } from '#composition/core/backup/index.js';
import { inspectConfiguredAdminPaths } from './admin-paths.js';
import { previewConfiguredIdentityProfile, listIdentityProfiles, listConfiguredIdentityDistributionChoices, previewConfiguredIdentityDistribution, applyConfiguredIdentityDistribution } from '#composition/core/identity-profile/index.js';
import { ensureConfiguredTerminalIdentity, preflightConfiguredTerminalIdentity, preflightConfiguredRunControl, inspectConfiguredInstallationBinding, resolveConfiguredInstallationIdentity, loadConfiguredInstallationIdentity, loadConfiguredProjectIdentity } from '#composition/core/scoped-request/index.js';
import { unifiedDiff, readInstallationProfileFile, isSelfSourceProject, openExternalEditor, PROVIDER_CONNECT_KINDS, providerHeadlessLogin, PROVIDER_CONNECT_LEGACY_KEYS, probeProviderConnection, providerEndpoint, providerConnectFamily, providerConnectKind, providerConnectModelPriced, providerConnectSecretName, readProviderConnectSeed } from '#adapters/index.js';
import { openDeliveryRuns, settledProviderCacheUsage } from '#engine/index.js';
import { composeCore, loadComposedConfig, withoutSecrets } from '#composition/core/root/index.js';
import { createConfiguredConfigApplication, resolveConfiguredConfigPrincipal, configuredConfigChoiceSources } from '#composition/core/config/index.js';
import { inspectConfiguredMemoryRollout } from '#composition/core/memory-rollout/index.js';
import { inspectConfiguredWorkerTranscript, inspectConfiguredWorkers } from '#composition/core/worker-observation/index.js';
import { inspectConfiguredMemory, listConfiguredMemory, searchConfiguredMemory, proposeConfiguredMemory, verifyConfiguredMemory, retireConfiguredMemory, inspectConfiguredMemoryEvaluators,
  reviewConfiguredMemory, listConfiguredMemorySource, purgeConfiguredMemory, resolveConfiguredMemoryContest, countConfiguredMemoryPurgesPending } from '#composition/core/memory/index.js';
import { prepareConfiguredAgentUse, listConfiguredAgents, inspectConfiguredAgent, listConfiguredSkills, inspectConfiguredSkill, defineConfiguredAgent, defineConfiguredSkill, importConfiguredSkill,
  listConfiguredSigners, enrolConfiguredSigner, addConfiguredSigner, revokeConfiguredSigner, repairConfiguredSigners, inspectConfiguredAgentStats, listConfiguredSuggestions, inspectConfiguredSuggestion,
  changeConfiguredStanding, dismissConfiguredSuggestion, bulkConfiguredStanding, listConfiguredRevokedPromotions, draftConfiguredSuggestion, defineConfiguredFromSuggestion, inspectConfiguredCatalogAggregator, inspectConfiguredCatalogMonitor, configuredScorecards, inspectConfiguredAgentSetupRights } from '#composition/core/agent-catalog/index.js';
import { prepareConfiguredDecision, askConfiguredDecision, recordConfiguredDecision, outcomeConfiguredDecision, inspectConfiguredDecision, listConfiguredDecisions } from '#composition/core/decision/index.js';
import { inspectMonitor, inspectStatusRuns, inspectSurfaceAccess, inspectSurfaceRunIds, followLedgerSurface } from '#composition/core/monitor/index.js';
import { inspectConfiguredToolchainCurrency, inspectConfiguredToolchainImagePins, inspectConfiguredWorkerImage, inspectConfiguredWorkerKinds, updateConfiguredToolchains, inspectToolchainRefresh } from '#composition/core/toolchains/index.js';
import { executeConfiguredOperation, compensateConfiguredOperation, declareConfiguredOperation, inspectConfiguredOperation } from '#composition/core/operations/index.js';
import { applyReviewedPolicyTemplateUpgrade, changeConfiguredDecisionDelegation, inspectConfiguredDecisionDelegations, configuredPolicyTemplateUpgrade, inspectConfiguredExecutionPermission, inspectConfiguredRequesterExecution, inspectConfiguredPolicyAdministration, listConfiguredAllStandingGrants, listConfiguredStandingGrants, revokeConfiguredStandingGrant, listConfiguredMcpCapabilityScopes, inspectConfiguredMcpCapabilities, changeConfiguredMcpCapabilities } from '#composition/core/approvals/index.js';
import { readConfiguredInferenceMetrics } from '#composition/core/inference-metrics/index.js';
import { allowConfiguredAdoptionTarget, changeConfiguredDeliveryDismissal, checkConfiguredWorkTarget, interactiveDeliveryHandlers, describeConfiguredDeliverySummaries, inspectConfiguredWorkspaceIntegration, checkConfiguredWorkspaceIntegration, prepareConfiguredWorkspaceIntegration, prepareConfiguredWorkspacePatch, previewConfiguredWorkspacePatch } from '#composition/core/workspace-patch/index.js';
import { admitConfiguredModelActivation, applyConfiguredModelCatalog, assignConfiguredModelRole, inspectConfiguredModelActivation, inspectConfiguredModelCatalog,
  inspectConfiguredModelRoles } from '#composition/core/model-activation/index.js';
import { inspectConfiguredSiwcConnections, executeConfiguredSiwc, connectProvider, reviewStore, prepareProviderSecret, connectConfiguredModel, listConfiguredConnectionWorkspaces, loginConfiguredHeadless, headlessIsolationRefusal, headlessLoginDir, headlessLoginProgram, readConfiguredHeadlessLogins, listConfiguredConnectionModels, planConfiguredProfileCache, planConfiguredProfileProtocol, inspectConfiguredModelReadiness, prepareConfiguredModelSwitch } from '#composition/core/model-connect/index.js';
import { startConfiguredCliRuntimeService } from './runtime-host.js';
import { inspectConfiguredRunAnswer, inspectConfiguredPermitCoverage, inspectConfiguredWorkerReadiness, releaseConfiguredQuota, applyConfiguredPoolCapacity, inspectConfiguredPoolCapacity, applyConfiguredRunLifecycle, applyConfiguredPersonRunLifecycle, applyConfiguredPoolHold, createConfiguredDeliveryRun, inspectConfiguredPoolHold, inspectConfiguredRunControl,
  inspectConfiguredWorkerInstructions, changeConfiguredWorkerInstructionTrust, inspectConfiguredRecoveryMode, inspectConfiguredRecoveryRollout, inspectConfiguredRecoveryPolicy,
  changeConfiguredRecoveryPolicy, configuredRecoveryReview, configuredLocalRunOffer, drawConfiguredStartPermit, inspectConfiguredStartPermit, previewConfiguredStartPermit, withdrawConfiguredStartPermit, withdrawConfiguredWorkPermit, inspectConfiguredNativeInputs, produceConfiguredNativeInputs, readConfiguredDeliveryRuns } from '#composition/core/runs/index.js';
import { reconnectConfiguredChat, ensureConfiguredRuntimeService, managerRunning, openConfiguredTerminalHistory, openConfiguredTerminalSessions, restartConfiguredRuntimeService, stopConfiguredRuntimeService, withConfiguredRuntimeService } from './runtime-autostart.js';
import { openConfigWindow, askCliCard, cliMode, askDeliveryConfirmation, attachTerminalMentions, findTerminalMentions, streamTerminalAgentTurn, type main as runCli } from '#surfaces/index.js';
import { configuredProjectAttachment, executeConfiguredProjectAttachment, previewConfiguredUninstall, applyConfiguredUninstall, previewSuppliedInstallation, inspectSuppliedInstallation, applySuppliedInstallation, resumeInstallation, applyPolicyTemplateInstallationWithSecretDefault, inspectRestoredInstallation, verifiedFirstPublicationPolicy, inspectPolicyTemplate, inspectAnchoredPolicyTemplate, previewPolicyTemplateInstallation, upgradePolicyTemplateInstallation, openPermissionModesInstallation, openOwnerBaselineInstallation, inspectOwnerBaselineInstallation, openOwnPermissionMode, installConfiguredExecutionPool } from '#composition/core/installation/index.js';
import { builtinAgentToolClass, inspectConfiguredShellRealm, renderMcpStartNotice, runConfiguredMcpCommand, chatTurnRoundCommandId } from '#composition/core/agent-turn/index.js';
import { getConfigFieldDefault, loadConfig, t, emit, ErrorRegistry, isCodedError, terminalSafeText, type Locale } from '#platform/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { recordConfiguredProviderFailure, inspectDeclaredModels, inspectModelBinding, openConfiguredProviderWorkspaces } from '#composition/core/provider-catalog/index.js';
import { approveConfiguredVerificationInput, prepareNativeCodingProfile, configureNativeCodingTemplate, initializeNativeCodingRegistry, addNativeCodingProfile } from '#composition/core/native-coding/index.js';
import { assertConfiguredTerminalCredential, assertTerminalChatReady, completeTerminalChatTurn, describeTerminalChat, terminalSecretGrantOffer, inspectConfiguredNativeChat } from '#composition/core/terminal-chat/index.js';
import { assessConfiguredModelInvocationDelivery, inspectConfiguredModelInvocationCommand, inspectConfiguredInvocableModels, inspectRefusalCandidate } from '#composition/core/model-invocation/index.js';
import { verifyConfiguredAudit, listConfiguredAudit, rebaselineConfiguredAudit, showConfiguredAuditCandidate } from '#composition/core/audit/index.js';
import { configuredSetup } from '#composition/core/setup/index.js';
import { inspectSecretProjectTarget, assertConfiguredProjectCredential, changeProjectSecretGrant, handOverProjectSecrets, inspectConfiguredSecretInventory, inspectConfiguredSecretStore, listConfiguredSecretNames, listConfiguredSecretStores, setProjectSecret } from '#composition/core/secrets/index.js';

/** A host handler's failure leaves as a typed query failure: its registered code, never the raw cause. */
// Registered folders are local display facts only, never general query/service error parameters.
const typed = <T>(work: Promise<T>): Promise<T> => work.catch((error: unknown) => {
  if (isCodedError(error, 'PROJECT_ATTACHMENT_TARGET_MOVED')) {
    const moved = isCodedError(error.cause, error.code) ? error.cause : error;
    if ('displayRoot' in moved && typeof moved.displayRoot === 'string')
      throw ErrorRegistry.createError(error.code, { params: { path: terminalSafeText(moved.displayRoot).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ') } });
  }
  if ((isCodedError(error, 'PROJECT_ATTACHMENT_UNAVAILABLE') || isCodedError(error, 'PROJECT_ATTACHMENT_CHANGED'))
    && 'displayRoot' in error && typeof error.displayRoot === 'string') throw ErrorRegistry.createError(error.code, { params: {
      source: terminalSafeText(error.displayRoot), ...('sourceScope' in error && typeof error.sourceScope === 'string' && { sourceScope: terminalSafeText(error.sourceScope) }),
    } });
  throw queryFailure(error);
});
const installationProfile = (path: string) => readInstallationProfileFile(path, getConfigFieldDefault('installation').profileMaxBytes);

/** The call's settings the light entry resolved before any host module loaded. */
type CliHostBase = { readonly root: string; readonly locale: Locale; readonly signal: AbortSignal } & Pick<NonNullable<Parameters<typeof runCli>[1]>, 'agentEnvironment'>;

/**
 * COLDSTART: every host operation of the CLI, bound to its composition unit. The entry loads this module only when a command or the terminal
 * runs (`loadHost`), so help, `--version` and an unknown command never evaluate the adapters and engine graph behind these imports.
 */
type SetupExecutionPreview = (root: string, scopeId: string, options: Parameters<typeof configuredPolicyTemplateUpgrade>[2]) => ReturnType<typeof configuredPolicyTemplateUpgrade>;
export function createCliHost(base: CliHostBase, serviceEntry?: string): Parameters<typeof runCli>[1] & { readonly previewSetupExecutionPermission: SetupExecutionPreview } & object {
  const { root, locale, signal } = base, runtime = createConfiguredRuntimeClient(root);
  const narrowDirectory = async (path: string, json = false, language: Locale = locale, setup = false) => {
    if (cliMode(base.agentEnvironment ? { agentEnvironment: base.agentEnvironment } : {}, json).reason !== 'tty') return false;
    // Display only: the attachment adapter pins and rechecks the directory before changing its mode.
    const mode = await lstat(path).then(info => info.mode & 0o7777, () => null);
    const answer = await askCliCard(directoryPermissionCard(path, mode === null ? null : mode.toString(8).padStart(4, '0'), mode === null ? null : (mode & ~0o022).toString(8).padStart(4, '0'), language),
      { locale: language, signal, agentEnvironment: base.agentEnvironment });
    if (setup && answer !== 'yes') {
      const error = ErrorRegistry.createError('PROJECT_ATTACHMENT_DENIED', { locale: language, params: { reason: 'declined', path: terminalSafeText(path) } });
      emit(error.message); throw error;
    }
    return answer === 'yes';
  };
  // Answer 205 + M1 (owner 618/691; reviewer 3859): the host's one person witness for a sign-in, opening a closed mode and confirming a new
  // delivery, adoption, rollback or queue batch: the reserved writers' witness, with the fresh K3 floor read at each check (a failed read is no person).
  const person = (options: { env?: NodeJS.ProcessEnv } = {}) => personWitness(root, options);
  const queueTerminal = configuredTargetQueueTerminal(root, {}, person());
  const delivery = interactiveDeliveryHandlers(async view => askDeliveryConfirmation(view, locale, process.stdin, process.stderr,
    { timeoutMs: (await loadConfig(root)).approvals.sessionTtlMs, signal }), person(), queueTerminal.askDelivery);
  const previewPersonPolicyUpgrade = async (root: string, scopeId: string, input: Parameters<typeof configuredPolicyTemplateUpgrade>[3], options: Parameters<typeof configuredPolicyTemplateUpgrade>[2]) =>
    typed(configuredPolicyTemplateUpgrade(root, scopeId, options, { ...input, mode: 'preview' }, await verifiedFirstPublicationPolicy(root, scopeId, options)));
  const host: Parameters<typeof runCli>[1] & object = { ...base, personWitness: person(), allowAdoptionTarget: (...args) => typed(allowConfiguredAdoptionTarget(...args)), gitDeliveryPermission: (...args) => typed(configuredGitDeliveryPermission(...args)), initialize: composeCore, startRuntimeService: startConfiguredCliRuntimeService,
    walkBeuser: async (...args) => typed((await import('#composition/core/beuser/index.js')).walkConfiguredBeuser(...args)),
    readBeuserReport: async (...args) => typed((await import('#composition/core/beuser/index.js')).readConfiguredBeuserReport(...args)),
    setupBeuser: async (...args) => typed((await import('#composition/core/beuser/index.js')).setupConfiguredBeuser(...args)),
    inspectBeuserMonitor: async options => typed((await import('#composition/core/beuser/index.js')).inspectConfiguredBeuserMonitor(options)),
    // Unmapped on purpose: it reads only the shipped journey files, so a failure is a broken package and stays a crash report.
    listBeuserJourneys: async () => (await import('#composition/core/beuser/index.js')).listConfiguredBeuserJourneys(),
    showAuditCandidate: (root, input, options) => showConfiguredAuditCandidate(root, input, options, inspectRefusalCandidate),
    verifyAudit: verifyConfiguredAudit, listAudit: listConfiguredAudit, rebaselineAudit: rebaselineConfiguredAudit, executeBackup: executeConfiguredBackup, previewIdentityProfile: previewConfiguredIdentityProfile, listIdentityProfiles,
    listIdentityDistributionChoices: listConfiguredIdentityDistributionChoices, previewIdentityDistribution: previewConfiguredIdentityDistribution, applyIdentityDistribution: applyConfiguredIdentityDistribution,
    // SA1: the built-in agent package. The two decisions ask this host's person witness.
    agentPackage: { rights: inspectConfiguredAgentSetupRights, text: (projectRoot, scopeId, options) => readFirstPackageText(projectRoot, scopeId, options), inspect: (projectRoot, scopeId, options) => inspectFirstPackage(projectRoot, scopeId, options),
      trust: (projectRoot, command, options) => trustFirstPackagePublisher(projectRoot, command, options, person(options)),
      install: (projectRoot, command, options) => installFirstPackage(projectRoot, command, options, person(options)) },
    executeHub: (root, request, options, signal) => executeConfiguredHub(root, request, options, {}, signal), prepareDecision: prepareConfiguredDecision, askDecision: askConfiguredDecision, recordDecision: recordConfiguredDecision, outcomeDecision: outcomeConfiguredDecision, inspectDecision: inspectConfiguredDecision, listDecisions: listConfiguredDecisions, prepareAgentUse: prepareConfiguredAgentUse, listAgents: listConfiguredAgents, inspectAgent: inspectConfiguredAgent, listSkills: listConfiguredSkills, inspectSkill: inspectConfiguredSkill, defineAgent: defineConfiguredAgent, defineSkill: defineConfiguredSkill, inspectAgentStats: inspectConfiguredAgentStats, inspectCatalogMonitor: inspectConfiguredCatalogMonitor, inspectCatalogAggregator: inspectConfiguredCatalogAggregator, importSkill: importConfiguredSkill, listSigners: listConfiguredSigners, enrolSigner: enrolConfiguredSigner, addSigner: addConfiguredSigner, revokeSigner: revokeConfiguredSigner, repairSigners: repairConfiguredSigners, listSuggestions: listConfiguredSuggestions, inspectSuggestion: inspectConfiguredSuggestion, changeStanding: changeConfiguredStanding, dismissSuggestion: dismissConfiguredSuggestion, bulkStanding: bulkConfiguredStanding, listRevokedPromotions: listConfiguredRevokedPromotions, draftSuggestion: draftConfiguredSuggestion, defineFromSuggestion: defineConfiguredFromSuggestion,
    listMemory: listConfiguredMemory, searchMemory: searchConfiguredMemory, inspectMemory: inspectConfiguredMemory, proposeMemory: proposeConfiguredMemory, verifyMemory: verifyConfiguredMemory, retireMemory: retireConfiguredMemory, inspectMemoryEvaluators: inspectConfiguredMemoryEvaluators,
    reviewMemory: reviewConfiguredMemory, listMemorySource: listConfiguredMemorySource, purgeMemory: purgeConfiguredMemory, resolveMemoryContest: resolveConfiguredMemoryContest,
    inspectMemoryRollout: inspectConfiguredMemoryRollout,
    countMemoryPurgesPending: countConfiguredMemoryPurgesPending,
    ...queueTerminal,
    deliverWorkspaceIntegration: delivery.deliver,
    adoptWorkspaceIntegration: delivery.adopt, rollbackWorkspaceIntegration: delivery.rollback, rollbackWorkingTreeDelivery: delivery.rollbackFiles, interactiveDelivery: answer => interactiveDeliveryHandlers(answer, person(), queueTerminal.askDelivery), // TESLIM-PENCERESI window answer
    inspectWorkerTranscript: inspectConfiguredWorkerTranscript, executeOperation: executeConfiguredOperation, compensateOperation: compensateConfiguredOperation, inspectOperation: inspectConfiguredOperation, declareOperation: declareConfiguredOperation,
    inspectWorkspaceIntegration: inspectConfiguredWorkspaceIntegration, describeDeliverySummaries: describeConfiguredDeliverySummaries, // TESLIM-KARTI-OZET card summaries
    // OTONOM-TESLIM shadow (B1 store): read only for tickets the service already returned to this person (list/inspect); never on a consent card.
    readAutonomyShadow: async (projectRoot, tickets, options) => readAutonomyShadows((await loadComposedConfig(projectRoot, { ...options, heal: false })).productLayout, tickets),
    checkWorkspaceIntegration: checkConfiguredWorkspaceIntegration, prepareWorkspaceIntegration: prepareConfiguredWorkspaceIntegration,
    prepareWorkspacePatch: prepareConfiguredWorkspacePatch, previewWorkspacePatch: previewConfiguredWorkspacePatch, renderUnifiedDiff: unifiedDiff,
    configChoiceSources: (root, options) => ({ ...configuredConfigChoiceSources(root, options), checkWorkTarget: async workTargets => checkConfiguredWorkTarget(root, workTargets, options,
      await inspectMonitor(root, options).then(openDeliveryRuns, () => [])) }), /* BeUser DR2-05: the open results a work-source move strands */ configApplication: createConfiguredConfigApplication, resolveConfigPrincipal: resolveConfiguredConfigPrincipal,
    // PV: only policy facts reach the provider card; the config writer stays in composition.
    inspectDelegationPermission: async (root, scopeId, options) => {
      const app = createConfiguredConfigApplication(root, options), principal = await resolveConfiguredConfigPrincipal(root, scopeId, options), keyPath = 'provider_invocation_profiles';
      const [global, project] = await Promise.all([app.inspectValue({ keyPath, layer: 'global' }), app.inspectValue({ keyPath, layer: 'project' })]);
      const layers: ('global' | 'project')[] = global.value !== undefined ? project.value !== undefined ? ['global', 'project'] : ['global'] : ['project'];
      const permissions = await app.permissions({ principal, scopeId, keys: [keyPath], layers });
      return permissions === null ? null : { layers, decisions: permissions.map(({ layer, decision, ruleId }) => ({ layer, decision, ruleId })) };
    },
    listRefusedRequests: (root, scopeId, limit, options) => inspectConfiguredRefusedRequests(root, scopeId, limit, options), // BeUser D-08
    changeDeliveryDismissal: changeConfiguredDeliveryDismissal, // BeUser M-33
    withdrawWorkPermit: (root, input, options) => withdrawConfiguredWorkPermit(root, input, options, person()), // owner 373
    startPermit: { status: inspectConfiguredStartPermit, serviceBuild: inspectRuntimeServiceBuild, preview: (root, input, options) => previewConfiguredStartPermit(root, input, options, person()), // owner 375
      draw: (root, input, options) => drawConfiguredStartPermit(root, input, options, person()), withdraw: (root, input, options) => withdrawConfiguredStartPermit(root, input, options, person()) },
    openConfigPanel: openConfigWindow, // C-SETUP: `deckent config` on a terminal = the `/config` window (lazy view)
    inspectToolchainRefresh, inspectToolchainImagePins: inspectConfiguredToolchainImagePins,
    inspectWorkers: inspectConfiguredWorkers, inspectMonitor, inspectStatusRuns, inspectToolchainCurrency: (projectRoot, options) => inspectConfiguredToolchainCurrency(projectRoot, options), inspectSurfaceAccess, inspectSurfaceRunIds, followSurfaceEvents: followLedgerSurface,
    reconnectChat: (root, options, signal, requested) => reconnectConfiguredChat(root, options, signal, requested, serviceEntry),
    scorecards: configuredScorecards({ describe: (root, options) => createConfiguredRuntimeClient(root, options).describeService(), manager: managerRunning, // SA1 `agents setup`: the same describe, manager check and restart as `runtime restart`
      imageBuildRunning: async (root, options) => ['requested', 'waiting-docker', 'acquiring'].includes((await inspectConfiguredWorkerImage(root, options).catch(() => null))?.phase ?? ''),
      restart: (root, options, inspected) => restartConfiguredRuntimeService(root, options, undefined, serviceEntry, undefined, inspected) }),
    ensureRuntimeService: (projectRoot, options) => ensureConfiguredRuntimeService(projectRoot, options, undefined, serviceEntry, undefined, true, 'named'),
    restartRuntimeService: (projectRoot, options, inspected, onTurnWait) => restartConfiguredRuntimeService(projectRoot, options, undefined, serviceEntry, undefined, inspected, onTurnWait), runningImageBuild: async (projectRoot, options) => ['requested', 'waiting-docker', 'acquiring'].includes((await inspectConfiguredWorkerImage(projectRoot, options).catch(() => null))?.phase ?? ''), localRunOffer: configuredLocalRunOffer, workingTreeChanges: (projectRoot, options) => workingTreeChanges(projectRoot, options.env ?? process.env),
    openProjectInstructions: configuredProjectInstructions, inspectLegacyProjectInstructions,
    openTerminalHistory: (projectRoot, options) => openConfiguredTerminalHistory(projectRoot, options),
    openTerminalSessions: (projectRoot, options, folder) => openConfiguredTerminalSessions(projectRoot, options, folder), externalEditor: openExternalEditor({ env: process.env }),
    selfSourceProject: isSelfSourceProject,
    ensureTerminalIdentity: (projectRoot, scopeId, options, onSourceRepair) => typed(ensureConfiguredTerminalIdentity(projectRoot, scopeId, options, onSourceRepair)),
    preflightTerminalIdentity: (projectRoot, options) => typed(preflightConfiguredTerminalIdentity(projectRoot, options)),
    preflightRunControl: (projectRoot, scopeId, options) => typed(preflightConfiguredRunControl(projectRoot, scopeId, options)),
    resolveInstallationIdentity: (root, choice, options) => typed(resolveConfiguredInstallationIdentity(root, choice, options)),
    loadInstallationIdentity: (root, options) => typed(loadConfiguredInstallationIdentity(root, options)), loadProjectIdentity: (root, options) => typed(loadConfiguredProjectIdentity(root, options)),
    stopRuntimeService: (projectRoot, options, reason, inspected) => stopConfiguredRuntimeService(projectRoot, options, reason, undefined, inspected), inspectBackupSets: inspectConfiguredBackupSets, inspectAdminPaths: inspectConfiguredAdminPaths,
    readInferenceMetrics: (projectRoot, input, options) => readConfiguredInferenceMetrics(projectRoot, input, options),
    updateToolchains: (projectRoot, input, options) => updateConfiguredToolchains(projectRoot, input, options),
    runMcpCommand: runConfiguredMcpCommand,
    inspectSecretStore: inspectConfiguredSecretStore, listSecretNames: listConfiguredSecretNames, inspectRecoveryFiles: inspectConfiguredRecoveryFiles, inspectRecoveryMode: inspectConfiguredRecoveryMode,
    inspectInstallationBinding: inspectConfiguredInstallationBinding,
    inspectInstallationStartability, inspectShellRealm: inspectConfiguredShellRealm, // REALM-NOTICE: doctor's selected shell realm and every provider passed over.
    // While a required backup holds the upgrade, a service started here would make that backup with the earlier passphrase before the new one is typed.
    reviewStore, prepareMainSecret: async (root, scopeId, options) => await heldByRequiredBackup(root, options) ? prepareProviderSecret(root, scopeId, options)
      : withConfiguredRuntimeService(root, options, () => prepareProviderSecret(root, scopeId, options), () => ensureConfiguredRuntimeService(root, options, undefined, serviceEntry)), connectProviderSecret: connectProvider,
    setSecret: setConfiguredSecret, admitSecretSet: admitConfiguredSecretSet,
    /* T4 PROVIDER-CONNECT: the /provider kinds (adapter data) and the free check, run in this terminal process with the key the person typed; the key then goes only to `setSecret` above (runtime service, audited by name). No environment variable, file or worker sees it. */ providerConnect: { kinds: PROVIDER_CONNECT_KINDS.map(kind => ({ id: kind.id, labelKey: kind.labelKey, available: kind.available, endpointDefault: kind.endpoint.default,
      endpointEditable: kind.endpoint.editable, keyRequired: kind.key?.required ?? false, secretName: kind.key?.secretName ?? null, probePath: kind.probe?.path ?? null,
      endpointChoices: kind.endpoint.choices, catalogProviderId: kind.connect?.seed ?? (kind.connect?.adapter === SIWC_INFERENCE.adapter.id ? providerDiscoveryChannel(kind, null) : null), connectFamily: providerConnectFamily(kind), seeded: Boolean(kind.connect?.seed),
      priceRequired: kind.connect?.priceRequired ?? false, billing: kind.billing, presentation: kind.presentation, ...(kind.connect ? { pull: kind.connect.pull } : {}),
      // PV: a CLI subscription that signs in with its own CLI and runs only inside the isolation realm (registry data).
      terminalTextChat: kind.connect?.terminalTextChat === true,
      headlessLogin: providerHeadlessLogin(kind) })),
    /* PV 2a/3: the isolation check before a row is offered, the Brain's own login dir before the sign-in, and the sign-in itself (the existing
       `models login` path: person check, realm seal, registry argv and time bound; the window owns the terminal hand-over around it). */
    loginMethods: connection => {
      const family = PROVIDER_CONNECT_KINDS.find(kind => kind.id === connection)?.connect?.protocolFamily;
      return family ? nativeCliAgent(family)?.agent.loginMethods.map(row => row.method) ?? [] : [];
    },
    isolationRefusal: options => headlessIsolationRefusal(options), loginDir: (connection, options) => headlessLoginDir(connection, options, person(options), 'show'), loginProgram: headlessLoginProgram,
    login: (command, options) => loginConfiguredHeadless(command, options, async () => true, person(options)),
    endpoint: providerEndpoint, probe: async (input, signal) => { const result = await probeProviderConnection(input, signal ? { signal } : {});
      if (result.cause) await recordConfiguredProviderFailure(base.root, 'provider-probe', { code: 'PROVIDER_PROBE_REFUSED', cause: result.cause, status: result.httpStatus }); return result; },
    legacyKeys: PROVIDER_CONNECT_LEGACY_KEYS,
    /* T4-B: the per-connection key name (the generic row derives it from the host) and a seeded kind's models (exact ids from its packaged seed). */ secretName: (id, endpoint) => { const kind = providerConnectKind(id); if (!kind) return null; const base = endpoint === null ? null : providerEndpoint(endpoint);
      return providerConnectSecretName(kind, base?.ok ? base.base : null); },
    discoverModels: listConfiguredConnectionModels, workspaces: listConfiguredConnectionWorkspaces,
    seedModels: async id => { const kind = providerConnectKind(id), seed = kind?.connect?.seed; if (!kind || !seed) return [];
      return (await readProviderConnectSeed(seed)).providers.flatMap(provider => provider.models.map(model => ({ nativeId: model.nativeId,
        displayName: (model as { displayName?: string }).displayName ?? model.nativeId, priced: providerConnectModelPriced(kind, model.nativeId) }))); } },
    deleteSecret: (projectRoot, input, options) => createConfiguredRuntimeClient(projectRoot, options).deleteSecret(input),
    // PRE-8 v2: the inventory, grants, project-vault changes and the handover run in this process at the person's witnessed terminal (no protocol op).
    inspectSecretInventory: (projectRoot, input, options) => typed(inspectConfiguredSecretInventory(projectRoot, input.scopeId, input.all, options)),
    inspectSecretTarget: inspectSecretProjectTarget,
    changeSecretGrant: (projectRoot, input, options) => typed(changeProjectSecretGrant(projectRoot, input.scopeId, input.name, input.action, 'admin', options, undefined, input.target)),
    setProjectSecret: (projectRoot, input, options) => typed(setProjectSecret(projectRoot, input.scopeId, input.name, input.value, options)),
    handOverSecrets: (projectRoot, input, options) => typed(handOverProjectSecrets(projectRoot, input.scopeId, options, undefined, input.target)),
    listSecretStores: listConfiguredSecretStores,
    switchSecretStore: switchConfiguredSecretStore,
    // alpha.53 F1: the worker instruction file's trust, in this process at the person's witnessed terminal (no protocol op).
    inspectWorkerInstructions: (projectRoot, options) => typed(inspectConfiguredWorkerInstructions(projectRoot, options)),
    changeWorkerInstructionTrust: (projectRoot, input, options) => typed(changeConfiguredWorkerInstructionTrust(projectRoot, input, options)),
    changeCodingAllowance: (root, request, options, confirm) => typed(changeConfiguredPackageAllowance(root, request, options, confirm)),
    inspectCodingDependencies: (projectRoot, scopeId, options, runId) => typed(inspectConfiguredNativeInputs(projectRoot, scopeId, options, runId)),
    produceCodingDependencies: (projectRoot, scopeId, options, cache) => typed(produceConfiguredNativeInputs(projectRoot, scopeId, options, cache)),
    openModelInspection: openConfiguredModelInspection,
    inspectDeclaredModels, inspectModelBinding, inspectPermitCoverage: inspectConfiguredPermitCoverage, inspectWorkerKinds: inspectConfiguredWorkerKinds, inspectWorkerReadiness: inspectConfiguredWorkerReadiness, prepareCodingProfile: prepareNativeCodingProfile, configureCodingTemplate: configureNativeCodingTemplate, approveVerificationInput: approveConfiguredVerificationInput, hasInstalledSubscriptionWorkerCli, workerCliOf: family => nativeCliAgent(family)?.id ?? null, initializeNativeCodingRegistry: (root, input, options) => typed(initializeNativeCodingRegistry(root, input, options)), addCodingProfile: addNativeCodingProfile,
    clearSessionStanding: input => runtime.clearSessionStanding(input), renewApproval: input => runtime.renewApproval(input), listApprovals: input => runtime.listApprovals(input), inspectApproval: input => runtime.inspectApproval(input), decideApproval: input => runtime.decideApproval(input),
    invokeModel: invokeRuntimeModel,
    planRun: planRuntimeRun,
    describeTerminalChatPlan: (root, options, scopeId) => describeTerminalChat(root, options, undefined, undefined, scopeId),
    completeTerminalChat: (projectRoot, input, options, signal) => completeTerminalChatTurn({ projectRoot, ...input, options, ...(signal ? { signal } : {}) },
      { invoke: invokeRuntimeModel, inspect: inspectRuntimeModelInvocation, cancel: cancelRuntimeModelInvocation }),
    // PRE-8 first-use card (lead fan-in): the card is UX; the grant is the governed `secret grant` (secret/set cell, terminal witness, sealed decision).
    secretGrantCard: { offer: terminalSecretGrantOffer, target: inspectSecretProjectTarget, grant: (root, scopeId, name, opts, target) => changeProjectSecretGrant(root, scopeId, name, 'grant', 'card', opts, undefined, target).then(() => {}),
      check: (root, scopeId, name, opts) => typed(assertConfiguredProjectCredential(root, scopeId, name, opts)) },
    streamTerminalChat: (projectRoot, input, options, signal) => streamTerminalAgentTurn({ projectRoot, ...input, options, ...(signal ? { signal } : {}) },
      { chatTurn: runRuntimeChatTurn, supportsCardWindows: async (root, options) => await inspectRuntimeServiceBuild(root, options) === 'same', cancelChatTurn: cancelRuntimeChatTurn, preflight: assertTerminalChatReady, toolClass: builtinAgentToolClass,
        // v30: Ctrl+Enter's line for the running turn (owner S5) and the typed MCP notices in this terminal's language (tema L6).
        steerChatTurn: steerRuntimeChatTurn, describeNotice: notice => renderMcpStartNotice(notice, locale),
        // PRE-8 v2: the provider credential decision before the turn binds (no value read); SECRET_GRANT_REQUIRED opens the first-use card.
        credential: (root, opts, reference, scope) => typed(assertConfiguredTerminalCredential(root, reference, scope, opts)),
        settledUsage: async (root, command, round, options) => {
          const reference = command.reference ?? (await describeTerminalChat(root, options)).reference;
          return settledProviderCacheUsage((reference ? await inspectConfiguredModelInvocationCommand(root, { schemaVersion: 1, scopeId: command.scopeId,
            commandId: chatTurnRoundCommandId(command.scopeId, command.turnId, round), reference }, options) : null)?.spending ?? null);
        } }),
    findTerminalMentions: (projectRoot, input, options, signal) => findTerminalMentions({ projectRoot, ...input, options, ...(signal ? { signal } : {}) },
      { find: findRuntimeWorkspaceFiles, attach: attachRuntimeWorkspaceFile }),
    attachTerminalMentions: (projectRoot, input, options, signal) => attachTerminalMentions({ projectRoot, ...input, options, ...(signal ? { signal } : {}) },
      { find: findRuntimeWorkspaceFiles, attach: attachRuntimeWorkspaceFile }),
    openOwnPermissionMode: (projectRoot, input, options) => openOwnPermissionMode(projectRoot, input, options, undefined, person(options)),
    inspectPermissionMode: (projectRoot, input, options, signal) => createConfiguredRuntimeClient(projectRoot, options).inspectPermissionMode(input, signal),
    setPermissionMode: (projectRoot, input, options) => createConfiguredRuntimeClient(projectRoot, options).setPermissionMode(input), attestPerson: async (projectRoot, options) => personWitness(projectRoot, options, { pid: process.pid, uid: process.getuid?.() ?? -1, isConnectionActive: () => true, processStart: (await captureLocalInteractiveTerminal())?.processStart ?? '' }).attest(), // this process's launch environment, as the service reads a peer's (no terminal: no match, refused)
    inspectScratch: (projectRoot, input, options, signal) => createConfiguredRuntimeClient(projectRoot, options).inspectScratch(input, signal),
    clearScratch: (projectRoot, input, options) => createConfiguredRuntimeClient(projectRoot, options).clearScratch(input),
    inspectModelInvocation: inspectRuntimeModelInvocation, purgeModelInvocationContent: purgeRuntimeModelInvocationContent,
    cancelModelInvocation: cancelRuntimeModelInvocation, inspectProviderSpendAccount: inspectRuntimeProviderSpendAccount, auditProviderSpendAccount: auditRuntimeProviderSpendAccount, manageProviderSpend: manageRuntimeProviderSpend,
    admitModelActivation: admitConfiguredModelActivation, inspectModelActivation: inspectConfiguredModelActivation, applyModelCatalog: applyConfiguredModelCatalog, inspectModelCatalog: inspectConfiguredModelCatalog,
    siwc: { connection: PROVIDER_CONNECT_KINDS.find(row => row.connect?.adapter === SIWC_INFERENCE.adapter.id)!.id, usageUrl: SIWC_USAGE_SUMMARY.manageUrl, execute: executeConfiguredSiwc },
    inspectSiwcConnections: inspectConfiguredSiwcConnections,
    inspectBrainModels: inspectConfiguredBrainModels, // R9b: /model marks the Brain's models
    inspectAttachmentFolders: async (root, options) => {
      const readOptions = { ...options, heal: false }, config = await loadComposedConfig(root, readOptions);
      const record = await configuredAttachmentStore(config, readOptions).registration();
      if (record?.schemaVersion !== 3 || !record.lineage || record.source.projectRoot !== config.projectRoot) return null;
      const observations = [];
      for (const entry of record.entries) observations.push(entry.state !== 'active' ? null : await (async () => {
        const location = await captureAttachmentLocation(entry.attachment.location.canonicalRoot);
        if (!('filesystemIdentity' in entry.attachment.location)) return location;
        const identity = await inspectFilesystemIdentity(location.canonicalRoot, location);
        return { ...location, filesystemIdentity: identity.status === 'available' ? identity.identity : null };
      })().catch(() => null));
      return { record, projectRoot: config.projectRoot, observations };
    },
    inspectNativePlugins: async (root, scopeId, limits, options) => {
      const context = await loadConfiguredScopeContext(root, scopeId, options, 'read');
      return new ModelInvocationInspectionApplication(verifiedPrincipal(context.principal), new ModelInvocationPolicyAuthorization(contextPolicySource(context)),
        async () => openSqliteModelInvocationReader(await context.path(), { busyTimeoutMs: context.config.storage.sqlite.busyTimeoutMs })).inspectNativePlugins(scopeId, limits);
    },
    inspectModelRoles: inspectConfiguredModelRoles, readHeadlessLogins: readConfiguredHeadlessLogins, loginHeadless: (command, options, confirm, onWait) => loginConfiguredHeadless(command, options, confirm, person(options), onWait), assignModelRole: (projectRoot, command, options) => assignConfiguredModelRole(projectRoot, command, options), // M2 typed role admission
    planProfileCache: planConfiguredProfileCache, // CACHE-SLICE1: the governed 5-minute cache migration offered in `/model` and `/provider`.
    inspectModelReadiness: inspectConfiguredModelReadiness, prepareModelSwitch: prepareConfiguredModelSwitch, inspectInvocableModels: inspectConfiguredInvocableModels, inspectSubscriptionReadiness: inspectConfiguredNativeChat, // R8e: the seal a guarded turn wrote
    planProfileProtocol: planConfiguredProfileProtocol, openProviderWorkspaces: openConfiguredProviderWorkspaces,
    // T4-B models.connect: the secret store is read for names only (the key's presence), the service describe for the restart state.
    connectModel: (projectRoot, command, options) => connectConfiguredModel(projectRoot, command, options, { listSecretNames: listConfiguredSecretNames,
      describeService: (describeRoot, describeOptions) => createConfiguredRuntimeClient(describeRoot, describeOptions).describeService() }),
    releaseQuota: releaseConfiguredQuota, applyPoolCapacity: applyConfiguredPoolCapacity, inspectPoolCapacity: inspectConfiguredPoolCapacity, applyRunLifecycle: applyConfiguredRunLifecycle, applyPersonRunLifecycle: applyConfiguredPersonRunLifecycle, applyPoolHold: applyConfiguredPoolHold, inspectPoolHold: inspectConfiguredPoolHold, // K5 typed pool hold (local, ledger-read by the service)
    previewUninstall: (root, query, options) => typed(previewConfiguredUninstall(root, query, options)),
    applyUninstall: (root, input, interaction, options, signal) => typed(applyConfiguredUninstall(root, input, interaction, options, signal)),
    previewInstallation: (projectRoot, input) => typed(installationProfile(input.profilePath).then(profile => previewSuppliedInstallation(projectRoot, profile,
      { allowShutdown: input.allowShutdown }))),
    inspectInstallation: (projectRoot, input) => typed(installationProfile(input.profilePath).then(profile => inspectSuppliedInstallation(projectRoot, profile,
      { allowShutdown: input.allowShutdown, dockerExecutable: input.dockerExecutable }))),
    applyInstallation: (projectRoot, input) => typed(installationProfile(input.profilePath).then(profile => applySuppliedInstallation(projectRoot, profile,
      { allowShutdown: input.allowShutdown, dockerExecutable: input.dockerExecutable, proposalDigest: input.proposalDigest, acceptCustom: input.acceptCustom }))),
    resumeInstallation: (projectRoot, input) => typed(resumeInstallation(projectRoot, input)),
    checkRelocationScope: (root, scope, options) => typed(configuredProjectAttachment(root, withoutSecrets(options)).then(app => app.checkRelocationScope(scope))),
    projectAttachment: (root, input, options, interaction) => typed(executeConfiguredProjectAttachment(root, input, options, path => narrowDirectory(path, interaction?.json))),
    inspectRestoredInstallation: (root, options) => typed(inspectRestoredInstallation(root, options)),
    previewPolicyTemplateInstallation: (projectRoot, scopeId) => typed(previewPolicyTemplateInstallation(projectRoot, scopeId)),
    applyPolicyTemplateInstallation: (projectRoot, scopeId, interaction) => typed(applyPolicyTemplateInstallationWithSecretDefault(projectRoot, scopeId, {}, path => narrowDirectory(path, interaction?.json))),
    openOwnerBaselineInstallation: (projectRoot, scopeId, input) => typed(openOwnerBaselineInstallation(projectRoot, scopeId, input)),
    openPermissionModesInstallation: (projectRoot, scopeId, input) => typed(openPermissionModesInstallation(projectRoot, scopeId, input)),
    upgradePolicyTemplateInstallation: (projectRoot, scopeId, apply, expect, named, options = {}, baselineOnly = false) => typed(upgradePolicyTemplateInstallation(projectRoot, scopeId, apply, expect, options, process.getuid?.(), named, baselineOnly ? undefined : person(options), baselineOnly)),
    installConfiguredExecutionPool: (projectRoot, scopeId, apply) => typed(installConfiguredExecutionPool(projectRoot, scopeId, apply)),
    inspectOwnerBaseline: (root, scopeId, options) => typed(inspectOwnerBaselineInstallation(root, scopeId, options)),
    inspectPolicyTemplate: (projectRoot, options) => inspectPolicyTemplate(projectRoot, options), inspectAnchoredPolicyTemplate,
    assessModelInvocationDelivery: (projectRoot, options) => assessConfiguredModelInvocationDelivery(projectRoot, options),
    listStandingGrants: listConfiguredStandingGrants, listAllStandingGrants: listConfiguredAllStandingGrants, revokeStandingGrant: revokeConfiguredStandingGrant,
    isPolicyAdministrator: async (root, scopeId, options) => {
      const { document, principal } = await loadConfiguredScopeAuthority(root, scopeId, options);
      return isPackageScopeAdministrator(document, scopeId, principal);
    },
    inspectExecutionPermission: inspectConfiguredExecutionPermission, inspectRequesterExecution: inspectConfiguredRequesterExecution, inspectServiceBuild: inspectRuntimeServiceBuild, inspectPolicyAdministration: inspectConfiguredPolicyAdministration,
    previewPersonPolicyUpgrade,
    upgradePolicyTemplate: (root, scopeId, input, options, reviewedRules) => typed(reviewedRules === undefined
      ? configuredPolicyTemplateUpgrade(root, scopeId, options, input)
      : applyReviewedPolicyTemplateUpgrade(root, scopeId, options, input, reviewedRules)),
    delegations: { inspect: inspectConfiguredDecisionDelegations, change: changeConfiguredDecisionDelegation },
    // alpha.56: lost-worker recovery cards, in this process at the person's witnessed terminal (no protocol op); the rollout read for doctor too.
    inspectRecoveryRollout: inspectConfiguredRecoveryRollout, recovery: { inspectRollout: inspectConfiguredRecoveryRollout, inspectPolicy: inspectConfiguredRecoveryPolicy,
      changePolicy: changeConfiguredRecoveryPolicy, reviewPending: (projectRoot, input, options) => configuredRecoveryReview(projectRoot, input.scopeId, options, (review, person) => review.pending(input, person)),
      reviewAnswer: (projectRoot, input, options) => configuredRecoveryReview(projectRoot, input.scopeId, options, (review, person) => review.answer(input, person)) },
    mcpCapabilities: { listMcpCapabilityScopes: listConfiguredMcpCapabilityScopes, inspectMcpCapabilities: inspectConfiguredMcpCapabilities, changeMcpCapabilities: changeConfiguredMcpCapabilities },
    checkGlobalFolder: checkConfiguredGlobalFolder,
    describeRuntimeService: (projectRoot, options, versions: 'window' | 'current' | 'named' = 'window') => createConfiguredRuntimeClient(projectRoot, options).describeService(undefined, versions), runtimeServiceManager: managerRunning,
    shutdownRuntimeService: (_root, command, options) => createConfiguredRuntimeClient(_root, options).shutdownService(command),
    inspectInventory: (_root, input) => runtime.inspectInventory(input),
    // Task answers read and write in-process against the same configured ledger.
    inspectRun: (root, input, options, answerTaskId) => answerTaskId === undefined
      ? runtime.inspectRun(input) : inspectConfiguredRunAnswer(root, input, options, answerTaskId),
    readDeliveryRuns: readConfiguredDeliveryRuns,
    inspectRunControl: (root, input, options, _answerTaskId, binding) => inspectConfiguredRunControl(root, input, options, binding),
    deliverRunCancellation: (_root, input) => runtime.deliverRunCancellation(input),
    reserveRunTasks: (_root, input) => runtime.reserveRunTasks(input),
    proposeRun: (_root, input) => runtime.proposeRun(input), inspectRunProposal: (_root, input) => runtime.inspectRunProposal(input),
    createRun: (root, input, options) => withConfiguredRuntimeService(root, options, () => runtime.createRun(input), () => ensureConfiguredRuntimeService(root, options, undefined, serviceEntry),
      input.scopeId),
    createDeliveryRun: createConfiguredDeliveryRun,
    executeTask: (_root, input) => runtime.executeTask(input), evaluateTask: (_root, input) => runtime.evaluateTask(input),
  };
  const previewSetupExecutionPermission = async (root: string, scopeId: string, options: Parameters<typeof configuredPolicyTemplateUpgrade>[2]) => previewPersonPolicyUpgrade(root, scopeId,
    { mode: 'preview', only: 'ai-execution', reason: t('cli.policy.upgrade.reason', {}, locale) }, options);
  return { ...host, previewSetupExecutionPermission, ...configuredSetup(host, undefined, (path, language) => narrowDirectory(path, false, language, true)) }; // I-S3: bare `deckent init`
}
