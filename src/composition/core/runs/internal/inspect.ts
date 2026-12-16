import { queryFailure } from '#composition/core/query-errors/index.js';
import { ErrorRegistry, inspectProductDirectory, type ConfigLoadOptions } from '#platform/index.js';
import { FileArtifactStore, GIT_QUEUE_DISPLAY, SqliteTargetQueue, inventoryReadsPerCall, openSqliteLedgerReadOnly } from '#adapters/index.js';
import { verifiedPrincipal, DispatchPolicyAuthorization, RunInspectionApplication, needsExitReconciliation, observeRunQueue, queueObservationReadLimit, runQuerySchema, RunPolicyAuthorization, type DispatchIdentityAuthorization, type RunQuery } from '#engine/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { observeConfiguredRunResults } from './result-view.js';
import { inspectConfiguredDismissedDeliveries } from '#composition/core/workspace-patch/index.js';
import { configuredWorkCostEvidence } from '#composition/core/resource-observation/index.js';
import { inspectConfiguredRunProgression } from './progression.js';
type ScopeContext = Awaited<ReturnType<typeof loadConfiguredScopeContext>>;
async function observeConfiguredQueueRun(query: RunQuery, config: ScopeContext['config'], path: ScopeContext['path'], principal: ScopeContext['principal'], authorization: DispatchIdentityAuthorization) {
  const db = openSqliteLedgerReadOnly(await path(), config.storage.sqlite), queue = new SqliteTargetQueue(db), limit = config.targetQueue.perTarget;
  try { return await observeRunQueue(queue.forRun(query.scopeId, query.runId, queueObservationReadLimit(limit)), queue, limit, principal, authorization, GIT_QUEUE_DISPLAY); } finally { db.close(); }
}
/** Service journal only. Authorize the current scope and Run, without reading outputs, costs or other diagnostics. */
export async function inspectConfiguredExitReconciliation(root: string, query: RunQuery, options: ConfigLoadOptions) {
  const { config, document, principal, path } = await loadConfiguredScopeContext(root, query.scopeId, options, 'read');
  const { loadRun } = inventoryReadsPerCall(path, { busyTimeoutMs: config.storage.sqlite.busyTimeoutMs });
  const run = await new RunInspectionApplication({ loadRun }, verifiedPrincipal(principal),
    new RunPolicyAuthorization({ async load() { return document; } })).inspect(query);
  return run ? needsExitReconciliation(run) : undefined;
}
export async function inspectConfiguredRun(projectRoot: string, input: RunQuery, options: ConfigLoadOptions = {}, forControl = false) {
  return (await readConfiguredRun(projectRoot, input, options, undefined, forControl)).result;
}
/** The host's control read (CLI card, terminal window): its Run-control binding also when no Run is found, so a caller holding a repaired
 * binding compares it before it reads "not found" (owner 2026-11-27). With `expected` (a repaired picker's listing), another binding refuses
 * before any Run is read. The SDK's `inspectRun` keeps the read above. */
export async function inspectConfiguredRunControl(projectRoot: string, input: RunQuery, options: ConfigLoadOptions = {}, expected?: string) {
  return (await readConfiguredRun(projectRoot, input, options, undefined, 'absent-too', expected)).result;
}

/** The local answer cards read the question and its source at the same Run revision. Null defers first-open selection to the Runs card. */
export async function inspectConfiguredRunAnswer(projectRoot: string, input: RunQuery, options: ConfigLoadOptions, taskId: string | null) {
  const { result, answerSource, selectAnswerQuestion } = await readConfiguredRun(projectRoot, input, options, taskId);
  return Object.freeze({ ...result, ...(answerSource ? { answerSource } : {}), ...(selectAnswerQuestion ? { selectAnswerQuestion } : {}) });
}

async function readConfiguredRun(projectRoot: string, input: RunQuery, options: ConfigLoadOptions, answerTaskId?: string | null, forControl: boolean | 'absent-too' = false,
  expected?: string) {
  try {
    const query = runQuerySchema.parse(input);
    const { config, layout, document, principal, path, runControlBinding } = await loadConfiguredScopeContext(projectRoot, query.scopeId, options, 'read');
    if (expected !== undefined && runControlBinding() !== expected) throw ErrorRegistry.createError('RUN_CONTROL_BINDING_CHANGED');
    const store = inventoryReadsPerCall(path, { busyTimeoutMs: config.storage.sqlite.busyTimeoutMs });
    const authorization = new DispatchPolicyAuthorization(contextPolicySource({ layout, config }));
    const app = new RunInspectionApplication(store, verifiedPrincipal(principal), new RunPolicyAuthorization({ async load() { return document; } }), { store,
      artifacts: FileArtifactStore.reader(() => inspectProductDirectory(layout, 'artifacts'), config.artifacts.maxBytes), authorization }, { ...(config.admission ? { admission: { poolId: config.admission.poolId, executionSlots: config.admission.executionSlots, inFlightSlots: config.admission.inFlightSlots } } : {}), ceiling: typeof config.max_workers === 'number' ? config.max_workers : Infinity }, configuredWorkCostEvidence(config, layout,
      { readDispatch: store.loadBoundDispatch, readMetrics: store.loadRunMetrics, loadWorkerEventLog: store.loadWorkerEventLog }));
    const { answerSource, selectAnswerQuestion, ...inspected } = await app.inspectWithModels(query, undefined, answerTaskId);
    // A control read under a repaired selection reads nothing more: the card and the picker row use the Run itself, from this context alone,
    // never a set-aside delivery, result view, queue or progression that would resolve the project again.
    if (expected !== undefined) return { result: Object.freeze({ schemaVersion: 1 as const, layout, ...inspected, controlBinding: runControlBinding() }) };
    if (!inspected.run) return { result: Object.freeze({ schemaVersion: 1 as const, layout, ...inspected, ...(forControl === 'absent-too' ? { controlBinding: runControlBinding() } : {}) }) };
    // BeUser M-33: the tasks of this Run a person set aside (the same records /deliver and the monitor read).
    const dismissed = (limit: number) => inspectConfiguredDismissedDeliveries(projectRoot, query.scopeId, limit, options)
      .then(rows => new Set(rows.filter(row => row.runId === query.runId).map(row => row.taskId)));
    let run = await observeConfiguredRunResults(config, options.env, inspected.run, principal, authorization, undefined, dismissed);
    const targetQueue = await observeConfiguredQueueRun(query, config, path, principal, authorization);
    if (targetQueue.records.length || targetQueue.truncated) run = { ...run, targetQueue };
    const progression = await inspectConfiguredRunProgression(projectRoot, query, run.revision, options, principal);
    return { result: Object.freeze({ schemaVersion: 1 as const, layout, ...inspected, run, ...(forControl ? { controlBinding: runControlBinding() } : {}), ...(progression ? { progression } : {}) }), answerSource, selectAnswerQuestion };
  } catch (error) { throw queryFailure(error); }
}
