import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { applyAttemptObservation, applyTaskEvaluation, createAttempt, createRun, observeRunAttempt,
  requestRunCancellation, reserveRunTasks, type RunSnapshot } from '#domain/index.js';
import { CURRENT_LEDGER_VERSION, migrateLedger } from '#adapters/core/sqlite-ledger/index.js';
import { fixtureExecution } from '../support/execution-registry.js';

const actor = { id: 'operator', issuer: 'local', subject: 'operator' };
const runIdentity = { runId: 'run', scopeId: 'scope', layoutRevision: 'layout' };
const attemptIdentity = { ...runIdentity, taskId: 'task', attemptId: 'attempt', generation: 1 };
const graph = { schemaVersion: 2 as const, revision: 1, tasks: [{ id: 'task', kind: 'fixture', dependencies: [], acceptanceCriteria: ['verified'] }],
  criterionDefinitions: [{ id: 'verified', version: 1, description: 'Verify output', evaluator: { id: 'test-evaluator', version: 1 }, parameters: {} }] };
const execution = fixtureExecution(graph);
const policy = { schemaVersion: 2 as const, poolId: 'pool', capacity: { executionSlots: 1, inFlightSlots: 1 }, ordering: ['task'] };
const profile = { schemaVersion: 1 as const, adapterId: 'test-supervisor', adapterVersion: 1, parameters: { fixture: true } };
const dispatch = { schemaVersion: 2 as const, request: { protocolVersion: 1 as const, identity: attemptIdentity, workspace: '/recorded', argv: ['tool'] },
  owner: 'supervisor', profile, launch: 'granted' as const, grant: { generation: 1, grantedAt: 1, principal: actor },
  terminal: { handle: 'process', exitCode: 0, interrupted: false } };
const command = (action: string, payload: object) => JSON.stringify({ action, ...payload });
function legacy(snapshot: RunSnapshot) { const { state: _state, ...rest } = snapshot; void _state; return { ...rest, schemaVersion: 2, progress: snapshot.progress.map(item => ({
  taskId: item.taskId, phase: item.phase, unresolvedEffects: item.unresolvedEffects, eligibleAt: 1_000,
})) }; }
function creation() { const snapshot = createRun(runIdentity, graph, 1_000, execution); return { id: 'create', snapshot,
  command: command('create-run', { commandId: 'create', actor, identity: runIdentity, graph, now: 1_000, policy, execution }) }; }
type Receipt = ReturnType<typeof creation>;
function database(snapshot: RunSnapshot, receipts: readonly Receipt[]) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE runs(scope_id TEXT,run_id TEXT,revision INTEGER,snapshot TEXT,policy TEXT,PRIMARY KEY(scope_id,run_id));
    CREATE TABLE run_receipts(scope_id TEXT,command_id TEXT,command TEXT,snapshot TEXT,PRIMARY KEY(scope_id,command_id)); DROP TABLE IF EXISTS workspace_integrations; DROP TABLE IF EXISTS workspace_deliveries; DROP TABLE IF EXISTS workspace_adoptions; DROP TABLE IF EXISTS effect_intents; DROP TABLE IF EXISTS agent_turn_tool_calls; DROP TABLE IF EXISTS agent_turns; DROP TABLE IF EXISTS worker_event_logs; DROP TABLE IF EXISTS approval_outbox; DROP TABLE IF EXISTS approval_receipts; DROP TABLE IF EXISTS approvals; PRAGMA user_version=11;`);
  db.prepare('INSERT INTO runs VALUES(?,?,?,?,?)').run('scope', 'run', snapshot.revision, JSON.stringify(legacy(snapshot)), JSON.stringify(policy));
  for (const receipt of receipts) db.prepare('INSERT INTO run_receipts VALUES(?,?,?,?)').run('scope', receipt.id, receipt.command, JSON.stringify(legacy(receipt.snapshot)));
  return db;
}
function migrate(db: DatabaseSync) { db.exec('BEGIN IMMEDIATE'); try { migrateLedger(db, 'allow'); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; } }
function projected() {
  const reserved = reserveRunTasks(creation().snapshot, 0, [attemptIdentity], 1000);
  const attempt = applyAttemptObservation(createAttempt(attemptIdentity), { protocolVersion: 1, identity: attemptIdentity,
    sequence: 1, eventId: 'exit', result: { kind: 'exited' as const, exitCode: 0 } }, 0);
  return observeRunAttempt(reserved, 1, attempt);
}

it('migrates strict projection and evaluation receipt evidence', () => {
  const create = creation(), observed = projected();
  const project = { id: 'project', snapshot: observed, command: command('project-run-attempt',
    { commandId: 'project', actor, scopeId: 'scope', runId: 'run', expectedRevision: 1, attemptId: 'attempt' }) };
  const evaluation = { schemaVersion: 1 as const, evaluationId: 'evaluation', identity: attemptIdentity, graphRevision: 1,
    attemptRevision: 1, criteria: [{ criterionId: 'verified', verdict: 'unknown' as const, evidenceIds: [] }] };
  // Genuine historical unknown: evaluating, without a v45 decision/deadline (never inferred on migration).
  const applied = applyTaskEvaluation(observed, 2, evaluation, { now: 100, timeoutMs: 1000 }).snapshot;
  const evaluated = { ...applied, state: { kind: 'running' as const }, progress: applied.progress.map(task => {
    const { decision: _decision, ...rest } = task; void _decision; return { ...rest, phase: 'evaluating' as const };
  }) };
  const evaluate = { id: 'evaluation', snapshot: evaluated, command: command('apply-task-evaluation',
    { commandId: 'evaluation', actor, expectedRevision: 2, evaluation, dispatch }) };
  const db = database(evaluated, [create, project, evaluate]);
  db.exec('UPDATE runs SET rowid=17');
  migrate(db);
  expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(CURRENT_LEDGER_VERSION);
  expect(db.prepare('SELECT list_order,list_v1 FROM runs').get()).toEqual({ list_order: 17, list_v1: expect.stringMatching(/^bound:[0-9a-f]{64}$/u) });
  expect(db.prepare('PRAGMA table_xinfo(runs)').all().slice(0, 5).map(c => c.notnull)).toEqual([1, 1, 1, 1, 1]);
  expect(() => db.exec('UPDATE runs SET policy=NULL,list_v1=NULL')).toThrow('NOT NULL');
  expect(db.prepare('SELECT snapshot FROM run_receipts').all().every(row => JSON.parse(String(row.snapshot)).schemaVersion === 4)).toBe(true); db.close();
});

it('accepts cancellation no-op and rejects a false cancellation postcondition', () => {
  const create = creation(), cancelled = requestRunCancellation(create.snapshot, 0, { now: 100, timeoutMs: 1000 });
  const noOp = { id: 'cancel-again', snapshot: cancelled, command: command('cancel-run',
    { commandId: 'cancel-again', actor, scopeId: 'scope', runId: 'run', expectedRevision: 1 }) };
  const db = database(cancelled, [create, noOp]); migrate(db);
  expect(db.prepare('SELECT list_v1 FROM runs').get()?.list_v1).toMatch(/^live:[0-9a-f]{64}$/u);
  db.close();
  const bad = database(create.snapshot, [create, { ...noOp, snapshot: create.snapshot }]);
  expect(() => migrate(bad)).toThrow('LEDGER_MIGRATION_EVIDENCE_REQUIRED'); expect(bad.prepare('PRAGMA user_version').get()?.user_version).toBe(11); bad.close();
});

it('rolls back malformed action identity, revision and duplicate reservation evidence', () => {
  const create = creation(), reserved = reserveRunTasks(create.snapshot, 0, [attemptIdentity], 1000);
  const invalid = [command('invented', { commandId: 'reserve' }),
    command('reserve-run-tasks', { commandId: 'reserve', actor, scopeId: 'other', runId: 'run', expectedRevision: 0, now: 1000, identities: [attemptIdentity] }),
    command('reserve-run-tasks', { commandId: 'reserve', actor, scopeId: 'scope', runId: 'run', expectedRevision: 1, now: 1000, identities: [attemptIdentity] }),
    command('reserve-run-tasks', { commandId: 'reserve', actor, scopeId: 'scope', runId: 'run', expectedRevision: 0, now: 1000, identities: [attemptIdentity, attemptIdentity] })];
  // A legacy table can omit all five NOT NULL declarations. Reject partial or incompatible layouts.
  const source = 'revision INTEGER,snapshot TEXT,policy TEXT';
  for (const [columns, key, value] of [
    ['revision INTEGER NOT NULL,snapshot TEXT,policy TEXT', 'scope_id,run_id', '{}'],
    ['revision TEXT,snapshot TEXT,policy TEXT', 'scope_id,run_id', '{}'],
    [source + " DEFAULT '{}'", 'scope_id,run_id', '{}'],
    [source + ',list_order INTEGER', 'scope_id,run_id', '{}'],
    [source, 'run_id,scope_id', '{}'],
    [source, 'scope_id,run_id', null],
  ] as const) {
    const bad = new DatabaseSync(':memory:');
    bad.exec(`CREATE TABLE runs(scope_id TEXT,run_id TEXT,${columns},PRIMARY KEY(${key})); PRAGMA user_version=79;`);
    bad.prepare("INSERT INTO runs(scope_id,run_id,revision,snapshot,policy) VALUES('s','r',1,'{}',?)").run(value);
    const before = bad.prepare('PRAGMA table_xinfo(runs)').all();
    expect(() => migrate(bad)).toThrow('ATTEMPT_STORE_VERSION');
    expect(bad.prepare('PRAGMA user_version').get()?.user_version).toBe(79);
    expect(bad.prepare('PRAGMA table_xinfo(runs)').all()).toEqual(before);
    bad.close();
  }
  for (const raw of invalid) { const db = database(reserved, [create, { id: 'reserve', command: raw, snapshot: reserved }]);
    expect(() => migrate(db)).toThrow('LEDGER_MIGRATION_EVIDENCE_REQUIRED'); expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(11); db.close(); }
});
