import { inspectExitReconciliation, queryFailure } from '#composition/core/query-errors/index.js';
import { SystemTrustedClock, ErrorRegistry, isCodedError, inspectProductDirectory, type ConfigLoadOptions } from '#platform/index.js';
import { workerLoginWaits, openLocalIntegrityAuthority, readMonitorRunPage, FileArtifactStore, GIT_QUEUE_DISPLAY, SqliteTargetQueue, inventoryReadsPerCall, openSqliteLedgerReadOnly } from '#adapters/index.js';
import { verifyApproval, runtimeRunListSchema, authenticate, verifiedPrincipal, DispatchPolicyAuthorization, RunInspectionApplication, needsExitReconciliation, observeRunQueue, queueObservationReadLimit, runQuerySchema, RunPolicyAuthorization, type DispatchIdentityAuthorization, type RunObservation, type RunQuery } from '#engine/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { observeConfiguredRunResults } from './result-view.js';
import { inspectConfiguredDismissedDeliveries } from '#composition/core/workspace-patch/index.js';
import { configuredWorkCostEvidence } from '#composition/core/resource-observation/index.js';
import { inspectConfiguredRunProgression } from './progression.js';
type ScopeContext = Awaited<ReturnType<typeof loadConfiguredScopeContext>>;
async function observeConfiguredQueueRun(query: RunQuery, config: ScopeContext['config'], path: ScopeContext['path'], principal: ScopeContext['principal'], authorization: DispatchIdentityAuthorization,
  exitReconciliation?: 'pending') {
  const db = openSqliteLedgerReadOnly(await path(), config.storage.sqlite), queue = new SqliteTargetQueue(db), limit = config.targetQueue.perTarget;
  try { return await observeRunQueue(queue.forRun(query.scopeId, query.runId, queueObservationReadLimit(limit)), queue, limit, principal, authorization, GIT_QUEUE_DISPLAY, exitReconciliation); } finally { db.close(); }
}
/** Service journal only. Authorize the current scope and Run, without reading outputs, costs or other diagnostics. */
export async function inspectConfiguredExitReconciliation(root: string, query: RunQuery, options: ConfigLoadOptions) {
  return inspectExitReconciliation(query, await loadConfiguredScopeContext(root, query.scopeId, options, 'read'));
}
type Page = Parameters<typeof readMonitorRunPage>[2];
/** Same principal, scope context and inspect decisions as a single Run. Resolve ids before counting or reading snapshots. */
export async function listConfiguredRuns(projectRoot: string, input: unknown, options: ConfigLoadOptions,
  observe: (context: ScopeContext, scopeId: string) => Promise<Pick<Page, 'workers' | 'waits' | 'workerStatus'> & { approvals: boolean }>, connected: () => boolean, contended: () => boolean) {
  const query = runtimeRunListSchema.parse(input), clock = new SystemTrustedClock(), started = clock.sample();
  const context = await loadConfiguredScopeContext(projectRoot, query.scopeId, options, 'read');
  const { document, config } = context;
  const principal = await authenticate(verifiedPrincipal(context.principal), undefined, query.scopeId);
  const access = await new RunPolicyAuthorization({ async load() { return document; } }).inspectionSet(query.scopeId, principal);
  if (query.limit > config.inspection.maxPageSize) throw ErrorRegistry.createError('RUN_LIST_LIMIT');
  const checkBudget = () => {
    if (!connected() || clock.sample().monotonicMs - started.monotonicMs >= config.service.responseTimeoutMs) throw ErrorRegistry.createError('INVENTORY_UNAVAILABLE');
  };
  checkBudget();
  const observation = await observe(context, query.scopeId);
  // A fresh ledger can have no key yet. Never create it on a read or claim an unverified wait.
  const integrity = observation.approvals && await openLocalIntegrityAuthority(context.layout, config.approvals.keyFile)
    .catch((error: unknown) => { if (isCodedError(error, 'INTEGRITY_KEY_UNAVAILABLE')) return null; throw error; });
  const approvals: Page['approvals'] = observation.approvals && (input => integrity ? verifyApproval(input, integrity) : null);
  checkBudget();
  // Allow other requests to progress without making a long execution starve this scan.
  // A read spends at most one admission-wait window in single-row mode.
  let until: number | undefined;
  const giveWay = () => {
    if (!contended()) return false;
    const now = clock.sample().monotonicMs;
    until ??= now + config.service.admissionWaitMs;
    return now < until;
  };
  return readMonitorRunPage(await context.path(), config.storage.sqlite,
    { ...query, ...observation, approvals, access, checkBudget, giveWay, batchSize: config.inspection.maxPageSize, observedAt: clock.sample().wallMs });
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
      artifacts: FileArtifactStore.reader(() => inspectProductDirectory(layout, 'artifacts'), config.artifacts.maxBytes), authorization, signInHolds: workerLoginWaits }, { ...(config.admission ? { admission: { poolId: config.admission.poolId, executionSlots: config.admission.executionSlots, inFlightSlots: config.admission.inFlightSlots } } : {}), ceiling: typeof config.max_workers === 'number' ? config.max_workers : Infinity }, configuredWorkCostEvidence(config, layout,
      { readDispatch: store.loadBoundDispatch, readMetrics: store.loadRunMetrics, loadWorkerEventLog: store.loadWorkerEventLog }));
    const { answerSource, selectAnswerQuestion, ...inspected } = await app.inspectWithModels(query, undefined, answerTaskId);
    // A control read under a repaired selection reads nothing more: the card and the picker row use the Run itself, from this context alone,
    // never a set-aside delivery, result view, queue or progression that would resolve the project again.
    if (expected !== undefined) return { result: Object.freeze({ schemaVersion: 1 as const, layout, ...inspected, controlBinding: runControlBinding() }) };
    if (!inspected.run) return { result: Object.freeze({ schemaVersion: 1 as const, layout, ...inspected, ...(forControl === 'absent-too' ? { controlBinding: runControlBinding() } : {}) }) };
    // BeUser M-33: the tasks of this Run a person set aside (the same records /deliver and the monitor read).
    const dismissed = (limit: number) => inspectConfiguredDismissedDeliveries(projectRoot, query.scopeId, limit, options)
      .then(rows => new Set(rows.filter(row => row.runId === query.runId).map(row => row.taskId)));
    let observation: RunObservation | undefined;
    let run = await observeConfiguredRunResults(config, options.env, inspected.run, principal, authorization, undefined, dismissed, value => { observation = value; });
    // K09 R9: this read already holds the Run, so a ticket's repeat-work reason takes its exit-evidence state from it.
    const targetQueue = await observeConfiguredQueueRun(query, config, path, principal, authorization, needsExitReconciliation(inspected.run) ? 'pending' : undefined);
    if (targetQueue.records.length || targetQueue.truncated) run = { ...run, targetQueue };
    const progression = await inspectConfiguredRunProgression(projectRoot, query, run.revision, options, principal);
    return { result: Object.freeze({ schemaVersion: 1 as const, layout, ...inspected, run, ...(observation ? { observation } : {}), ...(forControl ? { controlBinding: runControlBinding() } : {}), ...(progression ? { progression } : {}) }), answerSource, selectAnswerQuestion };
  } catch (error) { throw queryFailure(error); }
}
