import { workTextProtection } from '#composition/core/secrets/index.js';
import { setImmediate as yieldRead } from 'node:timers/promises';
import { inspectExitReconciliation, queryFailure } from '#composition/core/query-errors/index.js';
import { SystemTrustedClock, ErrorRegistry, isAuthorizationRefusal, isCodedError, PERSON_AUTHORIZATION_REFUSALS, inspectProductDirectory, type ConfigLoadOptions } from '#platform/index.js';
import { readSqliteRunSpendReservations, workerLoginWaits, openLocalIntegrityAuthority, readMonitorRunPage, FileArtifactStore, GIT_QUEUE_DISPLAY, SqliteTargetQueue, inventoryReadsPerCall, withInventoryReads, openSqliteLedgerReadOnly } from '#adapters/index.js';
import { runSpending, verifyApproval, runtimeRunListSchema, authenticate, verifiedPrincipal, DispatchPolicyAuthorization, RunInspectionApplication, repeatHold, observeRunQueue, queueObservationReadLimit, runQuerySchema, RunPolicyAuthorization, type DispatchIdentityAuthorization, type RunObservation, type RunQuery, type RunView } from '#engine/index.js';
import { contextPolicySource } from '#composition/core/policy/index.js';
import { loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import { protectRunText, observeConfiguredRunResults } from './result-view.js';
import { inspectConfiguredDismissedDeliveries } from '#composition/core/workspace-patch/index.js';
import { configuredWorkCostEvidence } from '#composition/core/resource-observation/index.js';
import { inspectConfiguredRunProgression } from './progression.js';
type ScopeContext = Awaited<ReturnType<typeof loadConfiguredScopeContext>>;
async function observeConfiguredQueueRun(query: RunQuery, config: ScopeContext['config'], path: ScopeContext['path'], principal: ScopeContext['principal'], authorization: DispatchIdentityAuthorization,
  exitReconciliation?: 'pending' | 'unknown', shared?: SqliteTargetQueue) {
  const limit = config.targetQueue.perTarget;
  const read = (queue: SqliteTargetQueue) => observeRunQueue(queue.forRun(query.scopeId, query.runId, queueObservationReadLimit(limit)), queue, limit, principal, authorization, GIT_QUEUE_DISPLAY, exitReconciliation);
  if (shared) return read(shared);
  const db = openSqliteLedgerReadOnly(await path(), config.storage.sqlite);
  try { return await read(new SqliteTargetQueue(db)); } finally { db.close(); }
}
/** Service journal only. Authorize the current scope and Run, without reading outputs, costs or other diagnostics. */
export async function inspectConfiguredExitReconciliation(root: string, query: RunQuery, options: ConfigLoadOptions) {
  return inspectExitReconciliation(query, await loadConfiguredScopeContext(root, query.scopeId, options, 'read'));
}
type RunReads = Readonly<{ context: ScopeContext; guarded(): ReturnType<typeof workTextProtection>; store: ReturnType<typeof inventoryReadsPerCall>; authorization: DispatchPolicyAuthorization; dismissed: (runId: string) => (limit: number) => Promise<ReadonlySet<string>>;
  /** The caller tells a refused delivery queue apart itself: the view then comes without the tickets, instead of no view at all. */ closedQueue?: 'omit' }>;
function runReads(projectRoot: string, scopeId: string, options: ConfigLoadOptions, context: ScopeContext, store: RunReads['store'], policy: ConstructorParameters<typeof DispatchPolicyAuthorization>[0]): RunReads {
  // BeUser M-33: the tasks a person set aside (the same records /deliver and the monitor read), read at most once per call.
  let rows: ReturnType<typeof inspectConfiguredDismissedDeliveries> | undefined, guarded: ReturnType<typeof workTextProtection> | undefined;
  return { context, guarded: () => guarded ??= workTextProtection(context, options), store, authorization: new DispatchPolicyAuthorization(policy),
    dismissed: runId => async limit => new Set((await (rows ??= inspectConfiguredDismissedDeliveries(projectRoot, scopeId, limit, options))).filter(row => row.runId === runId).map(row => row.taskId)) };
}
function runInspection({ context: { config, layout, document, principal }, store, authorization }: RunReads) {
  return new RunInspectionApplication(store, verifiedPrincipal(principal), new RunPolicyAuthorization({ async load() { return document; } }), { store,
    artifacts: FileArtifactStore.reader(() => inspectProductDirectory(layout, 'artifacts'), config.artifacts.maxBytes), authorization, signInHolds: workerLoginWaits }, { ...(config.admission ? { admission: { poolId: config.admission.poolId, executionSlots: config.admission.executionSlots, inFlightSlots: config.admission.inFlightSlots } } : {}), ceiling: typeof config.max_workers === 'number' ? config.max_workers : Infinity }, configuredWorkCostEvidence(config, layout,
    { readDispatch: store.loadBoundDispatch, readMetrics: store.loadRunMetrics, loadWorkerEventLog: store.loadWorkerEventLog }));
}
/** The parts of a Run's view that are read after its own inspect decision: results and queue tickets. */
async function observeRun(query: RunQuery, inspected: RunView, reads: RunReads, options: ConfigLoadOptions, queue?: SqliteTargetQueue) {
  const { config, principal, path } = reads.context, { authorization } = reads;
  let observation: RunObservation | undefined;
  const protection = await reads.guarded();
  let run = await observeConfiguredRunResults(protection.config, options.env, inspected, principal, authorization, undefined, reads.dismissed(query.runId), value => { observation = value; }, protection.hidden);
  // K09 R9: this read already holds the Run, so a ticket's repeat-work reason takes its exit-evidence state from it.
  const targetQueue = await observeConfiguredQueueRun(query, config, path, principal, authorization, repeatHold(inspected), queue).catch((error: unknown) => {
    if (reads.closedQueue === 'omit' && isAuthorizationRefusal(queryFailure(error).code, { include: PERSON_AUTHORIZATION_REFUSALS })) return { records: [], truncated: false };
    throw error;
  });
  if (targetQueue.records.length || targetQueue.truncated) run = { ...run, targetQueue };
  return { run, ...(observation ? { observation } : {}) };
}
/** The Runs /deliver lists, under one admitted context and one open ledger: their recorded views only, never what the service process alone knows
 * (progression, sign-in waits). Every Run still passes its own inspect and read-output decisions, against the policy read when the call began;
 * anything a person then acts on is checked again by its own read. */
export async function readConfiguredDeliveryRuns(projectRoot: string, scopeId: string, runIds: readonly string[], options: ConfigLoadOptions = {}, closedQueue?: 'omit') {
  try {
    const context = await loadConfiguredScopeContext(projectRoot, scopeId, options, 'read');
    const path = await context.path(), db = openSqliteLedgerReadOnly(path, context.config.storage.sqlite);
    try { return await withInventoryReads(path, { busyTimeoutMs: context.config.storage.sqlite.busyTimeoutMs }, async store => {
      const queue = new SqliteTargetQueue(db); // Share the connection, never a transaction or a ticket, across this list.
      const reads = { ...runReads(projectRoot, scopeId, options, context, store, { async load() { return context.document; } }), ...(closedQueue ? { closedQueue } : {}) }, app = runInspection(reads), found: RunView[] = [];
      for (const runId of runIds) {
        const query = runQuerySchema.parse({ schemaVersion: 1, scopeId, runId }), inspected = await app.inspect(query);
        if (inspected) found.push((await observeRun(query, inspected, reads, options, queue)).run);
        await yieldRead(); // the ledger reads are synchronous; the terminal that asked still answers its keys between Runs
      }
      return Object.freeze(found);
    }); } finally { db.close(); }
  } catch (error) { throw queryFailure(error); }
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
    const context = await loadConfiguredScopeContext(projectRoot, query.scopeId, options, 'read'), { config, layout, path, runControlBinding } = context;
    if (expected !== undefined && runControlBinding() !== expected) throw ErrorRegistry.createError('RUN_CONTROL_BINDING_CHANGED');
    const reads = runReads(projectRoot, query.scopeId, options, context, inventoryReadsPerCall(path, { busyTimeoutMs: config.storage.sqlite.busyTimeoutMs }), contextPolicySource({ layout, config }));
    const app = runInspection(reads);
    const { answerSource, selectAnswerQuestion, ...inspected } = await app.inspectWithModels(query, undefined, answerTaskId);
    // A control read under a repaired selection reads nothing more: the card and the picker row use the Run itself, from this context alone,
    // never a set-aside delivery, result view, queue or progression that would resolve the project again.
    if (expected !== undefined) return { result: Object.freeze({ schemaVersion: 1 as const, layout, ...inspected, run: inspected.run && protectRunText(inspected.run, await reads.guarded()), controlBinding: runControlBinding() }) };
    if (!inspected.run) return { result: Object.freeze({ schemaVersion: 1 as const, layout, ...inspected, ...(forControl === 'absent-too' ? { controlBinding: runControlBinding() } : {}) }) };
    const observed = await observeRun(query, inspected.run, reads, options);
    const spending = runSpending(observed.run, await readSqliteRunSpendReservations(await path(), { busyTimeoutMs: config.storage.sqlite.busyTimeoutMs }, query.scopeId, query.runId));
    const progression = await inspectConfiguredRunProgression(projectRoot, query, observed.run.revision, options, context.principal);
    return { result: Object.freeze({ schemaVersion: 1 as const, layout, ...inspected, ...observed, ...(spending ? { spending } : {}), ...(forControl ? { controlBinding: runControlBinding() } : {}), ...(progression ? { progression } : {}) }),
      answerSource: observed.run.workTextHidden ? undefined : answerSource, selectAnswerQuestion: observed.run.workTextHidden ? undefined : selectAnswerQuestion };
  } catch (error) { throw queryFailure(error); }
}
