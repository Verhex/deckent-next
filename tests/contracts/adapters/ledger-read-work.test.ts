import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { listSurfaceRunIds, openSqliteAttemptStore, openSqliteInventoryReader, readMonitorLedger, type SqliteAttemptStore } from '#adapters/index.js';
import { openLedgerDatabase } from '#adapters/core/sqlite-ledger/index.js';
import { fixtureExecution } from '../support/execution-registry.js';
import { custodyProfiles, dispatchAdmission, grantTestLaunch } from '../support/custody.js';

// A read of one Run, and the service's idle discoveries, cost the same whatever the ledger's history holds (rows returned, never time).
const roots: string[] = [], stores: SqliteAttemptStore[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const store of stores.splice(0)) store.close(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const options = { busyTimeoutMs: 100, journalMode: 'wal' as const, durability: 'full' as const };
const actor = { id: 'operator', issuer: 'test', subject: 'operator' };
const graph = { schemaVersion: 2 as const, revision: 1, tasks: [{ id: 't', kind: 'fixture', dependencies: [], acceptanceCriteria: ['verified'] }],
  criterionDefinitions: [{ id: 'verified', version: 1, description: 'Check', evaluator: { id: 'fixture', version: 1 }, parameters: {} }] };
const identity = (runId: string) => ({ scopeId: 's', runId, taskId: 't', attemptId: `at-${runId}`, generation: 1, layoutRevision: 'layout' });

/** `history` closed Runs, each with a settled dispatch, around the one Run under test. */
async function ledger(history: number) {
  const root = await mkdtemp(join(tmpdir(), 'deckent-read-work-')); roots.push(root); const path = join(root, 'ledger.db');
  const store = await openSqliteAttemptStore(path, options, { now: Date.now, timeoutMs: 86400000 }, 'allow', custodyProfiles); stores.push(store);
  const capacity = { executionSlots: 4, inFlightSlots: 4 }; await store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity });
  const start = async (runId: string) => {
    await store.createRun({ commandId: `create-${runId}`, actor, identity: { scopeId: 's', runId, layoutRevision: 'layout' }, graph, execution: fixtureExecution(graph), now: 1000,
      policy: { schemaVersion: 2, poolId: 'p', capacity, ordering: ['t'] } });
    await store.reserveRunTasks({ commandId: `reserve-${runId}`, actor, scopeId: 's', runId, expectedRevision: 0, now: 2000, identities: [identity(runId)] });
    const claim = { owner: 'w', request: { protocolVersion: 1 as const, identity: identity(runId), workspace: '/w', argv: ['fixture'] } };
    await store.claimDispatch(dispatchAdmission(claim)); await grantTestLaunch(store, claim, 3000);
    return claim;
  };
  const close = async (runId: string) => {
    await store.finishDispatch(await start(runId), { handle: runId, exitCode: 0, interrupted: false });
    await store.cancelRun({ commandId: `cancel-${runId}`, actor, scopeId: 's', runId, expectedRevision: (await store.loadRun('s', runId))!.revision });
    await store.settleCancelledAttempt(identity(runId));
    expect((await store.loadRun('s', runId))!.state.kind).toBe('terminal');
  };
  for (let index = 0; index < history; index++) await close(`old-${index}`);
  await start('current');
  return { path, store };
}
/** Rows every statement returned while `work` ran, and the SQL texts prepared. */
async function rowsRead(work: () => unknown) {
  let rows = 0; const sql: string[] = [];
  const all = StatementSync.prototype.all, get = StatementSync.prototype.get, prepare = DatabaseSync.prototype.prepare;
  const spies = [vi.spyOn(StatementSync.prototype, 'all').mockImplementation(function (this: StatementSync, ...args: never[]) { const found = all.apply(this, args); rows += found.length; return found; }),
    vi.spyOn(StatementSync.prototype, 'get').mockImplementation(function (this: StatementSync, ...args: never[]) { const found = get.apply(this, args); if (found) rows++; return found; }),
    vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, text: string) { sql.push(text); return prepare.call(this, text); })];
  try { await work(); } finally { for (const spy of spies) spy.mockRestore(); }
  return { rows, sql };
}

it('reads one Run with the same work whatever the number of closed Runs, and its content is the monitor\'s own', async () => {
  const counts: { ledger: number; pool: number }[] = [];
  for (const history of [2, 24]) {
    const { path } = await ledger(history), run = { scopeId: 's', runId: 'current' };
    const one = await readMonitorLedger(path, { busyTimeoutMs: 100, maxRuns: 1, run }), all = await readMonitorLedger(path, { busyTimeoutMs: 100, maxRuns: 100 });
    expect(all.runs).toHaveLength(history + 1);
    expect(one.runs).toEqual(all.runs.filter(item => item.snapshot.identity.runId === 'current'));
    const reader = await openSqliteInventoryReader(path, { busyTimeoutMs: 100 });
    try {
      expect((await reader.loadRunPoolEvidence('s', 'current')).pool?.occupancy).toEqual({ execution: 1, inFlight: 1 });
      counts.push({ ledger: (await rowsRead(() => readMonitorLedger(path, { busyTimeoutMs: 100, maxRuns: 1, run }))).rows,
        pool: (await rowsRead(() => reader.loadRunPoolEvidence('s', 'current'))).rows });
    } finally { reader.close(); }
  }
  expect(counts[1]).toEqual(counts[0]);
});

it('a damaged Run record leaves the other Runs of its pool readable, without the pool numbers it hides; the damaged one is refused and keeps its slot while another Run starts', async () => {
  const { path, store } = await ledger(2), db = openLedgerDatabase(path), capacity = { executionSlots: 4, inFlightSlots: 4 };
  for (const runId of ['next', 'broken']) await store.createRun({ commandId: `create-${runId}`, actor, identity: { scopeId: 's', runId, layoutRevision: 'layout' }, graph, execution: fixtureExecution(graph), now: 1000, policy: { schemaVersion: 2, poolId: 'p', capacity, ordering: ['t'] } });
  for (const row of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='runs'").all()) db.exec(`DROP TRIGGER "${String(row.name)}"`);
  db.prepare("UPDATE runs SET snapshot=json_set(snapshot,'$.graph.tasks',json('[null]')),list_v1='!' WHERE run_id='broken'").run(); db.close();
  const reader = await openSqliteInventoryReader(path, { busyTimeoutMs: 100 });
  try {
    for (const runId of ['current', 'old-0', 'next']) { const read = await reader.loadRunPoolEvidence('s', runId); expect(read.snapshot?.identity.runId).toBe(runId); expect(read.pool).toBeNull(); }
    await expect(reader.loadRunPoolEvidence('s', 'broken')).rejects.toMatchObject({ code: 'RUN_STORE_CORRUPT' });
  } finally { reader.close(); }
  await expect(store.reserveRunTasks({ commandId: 'reserve-next', actor, scopeId: 's', runId: 'next', expectedRevision: 0, now: 2000, identities: [identity('next')] })).resolves.toMatchObject({ snapshot: { revision: 1 } });
  await expect(store.reserveRunTasks({ commandId: 'reserve-broken', actor, scopeId: 's', runId: 'broken', expectedRevision: 0, now: 2000, identities: [identity('broken')] })).rejects.toMatchObject({ code: 'RUN_STORE_CORRUPT' });
});

it('keeps the idle service off closed Runs: cancellation recovery decodes candidates only and progression reads the open-Run index', async () => {
  const counts: number[] = [];
  for (const history of [2, 24]) {
    const { path, store } = await ledger(history);
    const query = { scopeId: 's', afterAttemptId: null, limit: 100, now: 1 };
    const discovery = await rowsRead(() => store.discoverCancellationRecovery(query)); counts.push(discovery.rows - (history + 1)); // one joined row per dispatch of the page
    const page = { actor, after: null, limit: 10 };
    const { sql } = await rowsRead(async () => { await store.listRunProgression(page); await store.listRunLifecycleDue({ ...page, now: 1 }); });
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const selects = sql.filter(text => text.includes('run_execution_intents')); expect(selects).toHaveLength(2);
      for (const text of selects) expect(db.prepare(`EXPLAIN QUERY PLAN ${text}`).all(...Array<null>(text.split('?').length - 1).fill(null)).map(row => row.detail).join('\n')).toContain('runs_nonterminal');
    } finally { db.close(); }
  }
  expect(counts).toEqual([0, 0]);
});

it('selects unfinished Runs by what they still owe, and never leaves out one it cannot prove finished', async () => {
  const { path } = await ledger(7), db = openLedgerDatabase(path);
  // The selection reads stored facts only, so the disposable ledger is edited in place, past its rewrite guard.
  for (const row of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='runs'").all()) db.exec(`DROP TRIGGER ${String(row.name)}`);
  const accepted = (runId: string, workInput = true) => { const row = JSON.parse(String(db.prepare("SELECT snapshot FROM runs WHERE run_id=?").get(runId)!.snapshot));
    row.progress[0].phase = 'accepted'; if (workInput) row.graph.tasks[0].workInput = {}; db.prepare('UPDATE runs SET snapshot=? WHERE run_id=?').run(JSON.stringify(row), runId); };
  let sequence = 0;
  const adoption = (runId: string, kind: 'adopt' | 'rollback', settled: number) => db.prepare('INSERT INTO workspace_adoptions(scope_id,command_id,repository,target_ref,sequence,kind,intent,settled) VALUES(?,?,?,?,?,?,?,?)')
    .run('s', `c${++sequence}`, 'r', 'refs/heads/main', sequence, kind, JSON.stringify({ command: { identity: identity(runId) } }), settled);
  try {
    for (const runId of ['old-1', 'old-2', 'old-3', 'old-4']) accepted(runId);
    accepted('old-6', false); // delivered to its reference without declared work input, adopted nowhere
    db.prepare('INSERT INTO workspace_deliveries(scope_id,command_id,intent,delivered) VALUES(?,?,?,1)').run('s', 'd6', JSON.stringify({ command: { identity: identity('old-6') } }));
    adoption('old-2', 'adopt', 1); adoption('old-3', 'adopt', 1); adoption('old-3', 'rollback', 1); adoption('old-4', 'adopt', 0);
  } finally { db.close(); }
  const read = (maxEntries = 100) => ({ ledger: path, scopeId: 's', kinds: ['run'], config: { storage: { sqlite: options }, inspection: { workers: { maxEntries } } } }) as unknown as Parameters<typeof listSurfaceRunIds>[0];
  expect(listSurfaceRunIds(read())).toEqual(['current', 'old-6', 'old-5', 'old-4', 'old-3', 'old-2', 'old-1', 'old-0']);
  // old-1 was never adopted, old-3 was rolled back, old-4's adoption is still open; old-2 reached its target, old-0 and old-5 accepted nothing.
  expect(listSurfaceRunIds(read(), 'unfinished')).toEqual(['current', 'old-6', 'old-4', 'old-3', 'old-1']);
  expect(listSurfaceRunIds(read(), 'waiting')).toEqual([]);
  // The entry bound counts only Runs the caller may see.
  expect(listSurfaceRunIds(read(2), 'all', runId => runId !== 'old-6')).toEqual(['current', 'old-5']);
});

it('takes no unreadable or foreign delivery record as proof that a Run is finished, and keeps one whose preparation is open', async () => {
  const { path } = await ledger(9), db = openLedgerDatabase(path);
  for (const row of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='runs'").all()) db.exec(`DROP TRIGGER ${String(row.name)}`);
  const edit = (runId: string, change: (run: { progress: { phase: string }[]; graph: { tasks: { workInput?: unknown }[] }; identity: { runId: string } }) => void) => {
    const run = JSON.parse(String(db.prepare('SELECT snapshot FROM runs WHERE run_id=?').get(runId)!.snapshot)); change(run); db.prepare('UPDATE runs SET snapshot=? WHERE run_id=?').run(JSON.stringify(run), runId); };
  let sequence = 0;
  const adopt = (scopeId: string, of: unknown) => db.prepare("INSERT INTO workspace_adoptions(scope_id,command_id,repository,target_ref,sequence,kind,intent,settled) VALUES(?,?,'r','refs/heads/main',?,'adopt',?,1)")
    .run(scopeId, `c${++sequence}`, sequence, JSON.stringify({ command: { identity: of } }));
  const wrong: Record<string, (runId: string) => void> = {
    'old-0': runId => adopt('s', identity(runId)), // the one sound proof
    'old-1': runId => adopt('s', { ...identity(runId), runId: 'other' }), 'old-2': runId => adopt('s', { ...identity(runId), taskId: 'other' }),
    'old-3': runId => adopt('s', { ...identity(runId), generation: 2 }), 'old-4': runId => adopt('s', { ...identity(runId), layoutRevision: 'other' }),
    'old-5': runId => adopt('s', { ...identity(runId), scopeId: 'other' }), 'old-6': runId => adopt('s', { ...identity(runId), generation: 'x' }),
  };
  try {
    for (const [runId, record] of Object.entries(wrong)) { edit(runId, run => { run.progress[0]!.phase = 'accepted'; run.graph.tasks[0]!.workInput = {}; }); record(runId); }
    // An open preparation, and a stored Run that names another one.
    db.prepare("INSERT INTO workspace_integrations(scope_id,command_id,intent,manifest) VALUES('s','i7',?,NULL)").run(JSON.stringify({ command: { identity: identity('old-7') } }));
    edit('old-8', run => { run.identity.runId = 'other'; });
  } finally { db.close(); }
  const read = { ledger: path, scopeId: 's', kinds: ['run'], config: { storage: { sqlite: options }, inspection: { workers: { maxEntries: 100 } } } } as unknown as Parameters<typeof listSurfaceRunIds>[0];
  expect(listSurfaceRunIds(read, 'unfinished')).toEqual(['current', 'old-8', 'old-7', 'old-6', 'old-5', 'old-4', 'old-3', 'old-2', 'old-1']);
});

it('keeps a malformed closed record on the list and still selects among the others', async () => {
  const { path } = await ledger(3), db = openLedgerDatabase(path);
  for (const row of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='runs'").all()) db.exec(`DROP TRIGGER ${String(row.name)}`);
  try {
    for (const [runId, field] of [['old-0', 'tasks'], ['old-1', 'progress']] as const) {
      const run = JSON.parse(String(db.prepare('SELECT snapshot FROM runs WHERE run_id=?').get(runId)!.snapshot));
      if (field === 'tasks') run.graph.tasks = [null]; else run.progress = [null];
      db.prepare('UPDATE runs SET snapshot=? WHERE run_id=?').run(JSON.stringify(run), runId);
    }
  } finally { db.close(); }
  const read = { ledger: path, scopeId: 's', kinds: ['run'], config: { storage: { sqlite: options }, inspection: { workers: { maxEntries: 100 } } } } as unknown as Parameters<typeof listSurfaceRunIds>[0];
  expect(listSurfaceRunIds(read, 'unfinished')).toEqual(['current', 'old-1', 'old-0']);
});
