import { openLedgerDatabase } from '#adapters/core/sqlite-ledger/index.js';
import { copyFile, mkdtemp, rename, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { ledgerFileIdentity, openSqliteAttemptStore, type SqliteAttemptStore } from '#adapters/index.js';
import { AuditApplication, type AuditStore, type RunLifecycleWrite } from '#engine/index.js';
import { createHmacIntegrity } from '#platform/index.js';
import { type RunSnapshot, runSnapshotSchema } from '#domain/index.js';
import { fixtureExecution } from '../support/execution-registry.js';

const roots: string[] = [], stores: SqliteAttemptStore[] = [];
afterEach(async () => { stores.splice(0).forEach(store => store.close()); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const actor = { id: 'human', issuer: 'local-os', subject: '1000', assurance: 'os-user' as const };
const capacity = { executionSlots: 1, inFlightSlots: 1 };
const graph = { schemaVersion: 2, revision: 1, tasks: [{ id: 'task', kind: 'fixture', dependencies: [], acceptanceCriteria: ['verified'] }],
  criterionDefinitions: [{ id: 'verified', version: 1, description: 'fixture', evaluator: { id: 'test', version: 1 }, parameters: {} }] };
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'dn-run-lifecycle-')); roots.push(root); const path = join(root, 'ledger.db');
  const store = await openSqliteAttemptStore(path, { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }); stores.push(store);
  await store.createExecutionPool({ schemaVersion: 1, poolId: 'pool', capacity });
  await store.createRun({ commandId: 'create', actor: { id: actor.id, issuer: actor.issuer, subject: actor.subject },
    identity: { scopeId: 's', runId: 'r', layoutRevision: 'layout' }, graph, execution: fixtureExecution(graph), now: 1,
    policy: { schemaVersion: 2, poolId: 'pool', capacity, ordering: ['task'] } });
  const run = (await store.loadRun('s', 'r'))!, identity = { ...run.identity, taskId: 'task', attemptId: 'attempt', generation: 1 };
  const evaluating = runSnapshotSchema.parse({ ...run, progress: run.progress.map(task => ({ ...task, phase: 'evaluating' })),
    bindings: [{ identity, observedRevision: 1, observedKind: 'exited' }] });
  const raw = openLedgerDatabase(path); raw.prepare('UPDATE runs SET list_v1=NULL,snapshot=?').run(JSON.stringify(evaluating)); raw.close();
  const write = (action: RunLifecycleWrite['action'], extra: object = {}): RunLifecycleWrite => ({ schemaVersion: 1, commandId: action,
    scopeId: 's', runId: 'r', expectedRevision: 0, action, actor, now: 10, timeoutMs: 100, ...extra });
  const lookup = { actor: { id: actor.id, issuer: actor.issuer, subject: actor.subject }, after: null, limit: 1 };
  const park = () => store.commitRunLifecycle(write('park-task', { taskId: 'task', reason: 'evaluation-unknown' }));
  return { path, store, run, write, lookup, park };
}

it('removes parked work from discovery and reservation, exposes only its due deadline, and expires once', async () => {
  const f = await fixture(); expect((await f.store.listRunProgression(f.lookup)).items).toHaveLength(1);
  const parked = await f.park(); expect(parked.snapshot.state).toEqual({ kind: 'parked', reason: 'awaiting-decision', since: 10, deadline: 110 });
  expect((await f.store.listRunProgression(f.lookup)).items).toEqual([]);
  expect((await f.store.listRunLifecycleDue({ ...f.lookup, now: 109 })).items).toEqual([]);
  expect((await f.store.listRunLifecycleDue({ ...f.lookup, now: 110 })).items).toEqual([{ scopeId: 's', runId: 'r' }]);
  expect((await f.store.listRunLifecycleDue({ ...f.lookup, actor: { ...f.lookup.actor, subject: 'other' }, now: 110 })).items).toEqual([]);
  await expect(f.store.reserveRunTasks({ actor: f.lookup.actor, scopeId: 's', runId: 'r', commandId: 'reserve', expectedRevision: 1, now: 20,
    identities: [{ ...f.run.identity, taskId: 'task', attemptId: 'next', generation: 2 }] })).rejects.toMatchObject({ code: 'RUN_TASK_NOT_READY' });
  const expire = f.write('expire', { expectedRevision: 1, now: 110 }); const result = await f.store.commitRunLifecycle(expire);
  expect(result.snapshot.state).toEqual({ kind: 'terminal', outcome: 'failed', reason: 'park-timeout' });
  expect(result.snapshot.progress[0].phase).toBe('failed');
  expect(await f.store.commitRunLifecycle(expire)).toEqual(result);
  expect((await f.store.listRunLifecycleDue({ ...f.lookup, now: 200 })).items).toEqual([]);
});

it('does not persist empty deadline polls, and records a human resume even when dependencies still block it', async () => {
  const f = await fixture(); const parked = await f.park(); let auditCalls = 0;
  const early = f.write('expire', { expectedRevision: 1, now: 109 });
  expect((await f.store.commitRunLifecycle(early)).snapshot).toEqual(parked.snapshot);
  expect(await f.store.loadRunReceipt('s', 'expire')).toBeNull();
  const resume = f.write('resume', { expectedRevision: 1, now: 20 });
  const receipt = await f.store.commitRunLifecycle(resume, () => { auditCalls++; });
  expect(receipt.snapshot.state).toEqual(parked.snapshot.state); expect(auditCalls).toBe(1);
  expect(await f.store.loadRunReceipt('s', 'resume')).toEqual(receipt);
});

it('releases the waiting decision slot while preserving occupancy for genuinely evaluating work in another Run', async () => {
  for (const variant of ['admit', 'trim', 'policy', 'input', 'plan', 'effects', 'expired', 'deny', 'cancel', 'stale', 'settled', 'unknown'] as const) await restartReservation(variant);
  const f = await fixture(); expect((await f.store.readPoolHold('pool')).occupancy).toEqual({ execution: 0, inFlight: 1 });
  await f.park(); expect((await f.store.readPoolHold('pool')).occupancy).toEqual({ execution: 0, inFlight: 0 });
  await f.store.createRun({ commandId: 'create-other', actor: f.lookup.actor, identity: { ...f.run.identity, runId: 'other' },
    graph, execution: fixtureExecution(graph), now: 20, policy: { schemaVersion: 2, poolId: 'pool', capacity, ordering: ['task'] } });
  const reserved = await f.store.reserveRunTasks({ commandId: 'reserve-other', actor: f.lookup.actor, scopeId: 's', runId: 'other', expectedRevision: 0, now: 20,
    identities: [{ ...f.run.identity, runId: 'other', taskId: 'task', attemptId: 'other-attempt', generation: 1 }] });
  expect(reserved.snapshot.progress[0].phase).toBe('active');
  expect((await f.store.readPoolHold('pool')).occupancy).toEqual({ execution: 1, inFlight: 1 });
});

it('commits the human principal audit and unverified acceptance atomically, with exact replay and stale fencing', async () => {
  const f = await fixture(); await f.park();
  const integrity = createHmacIntegrity('audit', new Uint8Array(32).fill(1)); let auditCalls = 0;
  const audit = (store: AuditStore, snapshot: RunSnapshot) => {
    auditCalls++;
    new AuditApplication(store, integrity).record({ schemaVersion: 1, eventId: 'decision', scopeId: 's', principal: { issuer: actor.issuer, subject: actor.subject },
      policyRevision: 'policy', atMs: 20, subject: { kind: 'run-lifecycle', action: 'accept', runId: 'r', commandId: 'accept',
        taskId: 'task', revision: snapshot.revision, evidence: 'model-unverified' } });
  };
  const write = f.write('accept', { taskId: 'task', expectedRevision: 1, now: 20 });
  await expect(f.store.commitRunLifecycle(write, () => { throw new Error('AUDIT_UNAVAILABLE'); })).rejects.toThrow('AUDIT_UNAVAILABLE');
  expect((await f.store.loadRun('s', 'r'))!.revision).toBe(1); expect(await f.store.loadRunReceipt('s', 'accept')).toBeNull();
  // Lead 4069-2: a decision's time is read holding the ledger's write lock (another writer cannot begin): the deadline (110) passed while the writer
  // waited for the lock, so nothing is accepted, receipted or audited.
  const lockedClock = () => { const other = new DatabaseSync(f.path, { timeout: 0 }); try { expect(() => other.exec('BEGIN IMMEDIATE')).toThrow(); } finally { other.close(); } return 200; };
  await expect(f.store.commitRunLifecycle(write, audit, undefined, lockedClock)).rejects.toMatchObject({ code: 'RUN_DECISION_EXPIRED' });
  expect((await f.store.loadRun('s', 'r'))!.revision).toBe(1); expect(await f.store.loadRunReceipt('s', 'accept')).toBeNull(); expect(auditCalls).toBe(0);
  const accepted = await f.store.commitRunLifecycle(write, audit);
  expect(accepted.snapshot.progress[0]).toMatchObject({ phase: 'accepted', acceptedEvidence: 'model-unverified' });
  expect(await f.store.commitRunLifecycle(write, audit)).toEqual(accepted); expect(auditCalls).toBe(1);
  const db = new DatabaseSync(f.path, { readOnly: true });
  const recorded = JSON.parse(String(db.prepare('SELECT record FROM audit_events').get()?.record));
  expect(recorded.event.principal).toEqual({ issuer: actor.issuer, subject: actor.subject }); db.close();
  await expect(f.store.commitRunLifecycle({ ...write, commandId: 'stale' }, audit)).rejects.toMatchObject({ code: 'RUN_STORE_CONFLICT' });
  expect(await f.store.commitRunLifecycle({ ...write, now: 21, timeoutMs: 200 }, audit)).toEqual(accepted);
  await expect(f.store.commitRunLifecycle({ ...write, actor: { ...actor, subject: 'someone-else' } }, audit))
    .rejects.toMatchObject({ code: 'RUN_COMMAND_CONFLICT' });
});

it('refuses agent/workload decisions and unaudited acceptance at the durable boundary', async () => {
  const f = await fixture(); await f.park(); const write = f.write('accept', { taskId: 'task', expectedRevision: 1 });
  await expect(f.store.commitRunLifecycle({ ...write, actor: { ...actor, assurance: 'workload-verified' } }, () => undefined))
    .rejects.toMatchObject({ code: 'TASK_DECISION_HUMAN_REQUIRED' });
  await expect(f.store.commitRunLifecycle(write)).rejects.toMatchObject({ code: 'TASK_DECISION_HUMAN_REQUIRED' });
  expect((await f.store.loadRun('s', 'r'))!.progress[0].phase).toBe('awaiting-decision');
  // Owner 266, the ledger floor whatever the broker returned: an unconfirmed worker check is accepted only by a witnessed person, for the
  // attempt they saw, with its retained patch as host evidence. An AI with a cell, a card decision, a missing or other attempt, or no
  // retained patch writes nothing; reject stays open and fails the task typed.
  const raw = openLedgerDatabase(f.path), parked = (await f.store.loadRun('s', 'r'))!;
  raw.prepare('UPDATE runs SET list_v1=NULL,snapshot=?').run(JSON.stringify({ ...parked, progress: parked.progress.map(task => ({ ...task, decision: { ...task.decision!, reason: 'worker-check-unknown' } })) })); raw.close();
  const person = { schemaVersion: 1, deciderClass: 'human-tty', policyRevision: 'policy' } as const, audited = () => undefined;
  for (const [extra, code] of [[{ actor: { ...actor, assurance: 'workload-verified' }, decision: { ...person, deciderClass: 'ai-policy', ruleId: 'cell' } }, 'TASK_ACCEPT_PERSON_REQUIRED'],
    [{ decision: { ...person, deciderClass: 'ai-policy', approvalId: 'card' } }, 'TASK_ACCEPT_PERSON_REQUIRED'], [{ decision: person }, 'RUN_DECISION_ATTEMPT_STALE'],
    [{ decision: person, attemptId: 'older-attempt' }, 'RUN_DECISION_ATTEMPT_STALE'], [{ decision: person, attemptId: 'attempt' }, 'RUN_DECISION_NOT_READY'],
    // Lead 4077-1: a person's accept names the patch it was shown; the attempt's retained patch is compared with it holding the write lock.
    [{ decision: person, attemptId: 'attempt', shownPatch: 'f'.repeat(64) }, 'RUN_CONTROL_BINDING_CHANGED']] as const) {
    await expect(f.store.commitRunLifecycle({ ...write, ...extra }, audited)).rejects.toMatchObject({ code });
  }
  expect((await f.store.loadRun('s', 'r'))!.progress[0]).toMatchObject({ phase: 'awaiting-decision', decision: { reason: 'worker-check-unknown' } });
  const reject = f.write('reject', { taskId: 'task', expectedRevision: 1, attemptId: 'attempt', decision: { ...person, deciderClass: 'ai-policy', approvalId: 'card' } });
  const file = await ledgerFileIdentity(f.path), checkpoint = new DatabaseSync(f.path); checkpoint.exec('PRAGMA wal_checkpoint(TRUNCATE)'); checkpoint.close(); await copyFile(f.path, `${f.path}.copy`);
  expect((await f.store.commitRunLifecycle(reject, audited)).snapshot.progress[0]).toMatchObject({ phase: 'failed', notAcceptedReason: 'worker-check-unknown' });
  // ...and the write is made only in the ledger file the caller's binding was read from: a copy put at the same path before the writer opened
  // refuses, and stays as it was.
  stores.splice(stores.indexOf(f.store), 1)[0]!.close(); await rename(`${f.path}.copy`, f.path);
  const copy = await openSqliteAttemptStore(f.path, { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' }, { now: Date.now, timeoutMs: 86400000 }); stores.push(copy);
  await expect(copy.commitRunLifecycle(reject, audited, undefined, undefined, file)).rejects.toMatchObject({ code: 'RUN_CONTROL_BINDING_CHANGED' });
  expect((await copy.loadRun('s', 'r'))!).toMatchObject({ revision: 1, progress: [{ phase: 'awaiting-decision' }] }); expect(await copy.loadRunReceipt('s', 'reject')).toBeNull();
});


it('reads empty deadline polls without requesting a SQLite write lock', async () => {
  const f = await fixture(); const parked = await f.park();
  const writer = new DatabaseSync(f.path); writer.exec('BEGIN IMMEDIATE');
  try {
    const early = f.write('expire', { expectedRevision: 1, now: 109 });
    expect((await f.store.commitRunLifecycle(early)).snapshot).toEqual(parked.snapshot);
    expect(await f.store.loadRunReceipt('s', 'expire')).toBeNull();
  } finally { writer.exec('ROLLBACK'); writer.close(); }
});

it('lists only scopes registered to the installation company; foreign and unregistered scopes are skipped and surveyed with their reason', async () => {
  const f = await fixture(), own = { ...f.lookup, companyId: 'acme' };
  const raw = new DatabaseSync(f.path);
  try {
    const registered = raw.prepare('SELECT company_id FROM scope_registry WHERE scope_id=?').get('s') as { company_id: string } | undefined;
    if (registered) raw.prepare('DELETE FROM scope_registry WHERE scope_id=?').run('s');
    expect((await f.store.listRunProgression(own)).items).toEqual([]);
    expect((await f.store.listRunLifecycleDue({ ...own, now: 1 })).items).toEqual([]);
    expect(await f.store.listForeignProgressionScopes({ actor: f.lookup.actor, companyId: 'acme', limit: 8 })).toEqual([{ scopeId: 's', reason: 'unregistered' }]);
    raw.prepare('INSERT OR IGNORE INTO companies(company_id) VALUES(?)').run('other');
    raw.prepare("INSERT INTO scope_registry(scope_id,company_id,origin) VALUES('s','other','admission')").run();
    expect((await f.store.listRunProgression(own)).items).toEqual([]);
    expect(await f.store.listForeignProgressionScopes({ actor: f.lookup.actor, companyId: 'acme', limit: 8 })).toEqual([{ scopeId: 's', reason: 'foreign' }]);
    raw.prepare('INSERT OR IGNORE INTO companies(company_id) VALUES(?)').run('acme');
    raw.prepare("UPDATE scope_registry SET company_id='acme' WHERE scope_id='s'").run();
  } finally { raw.close(); }
  expect((await f.store.listRunProgression(own)).items).toEqual([{ scopeId: 's', runId: 'r' }]);
  expect(await f.store.listForeignProgressionScopes({ actor: f.lookup.actor, companyId: 'acme', limit: 8 })).toEqual([]);
  // Without a company filter discovery is unchanged.
  expect((await f.store.listRunProgression(f.lookup)).items).toHaveLength(1);
});

it('dual reader replays an old lifecycle receipt without adding decision evidence or rewriting historical bytes', async () => {
  const f = await fixture(), write = f.write('hold', { holdReason: 'legacy hold' });
  const original = await f.store.commitRunLifecycle(write, () => undefined);
  const before = JSON.stringify(await f.store.loadRunReceipt('s', write.commandId));
  const replay = await f.store.commitRunLifecycle({ ...write, decision: { schemaVersion: 1, deciderClass: 'human-tty', policyRevision: 'policy' } }, () => { throw new Error('REPLAY_MUST_NOT_AUDIT'); });
  expect(replay).toEqual(original);
  expect(JSON.stringify(await f.store.loadRunReceipt('s', write.commandId))).toBe(before);
  await expect(f.store.commitRunLifecycle({ ...write, holdReason: 'different command' }, () => undefined)).rejects.toMatchObject({ code: 'RUN_COMMAND_CONFLICT' });
});

async function restartReservation(variant: 'admit' | 'trim' | 'policy' | 'input' | 'plan' | 'effects' | 'expired' | 'deny' | 'cancel' | 'stale' | 'settled' | 'unknown') {
  const f = await fixture(), db = openLedgerDatabase(f.path);
  const { SqliteApprovalStore, WORKSPACE_FILE_WRITE_OPERATION, HOST_SHELL_RUN_OPERATION } = await import('#adapters/index.js');
  const { requestAgentToolApproval, approvalRequestDigest, expireApproval, sealApproval } = await import('#engine/core/approval/index.js');
  const { WorkerRestartAuthority, dispatchRecordSchema } = await import('#engine/index.js');
  const { parkWorkerApproval, workerApprovalExpirySchema, encodeCommandProjection, effectRecordSchema } = await import('#domain/index.js');
  const { sha256 } = await import('#platform/index.js');
  const integrity = createHmacIntegrity('key', (await import('node:crypto')).randomBytes(32));
  const document = { revision: 'policy', schemaVersion: 1, restrictions: [], grants: [] };
  const context = { document, companyId: 'company', location: ['installation', 'project', 'ledger'], ttl: 50000, timeout: 90000, summary: () => 'New attempt' };
  const authority = new WorkerRestartAuthority(integrity, context), cards = new SqliteApprovalStore(db);
  const now = Date.now(), run = (await f.store.loadRun('s', 'r'))!, identity = run.bindings[0]!.identity;
  const argsDigest = 'a'.repeat(64), turnId = 'turn';
  try {
    const old = requestAgentToolApproval(cards, integrity, { scopeId: 's', requester: f.lookup.actor, policyRevision: 'policy',
      summary: 'Call', createdAt: now - 100, expiresAt: now - 10, origin: { kind: 'worker-tool-call', identity, turnId, argsDigest, resourceDigest: sha256('file') },
      subject: { kind: 'agent-tool-call', turnId, round: 1, index: 0, tool: 'write_file', toolVersion: 1, resource: 'file', argsDigest } });
    const expired = expireApproval(cards, integrity, old);
    const proof = workerApprovalExpirySchema.parse({ schemaVersion: 1, identity, turnId, callId: 'call', round: 1, index: 0,
      approvalId: old.request.approvalId, requestDigest: approvalRequestDigest(old.request), actionDigest: old.request.actionDigest,
      operationKey: null, cause: 'request-deadline', observedAt: now, enteredEffect: false });
    const dispatch = dispatchRecordSchema.parse({ schemaVersion: 2, owner: 'worker-owner', launch: 'granted',
      profile: { schemaVersion: 1, adapterId: 'test', adapterVersion: 1, parameters: {} },
      request: { protocolVersion: 1, identity, workspace: tmpdir(), argv: ['fixture-command'] },
      grant: { generation: 1, grantedAt: 1, principal: f.lookup.actor },
      terminal: { handle: 'handle', exitCode: 1, interrupted: false, workerApprovalExpiry: proof },
      output: { schemaVersion: 1, scopeId: 's', digest: argsDigest, byteLength: 10 } });
    db.prepare('INSERT INTO dispatches VALUES(?,?,?)').run('s', identity.attemptId, JSON.stringify(dispatch));
    const expanded = { ...graph, tasks: [{ ...graph.tasks[0]!, id: 'first' }, ...graph.tasks] };
    const source = variant === 'trim' ? runSnapshotSchema.parse({ ...run, graph: expanded, execution: fixtureExecution(expanded),
      progress: [{ ...run.progress[0], taskId: 'first', phase: 'pending' }, ...run.progress] }) : run;
    if (variant === 'trim') db.prepare('UPDATE runs SET list_v1=NULL,policy=?').run(JSON.stringify({ schemaVersion: 2, poolId: 'pool',
      capacity: { executionSlots: 2, inFlightSlots: 2 }, ordering: ['first', 'task'] }));
    const waiting = parkWorkerApproval(source, 0, proof, sha256(JSON.stringify(proof)), now, context.timeout);
    db.prepare('UPDATE runs SET list_v1=NULL,revision=?,snapshot=?').run(waiting.revision, JSON.stringify(waiting));
    const bind = (store: SqliteAttemptStore, current = authority) => store.setWorkerRestart({
      source: (connection, expiry) => current.source(new SqliteApprovalStore(connection), expiry),
      open: (connection, snapshot, expiry, evidence, write) => current.open(new SqliteApprovalStore(connection), snapshot, expiry, evidence, write.actor, write.now),
      check: (connection, snapshot, wait, evidence, time) => current.canReserve(new SqliteApprovalStore(connection), snapshot, wait, evidence, time),
    });
    bind(f.store);
    const resume = f.write('resume', { expectedRevision: 1, now: now + 1, timeoutMs: context.timeout });
    await expect(f.store.commitRunLifecycle(resume, () => {})).rejects.toThrow();
    const request = { ...resume, decision: { schemaVersion: 1 as const, step: 'human-step' as const, policyRevision: 'policy', deciderClass: 'human-tty' as const } };
    const write = (state: 'settled' | 'unknown', root: string, shell = false, path = 'result.txt') => {
      const descriptor = shell ? HOST_SHELL_RUN_OPERATION : WORKSPACE_FILE_WRITE_OPERATION;
      const target = { kind: descriptor.targetKind, id: path };
      const targetBinding = sha256(`effect-binding:1\0${encodeCommandProjection('effect-descriptor', descriptor)}\0${root}`);
      const record = effectRecordSchema.parse({ sequence: 1, state, refusal: null,
        evidence: state === 'settled' ? { kind: 'fence', version: null, observedAt: now } : null,
        intent: { schemaVersion: 1, descriptor, targetBinding, producer: { kind: 'attempt', identity },
          actor: { id: actor.id, issuer: actor.issuer, subject: actor.subject }, inputDigest: argsDigest, idempotencyKeyHash: argsDigest,
          command: { schemaVersion: 1, scopeId: 's', commandId: 'cmd', operation: descriptor.operation, target, expectedVersion: null, idempotencyKey: 'cmd' } } });
      db.prepare("INSERT OR REPLACE INTO effect_intents VALUES('s','cmd',?,?,1,?,?,?)").run(target.kind, target.id, argsDigest, state, JSON.stringify(record));
    };
    if (variant === 'admit') {
      for (const state of ['settled', 'unknown'] as const) {
        const blocked = state === 'settled' ? 'RUN_RESTART_EFFECT_SETTLED' : 'RUN_RESTART_EFFECT_UNCERTAIN';
        for (const [root, shell, path] of [[`workspace-file:${tmpdir()}/outside`, false], [`workspace-file:${tmpdir()}`, false, '../escape'], [`host-shell:${tmpdir()}`, true]] as const) {
          write(state, root, shell, path);
          expect((await f.store.loadRun('s', 'r'))?.workerApprovalWaits?.[0]?.blocked).toBe(blocked);
          await expect(f.store.commitRunLifecycle(request, () => {})).rejects.toMatchObject({ code: blocked });
        }
        write(state, `workspace-file:${tmpdir()}`);
        expect((await f.store.loadRun('s', 'r'))?.workerApprovalWaits?.[0]?.blocked).toBeUndefined();
      }
      write('settled', `workspace-file:${tmpdir()}`);
    }
    if (variant === 'settled' || variant === 'unknown') {
      db.prepare("INSERT INTO effect_intents VALUES('s','cmd','file','target',1,'hash',?,?)").run(variant,
        JSON.stringify({ intent: { producer: { kind: 'attempt', identity } }, state: variant }));
      const code = variant === 'settled' ? 'RUN_RESTART_EFFECT_SETTLED' : 'RUN_RESTART_EFFECT_UNCERTAIN';
      expect((await f.store.loadRun('s', 'r'))?.workerApprovalWaits?.[0]?.blocked).toBe(code);
      await expect(f.store.commitRunLifecycle(request, () => {})).rejects.toMatchObject({ code });
      expect(db.prepare("SELECT count(*) n FROM approvals WHERE json_extract(snapshot,'$.status')='pending'").get()?.n).toBe(0);
      return;
    }
    const opened = await f.store.commitRunLifecycle(request, () => {});
    expect(await f.store.commitRunLifecycle(request, () => {})).toEqual(opened);
    const renewal = opened.snapshot.workerApprovalWaits![0]!.renewal!;
    expect((await f.store.listRunLifecycleDue({ ...f.lookup, now: renewal.expiresAt - 1 })).items).toHaveLength(0);
    expect((await f.store.listRunLifecycleDue({ ...f.lookup, now: renewal.expiresAt })).items).toHaveLength(1);
    if (variant === 'admit') write('unknown', `worker-sandbox:${tmpdir()}`, true);
    if (variant === 'stale') {
      db.prepare("UPDATE runs SET list_v1=NULL,revision=3,snapshot=json_set(snapshot,'$.revision',3)").run();
      const maintained = await f.store.commitRunLifecycle(f.write('expire', { expectedRevision: 3, now: now + 2 }));
      const replaced = await f.store.commitRunLifecycle({ ...request, commandId: 'again', expectedRevision: maintained.snapshot.revision }, () => {});
      expect(replaced.snapshot.workerApprovalWaits![0]!.renewal!.approvalId).not.toBe(renewal.approvalId);
      expect(cards.load('s', renewal.approvalId)?.status).toBe('expired');
      expect(db.prepare("SELECT count(*) n FROM approvals WHERE json_extract(snapshot,'$.status')='pending'").get()?.n).toBe(1);
      return;
    }
    const card = cards.load('s', renewal.approvalId)!;
    const decision = { schemaVersion: 4 as const, commandId: 'permit', actor: f.lookup.actor, decision: variant === 'deny' ? 'deny' as const : 'allow' as const,
      assurance: 'peer-session' as const, deciderClass: 'human-tty' as const, channel: 'local-terminal-card', sessionId: 'session', reason: 'Reviewed',
      decidedAt: now + 2, requestDigest: approvalRequestDigest(card.request), commandDigest: 'c'.repeat(64), idempotencyKeyHash: 'd'.repeat(64) };
    const decided = sealApproval({ ...card, revision: 1, status: 'decided', decision }, integrity);
    const receipt = { scopeId: 's', commandId: 'permit', fingerprint: decision.commandDigest, record: decided };
    cards.onWorkerRestart((connection, record) => f.store.decideWorkerRestart(connection, 's', 'r', (snapshot, evidence) => authority.decide(record, snapshot, evidence, now + 2)));
    if (variant === 'deny') {
      document.revision = 'changed';
      const allowed = sealApproval({ ...card, revision: 1, status: 'decided', decision: { ...decision, decision: 'allow' } }, integrity);
      expect(() => cards.transition(card, allowed, { ...receipt, record: allowed })).toThrow(expect.objectContaining({ code: 'APPROVAL_CONFLICT' }));
      expect(cards.load('s', renewal.approvalId)?.status).toBe('pending');
    }
    if (variant === 'cancel') {
      const closed = await f.store.commitRunLifecycle(f.write('close', { expectedRevision: 2, now: now + 2 }), () => {});
      expect(closed.snapshot.state.kind).toBe('terminal');
      expect(() => cards.transition(card, decided, receipt)).toThrow();
      expect(cards.receipt('s', 'permit')).toBeNull();
      return;
    }
    db.exec("CREATE TRIGGER fail_event BEFORE INSERT ON approval_outbox BEGIN SELECT RAISE(ABORT,'fault'); END");
    expect(() => cards.transition(card, decided, receipt)).toThrow();
    expect(await f.store.loadRun('s', 'r')).toEqual(opened.snapshot);
    expect(cards.receipt('s', 'permit')).toBeNull();
    db.exec('DROP TRIGGER fail_event');
    cards.transition(card, decided, receipt);
    cards.transition(card, decided, receipt);
    const authorized = (await f.store.loadRun('s', 'r'))!;
    expect(authorized.revision).toBe(3);
    if (variant === 'deny') {
      expect(authorized.progress[0]).toMatchObject({ phase: 'failed', notAcceptedReason: 'worker-restart-denied' });
      expect(authorized.workerApprovalWaits).toBeUndefined();
      return;
    }
    expect(authorized.state.kind).toBe('running');
    let time = variant === 'expired' ? renewal.expiresAt : now + 3;
    const peer = await openSqliteAttemptStore(f.path, { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' }, { now: () => time, timeoutMs: context.timeout }, 'forbid', { validate: () => undefined });
    stores.push(peer); bind(peer);
    const reservation = { actor: f.lookup.actor, scopeId: 's', runId: 'r', commandId: 'reserve', expectedRevision: 3, now: now + 3,
      identities: [{ ...identity, attemptId: 'next', generation: 2 }] };
    if (variant === 'trim') {
      const trimmed = await peer.reserveRunTasks({ ...reservation, identities: [{ ...identity, taskId: 'first', attemptId: 'prefix' }, ...reservation.identities] });
      expect(trimmed.snapshot.bindings.map(b => b.identity.taskId)).toEqual(['first']);
      expect(trimmed.snapshot.workerApprovalWaits).toEqual(authorized.workerApprovalWaits);
      return;
    }
    if (variant !== 'admit') {
      if (variant === 'policy') bind(peer, new WorkerRestartAuthority(integrity, { ...context, document: { revision: 'changed' } }));
      if (variant === 'plan') db.prepare("UPDATE runs SET list_v1=NULL,snapshot=json_set(snapshot,'$.execution.registryRevision','new')").run();
      if (variant === 'input') db.prepare("UPDATE runs SET list_v1=NULL,snapshot=json_set(snapshot,'$.graph.tasks[0].kind','other')").run();
      if (variant === 'effects') db.prepare("UPDATE dispatches SET record=json_set(record,'$.output.digest',?)").run('b'.repeat(64));
      const stopped = await peer.reserveRunTasks(reservation);
      expect(stopped.snapshot.workerApprovalWaits?.[0]).toMatchObject({ status: 'awaiting-decision', deadline: now + context.timeout,
        invalidated: variant === 'expired' ? 'expired' : 'changed' });
      expect(stopped.snapshot.workerApprovalWaits?.[0]?.restartGrant).toBeUndefined();
      expect(stopped.snapshot.bindings).toHaveLength(0);
      expect(db.prepare("SELECT 1 FROM attempts WHERE attempt_id='next'").get()).toBeUndefined();
      return;
    }
    // A delivery that appears after the decision still fences reservation alongside the local write.
    db.prepare("INSERT INTO effect_intents VALUES('s','delivery','git-ref','main',1,'other','settled',?)").run(
      JSON.stringify({ intent: { producer: { kind: 'attempt', identity }, command: { target: { kind: 'git-ref', id: 'main' } } }, state: 'settled' }));
    await expect(peer.reserveRunTasks(reservation)).rejects.toMatchObject({ code: 'RUN_RESTART_EFFECT_SETTLED' });
    expect((await peer.loadRun('s', 'r'))?.workerApprovalWaits?.[0]?.restartGrant).toEqual(authorized.workerApprovalWaits![0]!.restartGrant);
    db.prepare("DELETE FROM effect_intents WHERE command_id='delivery'").run();
    const busy = { ...run, identity: { ...run.identity, runId: 'busy' }, bindings: [{ ...run.bindings[0], identity: { ...identity, runId: 'busy', attemptId: 'busy' } }] };
    db.prepare("INSERT INTO runs(scope_id,run_id,revision,snapshot,policy) SELECT scope_id,'busy',0,?,policy FROM runs WHERE run_id='r'").run(JSON.stringify(busy));
    await expect(peer.reserveRunTasks(reservation)).rejects.toMatchObject({ code: 'RUN_POOL_FULL' });
    expect(await peer.loadRun('s', 'r')).toEqual(authorized);
    db.prepare("DELETE FROM runs WHERE run_id='busy'").run();
    await expect(peer.reserveRunTasks({ ...reservation, identities: [{ ...identity, generation: 3 }] })).rejects.toThrow();
    db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON run_receipts BEGIN SELECT RAISE(ABORT,'fault'); END");
    await expect(peer.reserveRunTasks(reservation)).rejects.toThrow();
    expect(await peer.loadRun('s', 'r')).toEqual(authorized);
    expect(db.prepare("SELECT 1 FROM attempts WHERE attempt_id='next'").get()).toBeUndefined();
    db.exec('DROP TRIGGER fail_receipt');
    const admitted = await peer.reserveRunTasks(reservation);
    expect(admitted.snapshot.workerApprovalWaits).toBeUndefined();
    expect(admitted.snapshot.bindings[0]?.restartReceipt?.renewal).toEqual(renewal);
    peer.assertRestartLaunch(reservation.identities[0]!);
    bind(peer, new WorkerRestartAuthority(integrity, { ...context, document: { revision: 'revoked' } }));
    expect(() => peer.assertRestartLaunch(reservation.identities[0]!)).toThrow();
    bind(peer);
    expect(await f.store.reserveRunTasks(reservation)).toEqual(admitted);
    await expect(f.store.reserveRunTasks({ ...reservation, commandId: 'race' })).rejects.toThrow();
    expect(cards.load('s', proof.approvalId)).toEqual(expired);
    const id = reservation.identities[0]!, consumed = admitted.snapshot.bindings[0]!.restartReceipt!;
    time = renewal.expiresAt;
    const { nativeCliWorkerFence } = await import('#adapters/index.js');
    const reader = { loadRun: () => peer.loadRun('s', 'r'), load: () => peer.load('s', id.attemptId), loadRunReceipt: async () => null,
      loadBoundDispatch: async () => ({ ...dispatch, request: { ...dispatch.request, identity: id }, terminal: null, output: undefined }) };
    expect(await nativeCliWorkerFence(reader, id, consumed)).toBe(true);
    expect(await nativeCliWorkerFence(reader, id, { ...consumed, proofDigest: argsDigest })).toBe(false);
    const parked = { ...admitted.snapshot, state: { kind: 'parked', reason: 'operator-hold', note: 'wait', since: time, deadline: time + 1000 } };
    db.prepare('UPDATE runs SET list_v1=NULL,snapshot=?').run(JSON.stringify(parked));
    expect(await nativeCliWorkerFence(reader, id, consumed)).toBe(false);
    expect(await nativeCliWorkerFence(reader, id)).toBe(false);
    expect(await nativeCliWorkerFence({ ...reader, loadRun: async () => ({ ...admitted.snapshot, cancelRequested: true }) }, id, consumed)).toBe(false);
    db.prepare('UPDATE runs SET list_v1=NULL,snapshot=?').run(JSON.stringify(admitted.snapshot));
    peer.setRestartLaunchLock(work => work());
    const claim = { request: { ...dispatch.request, identity: id }, profile: dispatch.profile, owner: dispatch.owner };
    await expect(peer.claimDispatch(claim)).rejects.toMatchObject({ code: 'RUN_RESTART_NOT_LAUNCHED' });
    expect(await peer.loadBoundDispatch(id)).toBeNull();
    const { recordAttemptClosure, classifyLaunchRefusal } = await import('#engine/index.js');
    expect(classifyLaunchRefusal({ code: 'RUN_RESTART_NOT_LAUNCHED' })).toEqual({ disposition: 'permanent', code: 'RUN_RESTART_NOT_LAUNCHED' });
    await recordAttemptClosure(peer, id, { kind: 'launch-refused', code: 'RUN_RESTART_NOT_LAUNCHED' }, f.lookup.actor);
    const closed = (await peer.loadRun('s', 'r'))!;
    expect(closed.bindings).toHaveLength(0);
    expect(closed.workerApprovalWaits?.[0]).toMatchObject({ status: 'awaiting-decision', deadline: now + context.timeout });
    const next = await peer.commitRunLifecycle({ ...request, commandId: 'next-card', expectedRevision: closed.revision, now: time }, () => {});
    expect(next.snapshot.workerApprovalWaits?.[0]?.renewal?.generation).toBe(3);
  } finally { db.close(); }
}
