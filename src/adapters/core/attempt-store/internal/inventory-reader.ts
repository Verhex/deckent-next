import { readRunPoolEvidence } from './run-pool-observation.js';
import { readIntegration } from './integration.js';
import { readRunBoundDispatch, readRunBoundTask, readRunReceipt, readRunSnapshot, SqliteRunWorkspaceCustody } from '#adapters/core/run-store/index.js';
import { readRunAcceptanceMetrics, readRunAcceptanceEvaluations, requireLedgerVersion, INTEGRATION_LEDGER_VERSION, DISPATCH_LEDGER_VERSION, RUN_LEDGER_VERSION, WORKER_EVENT_LOG_LEDGER_VERSION, sqliteFailure, sqliteLedgerOptionsSchema, openLedgerDatabase, decodeStored, type SqliteLedgerOptions, findCapacityResource, type CapacityResourceBinding } from '#adapters/core/sqlite-ledger/index.js';
import { approvalRecordSchema, attemptSnapshotSchema, identitySchema } from '#domain/index.js';
import type { DatabaseSync } from 'node:sqlite';
import { AttemptStoreError, type DispatchInventoryQuery, type DispatchInventoryStore } from '#engine/index.js';
import { SqliteDispatchJournal } from './dispatch.js';
import { SqliteWorkerEventLogs } from './worker-events.js';
import { SqliteRunProgression } from './progression.js';
import { SqliteEffectJournal } from '#adapters/core/sqlite-effect-store/index.js';
import { inventoryImage } from './inventory-image.js';
import { CURRENT_LEDGER_VERSION, readAttemptResourceReceipt } from '#adapters/core/sqlite-ledger/index.js';
export type SqliteInventoryOptions = Pick<SqliteLedgerOptions, 'busyTimeoutMs'>;
/** Existing ledger only: no creation, migrations, journal-mode changes or write methods.
 * WAL readers may use SQLite shared-memory bookkeeping. Path custody belongs to composition.
 */
export class SqliteInventoryReader implements DispatchInventoryStore {
  private readonly db: DatabaseSync;
  async findCapacityResource(binding: CapacityResourceBinding) { return findCapacityResource(this.db, binding); }
  async loadEffect(scopeId: string, commandId: string) { return new SqliteEffectJournal(this.db).loadEffect(scopeId, commandId); }
  /** BeUser DR2-05: where a Run's work was made (its recorded source), read without a writer. */
  async loadRunWorkspaceCustody(scopeId: string, runId: string) { return new SqliteRunWorkspaceCustody(this.db).loadRunWorkspaceCustody(scopeId, runId); }
  /** A single guarded image for membership, approval and effect. The caller must check it before disclosure. */
  static async snapshot(path: string, options: SqliteInventoryOptions, maximum: number) {
    const image = await inventoryImage(path, maximum, options.busyTimeoutMs);
    try { return new SqliteInventoryReader(path, options, image); }
    catch (error) { if (image.db.isOpen) image.db.close(); throw error; }
  }
  checkSnapshot() {
    if (!this.image) throw new AttemptStoreError('ATTEMPT_STORE_READ_UNAVAILABLE');
    this.image.check();
  }
  pinnedCompanies(scopeIds: readonly string[]) {
    const pins = new Map<string, string>();
    const select = this.db.prepare('SELECT company_id FROM scope_registry WHERE scope_id=?');
    for (const scope of scopeIds) {
      const row = select.get(scope);
      if (row) pins.set(scope, String(row.company_id));
    }
    return pins;
  }
  loadOperationApproval(scopeId: string, approvalId: string) {
    const row = this.db.prepare('SELECT snapshot,revision FROM approvals WHERE scope_id=? AND approval_id=?').get(scopeId, approvalId);
    return row && decodeStored(approvalRecordSchema, row.snapshot, () => new AttemptStoreError('ATTEMPT_STORE_CORRUPT'),
      record => record.request.scopeId === scopeId && record.request.approvalId === approvalId && record.revision === row.revision);
  }
  constructor(path: string, options: SqliteInventoryOptions, private readonly image?: Awaited<ReturnType<typeof inventoryImage>>) {
    const parsed = sqliteLedgerOptionsSchema.unwrap().pick({ busyTimeoutMs: true }).strict().safeParse(options);
    if (!parsed.success) throw new AttemptStoreError('ATTEMPT_STORE_OPTIONS');
    try { this.db = image?.db ?? openLedgerDatabase(path, { readOnly: true, timeout: parsed.data.busyTimeoutMs }); }
    catch (error) { throw readFailure(error); }
    try {
      requireLedgerVersion(this.db, image ? CURRENT_LEDGER_VERSION : DISPATCH_LEDGER_VERSION);
    } catch (error) { this.db.close(); throw readFailure(error); }
  }
  async loadIntegration(query: import('#engine/index.js').IntegrationQuery) {
    requireLedgerVersion(this.db, INTEGRATION_LEDGER_VERSION);
    try { return readIntegration(this.db, query); } catch (error) { throw readFailure(error); }
  }
  async loadBoundDispatch(identity: import('#domain/index.js').AttemptIdentity) {
    requireLedgerVersion(this.db, RUN_LEDGER_VERSION);
    return readRunBoundDispatch(this.db, identity).dispatch;
  }
  async loadBoundTask(identity: import('#domain/index.js').AttemptIdentity) {
    requireLedgerVersion(this.db, RUN_LEDGER_VERSION);
    return readRunBoundTask(this.db, identity);
  }
  async loadAttemptResourceReceipt(identity: import('#domain/index.js').AttemptIdentity) { return readAttemptResourceReceipt(this.db, identity); }
  async listDispatches(query: DispatchInventoryQuery) {
    try { return await new SqliteDispatchJournal(this.db).listDispatches(query); }
    catch (error) { throw readFailure(error); }
  }
  async receipt(scopeId: string, commandId: string) {
    try {
      const row = this.db.prepare('SELECT command,snapshot FROM attempt_receipts WHERE scope_id=? AND command_id=?').get(identitySchema.parse(scopeId), identitySchema.parse(commandId));
      if (!row) return null;
      const corrupt = () => new AttemptStoreError('ATTEMPT_STORE_CORRUPT');
      const snapshot = decodeStored(attemptSnapshotSchema, row.snapshot, corrupt, value => value.identity.scopeId === scopeId);
      if (typeof row.command !== 'string') throw corrupt();
      return Object.freeze({ commandId, command: row.command, snapshot });
    } catch (error) { throw readFailure(error); }
  }
  async loadRunReceipt(scopeId: string, commandId: string) {
    try {
      requireLedgerVersion(this.db, RUN_LEDGER_VERSION);
      return await readRunReceipt(this.db, scopeId, commandId);
    } catch (error) { throw readFailure(error); }
  }
  loadRunPoolEvidence(scopeId: string, runId: string) { return readRunPoolEvidence(this.db, scopeId, runId); }
  async loadRunEvaluations(snapshot: import('#domain/index.js').RunSnapshot) { try { requireLedgerVersion(this.db, RUN_LEDGER_VERSION); return readRunAcceptanceEvaluations(this.db, snapshot); } catch (error) { throw readFailure(error); } }
  async loadRunMetrics(snapshot: import('#domain/index.js').RunSnapshot) { try { return readRunAcceptanceMetrics(this.db, snapshot); } catch (error) { throw readFailure(error); } }
  async loadRun(scopeId: string, runId: string) {
    const scope = identitySchema.parse(scopeId); const run = identitySchema.parse(runId);
    try {
      requireLedgerVersion(this.db, RUN_LEDGER_VERSION);
      return readRunSnapshot(this.db, scope, run);
    } catch (error) { throw readFailure(error); }
  }
  readRunProgressionIntent(scopeId: string, runId: string, companyId: string) { return new SqliteRunProgression(this.db).intent(scopeId, runId, companyId); }
  async hasTaskEvaluation(identity: unknown, revision: number) {
    try {
      requireLedgerVersion(this.db, RUN_LEDGER_VERSION);
      return await new SqliteRunProgression(this.db).hasTaskEvaluation(identity, revision);
    } catch (error) { throw readFailure(error); }
  }
  /** Sealed worker event log record of one attempt (read-only; WORKER-CURRENCY-2 model rows on workers and run inspect). */
  async loadWorkerEventLog(scopeId: string, attemptId: string) {
    try {
      requireLedgerVersion(this.db, WORKER_EVENT_LOG_LEDGER_VERSION);
      return await new SqliteWorkerEventLogs(this.db).loadWorkerEventLog(scopeId, attemptId);
    } catch (error) { throw readFailure(error); }
  }
  close(): void { this.db.close(); }
}
function readFailure(error: unknown): unknown {
  const mapped = sqliteFailure(error);
  if (mapped !== error || error instanceof AttemptStoreError) return mapped;
  if (error && typeof error === 'object' && 'errcode' in error && typeof error.errcode === 'number') {
    return new AttemptStoreError([11, 26].includes(error.errcode & 255) ? 'ATTEMPT_STORE_CORRUPT' : 'ATTEMPT_STORE_READ_UNAVAILABLE');
  }
  return error;
}
