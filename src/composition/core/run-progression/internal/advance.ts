import { localPrincipalChannel, withLocalPrincipalChannel } from '#adapters/index.js';
import { randomUUID } from 'node:crypto';
import type { ConfigLoadOptions } from '#platform/index.js';
import { verifiedPrincipal, authenticate, DispatchPolicyAuthorization, reservationRefusalOutcome, RunPolicyAuthorization, RunProgressionFailure, RunProgressionTurn, runQuerySchema, RunStoreError, type RunQuery } from '#engine/index.js';
import { executeConfiguredTask, maintainNativeWorkerReservations, settleConfiguredEnvironmentProbes, withNativeCliWorkerOptions } from '#composition/core/execution/index.js';
import { advanceConfiguredRunLifecycle, evaluateConfiguredTask, reserveConfiguredRunTasks } from '#composition/core/runs/index.js';
import { openConfiguredLedger, loadConfiguredScopeContext, type FirstUse } from '#composition/core/scoped-request/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';
type ConfiguredRunProgressionResult = Awaited<ReturnType<RunProgressionTurn['advance']>> & Readonly<{ waitedForSlotMs?: number }>;
export type RunExecutionAdmission = (work: () => Promise<void>, onSlotWait?: (waitedForSlotMs: number) => void) => Promise<void>;
function authorizedRunReader(projectRoot: string, options: ConfigLoadOptions, firstUse: FirstUse) {
  return async function withRunStore<T>(request: RunQuery, work: (store: Awaited<ReturnType<typeof openConfiguredLedger>>) => Promise<T>) {
    const { config, layout, principal, path } = await loadConfiguredScopeContext(projectRoot, request.scopeId, options, 'write', undefined, undefined, firstUse);
    await new RunPolicyAuthorization(contextPolicySource({ layout, config }))
      .authorize('inspect', request, await authenticate(verifiedPrincipal(principal), undefined, request.scopeId));
    const store = await openConfiguredLedger({ config, path: () => path() }, { migration: 'forbid' });
    try { return await work(store); } finally { store.close(); }
  };
}
/** No execution port. Re-authorize the exact attempt before starting or enforcing its window. */
export async function checkConfiguredExitDeadlines(root: string, query: RunQuery, signal: AbortSignal, options: ConfigLoadOptions) {
  await authorizedRunReader(root, options, 'require')(query, async store => {
    const read = () => store.loadRun(query.scopeId, query.runId);
    let run = await read();
    if (!run) return;
    for (const { identity, observedRevision } of RunProgressionTurn.pendingExits(run)) {
      if (!run || signal.aborted) return;
      const dispatch = await store.loadBoundDispatch(identity);
      if (dispatch?.terminal?.interrupted !== null || (dispatch.exitEvidenceWait && Date.now() < dispatch.exitEvidenceWait.deadline)
        || await store.hasTaskEvaluation(identity, observedRevision!)) continue;
      const command = { schemaVersion: 1 as const, commandId: randomUUID(), identity, expectedRevision: run.revision };
      try {
        if (await evaluateConfiguredTask(root, command, options, 'require', 'exit-deadlines') === 'recorded') run = await read();
      } catch (error) {
        if (queryFailure(error).code === 'RUN_STORE_CONFLICT') return;
        throw error;
      }
    }
  });
}
/** Shared runtime composition for automatic progression; not a separate public command.
 * Every operation reloads local scope/policy; a previous turn or reservation is not a new permission.
 */
export async function advanceConfiguredRun(projectRoot: string, input: RunQuery, signal: AbortSignal,
  options: ConfigLoadOptions = {}, admitExecution: RunExecutionAdmission = work => work(), maxReservations?: number, maintenanceOnly = false, firstUse: FirstUse = 'create', serviceStartedAt?: number): Promise<ConfiguredRunProgressionResult> {
  try {
    const query = runQuerySchema.parse(input), initial = await loadConfiguredScopeContext(projectRoot, query.scopeId, options, 'write', undefined, undefined, firstUse); let waitedForSlotMs = 0;
    const withRunStore = authorizedRunReader(projectRoot, options, firstUse);
    const channel = localPrincipalChannel();
    if (channel === 'mcp' && !maintenanceOnly) {
      const authorization = new RunPolicyAuthorization(contextPolicySource(initial));
      await authorization.authorize('reserve', query, initial.principal);
      await authorization.authorize('cancel', query, initial.principal);
    }
    const executionOptions = { ...withNativeCliWorkerOptions(projectRoot, options), serviceStartedAt };
    const turn = new RunProgressionTurn({
      // REVISE 2693: a held uncertain probe of this Run is proven again first; only its proven removal releases the slot.
      async advanceLifecycle(request) {
        await settleConfiguredEnvironmentProbes(projectRoot, request, options);
        await advanceConfiguredRunLifecycle(projectRoot, request, options);
        if (maintenanceOnly && !signal.aborted) await withRunStore(request, async store => {
          await maintainNativeWorkerReservations(projectRoot, request, store, executionOptions, signal);
        });
      },
      read: request => withRunStore(request, store => store.loadRun(request.scopeId, request.runId).then(run => { if (!run) throw new RunStoreError('RUN_STORE_CONFLICT'); return run; })),
      async reserve(command) {
        try { await reserveConfiguredRunTasks(projectRoot, command, options, undefined, firstUse); return 'reserved'; }
        catch (error) { const outcome = reservationRefusalOutcome(queryFailure(error).code); if (outcome) return outcome; throw error; }
      },
      canExecute: identity => withRunStore(query, async store => {
        if (channel === 'mcp') {
          const context = await loadConfiguredScopeContext(projectRoot, identity.scopeId, options, 'write', undefined, undefined, firstUse), authorization = new DispatchPolicyAuthorization(contextPolicySource(context));
          for (const action of ['execute', 'evaluate', 'read-output', 'recover-output'] as const) await authorization.authorizeIdentity(action, identity, context.principal);
        }
        const run = await store.loadRun(identity.scopeId, identity.runId);
        return !!run && !(await store.quotaHeldTasks(run, Date.now())).includes(identity.taskId); }),
      async execute(identity) { await admitExecution(() => withLocalPrincipalChannel(channel, async () => { if (!signal.aborted) try { await executeConfiguredTask(projectRoot, identity, executionOptions, signal, firstUse); } catch (error) { if (queryFailure(error).code !== 'RUN_POOL_HELD') throw error; } }), waited => { waitedForSlotMs += waited; }); },
      async evaluate(command) {
        try {
          const result = await evaluateConfiguredTask(projectRoot, command, options, firstUse, 'progression');
          return result === 'waiting' ? 'waiting' : 'recorded';
        } catch (error) {
          const failure = queryFailure(error);
          // Only a rejected state fence may be reconsidered from fresh durable evidence.
          if (failure.code === 'RUN_STORE_CONFLICT' || failure.code === 'TASK_EVALUATION_STALE') return 'changed';
          throw error;
        }
      },
      evaluationRecorded: (identity, revision) => withRunStore(query, store => store.hasTaskEvaluation(identity, revision)),
    }, initial.config.service.maxConcurrentExecutions, { commandId: randomUUID }, maxReservations);
    const result = await turn.advance(query, signal, maintenanceOnly); return waitedForSlotMs > 0 ? Object.freeze({ ...result, waitedForSlotMs }) : result;
  } catch (error) { throw error instanceof RunProgressionFailure ? new RunProgressionFailure(queryFailure(error.cause), error.revision) : queryFailure(error); }
}
