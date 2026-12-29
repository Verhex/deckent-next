import { readDispatchFence, readRunBoundDispatch } from '#adapters/core/run-store/index.js';
import { grantDispatchLaunch } from './launch.js';
import { SqliteRunDispatch } from './run-dispatch.js';
import { artifactReceiptSchema, type ArtifactReceipt } from '#capabilities/index.js';
import type { DatabaseSync } from 'node:sqlite';
import { isLiveOperatorHold, readRunHold, verifiedPrincipalSchema, type VerifiedPrincipal, attemptSnapshotSchema, sameAttemptIdentity, type LostDispatchAction, attemptResourceReceiptSchema } from '#domain/index.js';
import { dispatchInventoryQuerySchema, type DispatchInventoryQuery, dispatchClaimSchema, dispatchAdmissionSchema, dispatchTerminalSchema, dispatchRecordSchema, DispatchError,
  projectDispatchTerminal, projectDispatchCancellation, mergeDispatchTerminal, sandboxRequestSchema, sameSandboxRequest, type DispatchClaim, type DispatchAdmission, type SupervisorProfileValidator, type LaunchRequest, type DispatchTerminal, type DispatchRecord, type DispatchStore } from '#engine/index.js';
import { sqliteFailure, ledgerTransaction, writeAttemptResourceReceipt } from '#adapters/core/sqlite-ledger/index.js';

type DispatchResource = Parameters<DispatchStore['finishDispatch']>[2];

export class SqliteDispatchJournal {
  constructor(private readonly db: DatabaseSync, private readonly profiles?: SupervisorProfileValidator) {}
  private read(request: DispatchClaim['request']): DispatchRecord | null {
    const identity = request.identity;
    const row = this.db.prepare('SELECT record FROM dispatches WHERE scope_id=? AND attempt_id=?').get(identity.scopeId, identity.attemptId);
    if (!row) return null;
    let record;
    try { record = dispatchRecordSchema.parse(JSON.parse(String(row.record))); } catch { throw new DispatchError('DISPATCH_CORRUPT'); }
    if (!sameSandboxRequest(record.request, request)) throw new DispatchError('DISPATCH_CONFLICT');
    return record;
  }
  private assertNotFenced(record: DispatchRecord, action: Exclude<LostDispatchAction, 'release-slot'>): void {
    void action; if (readDispatchFence(this.db, record)) throw new DispatchError('DISPATCH_FENCED');
  }
  async listDispatches(input: DispatchInventoryQuery, selection?: { attemptIds: readonly string[]; window: number }) {
    const query = dispatchInventoryQuerySchema.parse(input);
    try {
      // Keep the monitor's original inventory window even when only a few live attempts need observation.
      const within = selection ? `AND d.attempt_id IN (SELECT value FROM json_each(?))
        AND d.attempt_id IN (SELECT attempt_id FROM dispatches WHERE scope_id=? ORDER BY attempt_id LIMIT ?)` : '';
      const rows = this.db.prepare(`SELECT d.attempt_id,d.record,a.snapshot FROM dispatches d LEFT JOIN attempts a ON a.scope_id=d.scope_id AND a.attempt_id=d.attempt_id
        WHERE d.scope_id=? AND (? IS NULL OR d.attempt_id>?) ${within} ORDER BY d.attempt_id LIMIT ?`)
        .all(query.scopeId, query.after, query.after, ...(selection ? [JSON.stringify(selection.attemptIds), query.scopeId, selection.window] : []), query.limit + 1);
      const entries = rows.slice(0, query.limit).map(row => {
        let record; let attempt;
        try { record = dispatchRecordSchema.parse(JSON.parse(String(row.record))); attempt = attemptSnapshotSchema.parse(JSON.parse(String(row.snapshot))); } catch { throw new DispatchError('DISPATCH_CORRUPT'); }
        if (record.request.identity.scopeId !== query.scopeId || record.request.identity.attemptId !== row.attempt_id || !sameAttemptIdentity(record.request.identity, attempt.identity)) throw new DispatchError('DISPATCH_CORRUPT');
        return Object.freeze({ ...(readDispatchFence(this.db, record) ? { fenced: true } : {}), identity: record.request.identity, owner: record.owner, launch: record.launch, terminal: record.terminal,
          cancellationRequested: attempt.cancelRequested, outputRecorded: !!record.output });
      });
      return Object.freeze({ entries: Object.freeze(entries), nextAfter: rows.length > query.limit ? entries.at(-1)!.identity.attemptId : null });
    } catch (error) { throw sqliteFailure(error); }
  }
  async requestDispatchCancellation(input: DispatchClaim['request'], actor: VerifiedPrincipal) {
    const request = sandboxRequestSchema.parse(input); const principal = verifiedPrincipalSchema.parse(actor);
    if (!principal.scopeIds.includes(request.identity.scopeId)) throw new DispatchError('DISPATCH_NOT_ADMITTED');
    return ledgerTransaction(this.db, () => {
      const existing = this.read(request);
      if (!existing) throw new DispatchError('DISPATCH_NOT_ADMITTED');
      if (existing.terminal || existing.cancellation) return existing;
      const identity = request.identity;
      const row = this.db.prepare('SELECT snapshot FROM attempts WHERE scope_id=? AND attempt_id=?').get(identity.scopeId, identity.attemptId);
      if (!row) throw new DispatchError('DISPATCH_CORRUPT');
      let current;
      try { current = attemptSnapshotSchema.parse(JSON.parse(String(row.snapshot))); } catch { throw new DispatchError('DISPATCH_CORRUPT'); }
      const next = projectDispatchCancellation(current, { request, owner: existing.owner });
      const record = dispatchRecordSchema.parse({ ...existing, cancellation: { id: principal.id, issuer: principal.issuer, subject: principal.subject } });
      const updated = this.db.prepare('UPDATE attempts SET revision=?,snapshot=? WHERE scope_id=? AND attempt_id=? AND revision=?')
        .run(next.revision, JSON.stringify(next), identity.scopeId, identity.attemptId, current.revision);
      if (updated.changes !== 1) throw new DispatchError('DISPATCH_CONFLICT');
      this.db.prepare('UPDATE dispatches SET record=? WHERE scope_id=? AND attempt_id=?').run(JSON.stringify(record), identity.scopeId, identity.attemptId);
      return record;
    });
  }
  private write(record: DispatchRecord) {
    this.db.prepare('UPDATE dispatches SET record=? WHERE scope_id=? AND attempt_id=?').run(JSON.stringify(record), record.request.identity.scopeId, record.request.identity.attemptId);
    return record;
  }
  /** An older observer left no timestamp. Start once under the journal lock, never on an inspection read. */
  startExitEvidenceWait(identity: DispatchClaim['request']['identity'], since: number, timeoutMs: number) {
    return ledgerTransaction(this.db, () => {
      const { run, dispatch } = readRunBoundDispatch(this.db, identity);
      if (dispatch?.terminal?.interrupted !== null || dispatch.exitEvidenceWait) return dispatch;
      if (run.cancelRequested || !run.bindings.some(b => sameAttemptIdentity(b.identity, identity) && b.observedKind === 'exited')
        || !run.progress.some(t => t.taskId === identity.taskId && t.phase === 'evaluating' && !t.unresolvedEffects)) return null;
      this.assertNotFenced(dispatch, 'finish-dispatch');
      return this.write(dispatchRecordSchema.parse({ ...dispatch, exitEvidenceWait: { since, deadline: since + timeoutMs } }));
    });
  }
  /** Launch evidence of a granted, unfenced dispatch, each written once: the container id when `create` returned (S6R-1, before `start`), then
   * the incarnation, which must be that container (older records have no id to compare). The same value replays; another one conflicts. */
  private retainLaunch(claim: DispatchClaim, evidence: Readonly<{ containerId: string } | { worker: NonNullable<DispatchRecord['worker']> }>) {
    return ledgerTransaction(this.db, () => {
      const existing = this.read(claim.request);
      if (!existing || existing.owner !== claim.owner || existing.launch !== 'granted') throw new DispatchError('DISPATCH_CONFLICT');
      if (readDispatchFence(this.db, existing)) throw new DispatchError('DISPATCH_FENCED');
      const merged = { ...existing, ...evidence, ...('worker' in evidence && evidence.worker.kind === 'process' ? { schemaVersion: 3 as const } : {}) }, same = (key: 'containerId' | 'worker') => JSON.stringify(existing[key]) === JSON.stringify(merged[key]);
      if ((existing.containerId !== undefined && !same('containerId')) || (existing.worker && !same('worker'))) throw new DispatchError('DISPATCH_CONFLICT');
      const parsed = dispatchRecordSchema.safeParse(merged);
      if (!parsed.success) throw new DispatchError('DISPATCH_CONFLICT');
      return same('containerId') && same('worker') ? existing : this.write(parsed.data);
    });
  }
  async retainDispatchContainer(claim: DispatchClaim, containerId: string, now: number) {
    const recorded = this.retainLaunch(claim, { containerId });
    const { state } = readRunBoundDispatch(this.db, claim.request.identity).run;
    if (recorded.terminal || (readRunHold(state) && !isLiveOperatorHold(state, now))) throw new DispatchError('DISPATCH_FENCED');
    return recorded;
  }
  async retainDispatchWorker(claim: DispatchClaim, worker: NonNullable<DispatchRecord['worker']>) { return this.retainLaunch(claim, { worker }); }
  /** Output (any time) and patch (after the terminal) receipts, each retained once for the dispatch's scope; a different receipt conflicts. */
  private retainArtifact(input: DispatchClaim, value: ArtifactReceipt, kind: 'output' | 'patch') {
    const claim = dispatchClaimSchema.parse(input); const receipt = artifactReceiptSchema.parse(value);
    if (receipt.scopeId !== claim.request.identity.scopeId) throw new DispatchError('DISPATCH_CONFLICT');
    return ledgerTransaction(this.db, () => {
      const existing = this.read(claim.request);
      if (!existing || existing.owner !== claim.owner) throw new DispatchError('DISPATCH_CONFLICT');
      this.assertNotFenced(existing, kind);
      if (kind === 'patch' && !existing.terminal) throw new DispatchError('DISPATCH_CONFLICT');
      const kept = existing[kind];
      if (kept) {
        if (kept.digest !== receipt.digest || kept.byteLength !== receipt.byteLength || kept.scopeId !== receipt.scopeId) throw new DispatchError('DISPATCH_CONFLICT');
        return existing;
      }
      return this.write(dispatchRecordSchema.parse({ ...existing, [kind]: receipt }));
    });
  }
  async retainDispatchOutput(input: DispatchClaim, value: ArtifactReceipt) { return this.retainArtifact(input, value, 'output'); }
  async retainDispatchPatch(input: DispatchClaim, value: ArtifactReceipt) { return this.retainArtifact(input, value, 'patch'); }
  async readDispatch(request: DispatchClaim['request']) {
    const parsed = sandboxRequestSchema.parse(request);
    try { return this.read(parsed); } catch (error) { throw sqliteFailure(error); }
  }
  async claimDispatch(input: DispatchAdmission, now: number, restart?: () => void) {
    const claim = dispatchAdmissionSchema.parse(input);
    if (!this.profiles) throw new DispatchError('DISPATCH_PROFILE_VALIDATION_REQUIRED');
    if (this.profiles.validate(claim.profile) !== undefined) throw new DispatchError('DISPATCH_PROFILE_VALIDATION_REQUIRED');
    return ledgerTransaction(this.db, () => {
      const existing = this.read(claim.request);
      if (existing) return Object.freeze({ acquired: false, record: existing });
      const identity = claim.request.identity;
      const row = this.db.prepare('SELECT snapshot FROM attempts WHERE scope_id=? AND attempt_id=?').get(identity.scopeId, identity.attemptId);
      if (!row) throw new DispatchError('DISPATCH_NOT_ADMITTED');
      let attempt;
      try { attempt = attemptSnapshotSchema.parse(JSON.parse(String(row.snapshot))); } catch { throw new DispatchError('DISPATCH_CORRUPT'); }
      if (!sameAttemptIdentity(identity, attempt.identity) || attempt.cancelRequested || attempt.lastObservation !== null) throw new DispatchError('DISPATCH_NOT_ADMITTED');
      new SqliteRunDispatch(this.db).admit(identity, now, restart);
      const record = dispatchRecordSchema.parse({ schemaVersion: 2, ...claim, launch: 'pending', terminal: null });
      this.db.prepare('INSERT INTO dispatches(scope_id,attempt_id,record) VALUES(?,?,?)').run(identity.scopeId, identity.attemptId, JSON.stringify(record));
      return Object.freeze({ acquired: true, record });
    });
  }
  async grantLaunch(input: LaunchRequest, timing: import('#domain/index.js').RunLifecycleTiming) { return ledgerTransaction(this.db, () => grantDispatchLaunch(this.db, input, timing)); }
  private retainResource(existing: DispatchRecord, resource: DispatchResource, now: number) {
    const worker = existing.worker;
    if (existing.launch !== 'granted' || worker?.kind !== 'process' || !resource || resource.worker?.kind !== 'process' || worker.pid !== resource.worker.pid || worker.startedAt !== resource.worker.startedAt) return;
    const result = attemptResourceReceiptSchema.safeParse(resource.receipt);
    if (!result.success) return;
    const identity = existing.request.identity;
    this.db.exec('SAVEPOINT attempt_resource_receipt');
    try {
      const { run } = readRunBoundDispatch(this.db, identity);
      const agent = run.execution.tasks.find(task => task.taskId === identity.taskId)?.agent;
      writeAttemptResourceReceipt(this.db, identity, result.data, now, agent);
    } catch { this.db.exec('ROLLBACK TO attempt_resource_receipt'); }
    this.db.exec('RELEASE attempt_resource_receipt');
  }
  async finishDispatch(input: DispatchClaim, value: DispatchTerminal, timing: import('#domain/index.js').RunLifecycleTiming, resource?: DispatchResource, exitEvidenceTimeoutMs?: number) {
    const claim = dispatchClaimSchema.parse(input); const terminal = dispatchTerminalSchema.parse(value);
    return ledgerTransaction(this.db, () => {
      const existing = this.read(claim.request);
      if (!existing || existing.owner !== claim.owner) throw new DispatchError('DISPATCH_CONFLICT');
      this.assertNotFenced(existing, 'finish-dispatch');
      if (existing.terminal) {
        const merged = mergeDispatchTerminal(existing.terminal, terminal);
        this.retainResource(existing, resource, timing.now);
        if (merged === existing.terminal) return existing;
        const { exitEvidenceWait, ...rest } = existing;
        const enriched = this.write(dispatchRecordSchema.parse({ ...rest, terminal: merged, ...(merged.interrupted === null && exitEvidenceWait ? { exitEvidenceWait } : {}) }));
        if (existing.terminal.interrupted === null && merged.interrupted !== null) new SqliteRunDispatch(this.db).enrichExit(enriched);
        return enriched;
      }
      const identity = claim.request.identity;
      const row = this.db.prepare('SELECT snapshot FROM attempts WHERE scope_id=? AND attempt_id=?').get(identity.scopeId, identity.attemptId);
      if (!row) throw new DispatchError('DISPATCH_CORRUPT');
      let current;
      try { current = attemptSnapshotSchema.parse(JSON.parse(String(row.snapshot))); } catch { throw new DispatchError('DISPATCH_CORRUPT'); }
      const projected = projectDispatchTerminal(current, claim, terminal);
      const written = this.db.prepare('UPDATE attempts SET revision=?,snapshot=? WHERE scope_id=? AND attempt_id=? AND revision=?')
        .run(projected.revision, JSON.stringify(projected), identity.scopeId, identity.attemptId, current.revision);
      if (written.changes !== 1) throw new DispatchError('DISPATCH_CONFLICT');
      const record = dispatchRecordSchema.parse({ ...existing, terminal, ...(terminal.interrupted === null && exitEvidenceTimeoutMs !== undefined
        ? { exitEvidenceWait: { since: timing.now, deadline: timing.now + exitEvidenceTimeoutMs } } : {}) });
      new SqliteRunDispatch(this.db).project(projected, timing, record);
      this.write(record);
      this.retainResource(record, resource, timing.now);
      return record;
    });
  }
}
