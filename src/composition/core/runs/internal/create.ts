import { workSecretContext } from '#composition/core/secrets/index.js';
import { isDeepStrictEqual } from 'node:util';
import { resolve } from 'node:path';
import { assertWorkGraph, validateInstalledCriterion } from '#capabilities/index.js';
import { getConfigKnownSecrets, sha256, ErrorRegistry, prepareProductDirectory, type ConfigLoadOptions } from '#platform/index.js';
import { isNativeCliWorkerProfile, bindSiwcWorker, nativeWorkerEffortCapability, bindNativeWorkerEffort, assertNativeWorkerBinding, compileNativeCodingWorkInput, isNativeCodingTemplate, nativeCodingRefusalCode, openSqliteInventoryReader, openSqliteModelCatalogReader, GitIntegrationDelivery, GitRunWorkspaceProvider, GitWorkspaceBroker, resolveGitWorkTarget, selectWorkTarget, nativeDockerSubscriptionRefusal } from '#adapters/index.js';
import { recordedCliWarnings, deliveryVerificationGraph, deliveryVerificationPlan, verifiedPrincipal, runAdmissionStorePerCall, createRunAdmissionContext, RunAdmissionApplication, runAdmissionSchema, runDeliveryAdmissionSchema, executionResourceAuthorization, authorizeWorkTargetUse,
  assertDockerResourceCeiling, DispatchPolicyAuthorization, pinRunToDelivery, type WorkerAdmissionWarning, type RunAdmission, type RunDeliveryAdmission, type RunWorkspaceCustody } from '#engine/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { openConfiguredLedger, loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { isToolchainRefreshInProgress } from '#composition/core/toolchains/index.js';
import { runProgressionSession, beginRunSession, type RunSessionPin } from '#engine/index.js';
import { withRunCreationAuthority } from './authority.js';
import { readWorkerInstructions } from './worker-instructions.js';
import { prepareMemoryContext } from './memory-context.js';
import { configuredAgentSelection, type TaskAgentUse } from '#composition/core/agent-catalog/index.js';
import { configuredSiwcWorkerConnections } from '#composition/core/siwc/index.js';
import { executionTask, executionTaskSilenceDeadline } from '#adapters/index.js';
import { nativeWorkerAdmission, workerVersions } from './native-worker.js';
import { nativeInputAdmission } from './native-inputs.js';
type ScopeContext = Awaited<ReturnType<typeof loadConfiguredScopeContext>>;
export async function withConfiguredRunAdmission<T>(projectRoot: string, context: ScopeContext, options: ConfigLoadOptions,
  work: (app: RunAdmissionApplication, authority: import('#engine/index.js').RunCreationAuthority, warnings: (run: Pick<import('#engine/index.js').RunView, 'tasks'>) => readonly WorkerAdmissionWarning[], agents: ReturnType<typeof configuredAgentSelection>, versions: ReturnType<typeof workerVersions>, known: ReturnType<typeof getConfigKnownSecrets>) => Promise<T>,
  validateProfile?: (profile: import('#domain/index.js').ExecutionProfileDefinition) => undefined,
  agentUses: readonly TaskAgentUse[] = [], verificationFor?: string) {
  context = await workSecretContext(context, options);
  const session = runProgressionSession(), versions = workerVersions(projectRoot, options); let sessionPin: RunSessionPin | undefined;
  let warnings: readonly WorkerAdmissionWarning[] = [], compiled = false;
  const { config, layout, document, principal, path } = context, instructions = await readWorkerInstructions(projectRoot, config, options);
  const siwc = await configuredSiwcWorkerConnections(projectRoot, context, options), [scopeId] = principal.scopeIds; // U9-7 producer facts (none while held)
  const store = runAdmissionStorePerCall({ reader: async () => openSqliteInventoryReader(await path(), { busyTimeoutMs: config.storage.sqlite.busyTimeoutMs }),
    writer: async () => openConfiguredLedger({ config, path: () => path() }, { migration: 'forbid' }) });
  return withRunCreationAuthority(context, async (authority, sealing) => {
  const memory = prepareMemoryContext(context, sealing), agents = configuredAgentSelection(path, config.storage.sqlite, sealing.integrity, agentUses); // S4B-5 memory, K8 exact work selection
  const app = new RunAdmissionApplication(store, verifiedPrincipal(principal), authority,
    executionResourceAuthorization({ async load() { return document; } }, selectWorkTarget(config.execution)?.id ?? null),
    { ...memory.wrap(createRunAdmissionContext(config, layout.revision, { ...(verificationFor ? { verificationFor } : {}), catalog: async () => openSqliteModelCatalogReader(await path(), { busyTimeoutMs: config.storage.sqlite.busyTimeoutMs }),
      versions, refreshing: () => isToolchainRefreshInProgress(projectRoot, options), now: Date.now, warnings: value => { warnings = value; }, silenceDeadline: executionTaskSilenceDeadline, agents, explicitAgent: agentUses.length > 0,
      validation: { profile(value) {
        if (value.adapter.id === 'beuser' && validateProfile) return validateProfile(value);
        try { assertNativeWorkerBinding(value); } catch { throw ErrorRegistry.createError('WORKER_MODEL_BINDING_MISMATCH'); }
        let task;
        try { task = executionTask(value); } catch { throw ErrorRegistry.createError('EXECUTION_PROFILE_INVALID'); }
        // Owner 2026-11-08: an existing Claude Docker template (compiled here) or prepared profile is refused at admission, typed with the tokenless next step;
        // (lead) a relayed local login is used only by its owner and the owner's delegated classes.
        const subscription = isNativeCliWorkerProfile(value) || task.siwcWorker ? undefined : task.nativeSubscription, refusal = subscription && nativeDockerSubscriptionRefusal(subscription.provider, principal);
        if (refusal) throw ErrorRegistry.createError(refusal);
        if (config.execution?.docker) assertDockerResourceCeiling(task.options, config.execution.docker); return undefined;
      }, criterion(evaluator, criterion) { try { return validateInstalledCriterion(evaluator, criterion); } catch { throw ErrorRegistry.createError('TASK_EVALUATOR_INVALID'); } }, isTemplate: isNativeCodingTemplate },
      compiler: { capability(value) { try { return nativeWorkerEffortCapability(value); } catch (error) { throw ErrorRegistry.createError(nativeCodingRefusalCode(error)); } },
        bind(value, selection, evidence) { try { return bindNativeWorkerEffort(value, selection, evidence); } catch { throw ErrorRegistry.createError('WORKER_MODEL_BINDING_MISMATCH'); } },
        compile(template, input, selection, evidence, task) { compiled = true; if (instructions.oversize) throw ErrorRegistry.createError('WORKER_INSTRUCTIONS_TOO_LARGE');
          return memory.compile(task?.taskId, extra => { try {
            const profile = compileNativeCodingWorkInput(template, input, selection, evidence, [...instructions.parts, ...extra], task?.agent);
            return isNativeCliWorkerProfile(profile) ? profile : bindSiwcWorker(profile, siwc, scopeId ?? '');
          } catch (error) { throw ErrorRegistry.createError(nativeCodingRefusalCode(error)); } }); } } })),
      ...nativeWorkerAdmission(projectRoot, scopeId ?? '', options),
      inputs: nativeInputAdmission(projectRoot, context, options),
      ...(session ? { session: async (command: import('#engine/index.js').BoundRunAdmission) => {
        sessionPin = await beginRunSession(session, { ledger: sha256(await path()), companyId: config.company.id, scopeId: command.scopeId,
          runId: command.runId, commandId: command.commandId, actor: { id: principal.id, issuer: principal.issuer, subject: principal.subject } }, principal);
        const pin = sessionPin;
        if (!pin) return { committed() {}, async finish() {} };
        return { committed(receipt: import('#engine/index.js').RunReceipt, commit: 'fresh' | 'replay') { if (commit === 'fresh') session.admission(pin, receipt.snapshot, principal, command.commandId); }, finish: () => session.finish(pin) };
      } } : {}) });
  // A withheld snapshot is reported only when this admission compiled a worker prompt; a replay or a template-free Run says nothing.
  return work(app, authority, run => [...(compiled && instructions.withheld ? [instructions.withheld] : []), ...warnings,
    ...recordedCliWarnings(run.tasks.map(task => task.taskBrief?.workerCli)), ...memory.warnings()], agents, versions, getConfigKnownSecrets(config));
  }, record => { if (sessionPin) session?.[record.status === 'decided' ? 'decision' : 'request'](sessionPin, record); }); // decided at once = a start inside a standing limit (owner 375)
}
// Check before first-use registration with the same authenticated configuration the authority will use.
export const loadRunAdmissionContext = (root: string, command: Pick<RunAdmission, 'scopeId' | 'graph'>, options: ConfigLoadOptions) =>
  loadConfiguredScopeContext(root, command.scopeId, options, 'write', undefined, undefined, 'create',
    config => assertWorkGraph(command.graph, getConfigKnownSecrets(config)));
async function admitConfiguredRun(projectRoot: string, command: RunAdmission, options: ConfigLoadOptions,
  pin?: (context: ScopeContext, replay: boolean) => Promise<RunWorkspaceCustody>, deliveryCommandId?: string) {
  const context = await loadRunAdmissionContext(projectRoot, command, options);
  // Only a delivery-pinned, exact check gets the display link. Ordinary graphs can also have a task called "verify".
  const plan = deliveryCommandId && !command.branch && deliveryVerificationPlan(context.config);
  const check = plan && !plan.needsApproval ? runAdmissionSchema.shape.graph.safeParse(deliveryVerificationGraph(context.config)).data : undefined;
  const verificationFor = check && isDeepStrictEqual(command.graph, check) ? deliveryCommandId : undefined;
  return withConfiguredRunAdmission(projectRoot, context, options, async (app, _authority, warnings) => {
    const admission = await app.create(command, undefined, pin ? replay => pin(context, replay) : undefined);
    return Object.freeze({ schemaVersion: 1 as const, layout: context.layout, admission, warnings: warnings(admission.run) });
  }, undefined, [], verificationFor);
}
export async function createConfiguredRun(projectRoot: string, input: RunAdmission, options: ConfigLoadOptions & { signal?: AbortSignal } = {}) {
  try { return await admitConfiguredRun(projectRoot, runAdmissionSchema.parse(input), options); }
  catch (error) { throw queryFailure(error); }
}
export async function createConfiguredDeliveryRun(projectRoot: string, input: RunDeliveryAdmission, options: ConfigLoadOptions & { signal?: AbortSignal } = {}) {
  try {
    const { deliveryCommandId, ...fields } = runDeliveryAdmissionSchema.parse(input);
    const command = runAdmissionSchema.parse(fields);
    return await admitConfiguredRun(projectRoot, command, options, async ({ config, layout, principal, path }, replay) => {
      if (!config.execution) throw ErrorRegistry.createError('EXECUTION_NOT_CONFIGURED');
      const policy = contextPolicySource({ layout, config }), authorization = new DispatchPolicyAuthorization(policy);
      await authorizeWorkTargetUse(policy, selectWorkTarget(config.execution)?.id ?? null, command.scopeId, principal); // pinning reads the target
      const git = { ...config.execution.git, ...(await resolveGitWorkTarget(resolve(projectRoot), config.execution, layout)).git, workspaceRoot: await prepareProductDirectory(layout, 'workspaces') };
      const store = await openConfiguredLedger({ config, path: () => path() }, { migration: 'forbid' });
      try {
        return await pinRunToDelivery(store, new GitIntegrationDelivery(git), new GitRunWorkspaceProvider(new GitWorkspaceBroker(git)),
          identity => authorization.authorizeIdentity('read-output', identity, principal),
          { scopeId: command.scopeId, runId: command.runId, deliveryCommandId, replay });
      } finally { store.close(); }
    }, deliveryCommandId);
  } catch (error) { throw queryFailure(error); }
}
