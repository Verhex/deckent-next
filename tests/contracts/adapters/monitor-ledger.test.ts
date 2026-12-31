import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { openSqliteAttemptStore, readMonitorRunPage, readMonitorLedger, type SqliteAttemptStore } from '#adapters/index.js';
import { openLedgerDatabase, CURRENT_LEDGER_VERSION, openSqliteLedger, upgradeExistingLedger } from '#adapters/core/sqlite-ledger/index.js';
import { sealApproval, verifyApproval, AuditApplication, ExecutionPoolHoldApplication, PoolControlPolicyAuthorization, projectResultBrief, resultBriefSchema } from '#engine/index.js';
import { createHmacIntegrity } from '#platform/index.js';
import type { AttemptIdentity } from '#domain/index.js';
import { fixtureExecution } from '../support/execution-registry.js';
import { custodyProfiles, dispatchAdmission, grantTestLaunch } from '../support/custody.js';
import { DOWNGRADE_TO_V35_LEDGER_SQL, DOWNGRADE_TO_V37_LEDGER_SQL, DOWNGRADE_TO_V43_LEDGER_SQL, DOWNGRADE_TO_V79_LEDGER_SQL } from '../../fixtures/ledger-previous.js';

// MONITOR-DATA: the monitor's ledger reader on real ledgers written by the product store (no synthetic Run snapshots).
const roots: string[] = [], stores: SqliteAttemptStore[] = [];
afterEach(async () => { stores.splice(0).forEach(store => { try { store.close(); } catch { /* closed by the test */ } }); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const options = { busyTimeoutMs: 100, journalMode: 'wal' as const, durability: 'full' as const };
const actor = { id: 'operator', issuer: 'test', subject: 'operator' }, principal = { ...actor, assurance: 'os-user', scopeIds: ['s', 's2'] };
const graph = (ids: readonly string[], deps: Record<string, string[]> = {}) => ({ schemaVersion: 2 as const, revision: 1,
  tasks: ids.map(id => ({ id, kind: 'fixture', dependencies: deps[id] ?? [], acceptanceCriteria: ['verified'] })),
  criterionDefinitions: [{ id: 'verified', version: 1, description: 'fixture', evaluator: { id: 'test', version: 1 }, parameters: {} }] });
const identity = (scopeId: string, runId: string, taskId: string): AttemptIdentity => ({ scopeId, runId, taskId, attemptId: `${runId}-${taskId}`, layoutRevision: 'layout', generation: 1 });
const claimOf = (id: AttemptIdentity) => ({ request: { protocolVersion: 1 as const, identity: id, workspace: '/w', argv: ['fixture'] }, owner: 'fixture-worker' });

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'deckent-monitor-ledger-')); roots.push(root); const path = join(root, 'ledger.db');
  const store = await openSqliteAttemptStore(path, options, { now: Date.now, timeoutMs: 86400000 }, 'allow', custodyProfiles); stores.push(store);
  const capacity = { executionSlots: 2, inFlightSlots: 3 };
  await store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity });
  const create = (scopeId: string, runId: string, ids: readonly string[], now: number, deps: Record<string, string[]> = {}) => store.createRun({ commandId: `create-${runId}`, actor,
    identity: { scopeId, runId, layoutRevision: 'layout' }, graph: graph(ids, deps), execution: fixtureExecution(graph(ids, deps)), now,
    policy: { schemaVersion: 2, poolId: 'p', capacity, ordering: [...ids] } });
  // r1 (scope s): `a` reserved at 2000 and launched at 3000; `b` waits for `a`.
  await create('s', 'r1', ['a', 'b'], 1000, { b: ['a'] }); const a = identity('s', 'r1', 'a');
  await store.reserveRunTasks({ commandId: 'reserve-r1', actor, scopeId: 's', runId: 'r1', expectedRevision: 0, now: 2000, identities: [a] });
  await store.claimDispatch(dispatchAdmission(claimOf(a))); await grantTestLaunch(store, claimOf(a), 3000);
  // r3 (scope s): `x` ran, exited with output and was evaluated `unknown` (HOLD keeps it evaluating); its worker log was sealed at 6000.
  await create('s', 'r3', ['x'], 1500); const x = identity('s', 'r3', 'x');
  await store.reserveRunTasks({ commandId: 'reserve-r3', actor, scopeId: 's', runId: 'r3', expectedRevision: 0, now: 2500, identities: [x] });
  await store.claimDispatch(dispatchAdmission(claimOf(x))); await grantTestLaunch(store, claimOf(x), 3500);
  await store.retainDispatchOutput(claimOf(x), { schemaVersion: 1, scopeId: 's', digest: 'a'.repeat(64), byteLength: 10 });
  await store.finishDispatch(claimOf(x), { handle: x.attemptId, exitCode: 0, interrupted: false });
  const dispatch = (await store.readDispatch(claimOf(x).request))!, run3 = (await store.loadRun('s', 'r3'))!;
  await store.commitTaskEvaluation({ commandId: 'evaluate-x', actor, expectedRevision: run3.revision, dispatch, evaluation: { schemaVersion: 1, evaluationId: 'evaluate-x',
    identity: x, graphRevision: 1, attemptRevision: 1, criteria: [{ criterionId: 'verified', verdict: 'unknown', evidenceIds: [] }] } });
  await store.saveWorkerEventLog({ schemaVersion: 1, identity: x, events: { schemaVersion: 1, scopeId: 's', digest: 'b'.repeat(64), byteLength: 0 }, eventCount: 0, sealedAt: 6000 });
  // r2 (scope s2): never reserved or dispatched.
  await create('s2', 'r2', ['only'], 4000);
  const hold = new ExecutionPoolHoldApplication({ async verify() { return principal; } }, new PoolControlPolicyAuthorization({ async load() { return { schemaVersion: 1, revision: 'p1', restrictions: [],
    grants: [{ id: 'pool', effect: 'allow', actions: ['hold', 'resume', 'inspect'], scopes: 'all', principals: [{ issuer: 'test', subject: 'operator' }], resource: { kind: 'pool', ids: ['p'] } }] }; } }),
  store, audit => new AuditApplication(audit, createHmacIntegrity('audit-key', randomBytes(32))), () => 5000, 'p');
  await hold.apply({ schemaVersion: 1, scopeId: 's', commandId: 'hold-1', action: 'hold', reason: 'monitor fixture' });
  return { root, path, store, create };
}
const files = async (path: string) => Promise.all(['', '-wal'].map(async suffix => {
  try { const info = await stat(path + suffix); return { suffix, mtimeMs: info.mtimeMs, size: info.size, bytes: (await readFile(path + suffix)).toString('base64') }; }
  catch { return { suffix, missing: true }; }
}));
const read = (path: string, maxRuns = 10) => readMonitorLedger(path, { busyTimeoutMs: 100, maxRuns });

async function assertDeliveryModes(path: string, commit: string) {
  const store = await openSqliteAttemptStore(path, options, { now: Date.now, timeoutMs: 86400000 }, 'forbid', custodyProfiles); stores.push(store);
  for (const [scopeId, version] of [['s', 2], ['s2', 1]] as const) await store.resolveRunWorkspaceCustody({ schemaVersion: 1, scopeId, runId: 'r1',
    source: { schemaVersion: 1, adapter: { id: 'git', version }, sourceFingerprint: 'a'.repeat(64) }, baseRevision: commit });
  const current = await readMonitorLedger(path, { busyTimeoutMs: 100, maxRuns: 10 });
  for (const [scopeId, application] of [['s', 'working-tree'], ['s2', 'reference-only']] as const) {
    const delivery = current.runs.find(run => run.snapshot.identity.scopeId === scopeId && run.snapshot.identity.runId === 'r1')!.delivery!;
    expect(delivery).toMatchObject({ schemaVersion: 2, application });
    expect(delivery.receipts!.every(receipt => 'schemaVersion' in receipt && receipt.schemaVersion === 2 && receipt.application === application)).toBe(true);
    const brief = projectResultBrief(null, { verdict: null }, null, delivery);
    expect(resultBriefSchema.parse(JSON.parse(JSON.stringify(brief)))).toEqual(brief);
  }
  expect(current.runs.find(run => run.snapshot.identity.runId === 'r3')!.delivery).not.toHaveProperty('application');
}

const authority = createHmacIntegrity('fixture-key', randomBytes(32));
const verify = (input: unknown) => verifyApproval(input, authority);

async function assertApprovalIntegrity() {
  const f = await fixture(); f.store.close();
  const db = openLedgerDatabase(f.path);
  const page = (approvals: false | typeof verify = verify) => readMonitorRunPage(f.path, options, {
    scopeId: 's2', filter: 'attention', limit: 1, after: null, batchSize: 1, checkBudget() {},
    access: { allowByDefault: true, exceptions: [] }, approvals, workers: [], workerStatus: 'complete', observedAt: 7000, waits: () => [],
  });
  try {
    const record = sealApproval({ request: { schemaVersion: 1, approvalId: 'card', scopeId: 's2', runId: 'r2', taskId: 'only',
      requester: actor, actionDigest: 'a'.repeat(64), policyRevision: 'fixture', summary: 'Check task', createdAt: 1, expiresAt: 8000 },
      revision: 0, status: 'pending', decision: null }, authority);
    db.prepare("INSERT INTO approvals VALUES('s2','card','task','r2','only',?,0,?,1)").run(record.request.actionDigest, JSON.stringify(record));
    expect(await page()).toMatchObject({ total: 1, unreadable: { approvals: 0 }, runs: [{ blocker: 'awaiting-approval' }] });
    const broken = { ...record, mac: (record.mac[0] === 'a' ? 'b' : 'a') + record.mac.slice(1) };
    expect(() => verify(broken)).toThrow();
    db.prepare("UPDATE approvals SET snapshot=? WHERE approval_id='card'").run(JSON.stringify(broken));
    expect(await page(false)).toMatchObject({ total: 0, unreadable: { approvals: 0 } });
    expect(await page()).toMatchObject({ total: 0, runs: [], unreadable: { approvals: 1 } });
  } finally { db.close(); }
}

async function assertDamagedDispatches() {
  const f = await fixture();
  const capacity = { executionSlots: 2, inFlightSlots: 2 }, ids = ['left', 'right'];
  await f.store.createExecutionPool({ schemaVersion: 1, poolId: 'pair', capacity });
  await f.store.createRun({ commandId: 'create-pair', actor, identity: { scopeId: 's2', runId: 'pair', layoutRevision: 'layout' },
    graph: graph(ids), execution: fixtureExecution(graph(ids)), now: 5000, policy: { schemaVersion: 2, poolId: 'pair', capacity, ordering: ids } });
  const identities = ids.map(id => identity('s2', 'pair', id));
  await f.store.reserveRunTasks({ commandId: 'reserve-pair', actor, scopeId: 's2', runId: 'pair', expectedRevision: 0, now: 6000, identities });
  for (const id of identities) await f.store.claimDispatch(dispatchAdmission(claimOf(id)));
  f.store.close();
  const db = openLedgerDatabase(f.path);
  try { expect(db.prepare("UPDATE dispatches SET record='{}' WHERE scope_id='s2'").run().changes).toBe(2); }
  finally { db.close(); }
  const result = await readMonitorRunPage(f.path, options, { scopeId: 's2', filter: 'all', limit: 2, after: null, batchSize: 1,
    checkBudget() {}, access: { allowByDefault: true, exceptions: [] }, approvals: verify, workers: [], workerStatus: 'complete', observedAt: 7000, waits: () => [] });
  expect(result).toMatchObject({ total: 1, runs: [{ runId: 'r2' }], unreadable: { runs: 0, dispatches: 2 } });
}

async function assertFinishedCandidateRace() {
  const { path, store, create } = await fixture();
  for (const runId of ['old', 'middle', 'spare', 'recent', 'newest']) {
    await create('s2', runId, ['only'], 5000);
    await store.cancelRun({ commandId: 'cancel-' + runId, actor, scopeId: 's2', runId, expectedRevision: 0 });
  }
  const writer = openSqliteLedger(path, options);
  try {
    for (const limit of [1, 3]) {
      const mixed = limit === 3;
      const query = { scopeId: 's2', filter: 'all' as const, limit, after: null, batchSize: 1,
        access: { allowByDefault: true, exceptions: mixed ? [] : ['r2'] }, approvals: verify,
        workers: [], workerStatus: 'complete' as const, observedAt: 7000, waits: () => [], checkBudget() {} };
      // With a one-row batch the first eligible terminal candidate has been selected
      // before the next budget check. Keep the production rewrite triggers enabled.
      let checks = 0;
      const raced = readMonitorRunPage(path, options, { ...query, checkBudget() {
        if (++checks === (mixed ? 4 : 2)) {
          const damage = writer.prepare("UPDATE runs SET list_v1=NULL,snapshot='{}' WHERE scope_id='s2' AND run_id=?");
          expect(damage.run(mixed ? 'recent' : 'newest').changes).toBe(1);
          if (mixed) expect(damage.run('spare').changes).toBe(1);
        }
      } });
      await expect.soft(raced).rejects.toMatchObject({ code: 'RUN_LIST_CURSOR_STALE' });
      const restart = await readMonitorRunPage(path, options, query);
      expect(restart).toMatchObject({ total: mixed ? 3 : 4, unreadable: { runs: mixed ? 3 : 1 }, truncated: !mixed,
        runs: mixed ? [{ runId: 'r2' }, { runId: 'middle' }, { runId: 'old' }] : [{ runId: 'recent' }],
        nextAfter: mixed ? null : { runId: 'recent', section: 'terminal' } });
    }
  } finally { writer.close(); }
}

async function assertListMigration() {
  const f = await fixture(); f.store.close();
  const db = openSqliteLedger(f.path, options);
  const change = "snapshot=json_set(snapshot,'$.identity.layoutRevision','changed') WHERE run_id='r2'";
  try {
    expect(() => db.exec('UPDATE runs SET ' + change)).toThrow('RUN_LIST_REWRITE');
    expect(() => db.exec('UPDATE runs SET revision=42')).toThrow('RUN_LIST_REWRITE');
    expect(() => db.exec("UPDATE runs SET list_v1='forged'")).toThrow('RUN_LIST_REWRITE');
    const stamp = () => db.prepare("SELECT list_v1 FROM runs WHERE run_id='r2'").get()!.list_v1;
    const before = stamp();
    db.exec('BEGIN IMMEDIATE; UPDATE runs SET list_v1=NULL,' + change);
    expect(stamp()).not.toBe(before);
    db.exec('ROLLBACK'); expect(stamp()).toBe(before);
    db.exec(DOWNGRADE_TO_V79_LEDGER_SQL);
    db.exec("UPDATE runs SET snapshot='{}' WHERE run_id='r1'; CREATE INDEX runs_list ON runs(run_id)");
  } finally { db.close(); }
  const upgrade = (day: number) => upgradeExistingLedger(f.path, options, f.root, new Date(Date.UTC(2026, 11, day)))!;
  expect(() => upgrade(14)).toThrow('ATTEMPT_STORE_VERSION');
  const previous = new DatabaseSync(f.path);
  try {
    expect(previous.prepare('PRAGMA user_version').get()?.user_version).toBe(79);
    expect(previous.prepare('PRAGMA table_info(runs)').all()).toHaveLength(5);
    previous.exec('DROP INDEX runs_list');
  } finally { previous.close(); }
  const result = upgrade(15);
  expect(result).toMatchObject({ from: 79, to: 82 });
  const backup = new DatabaseSync(result.backupPath, { readOnly: true });
  try {
    expect(backup.prepare('PRAGMA user_version').get()?.user_version).toBe(79);
    expect(backup.prepare('SELECT count(*) AS n FROM runs').get()?.n).toBe(3);
  } finally { backup.close(); }
  const current = new DatabaseSync(f.path);
  try {
    expect(current.prepare('SELECT count(*) AS n FROM runs WHERE list_order=rowid AND list_v1 IS NOT NULL').get()?.n).toBe(3);
    expect(() => current.exec('UPDATE runs SET list_v1=NULL,' + change)).toThrow(/deckent_run_list/);
  } finally { current.close(); }
  const page = await readMonitorRunPage(f.path, options, { scopeId: 's', filter: 'all', limit: 1, after: null, batchSize: 1,
    checkBudget() {}, access: { allowByDefault: true, exceptions: [] }, approvals: verify, workers: [], workerStatus: 'complete', observedAt: 7000, waits: () => [] });
  expect(page).toMatchObject({ total: 1, unreadable: { runs: 1 }, runs: [{ runId: 'r3' }] });
}

describe.skipIf(process.platform === 'win32')('monitor ledger reader', () => {
  it('reads every scope, never-dispatched Runs, attempts, evaluations, pools and holds with ledger-proven times, without changing the ledger', async () => {
    const f = await fixture();
    // r1-a's close owner recorded that its log could not be verified: not a sealed log, no sealed end time.
    await f.store.saveWorkerEventLog({ schemaVersion: 1, identity: identity('s', 'r1', 'a'), sealedAt: 7000, outcome: 'unverified' });
    const before = await files(f.path);
    const reading = await read(f.path);
    expect(await files(f.path)).toEqual(before);
    expect(reading).toMatchObject({ ledgerVersion: CURRENT_LEDGER_VERSION, scopeIds: ['s', 's2'], diagnostics: [] });
    const runs = Object.fromEntries(reading.runs.map(run => [run.snapshot.identity.runId, run]));
    expect(runs.r2).toMatchObject({ admitted: true, createdAtMs: 4000, poolId: 'p', attempts: [] }); expect(runs.r2!.snapshot.progress[0]!.phase).toBe('pending');
    expect(runs.r1).toMatchObject({ admitted: true, createdAtMs: 1000, attempts: [{ attemptId: 'r1-a', generation: 1, reservedAtMs: 2000, sealedAtMs: null, evaluationObserved: false,
      dispatch: { launch: 'granted', grantedAtMs: 3000, terminal: null, outputRecorded: false } }] });
    expect(runs.r3).toMatchObject({ createdAtMs: 1500, attempts: [{ attemptId: 'r3-x', observedKind: 'exited', evaluationObserved: true, reservedAtMs: 2500, sealedAtMs: 6000,
      dispatch: { launch: 'granted', grantedAtMs: 3500, outputRecorded: true, terminal: { exitCode: 0, signal: null, interrupted: false } } }] });
    expect(runs.r3!.snapshot.progress[0]!.phase).toBe('awaiting-decision');
    expect(reading.pools).toEqual([{ poolId: 'p', executionSlots: 2, inFlightSlots: 3, execution: 1, inFlight: 1, hold: { state: 'held', changedAtMs: 5000, changedBy: 'operator' } }]);
    expect(reading.approvals).toEqual([]);
    const { scanMonitorLedger } = await import('../../../src/adapters/core/monitor-ledger/internal/reader.js');
    const scanned = scanMonitorLedger(f.path, { busyTimeoutMs: 100, maxRuns: 10 }).files;
    expect(scanned.find(row => row.identity.attemptId === 'r1-a')).toMatchObject({ events: null, sealed: false, unverified: true });
    expect(scanned.find(row => row.identity.attemptId === 'r3-x')).toMatchObject({ sealed: true, unverified: false });
    // Omit an over-limit observation in full without truncating the Run's primary evidence.
    const capacity = { executionSlots: 2, inFlightSlots: 2 }, ids = ['left', 'right'];
    await f.store.createExecutionPool({ schemaVersion: 1, poolId: 'other', capacity });
    await f.store.createRun({ commandId: 'create-wide', actor, identity: { scopeId: 's', runId: 'wide', layoutRevision: 'layout' },
      graph: graph(ids), execution: fixtureExecution(graph(ids)), now: 8000,
      policy: { schemaVersion: 2, poolId: 'other', capacity, ordering: ids } });
    await f.store.reserveRunTasks({ commandId: 'reserve-wide', actor, scopeId: 's', runId: 'wide', expectedRevision: 0,
      now: 9000, identities: ids.map(id => identity('s', 'wide', id)) });
    for (const maxObservationAttempts of [1, 2]) {
      const { runs: [wide] } = await readMonitorLedger(f.path, { busyTimeoutMs: 100, maxRuns: 1, maxObservationAttempts, run: { scopeId: 's', runId: 'wide' } });
      expect(wide?.attempts).toHaveLength(2);
      expect(wide?.observationUnavailable).toBe(maxObservationAttempts === 1 ? true : undefined);
    }
  });
  it('orders open Runs first, bounds the set with a typed diagnostic and reports corrupt records without failing the read', async () => {
    const f = await fixture(); f.store.close();
    const writer = openLedgerDatabase(f.path);
    writer.exec(`UPDATE runs SET list_v1=NULL,snapshot='{"broken":true}' WHERE run_id='r2'`); writer.close();
    // With no writer open the WAL is checkpointed away; the reader leaves the ledger file byte- and mtime-identical (an empty WAL may appear).
    const closed = await files(f.path); expect(closed[1]).toEqual({ suffix: '-wal', missing: true });
    const bounded = await read(f.path, 1);
    expect((await files(f.path))[0]).toEqual(closed[0]); expect((await files(f.path))[1]).toMatchObject({ suffix: '-wal' });
    expect((await stat(f.path + '-wal').then(info => info.size, () => 0))).toBe(0);
    expect(bounded.runs).toHaveLength(1); expect(bounded.diagnostics).toContain('info:runs-truncated:3');
    expect(bounded.runs[0]!.snapshot.progress.some(task => task.phase !== 'accepted')).toBe(true);
    const all = await read(f.path);
    expect(all.runs.map(run => run.snapshot.identity.runId).sort()).toEqual(['r1', 'r3']); expect(all.diagnostics).toEqual(['run-corrupt:s2/r2', 'pool-occupancy-corrupt:p']);

    await assertListMigration();
    await assertDamagedDispatches();
    await assertFinishedCandidateRace();
    // Identical unbound bodies may have different admission evidence, even between batches.
    const repeated = await fixture();
    for (const id of ['r5', 'r6', 'r7"λ']) await repeated.create('s2', id, ['only'], 4000);
    repeated.store.close();
    const db = openLedgerDatabase(repeated.path);
    const page = (filter: 'all' | 'attention', exceptions: string[] = []) => readMonitorRunPage(repeated.path, options, {
      filter, scopeId: 's2', limit: 4, after: null, batchSize: 1, checkBudget() {}, access: { allowByDefault: true, exceptions },
      approvals: verify, workers: [], workerStatus: 'complete', observedAt: 7000, waits: () => [],
    });
    try {
      db.exec(`DELETE FROM run_execution_intents WHERE run_id IN ('r2','r5','r7"λ')`);
      expect((await page('attention')).runs.map(row => row.runId)).toEqual(['r7"λ', 'r5', 'r2']);
      expect((await page('all')).runs.map(row => row.runId)).toEqual(['r7"λ', 'r6', 'r5', 'r2']);
      db.exec("DELETE FROM run_execution_intents WHERE run_id='r6'");
      expect(await page('attention')).toMatchObject({ total: 4, unreadable: { runs: 0 } });
      // Matching body and revision cannot validate a malformed key, a hidden id or a changed policy.
      db.exec(`UPDATE runs SET list_v1=NULL,run_id=' r5',snapshot=replace(snapshot,'"r5"','" r5"') WHERE run_id='r5';
        UPDATE runs SET list_v1=NULL,policy='{}' WHERE run_id='r6';
        UPDATE runs SET list_v1=NULL,snapshot=replace(snapshot,'"runId":"r2"','"runId":"r2","runId":"other"') WHERE run_id='r2'`);
      expect(await page('all')).toMatchObject({ total: 1, unreadable: { runs: 3 }, runs: [{ runId: 'r7"λ' }] });
      expect(await page('attention', ['r6'])).toMatchObject({ total: 1, unreadable: { runs: 2 } });
    } finally { db.close(); }
  });
  it('is version-aware: an older ledger reads without newer tables, an unknown version is a diagnostic, a missing file is never created', async () => {
    const f = await fixture(); f.store.close();
    const page = (checkBudget = () => {}, filter: 'all' | 'attention' = 'attention', limit = 2) => readMonitorRunPage(f.path, options, { scopeId: 's', filter, after: null, limit,
      batchSize: 1, checkBudget, access: { allowByDefault: true, exceptions: [] }, approvals: verify, workers: [], workerStatus: 'truncated', waits: () => [], observedAt: 7000 });
    const before = await files(f.path);
    expect(await page()).toMatchObject({ workers: 'truncated', total: 1, truncated: false, runs: [{ runId: 'r3' }] });
    expect(await page(undefined, 'all')).toMatchObject({ total: 2, runs: [{ runId: 'r3' }, { runId: 'r1', state: 'unknown', blocker: 'unknown', attention: false }] });
    await expect(page(() => { throw new Error('budget'); })).rejects.toThrow('budget');
    expect(await files(f.path)).toEqual(before);
    const writer = openLedgerDatabase(f.path);
    try {
      // Warm decoder, same revision. Off-page damage must still affect the count.
      const policy = writer.prepare("SELECT policy FROM runs WHERE run_id='r1'").get()!.policy!;
      writer.exec("UPDATE runs SET list_v1=NULL,policy='{}' WHERE run_id='r1'");
      expect(await page(undefined, 'all', 1)).toMatchObject({ total: 1, unreadable: { runs: 1 }, truncated: false });
      writer.prepare("UPDATE runs SET list_v1=NULL,policy=? WHERE run_id='r1'").run(policy);
      expect(await page(undefined, 'all', 1)).toMatchObject({ total: 2, unreadable: { runs: 0 }, truncated: true });
      for (const [damage, unreadable, total] of [
        [`UPDATE runs SET list_v1=NULL,snapshot='{}' WHERE run_id='r1'`, { runs: 1 }, 1],
        [`UPDATE runs SET list_v1=NULL,snapshot='{' WHERE run_id='r1'`, { runs: 1 }, 1],
        [`UPDATE dispatches SET record='{}' WHERE attempt_id='r1-a'`, { dispatches: 1 }, 1],
        [`INSERT INTO approvals VALUES('s','broken','task','r1','a','digest',1,'{}',1)`, { approvals: 1 }, 2],
      ] as const) {
        const saved = writer.prepare("SELECT snapshot FROM runs WHERE run_id='r1'").get()!;
        const record = writer.prepare("SELECT record FROM dispatches WHERE attempt_id='r1-a'").get()!;
        writer.exec(damage);
        expect(await page(undefined, 'all', 1)).toMatchObject({ total, unreadable });
        expect(await page(undefined, 'all')).toMatchObject({ total, unreadable });
        writer.prepare("UPDATE runs SET list_v1=NULL,snapshot=? WHERE run_id='r1'").run(saved.snapshot!);
        writer.prepare("UPDATE dispatches SET record=? WHERE attempt_id='r1-a'").run(record.record!);
        writer.exec("DELETE FROM approvals WHERE approval_id='broken'");
      }
      writer.exec(DOWNGRADE_TO_V43_LEDGER_SQL);
    } finally { writer.close(); }
    await expect(page()).rejects.toMatchObject({ code: 'ATTEMPT_STORE_VERSION' });
    const older = await read(f.path);
    expect(older.ledgerVersion).toBe(43); expect(older.diagnostics).toEqual([`info:ledger-version-older:${43}`]);
    expect(older.pools[0]!.hold).toBeNull(); expect(older.runs).toHaveLength(3);
    const newer = new DatabaseSync(f.path); newer.exec(`PRAGMA user_version=${CURRENT_LEDGER_VERSION + 1}`); newer.close();
    expect(await read(f.path)).toMatchObject({ ledgerVersion: CURRENT_LEDGER_VERSION + 1, runs: [], diagnostics: [`ledger-version-unsupported:${CURRENT_LEDGER_VERSION + 1}`] });
    await expect(page()).rejects.toMatchObject({ code: 'ATTEMPT_STORE_VERSION' });
    const missing = join(f.root, 'absent.db');
    await expect(read(missing)).rejects.toBeTruthy(); await expect(stat(missing)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readMonitorLedger(f.path, { busyTimeoutMs: 100, maxRuns: 0 })).rejects.toMatchObject({ code: 'ATTEMPT_STORE_OPTIONS' });
  });
  it('v1.1: furthest proven delivery step per Run, evaluation model record and profile provider, model catalog (ledger records only)', async () => {
    const f = await fixture(); f.store.close();
    const writer = new DatabaseSync(f.path); const c1 = 'a'.repeat(40), c2 = 'b'.repeat(40);
    const a = identity('s', 'r1', 'a'), x = identity('s', 'r3', 'x');
    const intent = (producer: AttemptIdentity, extra: object) => JSON.stringify({ schemaVersion: 1, command: { identity: producer }, ...extra });
    writer.prepare('INSERT INTO workspace_integrations(scope_id,command_id,intent,manifest) VALUES(?,?,?,?)').run('s', 'i1', intent(a, {}), '{}');
    writer.prepare('INSERT INTO workspace_integrations(scope_id,command_id,intent,manifest) VALUES(?,?,?,?)').run('s', 'i3', intent(x, {}), null);
    writer.prepare('INSERT INTO workspace_deliveries(scope_id,command_id,intent,delivered) VALUES(?,?,?,?)').run('s', 'd1', intent(a, { plan: { commit: c1 } }), 1);
    writer.prepare('INSERT INTO workspace_adoptions(scope_id,command_id,repository,target_ref,sequence,kind,intent,settled) VALUES(?,?,\'pre-v58\',?,?,?,?,?)').run('s', 'a1', 'refs/heads/x', 1, 'adopt', intent(a, { toCommit: c2 }), 0);
    const receipt = writer.prepare('INSERT INTO run_receipts(scope_id,command_id,command,snapshot) VALUES(?,?,?,?)');
    const model = { provider: 'claude', requested: { channelId: 'ch', modelId: 'm-1', auxiliaryModelIds: [] }, init: 'm-1', usage: ['m-1'],
      verdict: 'verified', unexpected: [], evidence: 'sealed' };
    writer.prepare(`UPDATE run_receipts SET command=json_set(command,'$.evaluation.identity',json(?),'$.evaluation.model',json(?))
      WHERE scope_id=? AND command_id=?`).run(JSON.stringify(x), JSON.stringify(model), 's', 'evaluate-x');
    for (const [scopeId, attempt, label] of [['s', { attemptId: a.attemptId }, 'incomplete'], ['s2', a, 'wrong-scope']] as const) {
      receipt.run(scopeId, `eval-${label}`, JSON.stringify({ action: 'apply-task-evaluation', evaluation: { identity: attempt, model } }), '{}');
      receipt.run(scopeId, `reserve-${label}`, JSON.stringify({ action: 'reserve-run-tasks', now: 9000, identities: [attempt] }), '{}');
    }
    writer.close();
    const reading = await read(f.path); const runs = Object.fromEntries(reading.runs.map(run => [run.snapshot.identity.runId, run]));
    expect(runs.r1!.delivery).toMatchObject({ state: 'adopting', commit: c2, commandId: 'a1', receipts: [{ state: 'integrated', commandId: 'i1' }, { state: 'delivered', commandId: 'd1' }, { state: 'adopting', commandId: 'a1' }] });
    expect(runs.r3!.delivery).toMatchObject({ state: 'integrating', commit: null }); expect(runs.r2!.delivery).toBeNull();
    const exact = await readMonitorLedger(f.path, { busyTimeoutMs: 100, maxRuns: 1, run: { scopeId: 's', runId: 'r1' } });
    expect(exact.runs.map(run => run.snapshot.identity.runId)).toEqual(['r1']);
    expect(runs.r3!.attempts[0]).toMatchObject({ provider: 'claude', model: { usage: ['m-1'], verdict: 'verified', evidence: 'sealed' } });
    expect(runs.r1!.attempts[0]).toMatchObject({ provider: 'test-supervisor', model: null, reservedAtMs: 2000 });
    expect(reading.map).toMatchObject({ models: [] });
  });
  it('keeps mixed delivery receipts in ledger order with exact scope/Run identity, nulls and frozen results', async () => {
    const f = await fixture(); const g = graph(['only']);
    await f.store.createRun({ commandId: 'create-s2-r1', actor, identity: { scopeId: 's2', runId: 'r1', layoutRevision: 'layout' },
      graph: g, execution: fixtureExecution(g), now: 7000, policy: { schemaVersion: 2, poolId: 'p', capacity: { executionSlots: 2, inFlightSlots: 3 }, ordering: ['only'] } });
    f.store.close(); const writer = new DatabaseSync(f.path), commit = 'c'.repeat(40);
    const a = identity('s', 'r1', 'a'), other = identity('s2', 'r1', 'only'), x = identity('s', 'r3', 'x');
    const intent = (producer: AttemptIdentity, extra: object) => JSON.stringify({ command: { identity: producer }, ...extra });
    const integration = writer.prepare('INSERT INTO workspace_integrations(scope_id,command_id,intent,manifest) VALUES(?,?,?,?)');
    integration.run('s', 'i-pending', intent(a, {}), null); integration.run('s2', 'i-other-scope', intent(other, {}), '{}');
    integration.run('s', 'i-finished', intent(a, {}), '{}'); integration.run('s', 'i-other-run', intent(x, {}), null);
    const delivery = writer.prepare('INSERT INTO workspace_deliveries(scope_id,command_id,intent,delivered) VALUES(?,?,?,?)');
    delivery.run('s', 'd-pending', intent(a, { plan: { commit: 'invalid', ref: 7 } }), 0);
    delivery.run('s', 'd-finished', intent(a, { plan: { commit, ref: 'refs/heads/delivery' } }), 1);
    delivery.run('s', 'd-mismatched-scope', intent(other, {}), 1);
    delivery.run('s', 'd-incomplete-producer', JSON.stringify({ command: { identity: { runId: 'r1' } } }), 1);
    const adoption = writer.prepare('INSERT INTO workspace_adoptions(scope_id,command_id,repository,target_ref,sequence,kind,intent,settled) VALUES(?,?,\'pre-v58\',?,?,?,?,?)');
    // Insertion order differs from the per-target sequence; later rollback is not delivery success.
    adoption.run('s', 'rollback-pending', 'refs/heads/main', 4, 'rollback', intent(a, { toCommit: null, targetRef: 'refs/heads/main' }), 0);
    adoption.run('s2', 'adopt-other-scope', 'refs/heads/other', 3, 'adopt', intent(other, { toCommit: commit, targetRef: 'refs/heads/other' }), 1);
    adoption.run('s', 'rollback-finished', 'refs/heads/main', 2, 'rollback', intent(a, { toCommit: commit }), 1);
    adoption.run('s', 'adopt-pending', 'refs/heads/main', 1, 'adopt', intent(a, { toCommit: commit, targetRef: 'refs/heads/main' }), 0);
    writer.close(); const before = await files(f.path), reading = await readMonitorLedger(f.path, { busyTimeoutMs: 100, maxRuns: 10 });
    expect((await files(f.path))[0]).toEqual(before[0]);
    const find = (scopeId: string, runId: string) => reading.runs.find(run => run.snapshot.identity.scopeId === scopeId && run.snapshot.identity.runId === runId)!.delivery!;
    const result = find('s', 'r1');
    expect(result).toEqual({ state: 'rolling-back', commit: null, commandId: 'rollback-pending', targetRef: 'refs/heads/main', receipts: [
      { state: 'integrating', commit: null, commandId: 'i-pending', targetRef: null },
      { state: 'integrated', commit: null, commandId: 'i-finished', targetRef: null },
      { state: 'delivering', commit: null, commandId: 'd-pending', targetRef: null },
      { state: 'delivered', commit, commandId: 'd-finished', targetRef: 'refs/heads/delivery' },
      { state: 'adopting', commit, commandId: 'adopt-pending', targetRef: 'refs/heads/main' },
      { state: 'rolled-back', commit, commandId: 'rollback-finished', targetRef: null },
      { state: 'rolling-back', commit: null, commandId: 'rollback-pending', targetRef: 'refs/heads/main' },
    ] });
    expect(find('s2', 'r1').receipts?.map(receipt => receipt.commandId)).toEqual(['i-other-scope', 'adopt-other-scope']);
    expect(find('s', 'r3').receipts?.map(receipt => receipt.commandId)).toEqual(['i-other-run']);
    expect(reading.runs.find(run => run.snapshot.identity.runId === 'r2')!.delivery).toBeNull();
    expect(Object.isFrozen(result)).toBe(true); expect(Object.isFrozen(result.receipts)).toBe(true);
    expect(Reflect.set(result, 'state', 'adopted')).toBe(false);
    expect(() => Array.prototype.push.call(result.receipts, {})).toThrow(TypeError);
    expect(find('s2', 'r1').receipts).not.toBe(result.receipts); expect(find('s', 'r3').receipts).not.toBe(result.receipts);
    await assertDeliveryModes(f.path, commit);
    expect(result).not.toHaveProperty('application');
  });
  it('retains a large single-Run receipt history and isolates earlier readings from later ledger receipts', async () => {
    const f = await fixture(); f.store.close(); const writer = new DatabaseSync(f.path), count = 4096, commit = 'd'.repeat(40);
    const insert = writer.prepare('INSERT INTO workspace_adoptions(scope_id,command_id,repository,target_ref,sequence,kind,intent,settled) VALUES(?,?,\'pre-v58\',?,?,?,?,?)');
    const intent = JSON.stringify({ command: { identity: identity('s', 'r1', 'a') }, toCommit: commit, targetRef: 'refs/heads/main' });
    writer.exec('BEGIN');
    for (let sequence = count; sequence > 0; sequence--) insert.run('s', `adopt-${sequence}`, 'refs/heads/main', sequence, 'adopt', intent, 1);
    writer.exec('COMMIT'); writer.close();
    const previous = (await read(f.path)).runs.find(run => run.snapshot.identity.runId === 'r1')!.delivery!;
    expect(previous.receipts).toHaveLength(count);
    expect(previous.receipts?.map(receipt => receipt.commandId)).toEqual(Array.from({ length: count }, (_, index) => `adopt-${index + 1}`));
    expect(previous).toMatchObject({ state: 'adopted', commit, commandId: `adopt-${count}`, targetRef: 'refs/heads/main' });
    expect(Object.isFrozen(previous)).toBe(true); expect(Object.isFrozen(previous.receipts)).toBe(true);
    const later = new DatabaseSync(f.path);
    later.prepare('INSERT INTO workspace_adoptions(scope_id,command_id,repository,target_ref,sequence,kind,intent,settled) VALUES(?,?,\'pre-v58\',?,?,?,?,?)')
      .run('s', 'latest-rollback', 'refs/heads/main', count + 1, 'rollback', intent, 0); later.close();
    const current = await read(f.path), result = current.runs.find(run => run.snapshot.identity.runId === 'r1')!.delivery!;
    expect(result).toMatchObject({ state: 'rolling-back', commandId: 'latest-rollback' }); expect(result.receipts).toHaveLength(count + 1);
    expect(result.receipts?.at(-1)).toEqual({ state: 'rolling-back', commit, commandId: 'latest-rollback', targetRef: 'refs/heads/main' });
    expect(previous.receipts).toHaveLength(count); expect(previous.commandId).toBe(`adopt-${count}`); expect(result.receipts).not.toBe(previous.receipts);
    expect(current.runs.filter(run => run.snapshot.identity.runId !== 'r1').every(run => run.delivery === null)).toBe(true);
  });

  it('retains current expired/decided evidence and keeps newer pending requests ahead of bounded history', async () => {
  await assertApprovalIntegrity();
  const f = await fixture(); f.store.close();
  const writer = new DatabaseSync(f.path);
  const insert = writer.prepare('INSERT INTO approvals(scope_id,approval_id,subject_kind,run_id,task_id,action_digest,revision,snapshot,current) VALUES(?,?,?,?,?,?,?,?,1)');
  for (const [id, status, expiresAt] of [['old', 'pending', 10], ['fresh', 'pending', 100], ['expired', 'expired', 20], ['decided', 'decided', 90]] as const) {
    const decision = status === 'decided' ? { commandId: 'decision', decision: 'allow', actor, sessionId: 'session', channel: 'cli', reason: 'fixture card approval',
      decidedAt: 2, requestDigest: 'a'.repeat(64), commandDigest: 'b'.repeat(64), idempotencyKeyHash: 'c'.repeat(64) } : null;
    const record = { request: { schemaVersion: 1, approvalId: id, scopeId: 's', runId: 'r1', taskId: id, requester: actor,
      actionDigest: 'a'.repeat(64), policyRevision: 'fixture', summary: 'Fixture approval evidence', createdAt: 1, expiresAt },
      revision: status === 'pending' ? 0 : 1, status, decision, keyId: 'fixture-key', mac: 'd'.repeat(64) };
    insert.run('s', id, 'task', 'r1', id, 'a'.repeat(64), record.revision, JSON.stringify(record));
  }
  writer.close(); const before = await files(f.path);
  const reading = await read(f.path);
  expect(reading.approvals).toHaveLength(4);
  expect(reading.approvals).toMatchObject([{ approvalId: 'fresh', status: 'pending' }, { approvalId: 'old', status: 'pending' },
    { approvalId: 'decided', status: 'decided' }, { approvalId: 'expired', status: 'expired' }]);
  // Observing leaves the ledger byte- and mtime-identical (an empty WAL may appear, as above).
  expect((await files(f.path))[0]).toEqual(before[0]);
  expect((await read(f.path, 1)).approvals).toMatchObject([{ approvalId: 'fresh', status: 'pending' }]);
  expect((await read(f.path, 1)).diagnostics).toContain('info:approvals-truncated');
});
});

describe.skipIf(process.platform === 'win32')('monitor ledger reader scope (M-VIS, PB-POOL-VIS)', () => {
  it('indexes scope and pool ids only; a scoped read loads only admitted scopes and visible pools, so rows outside them are never read', async () => {
    const f = await fixture(); const capacity = { executionSlots: 2, inFlightSlots: 3 };
    await f.store.createExecutionPool({ schemaVersion: 1, poolId: 'q', capacity });
    await f.store.createRun({ commandId: 'create-r4', actor, identity: { scopeId: 's2', runId: 'r4', layoutRevision: 'layout' }, graph: graph(['z']), execution: fixtureExecution(graph(['z'])),
      now: 4500, policy: { schemaVersion: 2, poolId: 'q', capacity, ordering: ['z'] } });
    f.store.close();
    // Corrupt only rows outside the scoped read: Run r4 (scope s2, pool q) and pool q. A read that touches them reports them.
    const writer = openLedgerDatabase(f.path);
    writer.exec(`UPDATE runs SET list_v1=NULL,snapshot='{"broken":true}' WHERE run_id='r4'; UPDATE execution_pools SET policy='{"broken":true}' WHERE pool_id='q'`); writer.close();
    const { indexMonitorLedger } = await import('#adapters/core/monitor-ledger/index.js');
    expect(await indexMonitorLedger(f.path, { busyTimeoutMs: 100 })).toEqual({ ledgerVersion: CURRENT_LEDGER_VERSION, scopeIds: ['s', 's2'], poolIds: ['p', 'q'] });
    const whole = await read(f.path);
    expect(whole.diagnostics).toEqual(expect.arrayContaining(['run-corrupt:s2/r4', 'pool-occupancy-corrupt:q', 'pool-corrupt:q']));
    const before = await files(f.path);
    const scoped = await readMonitorLedger(f.path, { busyTimeoutMs: 100, maxRuns: 10, scope: { scopeIds: ['s'], poolIds: ['p'] } });
    expect(await files(f.path)).toEqual(before);
    expect(scoped.diagnostics).toEqual([]);
    expect(scoped.scopeIds).toEqual(['s']);
    expect(scoped.runs.map(run => run.snapshot.identity.runId).sort()).toEqual(['r1', 'r3']);
    // The visible pool keeps its installation-wide occupancy and hold; the hidden pool is not in the answer at all.
    expect(scoped.pools).toEqual(whole.pools.filter(pool => pool.poolId === 'p'));
    expect(JSON.stringify(scoped)).not.toMatch(/"q"|r4|"s2"/);
    // A pool counts every Run bound to it, whatever its scope: s2's viewer of pool p sees s's occupancy (a count, no Run of s).
    const other = await readMonitorLedger(f.path, { busyTimeoutMs: 100, maxRuns: 10, scope: { scopeIds: ['s2'], poolIds: ['p'] } });
    expect(other.runs.map(run => run.snapshot.identity.runId)).toEqual(['r2']); expect(other.diagnostics).toEqual(['run-corrupt:s2/r4']);
    expect(other.pools).toEqual(scoped.pools);
    // Nothing admitted: no Run, approval or pool is read.
    expect(await readMonitorLedger(f.path, { busyTimeoutMs: 100, maxRuns: 10, scope: { scopeIds: [], poolIds: [] } }))
      .toMatchObject({ scopeIds: [], runs: [], approvals: [], pools: [], diagnostics: [] });
  });
});

it('reads retained observation excerpts as count/paid words in the selected language, with locale-separated cache entries', async () => {
  const { FileArtifactStore } = await import('#adapters/index.js');
  const { readMonitorWorkerContent } = await import('#adapters/core/monitor-ledger/index.js');
  const { summarizeMonitorWorkerEvent } = await import('../../../src/adapters/core/monitor-ledger/internal/worker-content.js');
  const { readWorkerEventTail } = await import('#adapters/core/worker-observation/index.js');
  const { mkdir, writeFile } = await import('node:fs/promises');
  const root = await mkdtemp(join(tmpdir(), 'dn-monitor-observation-')); roots.push(root);
  await mkdir(join(root, 'artifacts'), { mode: 0o700 });
  const artifacts = new FileArtifactStore({ root: join(root, 'artifacts'), maxBytes: 10000 });
  const observation = { schemaVersion: 1, sequence: 1, atMs: 1, kind: 'cli.observation', observation: {
    schemaVersion: 1, cliVersion: 'private-cli-version', builtinPlugins: { names: ['private-plugin-name'], omitted: 2 },
    paidExtraUsage: { kind: 'overage', status: 'rejected', window: 'five_hour', resetsAtMs: null } } };
  const events = await artifacts.put('s', Buffer.from(JSON.stringify(observation) + '\n' + JSON.stringify({ schemaVersion: 1, sequence: 2, atMs: 2, kind: 'dropped', reason: 'byte-cap', count: 1 }) + '\n' + JSON.stringify({ ...observation, sequence: 3 }) + '\n'));
  const reader = FileArtifactStore.reader(async () => join(root, 'artifacts'), 10000);
  const files = { identity: identity('s', 'r', 't'), output: null, events, workspace: null, failed: false, open: false, finished: true, sealed: true };
  await writeFile(join(root, 'worker.events'), JSON.stringify({ receivedAt: 1, event: observation }) + '\n', { mode: 0o600 });
  const live = await readWorkerEventTail(root, 'worker', 10000);
  expect(live).toHaveLength(1);
  // A failure row is the not-verified transcript state, never a sealed excerpt.
  expect((await readMonitorWorkerContent(reader, { ...files, events: null, sealed: false, unverified: true }, root, 'en')).transcript).toEqual({ state: 'unverified', excerpt: [], truncated: false });
  for (const locale of ['tr', 'en', 'tr'] as const) {
    const view = await readMonitorWorkerContent(reader, files, root, locale), text = JSON.stringify(view);
    expect(summarizeMonitorWorkerEvent(live[0]!.event, locale)).toEqual(view.transcript.excerpt[0]);
    expect(view.transcript.state).toBe('sealed');
    expect(text).toContain(locale === 'en' ? 'Reported built-in plugins: 3' : 'Bildirilen yerleşik eklenti sayısı: 3');
    expect(text).toContain(locale === 'en' ? 'Worker-reported' : 'İşçinin bildirdiği');
    // N0 (ruling 3775): the worker reader states only the reported limit; whether deckent stopped this worker is not established by the record.
    expect(text).toContain(locale === 'en' ? 'The provider reported a paid extra usage limit.' : 'Sağlayıcı ücretli ek kullanım sınırı bildirdi.');
    expect(text).not.toContain(locale === 'en' ? 'is in use' : 'devrede'); expect(text).not.toContain(locale === 'en' ? 'content permission' : 'içerik izni');
    expect(text).not.toContain('private-plugin-name'); expect(text).not.toContain('private-cli-version');
  }
});

it.each([[37, DOWNGRADE_TO_V37_LEDGER_SQL], [35, DOWNGRADE_TO_V35_LEDGER_SQL]] as const)('reads one Run of a v%i ledger, whose approvals carry no subject kind, as the whole read shows it', async (version, sql) => {
  const f = await fixture(); f.store.close();
  const db = openLedgerDatabase(f.path);
  try {
    db.exec(sql);
    const record = (approvalId: string, runId: string, taskId: string) => sealApproval({ request: { schemaVersion: 1, approvalId, scopeId: 's', runId, taskId, requester: actor, actionDigest: 'a'.repeat(64), policyRevision: 'fixture',
      summary: 'Check task', createdAt: 1, expiresAt: 8000 }, revision: 0, status: 'pending', decision: null }, createHmacIntegrity('audit-key', randomBytes(32)));
    for (const [id, runId, taskId] of [['card', 'r1', 'a'], ['other', 'r3', 'x']] as const) db.prepare('INSERT INTO approvals VALUES(?,?,?,?,?,0,?,1)').run('s', id, runId, taskId, 'a'.repeat(64), JSON.stringify(record(id, runId, taskId)));
  } finally { db.close(); }
  const all = await read(f.path), one = await readMonitorLedger(f.path, { busyTimeoutMs: 100, maxRuns: 1, run: { scopeId: 's', runId: 'r1' } });
  expect(one).toMatchObject({ ledgerVersion: version, approvals: [{ approvalId: 'card' }] }); expect(one.approvals).toHaveLength(1);
  expect(one.runs).toEqual(all.runs.filter(run => run.snapshot.identity.runId === 'r1')); expect(one.runs).toHaveLength(1);
});
