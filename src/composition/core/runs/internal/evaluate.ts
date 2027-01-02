import { workSecretContext } from '#composition/core/secrets/index.js';
import { RunError } from '#domain/index.js';
import { bindWorkerRestart } from './restart.js';
import { prepareConfiguredEvaluationPatch } from '#composition/core/workspace-patch/index.js';
import { inspectProductDirectory, type ConfigLoadOptions, type ProductLayout } from '#platform/index.js';
import { openLocalIntegrityAuthority, FileArtifactStore, inventoryReadsPerCall, classifyDockerTaskEffects } from '#adapters/index.js';
import { createInstalledTerminalEvaluator } from '#capabilities/index.js';
import { verifiedPrincipal, authenticate, describeTaskEvaluationReceipt, readAttemptHandoffEvents, TaskEvaluationApplication, taskEvaluationCommandSchema, DispatchPolicyAuthorization, RunPolicyAuthorization, type TaskEvaluationCommand, type HandoffStartRecord } from '#engine/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
import { openConfiguredLedger, loadConfiguredScopeContext, type FirstUse } from '#composition/core/scoped-request/index.js';
import { observeConfiguredRunResults } from './result-view.js';
type EvaluationReply = Readonly<{ schemaVersion: 1; layout: ProductLayout; evaluation: ReturnType<typeof describeTaskEvaluationReceipt> }>;
/** Installed implementation selection. The current registry cannot replace a Run's pinned definitions. */
export function evaluateConfiguredTask(projectRoot: string, input: TaskEvaluationCommand, options: ConfigLoadOptions, firstUse: FirstUse, mode: 'progression' | 'exit-deadlines'): Promise<EvaluationReply | 'waiting' | 'recorded'>;
export function evaluateConfiguredTask(projectRoot: string, input: TaskEvaluationCommand, options?: ConfigLoadOptions, firstUse?: FirstUse): Promise<EvaluationReply>;
export async function evaluateConfiguredTask(projectRoot: string, input: TaskEvaluationCommand, options: ConfigLoadOptions = {}, firstUse: FirstUse = 'create', mode?: 'progression' | 'exit-deadlines') {
  try {
    const command = taskEvaluationCommandSchema.parse(input);
    const context = await loadConfiguredScopeContext(projectRoot, command.identity.scopeId, options, 'write', undefined, undefined, firstUse);
    const { config, layout, principal, path } = context;
    const verifier = verifiedPrincipal(principal);
    const policy = new DispatchPolicyAuthorization(contextPolicySource({ layout, config }));
    const authorization = { authorize: (identity: typeof command.identity, actor: typeof principal) => policy.authorizeIdentity('evaluate', identity, actor),
      readOutput: (identity: typeof command.identity, actor: typeof principal) => policy.authorizeIdentity('read-output', identity, actor) };
    await authorization.authorize(command.identity, await authenticate(verifier, undefined, command.identity.scopeId));
    // This command returns a complete Run view: require its authority before any evaluation write, including replay.
    await new RunPolicyAuthorization(contextPolicySource({ layout, config }))
      .authorize('inspect', command.identity, principal);
    const guarded = await workSecretContext(context, options);
    const store = await openConfiguredLedger({ config, path: () => path() }, { migration: 'forbid' });
    try {
      const dispatch = await store.loadBoundDispatch(command.identity), terminal = dispatch?.terminal;
      // Maintenance never reads output or runs criteria, even when the executor just enriched the exit.
      if (mode === 'exit-deadlines' && terminal?.interrupted !== null) return 'waiting';
      const artifacts = new FileArtifactStore({ root: await inspectProductDirectory(layout, 'artifacts'), maxBytes: config.artifacts.maxBytes });
      // Only the observer's exit is provisional. Recheck on the next authorized turn, even at the same revision.
      // Other TASK_EVALUATION_NOT_READY refusals can indicate a real failure and must still reach the driver.
      let exitEvidenceDeadline: number | undefined;
      if (mode && terminal?.interrupted === null) {
        const wait = dispatch?.exitEvidenceWait ?? (await store.startExitEvidenceWait(command.identity, config.runRuntime.exitEvidenceTimeoutMs))?.exitEvidenceWait;
        if (!wait || Date.now() < wait.deadline) return 'waiting';
        exitEvidenceDeadline = wait.deadline;
      }
      if (terminal?.workerApprovalExpiry)
        bindWorkerRestart(store, context, await openLocalIntegrityAuthority(layout, config.approvals.keyFile));
      // One retained dispatch-output receipt is the supported producer contract, not a configurable task limit.
      const application = new TaskEvaluationApplication(store, verifier, authorization, createInstalledTerminalEvaluator(store), artifacts, { maxEvidenceItems: 1, maxTotalBytes: config.artifacts.maxBytes }, { now: Date.now, timeoutMs: config.runRuntime.parking.timeoutMs, automatic: mode === 'progression', exitEvidenceDeadline }, undefined, async identity => { await prepareConfiguredEvaluationPatch(projectRoot, identity, options, firstUse); }, config.runRuntime.quotaRecovery,
        { backoffMs: config.runRuntime.stallRecovery.backoffMs, effects: classifyDockerTaskEffects });
      const receipt = await application.execute(command);
      if (exitEvidenceDeadline !== undefined) return 'recorded';
      // Use inspection's canonical receipt reader, pinned to this response's revision even on replay.
      const reader = inventoryReadsPerCall(path, { busyTimeoutMs: config.storage.sqlite.busyTimeoutMs });
      const evaluations = await reader.loadRunEvaluations(receipt.snapshot);
      const handoffs: HandoffStartRecord[] = [];
      for (const binding of receipt.snapshot.bindings) {
        const handoff = await readAttemptHandoffEvents(reader, binding.identity);
        if (handoff) handoffs.push(handoff);
      }
      const evaluation = describeTaskEvaluationReceipt(receipt, evaluations, handoffs);
      // Read-time pool and cost observations belong to inspection, never to an immutable command replay.
      const run = await observeConfiguredRunResults(guarded.config, options.env, evaluation.run, principal, policy, receipt.snapshot);
      return Object.freeze({ schemaVersion: 1 as const, layout, evaluation: Object.freeze({ ...evaluation, run }) });
    } finally { store.close(); }
  } catch (error) {
    if (mode === 'progression' && error instanceof RunError && error.code === 'RUN_PARKED') return 'waiting';
    throw queryFailure(error);
  }
}
