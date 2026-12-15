import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { setImmediate as yieldRead, setTimeout as pause } from 'node:timers/promises';
import type { DatabaseSync } from 'node:sqlite';
import { ErrorRegistry, getConfigFieldDefault } from '#platform/index.js';
import { approvalRecordSchema, approvalSubject, loadedRunSchema, readWorkerModelPin, runIdentitySchema, type RunSnapshot } from '#domain/index.js';
import { MonitorApplication, runExecutionPolicySchema, summarizeMonitorRun,
  type MonitorLedgerApproval, type MonitorLedgerRun, type WorkerObservation } from '#engine/index.js';
import { CURRENT_LEDGER_VERSION, decodeStored, ledgerTransaction, openSqliteLedgerReadOnly, readQuotaHolds,
  ledgerFileIdentity, requireLedgerVersion, sidecarFreeLedgerPath, type SqliteLedgerOptions } from '#adapters/core/sqlite-ledger/index.js';
import limits from './run-page-limits.json' with { type: 'json' };
import { blockerAttempt, CorruptDispatch } from './reader.js';

type Section = 'open' | 'terminal';
type Cursor = { section: Section; runId: string; openSet: string };
// Process-local authenticity distinguishes edits from drift. The tag grants no access.
const cursorKey = randomBytes(32);
const tag = (scopeId: string, filter: string, cursor: Cursor) => createHmac('sha256', cursorKey)
  .update(JSON.stringify([scopeId, filter, cursor.section, cursor.runId, cursor.openSet])).digest();
interface Page {
  scopeId: string; filter: 'all' | 'attention'; limit: number; after: (Cursor & { tag: string }) | null;
  access: { allowByDefault: boolean; exceptions: readonly string[] };
  batchSize: number; checkBudget(): void; giveWay?(): boolean;
  workerStatus: 'complete' | 'truncated' | 'unavailable';
  observedAt: number; approvals: boolean; workers: readonly WorkerObservation[];
  waits(tasks: RunSnapshot['execution']['tasks']): MonitorLedgerRun['workerWaits'];
}
class CorruptRun extends Error {}
const corrupt = () => new CorruptRun();
type Unreadable = { runs: number; approvals: number; dispatches: number };
const invalid = () => ErrorRegistry.createError('RUN_LIST_CURSOR_INVALID');

// The v4 writer puts the Run id first in identity. Only a canonical, unbound snapshot can
// share its body: bindings and answers would require checking embedded Run identities.
const prefix = '{"schemaVersion":4,"identity":{"runId":';
const runIdSchema = runIdentitySchema.unwrap().shape.runId;
type Decoded = { raw: string; policy: string; snapshot: RunSnapshot; capacity: MonitorLedgerRun['capacity']; pinned?: boolean; shared?: boolean };
type Body = { start: number; entry: Decoded };
let recent: ReturnType<typeof rowReader> | undefined;
function rowReader(context: string, scopeId: string) {
  const decoded = new Map<string, Decoded>(), bodies: Body[] = [];
  let retained = 0;
  return { context, decode(runId: string, revision: unknown, raw: unknown, policy: unknown): Decoded {
    if (typeof raw !== 'string' || typeof policy !== 'string') throw corrupt();
    const prior = decoded.get(runId);
    if (prior && prior.snapshot.revision === revision && prior.raw === raw && prior.policy === policy) return prior;
    const encoded = JSON.stringify(runId), offset = prefix.length + encoded.length;
    const canonicalId = raw.startsWith(prefix) && raw.startsWith(encoded, prefix.length);
    if (canonicalId) for (const { entry, start } of bodies) {
      if (entry.snapshot.revision !== revision || entry.policy !== policy || raw.length - offset !== entry.raw.length - start
        || raw.slice(offset) !== entry.raw.slice(start)) continue;
      if (!runIdSchema.safeParse(runId).success) throw corrupt();
      return entry;
    }
    const snapshot = decodeStored(loadedRunSchema, raw, corrupt, value => value.revision === revision
      && value.identity.scopeId === scopeId && value.identity.runId === runId);
    const capacity = snapshot.state.kind === 'terminal' ? undefined : decodeStored(runExecutionPolicySchema, policy, corrupt).capacity;
    const entry: Decoded = { raw, policy, snapshot, capacity };
    if (prior) { retained -= prior.raw.length + prior.policy.length; decoded.delete(runId); }
    const units = raw.length + policy.length;
    if (decoded.size + bodies.length < limits.maxCachedRows && retained + units <= limits.maxStoredCodeUnits) {
      retained += units;
      // Round-trip equality rules out duplicate JSON keys shadowing the verified identity.
      if (canonicalId && bodies.length < limits.maxSharedBodies && !snapshot.bindings.length && !snapshot.previousBindings?.length
        && !snapshot.progress.some(task => task.inputAnswer) && raw === JSON.stringify(snapshot)) {
        entry.shared = true;
        bodies.push({ entry, start: offset });
      } else decoded.set(runId, entry);
    }
    return entry;
  } };
}

// A continuation remembers only the ids actually delivered. Immutable links allow replay and
// branching. Eviction breaks the chain explicitly instead of returning duplicates or skipping rows.
type Link = { previous: string | null; ids: string[]; frontier: number; context: string };
const links = new Map<string, Link>();
let held = 0;
function continuation(page: Page, context: string, frontier: number) {
  const { after } = page, seen = new Set<string>();
  let key = after?.openSet;
  while (key) {
    const link = links.get(key);
    if (!link || link.context !== context) throw ErrorRegistry.createError('RUN_LIST_CURSOR_STALE');
    for (const id of link.ids) seen.add(id);
    frontier = link.frontier;
    key = link.previous ?? undefined;
  }
  return { seen, frontier, remember(ids: string[]) {
    const previous = after?.openSet ?? null;
    const digest = createHash('sha256').update(JSON.stringify([context, frontier, previous, ids])).digest('hex');
    if (!links.has(digest)) {
      while (links.size && held + ids.length > limits.maxCursorIds) {
        const oldest = links.keys().next().value!;
        held -= links.get(oldest)!.ids.length;
        links.delete(oldest);
      }
      links.set(digest, { previous, ids, frontier, context });
      held += ids.length;
    }
    return digest;
  } };
}

/** Read only the monitor evidence used for state. No report, output, receipt scan or installation-wide pool aggregation. */
function summaries(db: DatabaseSync, page: Page, unreadable: Unreadable) {
  const { scopeId, observedAt } = page;
  const workers = new Map(page.workers.flatMap(worker => worker.identity ? [[MonitorApplication.attemptKey(worker.identity), worker] as const] : []));
  const intent = db.prepare('SELECT 1 FROM run_execution_intents WHERE scope_id=? AND run_id=?');
  const pending = page.approvals && db.prepare(`SELECT approval_id,task_id,snapshot FROM approvals
    WHERE scope_id=? AND run_id=? AND current=1 AND subject_kind='task'`);
  const any = pending && db.prepare('SELECT 1 FROM approvals WHERE scope_id=? LIMIT 1');
  const intents = db.prepare('SELECT 1 FROM run_execution_intents WHERE scope_id=? LIMIT 1');
  const empty = new Map<string, WorkerObservation>();
  return { any, intents, evidence(entry: Decoded, runId: string, hasApprovals: boolean, hasIntents: boolean) {
    const { snapshot: base, capacity } = entry;
    const snapshot = base.identity.runId === runId ? base : { ...base, identity: { ...base.identity, runId } };
    const open = snapshot.state.kind !== 'terminal';
    const approvals: MonitorLedgerApproval[] = [];
    if (open && hasApprovals && pending) for (const item of pending.iterate(scopeId, runId)) try {
      const { request, status } = decodeStored(approvalRecordSchema, item.snapshot, corrupt);
      const subject = approvalSubject(request);
      if (request.scopeId !== scopeId || request.approvalId !== item.approval_id || subject.kind !== 'task'
        || subject.runId !== runId || subject.taskId !== item.task_id) throw corrupt();
      if (status !== 'pending') continue;
      approvals.push({ scopeId, runId, taskId: subject.taskId, subjectKind: subject.kind, approvalId: request.approvalId,
        createdAtMs: request.createdAt, expiresAtMs: request.expiresAt, summary: '' });
    } catch (error) {
      if (!(error instanceof CorruptRun)) throw error;
      unreadable.approvals++;
    }
    const own = open && snapshot.bindings.length ? new Map<string, WorkerObservation>() : undefined;
    const attempts = open ? snapshot.bindings.map(binding => {
      const worker = workers.get(MonitorApplication.attemptKey(binding.identity));
      if (worker) own!.set(binding.identity.attemptId, worker);
      return blockerAttempt(db, CURRENT_LEDGER_VERSION, binding);
    }) : [];
    const admitted = open && hasIntents && !!intent.get(scopeId, runId);
    const pinned = open && (entry.pinned ??= snapshot.execution.tasks.some(task => !!readWorkerModelPin(task.profile.parameters)));
    const run: MonitorLedgerRun = { snapshot, attempts, poolId: null, createdAtMs: null, admitted,
      ...(open ? { quotaHolds: pinned ? readQuotaHolds(db, snapshot, observedAt) : [], workerWaits: admitted ? page.waits(snapshot.execution.tasks) ?? [] : [],
        capacity: capacity! } : {}) };
    return { run, workers: own ?? empty, approvals, observedAt, pool: null };
  } };
}
type Evidence = ReturnType<ReturnType<typeof summaries>['evidence']>;
const summarize = (input: Evidence) => summarizeMonitorRun(input, { scoped: true });
type Entry = { section: Section; row: number; evidence: Evidence; summary?: ReturnType<typeof summarize> };
const order = (a: Entry, b: Entry) => a.section === b.section ? b.row - a.row : a.section === 'open' ? -1 : 1;

/** One primary-key walk. A concurrent close cannot move a Run behind the scan.
 * Keep only the newest page. No iterator or transaction survives a yield. */
export async function readMonitorRunPage(path: string, options: SqliteLedgerOptions, page: Page) {
  const file = await ledgerFileIdentity(path);
  const db = openSqliteLedgerReadOnly(sidecarFreeLedgerPath(path), options);
  try {
    requireLedgerVersion(db, CURRENT_LEDGER_VERSION);
    const { scopeId, limit, filter, after: cursor, access } = page;
    const batchSize = Math.min(page.batchSize, getConfigFieldDefault('inspection').maxPageSize);
    if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw invalid();
    const exceptions = new Set(access.exceptions);
    const visible = (id: string) => access.allowByDefault !== exceptions.has(id);
    if (cursor) {
      const expected = tag(scopeId, filter, cursor), supplied = Buffer.from(cursor.tag, 'hex');
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected) || !visible(cursor.runId)
        || !db.prepare('SELECT 1 FROM runs WHERE scope_id=? AND run_id=?').get(scopeId, cursor.runId)) throw invalid();
    }
    const context = createHmac('sha256', cursorKey).update(JSON.stringify([path, file, scopeId, access.allowByDefault, [...exceptions].sort(), page.approvals])).digest('hex');
    if (recent?.context !== context) recent = rowReader(context, scopeId);
    const { decode } = recent;
    const initial = cursor ? 0 : Number(db.prepare('SELECT max(rowid) AS last FROM runs WHERE scope_id=?').get(scopeId)?.last ?? 0);
    const { seen, frontier, remember } = continuation(page, context, initial);
    const unreadable = { runs: 0, approvals: 0, dispatches: 0 };
    if (visible('') && db.prepare("SELECT 1 FROM runs WHERE scope_id=? AND run_id='' AND rowid<=?").get(scopeId, frontier)) unreadable.runs++;
    const { evidence, any, intents } = summaries(db, page, unreadable);
    const entries: Entry[] = [];
    // Within one observation, identical unbound bodies with no live inputs have the
    // same classification. Never carry a decision across requests or a new input.
    const repeated = new Map<Decoded, { admitted: MonitorLedgerRun['admitted']; summary: ReturnType<typeof summarize> }>();
    // Never fetch a denied snapshot. A fully readable scope can fetch the batch in one statement.
    const load = (!access.allowByDefault || exceptions.size) && db.prepare('SELECT revision,snapshot,policy FROM runs WHERE scope_id=? AND run_id=?');
    const columns = load ? 'rowid,run_id' : 'rowid,run_id,revision,snapshot,policy';
    const current = db.prepare(`SELECT ${columns} FROM runs WHERE scope_id=? AND run_id>? AND rowid<=? ORDER BY run_id LIMIT ?`);
    current.setReturnArrays(true);
    let total = 0, remaining = 0, key: string | Uint8Array = '';
    let slice = performance.now(), slowYield = false, busy = false;
    for (;;) {
      page.checkBudget();
      const contested = page.giveWay?.(), quota = contested ? 1 : batchSize;
      const count = ledgerTransaction(db, () => {
        const items = current.all(scopeId, key, frontier, quota);
        const hasApprovals = !!(any && any.get(scopeId)), hasIntents = !!intents.get(scopeId);
        const cutoff = entries.length === limit ? entries.at(-1) : undefined;
        for (const item of items) {
          const id = item[1], row = Number(item[0]);
          if (typeof id !== 'string' && !(id instanceof Uint8Array)) throw ErrorRegistry.createError('RUN_STORE_CORRUPT');
          key = id;
          if (typeof id !== 'string') { if (access.allowByDefault) unreadable.runs++; continue; }
          if (!visible(id)) continue;
          try {
            const data = load && load.get(scopeId, id);
            const decodedRow = data ? decode(id, data.revision, data.snapshot, data.policy) : decode(id, item[2], item[3], item[4]);
            const { snapshot } = decodedRow, open = snapshot.state.kind !== 'terminal';
            const section = open ? 'open' : 'terminal';
            const eligible = !seen.has(id);
            const keep = eligible && (!cutoff || (section === cutoff.section ? row > cutoff.row : open));
            if (filter === 'all' && !keep && (!open || (!snapshot.bindings.length && !hasApprovals))) {
              total++;
              if (eligible) remaining++;
              continue;
            }
            if (filter === 'attention' && snapshot.state.kind === 'terminal' && !['failed', 'incomplete'].includes(snapshot.state.outcome)) continue;
            const input = evidence(decodedRow, id, hasApprovals, hasIntents);
            let summary;
            if (filter === 'attention') {
              const { admitted, quotaHolds, workerWaits } = input.run;
              const share = decodedRow.shared && !input.approvals.length && !quotaHolds?.length && !workerWaits?.length;
              const prior = share ? repeated.get(decodedRow) : undefined;
              if (prior && prior.admitted === admitted) summary = { ...prior.summary, runId: id };
              else {
                summary = summarize(input);
                if (share) repeated.set(decodedRow, { admitted, summary });
              }
              if (!summary.attention) continue;
            }
            total++;
            if (eligible) remaining++;
            if (keep) entries.push({ section, row, evidence: input, ...(summary ? { summary } : {}) });
          } catch (error) {
            if (error instanceof CorruptRun) unreadable.runs++;
            else if (error instanceof CorruptDispatch) unreadable.dispatches++;
            else throw error;
          }
        }
        return items.length;
      }, { mode: 'read' });
      entries.sort(order);
      if (entries.length > limit) entries.length = limit;
      if (count < quota) break;
      // Yield every batch for prompt socket admission. Amortize costly background
      // callbacks over a short slice, yielding between single rows for an admitted peer.
      const now = performance.now();
      if (contested) await pause();
      else if (!busy || now - slice >= limits.busySliceMs) await yieldRead();
      else continue;
      slice = performance.now();
      // Direct readers have no contention signal, so always yield between batches.
      const slow = !!page.giveWay && !contested && slice - now >= limits.busyYieldMs;
      busy = slow && slowYield;
      slowYield = slow;
    }
    page.checkBudget();
    const runs = entries.map(entry => entry.summary ?? summarize(entry.evidence)), truncated = remaining > runs.length, last = entries.at(-1);
    const next = truncated && last ? { scopeId, filter, section: last.section, runId: runs.at(-1)!.runId, openSet: remember(runs.map(run => run.runId)) } : null;
    const nextAfter = next && { ...next, tag: tag(scopeId, filter, next).toString('hex') };
    return { schemaVersion: 1 as const, scopeId, filter, runs, total, truncated, nextAfter, workers: page.workerStatus, unreadable };
  } finally { db.close(); }
}
