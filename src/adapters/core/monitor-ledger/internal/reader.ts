import { CONFIG_FIELDS, getConfigFieldDefault, persistedInteger } from '#platform/index.js';
import { verificationPage, CANCELLATION_DELIVERY_LEDGER_VERSION, LEDGER_INSPECTION_LIMITS, ledgerTransaction, openLedgerDatabase, readQuotaHolds, readRunAcceptanceMetrics, readRunAcceptanceEvaluations, CURRENT_LEDGER_VERSION, POOL_CAPACITY_LEDGER_VERSION, POOL_HOLD_LEDGER_VERSION, RUN_LEDGER_VERSION, sqliteFailure, WORKER_EVENT_LOG_LEDGER_VERSION } from '#adapters/core/sqlite-ledger/index.js';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { attemptSnapshotSchema, approvalRecordSchema, approvalSubject, attemptIdentitySchema, sameAttemptIdentity, parseModelCatalogModelRecord, parseModelCatalogChannelRecord, readWorkerModelPin, RUN_OPEN_PHASES, loadedRunSchema, taskEvaluationModelSchema, type AttemptIdentity, type WorkerModelView, type RunSnapshot } from '#domain/index.js';
import type { ArtifactReceipt } from '#capabilities/index.js';
import { attemptClosureCommandId, aggregateDelivery, projectRunDelivery, poolCapacityReceiptSchema, runExecutionPolicySchema, AttemptStoreError, handoffEventCommandId, handoffStartRecordSchema, workerTreeExclusionCommandId, workerTreeExclusionRecordSchema, dispatchRecordSchema, executionPoolSchema, measureTaskOccupancy, poolHoldRecordSchema, workerEventLogSchema, sealedWorkerEventLog, MonitorApplication,
  type MonitorLedgerApproval, type MonitorLedgerAttempt, type MonitorLedgerIndex, type MonitorLedgerPool, type MonitorLedgerReading, type MonitorLedgerRun, type MonitorMap } from '#engine/index.js';
import type { RollbackEvidence } from './rollback.js';
import { monitorRunKey, readDeliveryReceipts } from './receipt-observation.js';

// First ledger versions of the optional evidence tables (schema.ts history): intents + evaluation observations, task approvals, their subject kind.
const INTENT_LEDGER_VERSION = 25, APPROVAL_LEDGER_VERSION = 31, APPROVAL_SUBJECT_VERSION = 38, CATALOG_VERSION = 43;
/** MONITOR v1.1: where an attempt's recorded files live (output envelope, sealed event log, workspace sidecars) and whether it failed or still runs. */
export interface MonitorAttemptFiles {
  readonly identity: AttemptIdentity; readonly patch?: ArtifactReceipt | null; readonly output: ArtifactReceipt | null; readonly events: ArtifactReceipt | null; readonly workspace: string | null;
  readonly failed: boolean; readonly open: boolean; readonly finished: boolean; readonly sealed: boolean;
  /** The close owner recorded that this Attempt's log could not be verified (a failure row, no events). */
  readonly unverified?: boolean; readonly secretRefused?: boolean;
}

const OPEN_PHASES = `(${[...RUN_OPEN_PHASES].map(phase => `'${phase}'`).join(',')})`;
const idsSchema = z.array(z.string()).max(100_000).readonly();
/** M-VIS (PB-POOL-VIS): `scope` limits what is read. Runs, their receipts and approvals only of `scopeIds`; pool rows and pool occupancy only of
 * `poolIds` (occupancy still counts every Run in an admitted pool, since a pool is installation-wide). Absent: the whole ledger (single-Run reads). */
const optionsSchema = z.strictObject({ busyTimeoutMs: persistedInteger().nonnegative().max(2_147_483_647), maxRuns: persistedInteger().positive().max(100_000), run: z.strictObject({ scopeId: z.string(), runId: z.string() }).optional(),
  maxObservationAttempts: persistedInteger().positive().optional(),
  maxDeliveries: persistedInteger().positive().optional(),
  scope: z.strictObject({ scopeIds: idsSchema, poolIds: idsSchema }).optional() });
export type MonitorLedgerOptions = z.input<typeof optionsSchema>;
/** SQL fragment + bound JSON array: `column IN (ids)` without building placeholders from data; '' when the read is not scoped. */
const scopedTo = (column: string, ids: readonly string[] | undefined, glue = 'AND') => ids ? { sql: ` ${glue} ${column} IN (SELECT value FROM json_each(?))`, args: [JSON.stringify(ids)] } : { sql: '', args: [] };
const num = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
const json = (value: unknown) => { try { return JSON.parse(String(value)) as unknown; } catch { return undefined; } };
/** A record that fails its schema is reported; an SQLite failure (busy, I/O, corruption) is never relabelled as one bad row. */
const recordOnly = (error: unknown) => { if (error && typeof error === 'object' && 'errcode' in error) throw error; };

/**
 * MONITOR-DATA: one read-only, version-aware view of an existing product ledger. The connection is `readOnly` (no create, migrate,
 * journal-mode change or write; a WAL reader may still use SQLite's shared-memory bookkeeping) and every read runs in one deferred read
 * transaction, so Runs, attempts, approvals and pools come from one snapshot. Tables newer than the ledger's version are skipped (their
 * fields stay null); corrupt rows become typed diagnostics. Non-terminal Runs come first, then the most recent; `maxRuns` bounds the set.
 */
export function readMonitorLedger(path: string, input: MonitorLedgerOptions): MonitorLedgerReading { return scanMonitorLedger(path, input).reading; }
/** The same read plus the recorded-file locations of every bound attempt (for first failure and recent events, read after the transaction). */
export function scanMonitorLedger(path: string, input: MonitorLedgerOptions, retained?: RunSnapshot, statusScope?: string, proof?: RollbackEvidence): { readonly reading: MonitorLedgerReading; readonly files: readonly MonitorAttemptFiles[] } {
  const options = optionsSchema.safeParse(input);
  if (typeof path !== 'string' || !path || !options.success) throw new AttemptStoreError('ATTEMPT_STORE_OPTIONS');
  const pinned = retained ? loadedRunSchema.parse(retained) : undefined;
  if (pinned && (pinned.identity.scopeId !== options.data.run?.scopeId || pinned.identity.runId !== options.data.run.runId)) throw new AttemptStoreError('ATTEMPT_STORE_OPTIONS');
  let db: DatabaseSync;
  try { db = openLedgerDatabase(path, { readOnly: true, timeout: options.data.busyTimeoutMs }); } catch (error) { throw sqliteFailure(error); }
  try { return ledgerTransaction(db, () => {
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
    if (!Number.isSafeInteger(version) || version < RUN_LEDGER_VERSION || version > CURRENT_LEDGER_VERSION) {
      return { reading: Object.freeze({ ledgerVersion: version, scopeIds: [], runs: [], approvals: [], pools: [], diagnostics: ['ledger-version-unsupported:' + version] }), files: [] };
    }
    const files: MonitorAttemptFiles[] = [];
    return { reading: read(db, version, options.data, files, pinned, statusScope, proof), files };
  }, { mode: 'read' }); } finally { db.close(); }
}

function read(db: DatabaseSync, version: number, options: z.output<typeof optionsSchema>, files: MonitorAttemptFiles[], pinned?: RunSnapshot, statusScope?: string, proof?: RollbackEvidence): MonitorLedgerReading {
  const { maxRuns, run: selected, scope, maxObservationAttempts = getConfigFieldDefault('inspection').workers.maxEntries,
    maxDeliveries = CONFIG_FIELDS.cancellation.schema.unwrap().unwrap().shape.maxAttempts.parse(undefined) } = options;
  const inScope = (glue = 'AND') => scopedTo('scope_id', scope?.scopeIds, glue);
  const diagnostics: string[] = version < CURRENT_LEDGER_VERSION ? ['info:ledger-version-older:' + version] : [];
  const total = selected ? 1 : Number(db.prepare(`SELECT count(*) AS n FROM runs${inScope('WHERE').sql}`).get(...inScope().args)?.n);
  if (total > maxRuns) diagnostics.push('info:runs-truncated:' + total);
  const rows = db.prepare(`SELECT scope_id,run_id,revision,snapshot,policy,CASE WHEN json_valid(policy) THEN json_extract(policy,'$.poolId') END AS pool_id,
    CASE WHEN json_valid(snapshot) THEN EXISTS(SELECT 1 FROM json_each(snapshot,'$.progress') p WHERE CASE WHEN p.type='object' THEN json_extract(p.value,'$.phase') IN ${OPEN_PHASES} ELSE 1 END) ELSE 1 END AS open
    FROM runs ${selected ? 'WHERE scope_id=? AND run_id=?' : ''}${selected ? inScope().sql : inScope('WHERE').sql} ORDER BY open DESC,rowid DESC LIMIT ?`).all(...(selected ? [selected.scopeId, selected.runId] : []), ...inScope().args, maxRuns);
  // Keep the monitor's installation-wide limit and ordering, then hydrate only the requested scope.
  const status = statusScope !== undefined;
  const page = [];
  for (const row of rows) {
    if (status && row.scope_id !== statusScope) continue;
    try {
      const raw = json(row.snapshot) as Record<string, unknown>;
      // Read-only compatibility projection; ledger45 alone owns the durable migration.
      const current = loadedRunSchema.parse(version < 45 && raw?.schemaVersion === 3 && !Object.hasOwn(raw, 'state')
        ? { ...raw, schemaVersion: 4, state: { kind: 'running' } } : raw);
      if (current.identity.scopeId !== row.scope_id || current.identity.runId !== row.run_id || current.revision !== row.revision) throw new Error();
      // Evaluation replay selects its retained bindings and revision, never the current Run's later Tasks/acceptance.
      if (pinned && (pinned.identity.layoutRevision !== current.identity.layoutRevision || pinned.revision > current.revision)) throw new Error();
      page.push({ row, current, snapshot: pinned ?? current });
    } catch (error) { recordOnly(error); diagnostics.push(`run-corrupt:${row.scope_id}/${row.run_id}`); }
  }
  const verification = version >= 57 ? verificationPage(db, page.map(item => item.snapshot.identity)) : undefined;
  const batch = status ? statusEvidence(db, version, page.map(item => item.snapshot)) : undefined;
  // One pass over run receipts (command text only; snapshots are not loaded): creation time per Run and reservation time per attempt.
  // MONITOR v1.1: the evaluation receipt also carries the worker model record (requested → init → usage → verdict) of pinned tasks.
  const created = new Map<string, number>(), reserved = new Map<string, number>(), models = new Map<string, WorkerModelView>();
  const evaluated = selected && runEvaluationReceipts(db, selected);
  for (const row of batch ? batch.commands : evaluated ? [...runAdmissionReceipts(db, selected), ...evaluated] : db.prepare(`SELECT scope_id,command FROM run_receipts WHERE (CASE WHEN json_valid(command) THEN json_extract(command,'$.action') END)
    IN ('create-run','reserve-run-tasks','apply-task-evaluation')${inScope().sql}`).all(...inScope().args)) {
    const command = json(row.command) as { action?: string; now?: unknown; identity?: { scopeId?: string; runId?: string }; identities?: unknown[];
      evaluation?: { identity?: unknown; model?: unknown } };
    if (command?.action === 'apply-task-evaluation') {
      const model = taskEvaluationModelSchema.safeParse(command.evaluation?.model);
      const identity = attemptIdentitySchema.safeParse(command.evaluation?.identity);
      if (model.success && identity.success && identity.data.scopeId === row.scope_id) {
        models.set(MonitorApplication.attemptKey(identity.data), Object.freeze({ ...model.data, evidence: model.data.evidence === 'sealed' ? 'sealed' : 'none' }));
      }
      continue;
    }
    const now = num(command?.now); if (now === null) continue;
    if (command.action === 'create-run') {
      const identity = command.identity;
      if (typeof identity?.scopeId === 'string' && identity.scopeId === row.scope_id && typeof identity.runId === 'string') {
        created.set(monitorRunKey(identity.scopeId, identity.runId), now);
      }
    }
    else if (Array.isArray(command.identities)) for (const value of command.identities) {
      const identity = attemptIdentitySchema.safeParse(value);
      if (identity.success && identity.data.scopeId === row.scope_id && 'scopeId' in command && command.scopeId === row.scope_id
        && 'runId' in command && command.runId === identity.data.runId) reserved.set(MonitorApplication.attemptKey(identity.data), now);
    }
  }
  const receiptScopes = status ? scope?.scopeIds.filter(id => id === statusScope) ?? [] : scope?.scopeIds;
  const runs: MonitorLedgerRun[] = []; const deliveries = readDeliveryReceipts(db, version, receiptScopes, selected, proof),
    evaluationRows = batch ? batch.evaluations : evaluated ? new Map([[monitorRunKey(selected.scopeId, selected.runId), evaluated.map(row => ({ commandId: String(row.command_id), command: String(row.command) }))]]) : groupEvaluationRows(db, scope?.scopeIds);
  for (const { row, current, snapshot } of page) {
    try {
      const queueVerificationFor = verification?.(snapshot.identity);
      const short = status && !row.open && snapshot.state.kind === 'terminal';
      const key = monitorRunKey(snapshot.identity.scopeId, snapshot.identity.runId);
      const receipts = snapshot.revision === current.revision ? deliveries.get(key) ?? [] : [];
      const intent = !short && version >= INTENT_LEDGER_VERSION ? db.prepare('SELECT admitted_at FROM run_execution_intents WHERE scope_id=? AND run_id=?').get(snapshot.identity.scopeId, snapshot.identity.runId) : undefined;
      const found: MonitorAttemptFiles[] = [];
      const tooMany = snapshot.bindings.length + (selected && !pinned ? snapshot.previousBindings?.length ?? 0 : 0) > maxObservationAttempts;
      const deliveryLimit = tooMany ? 0 : maxDeliveries;
      const attempts = snapshot.bindings.map(binding => {
        const attemptKey = MonitorApplication.attemptKey(binding.identity);
        return attempt(db, version, binding, reserved.get(attemptKey) ?? null, models.get(attemptKey) ?? null,
          snapshot.execution.tasks.find(task => task.taskId === binding.identity.taskId)?.profile.parameters, found, deliveryLimit, batch?.attempts.get(attemptKey));
      });
      let previousAttempts: MonitorLedgerRun['previousAttempts'];
      let observationUnavailable = tooMany;
      if (!tooMany && selected && !pinned) try {
        previousAttempts = snapshot.previousBindings?.map(binding =>
          pastAttempt(db, version, binding, reserved.get(MonitorApplication.attemptKey(binding.identity)) ?? null, deliveryLimit));
      } catch (error) { recordOnly(error); observationUnavailable = true; }
      const policy = row.policy ? runExecutionPolicySchema.safeParse(json(row.policy)) : null;
      // Supplemental cost projection cannot invalidate the canonical Run or its producer acceptance receipt.
      let costMetrics: MonitorLedgerRun['costMetrics'];
      try { if (!short) costMetrics = readRunAcceptanceMetrics(db, snapshot); }
      catch (error) { recordOnly(error); diagnostics.push(`run-cost-unavailable:${row.scope_id}/${row.run_id}`); }
      runs.push(Object.freeze({ snapshot, ...(queueVerificationFor ? { queueVerificationFor } : {}), quotaHolds: short ? [] : readQuotaHolds(db, snapshot, 0), ...(costMetrics ? { costMetrics } : {}), evaluations: readRunAcceptanceEvaluations(db, snapshot, evaluationRows.get(key) ?? []), ...(policy?.success ? { capacity: policy.data.capacity } : {}), poolId: typeof row.pool_id === 'string' ? row.pool_id : null, admitted: version >= INTENT_LEDGER_VERSION ? !!intent : null,
        ...(observationUnavailable ? { observationUnavailable: true as const } : {}), ...(previousAttempts ? { previousAttempts } : {}), createdAtMs: created.get(key) ?? num(intent?.admitted_at), attempts: Object.freeze(attempts),
        deliveryReceipts: Object.freeze(receipts), delivery: aggregateDelivery(receipts) }));
      files.push(...found);
    } catch (error) { recordOnly(error); diagnostics.push(`run-corrupt:${row.scope_id}/${row.run_id}`); }
  }
  if (status && scope) {
    const needsBlockers = runs.some(run => run.snapshot.state.kind !== 'terminal');
    return { ledgerVersion: version, scopeIds: scope.scopeIds, runs, diagnostics,
      approvals: needsBlockers && version >= APPROVAL_LEDGER_VERSION ? currentApprovals(db, maxRuns, diagnostics, version, scope.scopeIds) : [],
      pools: needsBlockers ? pools(db, version, diagnostics, scope.poolIds) : [] };
  }
  const approvals = version >= APPROVAL_LEDGER_VERSION ? currentApprovals(db, maxRuns, diagnostics, version, scope?.scopeIds, selected) : [];
  // One inspected Run is read alone: installation-wide scopes, pools and the catalog belong to the monitor, never to each Run of a list.
  if (selected) return Object.freeze({ ledgerVersion: version, scopeIds: Object.freeze([selected.scopeId]), runs: Object.freeze(runs), approvals: Object.freeze(approvals),
    pools: Object.freeze([]), diagnostics: Object.freeze(diagnostics), map: null });
  const scopes = new Set(db.prepare(`SELECT DISTINCT scope_id FROM runs${inScope('WHERE').sql} ORDER BY scope_id`).all(...inScope().args).map(row => String(row.scope_id)));
  for (const approval of approvals) scopes.add(approval.scopeId);
  return Object.freeze({ ledgerVersion: version, scopeIds: Object.freeze([...scopes].sort()), runs: Object.freeze(runs), approvals: Object.freeze(approvals),
    pools: Object.freeze(pools(db, version, diagnostics, scope?.poolIds)), diagnostics: Object.freeze(diagnostics), map: catalog(db, version) });
}

/** Catalog metadata only. Composition supplies scoped invocation readiness; this adapter never guesses it from activation tables. */
function catalog(db: DatabaseSync, version: number): MonitorMap | null {
  if (version < CATALOG_VERSION) return null;
  const models = db.prepare(`SELECT m.channel_id,m.model_id,m.record,c.record AS channel_record
    FROM model_catalog_models m JOIN model_catalog_channels c ON c.channel_id=m.channel_id ORDER BY m.channel_id,m.model_id`).all();
  return Object.freeze({ config: [], registry: { profiles: [], kinds: [] }, policy: null, memory: { available: false },
    models: Object.freeze(models.map(row => {
      const { model } = parseModelCatalogModelRecord(JSON.parse(String(row.record)));
      const { channel } = parseModelCatalogChannelRecord(JSON.parse(String(row.channel_record)));
      return Object.freeze({ channelId: String(row.channel_id), modelId: String(row.model_id), active: false,
        vendorId: 'vendorId' in model ? model.vendorId : null, billing: 'billing' in channel ? channel.billing : null });
    })) });
}

/** Of the given past Attempts (shown, read-output admitted), those whose close owner recorded that their log could not be verified.
 * One read-only transaction, primary-key reads in chunks of `chunk` identities; a row counts only when its own key is the requested one and its
 * stored identity is that key and then the full requested identity (a sealed, corrupt or other-identity row is ignored). A failed chunk is reported
 * for its own identities (`failed`) and the read goes on while the transaction still answers; once it does not, the chunks not sent are `unsent`.
 * A failure to open or begin the read (or of its final commit) still throws: nothing was read for any identity. */
export function readPastFailureLogs(path: string, busyTimeoutMs: number, identities: readonly AttemptIdentity[], chunk: number) {
  type Unread = Readonly<{ identities: readonly AttemptIdentity[]; reason: 'failed' | 'unsent'; error: unknown }>;
  const result = (unverified: readonly AttemptIdentity[], unread: readonly Unread[]) => Object.freeze({ unverified: Object.freeze(unverified), unread: Object.freeze(unread) });
  if (!identities.length) return result([], []);
  let db: DatabaseSync;
  try { db = openLedgerDatabase(path, { readOnly: true, timeout: busyTimeoutMs }); } catch (error) { throw sqliteFailure(error); }
  try { return ledgerTransaction(db, () => {
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
    if (!Number.isSafeInteger(version) || version < WORKER_EVENT_LOG_LEDGER_VERSION || version > CURRENT_LEDGER_VERSION) return result([], []);
    const select = db.prepare(`SELECT w.scope_id,w.attempt_id,w.record FROM json_each(?) j JOIN worker_event_logs w ON w.scope_id=json_extract(j.value,'$[0]') AND w.attempt_id=json_extract(j.value,'$[1]')`);
    const failed = new Map<string, AttemptIdentity>(), key = (scopeId: unknown, attemptId: unknown) => JSON.stringify([scopeId, attemptId]), unread: Unread[] = [];
    const size = Math.max(1, chunk);
    for (let at = 0; at < identities.length; at += size) {
      const part = identities.slice(at, at + size);
      try {
        for (const row of select.all(JSON.stringify(part.map(id => [id.scopeId, id.attemptId])))) {
          const parsed = workerEventLogSchema.safeParse(json(row.record));
          if (parsed.success && !sealedWorkerEventLog(parsed.data) && key(parsed.data.identity.scopeId, parsed.data.identity.attemptId) === key(row.scope_id, row.attempt_id))
            failed.set(key(row.scope_id, row.attempt_id), parsed.data.identity);
        }
      } catch (error) {
        unread.push({ identities: part, reason: 'failed', error });
        try { db.prepare('SELECT 1').get(); } catch (unusable) { unread.push({ identities: identities.slice(at + size), reason: 'unsent', error: unusable }); break; }
      }
    }
    return result(identities.filter(id => { const row = failed.get(key(id.scopeId, id.attemptId)); return !!row && sameAttemptIdentity(row, id); }), unread.filter(row => row.identities.length));
  }, { mode: 'read' }); } finally { db.close(); }
}

export class CorruptDispatch extends Error {}
// Past bindings need only their own dispatch and delivery. Never load worker content or evaluation records for this summary.
function dispatchEvidence(db: DatabaseSync, version: number, identity: AttemptIdentity, deliveryLimit: number, batch?: StatusAttempt) {
  const { scopeId, attemptId } = identity;
  const row = batch ? batch.dispatch : db.prepare('SELECT record FROM dispatches WHERE scope_id=? AND attempt_id=?').get(scopeId, attemptId);
  const parsed = row ? dispatchRecordSchema.safeParse(json(row.record)) : null;
  if (parsed && (!parsed.success || !sameAttemptIdentity(parsed.data.request.identity, identity))) throw new CorruptDispatch();
  const record = parsed?.data ?? null;
  let delivery: MonitorLedgerAttempt['delivery'] = null;
  if (deliveryLimit && record?.cancellation && version >= CANCELLATION_DELIVERY_LEDGER_VERSION) {
    const saved = db.prepare('SELECT record FROM cancellation_deliveries WHERE scope_id=? AND attempt_id=? AND octet_length(record)<=?').get(scopeId, attemptId, LEDGER_INSPECTION_LIMITS.maxDeliveryRecordBytes);
    if (saved) try { delivery = projectRunDelivery(identity, json(saved.record), deliveryLimit); } catch { delivery = null; }
  }
  const terminal = record?.terminal ?? null;
  return { record, terminal, delivery,
    dispatch: record ? Object.freeze({ launch: record.launch, ...(record.exitEvidenceWait ? { exitEvidenceWait: record.exitEvidenceWait } : {}), grantedAtMs: record.grant?.grantedAt ?? null, outputRecorded: !!record.output, patchRecorded: !!record.patch,
      terminal: terminal ? Object.freeze({ ...(terminal.container ? { container: terminal.container } : {}), exitCode: terminal.exitCode, signal: terminal.signal ?? null, interrupted: terminal.interrupted, ...(terminal.failureCode ? { failureCode: terminal.failureCode } : {}), interruptCause: terminal.interruptCause ?? null }) : null }) : null };
}
function pastAttempt(db: DatabaseSync, version: number, binding: MonitorLedgerRun['snapshot']['bindings'][number], reservedAtMs: number | null, deliveryLimit: number): MonitorLedgerAttempt {
  const { dispatch, delivery } = dispatchEvidence(db, version, binding.identity, deliveryLimit);
  const { attemptId, generation } = binding.identity;
  return { attemptId, generation, dispatch, delivery, reservedAtMs, observedKind: binding.observedKind, observedRevision: binding.observedRevision, evaluationObserved: false, sealedAtMs: null };
}
function hasEvaluation(db: DatabaseSync, version: number, binding: RunSnapshot['bindings'][number]) {
  const { scopeId, runId, attemptId } = binding.identity;
  return version >= INTENT_LEDGER_VERSION && binding.observedRevision !== null && !!db.prepare(`SELECT 1 FROM task_evaluation_observations WHERE scope_id=? AND run_id=? AND attempt_id=? AND attempt_revision=?`).get(scopeId, runId, attemptId, binding.observedRevision);
}
export function blockerAttempt(db: DatabaseSync, version: number, binding: RunSnapshot['bindings'][number]): MonitorLedgerAttempt {
  return { ...pastAttempt(db, version, binding, null, 0), evaluationObserved: hasEvaluation(db, version, binding) };
}
function attempt(db: DatabaseSync, version: number, binding: MonitorLedgerRun['snapshot']['bindings'][number], reservedAtMs: number | null,
  evaluated: WorkerModelView | null, parameters: unknown, files: MonitorAttemptFiles[], deliveryLimit: number, batch?: StatusAttempt): MonitorLedgerAttempt {
  const { scopeId, attemptId, generation } = binding.identity;
  const { record, terminal, dispatch, delivery } = dispatchEvidence(db, version, binding.identity, deliveryLimit, batch);
  const evaluationObserved = batch ? batch.evaluated : hasEvaluation(db, version, binding);
  const log = batch ? batch.log : version >= WORKER_EVENT_LOG_LEDGER_VERSION ? db.prepare('SELECT record FROM worker_event_logs WHERE scope_id=? AND attempt_id=?').get(scopeId, attemptId) : undefined;
  const stored = log ? workerEventLogSchema.parse(json(log.record)) : null, sealed = sealedWorkerEventLog(stored);
  const receipt = batch ? batch.handoff : db.prepare('SELECT command,snapshot FROM attempt_receipts WHERE scope_id=? AND command_id=?').get(scopeId, handoffEventCommandId(binding.identity));
  const handoffStart = receipt ? handoffStartRecordSchema.parse(json(receipt.command)) : null;
  if (handoffStart && (!sameAttemptIdentity(handoffStart.identity, binding.identity) || !sameAttemptIdentity((json(receipt!.snapshot) as { identity: AttemptIdentity }).identity, binding.identity))) throw new Error();
  if (stored && !sameAttemptIdentity(stored.identity, binding.identity)) throw new Error();
  const excludedRow = batch ? batch.exclusion : db.prepare('SELECT command FROM attempt_receipts WHERE scope_id=? AND command_id=?').get(scopeId, workerTreeExclusionCommandId(binding.identity));
  const treeExclusions = excludedRow ? workerTreeExclusionRecordSchema.parse(json(excludedRow.command)) : null;
  if (treeExclusions && !sameAttemptIdentity(treeExclusions.identity, binding.identity)) throw new Error();
  const pin = readWorkerModelPin(parameters);
  const failed = !!terminal && (terminal.exitCode !== 0 || terminal.signal !== undefined || terminal.interrupted === true);
  const closure = binding.observedKind === 'launch-refused' && db.prepare('SELECT snapshot FROM attempt_receipts WHERE scope_id=? AND command_id=?')
    .get(scopeId, attemptClosureCommandId('launch-refused', binding.identity));
  const closed = closure ? attemptSnapshotSchema.parse(json(closure.snapshot)) : null;
  const result = closed?.lastObservation?.result;
  const secretRefused = closed && sameAttemptIdentity(closed.identity, binding.identity) && result?.kind === 'launch-refused' && result.code === 'WORKER_TREE_SECRET_REFUSED';
  files.push(Object.freeze({ identity: binding.identity, ...(secretRefused && { secretRefused }), patch: record?.patch ?? null, output: record?.output ?? null, events: sealed?.identity.attemptId === attemptId ? sealed.events : null,
    workspace: record?.request.workspace ?? null, failed, open: record?.launch === 'granted' && !terminal, finished: !!terminal, sealed: !!sealed, unverified: !!stored && !sealed }));
  const evidenceModel = evaluated ?? (pin ? Object.freeze({ provider: pin.provider, evidenceCapability: pin.evidenceCapability, requested: pin.pin, init: null, usage: null, verdict: 'pending' as const, unexpected: [], evidence: 'none' as const }) : null);
  // Selection belongs to the frozen profile, independently of evaluation/usage evidence. Legacy pins remain absent.
  const model = evidenceModel && pin?.reasoningEffort ? Object.freeze({ ...evidenceModel, reasoningEffort: pin.reasoningEffort }) : evidenceModel;
  return Object.freeze({ attemptId, generation, delivery, ...(handoffStart ? { handoffStart } : {}), ...(treeExclusions ? { treeExclusions } : {}), observedKind: binding.observedKind, observedRevision: binding.observedRevision, evaluationObserved, reservedAtMs,
    provider: evaluated?.provider ?? pin?.provider ?? record?.profile.adapterId ?? null, model,
    sealedAtMs: sealed && sealed.identity.attemptId === attemptId ? sealed.sealedAt : null,
    dispatch });
}

/** Current approvals retain decided/expired history. Pending requests and newest expiry lead the bounded page;
 * status is inside the sealed snapshot (the MAC is not verified here, so summary is display data only). */
function currentApprovals(db: DatabaseSync, limit: number, diagnostics: string[], version: number, scopeIds?: readonly string[], run?: { scopeId: string; runId: string }): MonitorLedgerApproval[] {
  const within = scopedTo('scope_id', scopeIds);
  const rows = db.prepare(`SELECT scope_id,approval_id,snapshot FROM approvals WHERE current=1${within.sql}${run ? ` AND scope_id=? AND run_id=?${version >= APPROVAL_SUBJECT_VERSION ? " AND subject_kind='task'" : ''}` : ''}
    ORDER BY (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.status')='pending' ELSE 1 END) DESC,
    (CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.request.expiresAt') END) DESC,scope_id,approval_id LIMIT ?`).all(...within.args, ...(run ? [run.scopeId, run.runId] : []), limit + 1);
  if (rows.length > limit) diagnostics.push('info:approvals-truncated');
  return rows.slice(0, limit).flatMap(row => {
    try {
      const record = approvalRecordSchema.parse(json(row.snapshot)), request = record.request, subject = approvalSubject(request);
      if (request.scopeId !== row.scope_id || request.approvalId !== row.approval_id) throw new Error();
      return [Object.freeze({ status: record.status, scopeId: request.scopeId, approvalId: request.approvalId, subjectKind: subject.kind, runId: subject.kind === 'task' || subject.kind === 'run-create' ? subject.runId : null,
        taskId: subject.kind === 'task' ? subject.taskId : null, summary: request.summary, createdAtMs: request.createdAt, expiresAtMs: request.expiresAt })];
    } catch (error) { recordOnly(error); diagnostics.push(`approval-corrupt:${row.scope_id}/${row.approval_id}`); return []; }
  });
}

/** Installation-wide pools: capacity from `execution_pools`, occupancy recomputed from every Run's progress (the reservation rule), hold (v44).
 * M-VIS: with `poolIds` only those pools and only the Runs bound to them are read (the progress of other pools' Runs is never loaded). */
function pools(db: DatabaseSync, version: number, diagnostics: string[], poolIds?: readonly string[]): MonitorLedgerPool[] {
  const occupancy = new Map<string, { execution: number; inFlight: number }>(), bound = scopedTo("(CASE WHEN json_valid(policy) THEN json_extract(policy,'$.poolId') END)", poolIds, 'WHERE');
  for (const row of db.prepare(`SELECT CASE WHEN json_valid(policy) THEN json_extract(policy,'$.poolId') END AS pool_id,
    CASE WHEN json_valid(snapshot) THEN json_extract(snapshot,'$.progress') END AS progress FROM runs${bound.sql}`).all(...bound.args)) {
    if (typeof row.pool_id !== 'string') continue;
    try {
      const measured = measureTaskOccupancy(json(row.progress)), sum = occupancy.get(row.pool_id) ?? { execution: 0, inFlight: 0 };
      occupancy.set(row.pool_id, { execution: sum.execution + measured.execution, inFlight: sum.inFlight + measured.inFlight });
    } catch { diagnostics.push('pool-occupancy-corrupt:' + row.pool_id); }
  }
  const within = scopedTo('pool_id', poolIds, 'WHERE');
  return db.prepare(`SELECT pool_id,policy FROM execution_pools${within.sql} ORDER BY pool_id`).all(...within.args).flatMap(row => {
    try {
      const pool = executionPoolSchema.parse(json(row.policy)); if (pool.poolId !== row.pool_id) throw new Error();
      const changed = version >= POOL_CAPACITY_LEDGER_VERSION ? db.prepare('SELECT record FROM execution_pool_capacities WHERE pool_id=?').get(pool.poolId) : null;
      const receipt = changed ? poolCapacityReceiptSchema.parse(json(changed.record)) : null;
      if (receipt && (receipt.poolId !== pool.poolId || !receipt.changed)) throw new Error();
      const capacity = receipt?.next ?? pool.capacity;
      const held = version >= POOL_HOLD_LEDGER_VERSION ? db.prepare('SELECT state,record FROM execution_pool_holds WHERE pool_id=?').get(pool.poolId) : undefined;
      const hold = held ? poolHoldRecordSchema.parse(json(held.record)) : null;
      if (hold && (hold.poolId !== pool.poolId || hold.state !== held!.state)) throw new Error();
      const used = occupancy.get(pool.poolId) ?? { execution: 0, inFlight: 0 };
      return [Object.freeze({ poolId: pool.poolId, executionSlots: capacity.executionSlots, inFlightSlots: capacity.inFlightSlots, ...used,
        hold: hold ? Object.freeze({ state: hold.state, changedAtMs: hold.changedAtMs, changedBy: hold.changedBy.subject }) : null })];
    } catch (error) { recordOnly(error); diagnostics.push('pool-corrupt:' + row.pool_id); return []; }
  });
}

/** One Run's evaluation receipts in write order, through `run_receipts_evaluation` (the expressions repeat the index exactly). */
const runEvaluationReceipts = (db: DatabaseSync, run: { scopeId: string; runId: string }) => db.prepare(`SELECT scope_id,command_id,command FROM run_receipts WHERE scope_id=?
  AND (CASE WHEN json_valid(command) THEN json_extract(command,'$.evaluation.identity.runId') END)=?
  AND (CASE WHEN json_valid(command) THEN json_extract(command,'$.action') END)='apply-task-evaluation' ORDER BY rowid`).all(run.scopeId, run.runId);
/** One Run's creation and reservation receipts. No index names a reservation's Run, so the read starts at the creation receipt, which precedes them. */
function runAdmissionReceipts(db: DatabaseSync, run: { scopeId: string; runId: string }) {
  const created = db.prepare(`SELECT rowid,scope_id,command FROM run_receipts WHERE scope_id=? AND json_valid(command)
    AND CASE WHEN json_valid(command) THEN json_extract(command,'$.action') END='create-run' AND json_extract(command,'$.identity.runId')=? ORDER BY rowid`).all(run.scopeId, run.runId);
  return [...created, ...db.prepare(`SELECT scope_id,command FROM run_receipts NOT INDEXED WHERE rowid>? AND scope_id=?
    AND CASE WHEN json_valid(command) THEN json_extract(command,'$.action')='reserve-run-tasks' AND json_extract(command,'$.runId')=? END`)
    .all(Number(created[0]?.rowid ?? 0), run.scopeId, run.runId)];
}

/** Scan evaluations once, limited to admitted scopes when supplied. */
function groupEvaluationRows(db: DatabaseSync, scopeIds?: readonly string[]): ReadonlyMap<string, readonly { commandId: string; command: string }[]> {
  const rows = new Map<string, { commandId: string; command: string }[]>(), within = scopedTo('scope_id', scopeIds);
  for (const row of db.prepare(`SELECT scope_id,command_id,command,json_extract(command,'$.evaluation.identity.runId') AS run_id FROM run_receipts WHERE CASE WHEN json_valid(command)
    THEN json_extract(command,'$.action')='apply-task-evaluation' ELSE 0 END${within.sql}`).all(...within.args)) if (typeof row.run_id === 'string') {
    const key = monitorRunKey(String(row.scope_id), row.run_id), list = rows.get(key) ?? []; list.push({ commandId: String(row.command_id), command: String(row.command) }); rows.set(key, list); }
  return rows;
}

/** M-VIS index: which scopes (Runs and current approvals) and pools exist — ids only, from one read-only transaction. No Run snapshot,
 * receipt, occupancy or holder is read, so the caller can decide admission before {@link scanMonitorLedger} reads anything scoped. */
export function indexMonitorLedger(path: string, input: { busyTimeoutMs: number }): MonitorLedgerIndex {
  const options = optionsSchema.pick({ busyTimeoutMs: true }).safeParse(input);
  if (typeof path !== 'string' || !path || !options.success) throw new AttemptStoreError('ATTEMPT_STORE_OPTIONS');
  let db: DatabaseSync;
  try { db = openLedgerDatabase(path, { readOnly: true, timeout: options.data.busyTimeoutMs }); } catch (error) { throw sqliteFailure(error); }
  try { return ledgerTransaction(db, () => {
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
    if (!Number.isSafeInteger(version) || version < RUN_LEDGER_VERSION || version > CURRENT_LEDGER_VERSION) return Object.freeze({ ledgerVersion: version, scopeIds: [], poolIds: [] });
    const ids = (sql: string, column: string) => db.prepare(sql).all().map(row => String(row[column]));
    const scopes = new Set(ids('SELECT DISTINCT scope_id FROM runs', 'scope_id'));
    if (version >= APPROVAL_LEDGER_VERSION) for (const id of ids('SELECT DISTINCT scope_id FROM approvals WHERE current=1', 'scope_id')) scopes.add(id);
    return Object.freeze({ ledgerVersion: version, scopeIds: Object.freeze([...scopes].sort()), poolIds: Object.freeze(ids('SELECT pool_id FROM execution_pools ORDER BY pool_id', 'pool_id')) });
  }, { mode: 'read' }); } finally { db.close(); }
}

// Page keys come from validated snapshots. Batch the point reads, then use the same identity and schema checks as a single Run.
type StatusAttempt = {
  dispatch: { record: unknown } | null; evaluated: boolean; log: { record: unknown } | null;
  handoff: { command: unknown; snapshot: unknown } | null; exclusion: { command: unknown } | null;
};
function statusEvidence(db: DatabaseSync, version: number, page: readonly RunSnapshot[]) {
  const ids = JSON.stringify(page.map(({ identity }) => [identity.scopeId, identity.runId]));
  const commands = db.prepare(`SELECT scope_id,command FROM json_each(?) k CROSS JOIN run_receipts
    WHERE scope_id=k.value->>0 AND json_valid(command) AND CASE WHEN json_valid(command) THEN json_extract(command,'$.action') END='create-run'
    AND json_extract(command,'$.identity.runId')=k.value->>1 ORDER BY run_receipts.rowid`).all(ids);
  const evaluations = new Map<string, { commandId: string; command: string }[]>();
  const evaluated = db.prepare(`SELECT scope_id,command_id,command,k.value->>1 AS run_id FROM json_each(?) k CROSS JOIN run_receipts
    WHERE scope_id=k.value->>0 AND (CASE WHEN json_valid(command) THEN json_extract(command,'$.evaluation.identity.runId') END)=k.value->>1
    AND (CASE WHEN json_valid(command) THEN json_extract(command,'$.action') END)='apply-task-evaluation' ORDER BY run_receipts.rowid`).all(ids);
  for (const row of evaluated) {
    const key = monitorRunKey(String(row.scope_id), String(row.run_id)), list = evaluations.get(key) ?? [];
    list.push({ commandId: String(row.command_id), command: String(row.command) }); evaluations.set(key, list);
    commands.push(row);
  }
  const open = page.filter(run => run.state.kind !== 'terminal');
  if (open.length) {
    const within = scopedTo('scope_id', [...new Set(open.map(run => run.identity.scopeId))], 'WHERE');
    for (const row of db.prepare(`SELECT scope_id,command FROM run_receipts${within.sql} AND CASE WHEN json_valid(command) THEN
      json_extract(command,'$.action')='reserve-run-tasks' AND (scope_id,json_extract(command,'$.runId')) IN
      (SELECT value->>0,value->>1 FROM json_each(?)) END`).all(...within.args, JSON.stringify(open.map(({ identity }) => [identity.scopeId, identity.runId])))) commands.push(row);
  }
  const bindings = page.flatMap(run => run.bindings);
  const keys = bindings.map(({ identity: id, observedRevision }) => [id.scopeId, id.attemptId, handoffEventCommandId(id), workerTreeExclusionCommandId(id), id.runId, observedRevision]);
  const attempts = new Map<string, StatusAttempt>();
  for (const row of db.prepare(`SELECT k.key,d.record,h.command,h.snapshot,x.command AS excluded,
    ${version >= WORKER_EVENT_LOG_LEDGER_VERSION ? 'l.record' : 'NULL'} AS log,
    ${version >= INTENT_LEDGER_VERSION ? 'e.attempt_revision' : 'NULL'} AS evaluated
    FROM json_each(?) k LEFT JOIN dispatches d ON d.scope_id=k.value->>0 AND d.attempt_id=k.value->>1
    LEFT JOIN attempt_receipts h ON h.scope_id=k.value->>0 AND h.command_id=k.value->>2
    LEFT JOIN attempt_receipts x ON x.scope_id=k.value->>0 AND x.command_id=k.value->>3
    ${version >= WORKER_EVENT_LOG_LEDGER_VERSION ? 'LEFT JOIN worker_event_logs l ON l.scope_id=k.value->>0 AND l.attempt_id=k.value->>1' : ''}
    ${version >= INTENT_LEDGER_VERSION ? 'LEFT JOIN task_evaluation_observations e ON e.scope_id=k.value->>0 AND e.attempt_id=k.value->>1 AND e.run_id=k.value->>4 AND e.attempt_revision=k.value->>5' : ''}`).all(JSON.stringify(keys))) {
    attempts.set(MonitorApplication.attemptKey(bindings[Number(row.key)]!.identity), {
      dispatch: row.record === null ? null : { record: row.record }, evaluated: row.evaluated !== null,
      log: row.log === null ? null : { record: row.log }, handoff: row.command === null ? null : { command: row.command, snapshot: row.snapshot },
      exclusion: row.excluded === null ? null : { command: row.excluded },
    });
  }
  return { attempts, commands, evaluations };
}
