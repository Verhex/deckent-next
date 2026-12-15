import { openLedgerDatabase } from '#adapters/core/sqlite-ledger/index.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';
import { openSqliteAttemptStore, openSqliteApprovalStore } from '#adapters/index.js';
import { createRun, holdRun, parkRunProgression, releaseRunQuota, runSnapshotSchema, policySchema, aiAuthorityFloor, evaluatePolicy, type VerifiedPrincipal, type RunSnapshot } from '#domain/index.js';
import { RunLifecycleApplication, RunDecisionApprovalBroker, RunPolicyAuthorization, DispatchPolicyAuthorization, AuditApplication, proposeRunLifecycleWrite,
  type RunLifecycleStore } from '#engine/index.js';
import { createHmacIntegrity } from '#platform/index.js';
import { fixtureExecution } from '../support/execution-registry.js';

// S5b HOLD-RESUME (Auditor owner decision 6, 2026-10-17; PROGRAM law-audit fold 5): a safety hold (Nervous pause, Auditor park) is a separate hold
// source; only a person at a terminal resumes it. The public Run control keeps its `operator` source and resumes through a decision: a witnessed
// person, or an AI actor that holds the explicit `run-decision resume` cell (MCP1). Reading these holds never needs the new source field.
const roots: string[] = [], closers: (() => void)[] = [];
afterEach(async () => { closers.splice(0).forEach(close => close()); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const human: VerifiedPrincipal = { id: 'owner', issuer: 'host', subject: '1000', assurance: 'os-user', scopeIds: ['s'] };
const ai: VerifiedPrincipal = { ...human, id: 'ai', issuer: 'host/mcp', assurance: 'workload-verified' };
const otherAi: VerifiedPrincipal = { ...ai, id: 'other-ai', subject: 'other' };
const graph = { schemaVersion: 2, revision: 1, tasks: [{ id: 't', kind: 'fixture', dependencies: [], acceptanceCriteria: ['ok'] }],
  criterionDefinitions: [{ id: 'ok', version: 1, description: 'ok', evaluator: { id: 'test', version: 1 }, parameters: {} }] };
const options = { busyTimeoutMs: 1000, journalMode: 'wal' as const, durability: 'full' as const };
const command = (action: string, revision: number, extra = {}) => ({ schemaVersion: 1, scopeId: 's', runId: 'r', expectedRevision: revision, commandId: `cmd-${action}`, action, ...extra });
const grant = (kind: string, actions: string[], person: VerifiedPrincipal) => ({ id: `${kind}-${actions.join('-')}-${person.id}`, effect: 'allow' as const,
  principals: [{ issuer: person.issuer, subject: person.subject }], scopes: ['s'], actions, resource: { kind, ids: 'all' as const } });
const baseRun = () => createRun({ scopeId: 's', runId: 'r', layoutRevision: 'l' }, graph, 0, fixtureExecution(graph));
function quotaRun(): RunSnapshot {
  const run = baseRun(), identity = { ...run.identity, taskId: 't', attemptId: 'quota-a', generation: 1 };
  return { ...run, state: { kind: 'parked', reason: 'quota-exhausted', since: 10, deadline: 1010 },
    execution: { ...run.execution, tasks: run.execution.tasks.map(task => ({ ...task, profile: { ...task.profile, parameters: { ...task.profile.parameters,
      nativeSubscription: { schemaVersion: 2, provider: 'codex', model: { channelId: 'channel', modelId: 'fixture-model', auxiliaryModelIds: [] }, modelUsageEvidence: 'none' } } } })) },
    bindings: [{ identity, observedKind: 'quota-exhausted', observedRevision: 1 }],
    quotaWaits: [{ identity, channelId: 'channel', quota: { source: 'codex-text', resetsAtMs: null }, evidenceDigest: 'a'.repeat(64), since: 10, deadline: 1010, maxResumes: 1 }] };
}
async function fixture(snapshot: RunSnapshot) {
  const root = await mkdtemp(join(tmpdir(), 'deckent-hold-source-')); roots.push(root);
  const path = join(root, 'ledger.db'), store = await openSqliteAttemptStore(path, options, { now: () => 100, timeoutMs: 1000 }); closers.push(() => store.close());
  await store.createExecutionPool({ schemaVersion: 1, poolId: 'pool', capacity: { executionSlots: 1, inFlightSlots: 1 } });
  await store.createRun({ commandId: 'create', actor: { id: human.id, issuer: human.issuer, subject: human.subject }, identity: snapshot.identity,
    graph, execution: snapshot.execution, now: 0, policy: { schemaVersion: 2, poolId: 'pool', capacity: { executionSlots: 1, inFlightSlots: 1 }, ordering: ['t'] } });
  const db = openLedgerDatabase(path);
  try { db.prepare('UPDATE runs SET list_v1=NULL,revision=?,snapshot=? WHERE scope_id=? AND run_id=?').run(snapshot.revision, JSON.stringify(snapshot), 's', 'r'); } finally { db.close(); }
  const approvals = openSqliteApprovalStore(path, options); closers.push(() => approvals.close());
  let person = human, witness = true, delegated = false, inspect = true, controls = true, clock = 100, lockedAt: number | undefined;
  const sequence: string[] = [];
  // `delegate()` adds the explicit `run-decision resume` cell (the strongest AI policy there is).
  const source = { async load() {
    sequence.push('policy');
    return policySchema.parse({ schemaVersion: 1, revision: 'p', restrictions: [], grants: [human, ai, otherAi].flatMap(actor => [
      ...(controls ? [grant('run', inspect ? ['reserve', 'cancel', 'inspect'] : ['reserve', 'cancel'], actor)] : []),
      ...(delegated ? [grant('run-decision', ['resume', 'close'], actor)] : [])]) });
  } };
  const verifier = { async verify() { sequence.push('authenticate'); return person; } };
  const integrity = createHmacIntegrity('test', new Uint8Array(32).fill(1)), audits: unknown[] = [];
  const broker = new RunDecisionApprovalBroker(approvals.store, integrity, source, async principal => witness && principal.assurance === 'os-user', () => 100, 1000, 1000, 'en');
  const ports: RunLifecycleStore = {
    loadRun(...args) { sequence.push('run'); return store.loadRun(...args); },
    loadRunReceipt(...args) { sequence.push('receipt'); return store.loadRunReceipt(...args); },
    // The policy lock is waited for before the writer: `lockedAt` is the time once it is held.
    commitRunLifecycle(...args) { sequence.push('commit'); clock = lockedAt ?? clock; return store.commitRunLifecycle(...args); },
  };
  const policy = new RunPolicyAuthorization(source);
  const lifecycle = new RunLifecycleApplication(ports, verifier,
    { authorize(action, ...args) { sequence.push(action); return policy.authorize(action, ...args); } },
    { authorize: (identity, principal) => new DispatchPolicyAuthorization(source).authorizeIdentity('evaluate', identity, principal) },
    audit => ({ record(event) { audits.push(event); return new AuditApplication(audit, integrity).record(event); } }), () => clock, 1000, 'p',
    { authorize(...args) { sequence.push('decision'); return broker.authorize(...args); } });
  const raw = () => { const read = new DatabaseSync(path, { readOnly: true }); try { return String(read.prepare('SELECT snapshot FROM runs WHERE run_id=?').get('r')!.snapshot); } finally { read.close(); } };
  const read = async () => (await store.loadRun('s', 'r'))!;
  const durable = () => {
    const db = new DatabaseSync(path, { readOnly: true });
    try { return ['runs', 'run_receipts', 'approvals', 'approval_receipts', 'approval_outbox', 'audit_events']
      .map(table => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()); } finally { db.close(); }
  };
  return { lifecycle, store, audits, raw, read, durable, sequence, integrity,
    as(value: VerifiedPrincipal, tty = true) { person = value; witness = tty; }, delegate(enabled = true) { delegated = enabled; },
    noInspect() { inspect = false; }, denyControl() { controls = false; }, locks(at: number) { clock = 100; lockedAt = at; } };
}

it('checks exact-target inspect before disclosing a stale MCP revision and never calls commit', async () => {
  for (const inspect of [false, true]) {
    const f = await fixture(holdRun(baseRun(), 0, 'wait', 10, 1000, 'operator'));
    f.as(ai, false); f.delegate();
    if (!inspect) f.noInspect();
    const before = f.durable();
    await expect(f.lifecycle.execute(command('resume', 0), undefined, 'mcp')).rejects.toMatchObject({ code: inspect ? 'RUN_STORE_CONFLICT' : 'POLICY_DENIED' });
    expect(f.sequence.filter(step => step !== 'policy')).toEqual(['authenticate', 'reserve', 'run', 'receipt', 'decision', 'inspect']);
    expect(f.durable()).toEqual(before);
  }
});

it.each(['nervous', 'auditor'] as const)('a %s hold is resumed only by a person at a terminal; AI, MCP and scripts are refused even with the resume cell', async holdSource => {
  const f = await fixture(baseRun()); f.delegate(); f.as(ai);
  const held = await f.lifecycle.holdFrom(holdSource, { schemaVersion: 1, scopeId: 's', runId: 'r', commandId: 'safety-hold', expectedRevision: 0, holdReason: 'Out-of-scope write seen' });
  expect(held.snapshot.state).toMatchObject({ kind: 'parked', reason: 'operator-hold', holdSource, note: 'Out-of-scope write seen' });
  expect(f.audits[0]).toMatchObject({ subject: { action: 'hold', deciderClass: 'system', holdSource } });
  for (const [actor, tty] of [[ai, true], [ai, false], [human, false]] as const) {
    f.as(actor, tty);
    await expect(f.lifecycle.execute(command('resume', held.snapshot.revision, { commandId: `resume-${actor.id}-${tty}` }))).rejects.toMatchObject({ code: 'RUN_HOLD_PERSON_REQUIRED' });
  }
  // The public control can neither replace nor downgrade the safety hold.
  await expect(f.lifecycle.execute(command('hold', held.snapshot.revision, { holdReason: 'replace it' }))).rejects.toMatchObject({ code: 'RUN_PARKED' });
  expect(await f.read()).toEqual(held.snapshot); expect(f.audits).toHaveLength(1);
  f.as(human, true);
  const resume = command('resume', held.snapshot.revision), resumed = await f.lifecycle.execute(resume);
  expect(resumed.snapshot.state).toEqual({ kind: 'running' });
  expect(f.audits[1]).toMatchObject({ subject: { action: 'resume', deciderClass: 'human-tty', holdSource } });
  // Double resume is idempotent: the same command returns its receipt; a new one finds nothing held and writes nothing.
  expect(await f.lifecycle.execute(resume)).toEqual(resumed);
  await expect(f.lifecycle.execute({ ...resume, commandId: 'resume-again', expectedRevision: resumed.snapshot.revision })).rejects.toMatchObject({ code: 'RUN_NOT_PARKED' });
  expect(f.audits).toHaveLength(2); expect((await f.read()).revision).toBe(resumed.snapshot.revision);
});

it('the ledger floor refuses an AI resume of a safety hold even when the write carries a forged ai-policy or human-tty decision', () => {
  const held = holdRun(baseRun(), 0, 'Nervous pause', 10, 1000, 'nervous');
  const write = { ...command('resume', held.revision), actor: { id: ai.id, issuer: ai.issuer, subject: ai.subject, assurance: ai.assurance }, now: 20, timeoutMs: 1000 };
  for (const decision of [{ deciderClass: 'ai-policy', ruleId: 'run-decision-resume-ai' }, { deciderClass: 'human-tty' }, { deciderClass: 'system' }])
    expect(() => proposeRunLifecycleWrite(held, { ...write, decision: { schemaVersion: 1, policyRevision: 'p', ...decision } } as never, true)).toThrow('RUN_HOLD_PERSON_REQUIRED');
  const person = { ...write, actor: { id: human.id, issuer: human.issuer, subject: human.subject, assurance: human.assurance } };
  expect(() => proposeRunLifecycleWrite(held, person as never, true)).toThrow('RUN_HOLD_PERSON_REQUIRED');
  expect(proposeRunLifecycleWrite(held, { ...person, decision: { schemaVersion: 1, deciderClass: 'human-tty', policyRevision: 'p' } } as never, true).state).toEqual({ kind: 'running' });
  for (const id of ['nervous', 'auditor']) {
    expect(aiAuthorityFloor(ai, { kind: 'run-hold', id }, 'resume')).toBe(true);
    expect(evaluatePolicy({ schemaVersion: 1, revision: 'p', restrictions: [], grants: [grant('run-hold', ['resume'], ai)] },
      { principal: ai, scopeId: 's', action: 'resume', resource: { kind: 'run-hold', id } })).toMatchObject({ decision: 'deny', reason: 'AI_NON_DELEGABLE' });
  }
  expect(aiAuthorityFloor(ai, { kind: 'run-hold', id: 'operator' }, 'resume')).toBe(false);
});

it('an operator hold keeps the earlier stored shape and resumes by a decision: AI needs the explicit cell, an unwitnessed script is refused', async () => {
  const f = await fixture(baseRun()); f.as(ai);
  const held = await f.lifecycle.execute(command('hold', 0, { holdReason: 'Release window' }));
  expect(JSON.parse(f.raw()).state).toEqual({ kind: 'parked', reason: 'operator-hold', note: 'Release window', since: 100, deadline: 1100 });
  await expect(f.lifecycle.execute(command('resume', held.snapshot.revision))).rejects.toMatchObject({ code: 'TASK_DECISION_HUMAN_REQUIRED' });
  f.as(human, false);
  await expect(f.lifecycle.execute(command('resume', held.snapshot.revision, { commandId: 'script-resume' }))).rejects.toMatchObject({ code: 'TASK_DECISION_HUMAN_REQUIRED' });
  expect(f.audits).toHaveLength(1);
  f.delegate(); f.as(ai);
  const resumed = await f.lifecycle.execute(command('resume', held.snapshot.revision));
  expect(resumed.snapshot.state).toEqual({ kind: 'running' });
  expect(f.audits[1]).toMatchObject({ subject: { action: 'resume', deciderClass: 'ai-policy', decisionRuleId: 'run-decision-resume-close-ai' } });
  expect((f.audits[1] as { subject: object }).subject).not.toHaveProperty('holdSource');
});

it('MCP hold and delegated resume succeed without inspect, and legacy replay retains its original actor and decision', async () => {
  const f = await fixture(baseRun()); f.as(ai); f.noInspect(); f.delegate();
  const execute = (input: unknown) => { f.sequence.length = 0; return f.lifecycle.execute(input, undefined, 'mcp'); };
  const sequence = (action: string) => ['authenticate', action, 'policy', 'run', 'receipt', 'decision', 'policy'];
  // Lead 4077-2: a control's time is read by the ledger at the write: a hold that waited for the policy lock starts then and its audit says so.
  f.locks(300); const held = await execute(command('hold', 0, { holdReason: 'Release window' }));
  expect(held.snapshot.state).toMatchObject({ kind: 'parked', since: 300, deadline: 1300 }); expect(f.audits.at(-1)).toMatchObject({ atMs: 300 });
  expect(f.sequence).toEqual([...sequence('cancel'), 'commit']);
  expect(JSON.parse(held.command).decision).toEqual({ schemaVersion: 1, deciderClass: 'ai-policy', step: 'operator-control',
    policyRevision: 'p', ruleId: 'run-reserve-cancel-ai' });
  const resumed = await execute(command('resume', held.snapshot.revision));
  expect(f.sequence).toEqual([...sequence('reserve'), 'commit']);
  expect(JSON.parse(resumed.command).decision).toEqual({ schemaVersion: 1, deciderClass: 'ai-policy', step: 'human-step',
    policyRevision: 'p', ruleId: 'run-decision-resume-close-ai' });

  // A resume that waited for the lock past the hold's deadline is not an early resume: the Run is not running again, and the audit has that time.
  const late = await fixture(baseRun()); late.as(ai); late.noInspect(); late.delegate(); late.locks(300);
  const lateHeld = await late.lifecycle.execute(command('hold', 0, { holdReason: 'Release window' }), undefined, 'mcp'); late.locks(1300);
  const lateResumed = await late.lifecycle.execute(command('resume', lateHeld.snapshot.revision), undefined, 'mcp');
  expect(lateResumed.snapshot.state).toEqual({ kind: 'terminal', outcome: 'failed', reason: 'park-timeout' }); expect(late.audits.at(-1)).toMatchObject({ atMs: 1300, subject: { action: 'resume' } });
  const safety = await f.lifecycle.holdFrom('auditor', { schemaVersion: 1, scopeId: 's', runId: 'r', expectedRevision: resumed.snapshot.revision,
    holdReason: 'Safety check', commandId: 'auditor' });
  const safetyBaseline = f.durable();
  await expect(execute(command('resume', safety.snapshot.revision, { commandId: 'safety-resume' }))).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  expect(f.sequence).toEqual([...sequence('reserve'), 'inspect', 'policy']);
  expect(f.durable()).toEqual(safetyBaseline);

  const old = await fixture(holdRun(baseRun(), 0, 'Legacy operator hold', 0, 1000)); old.as(ai); old.noInspect();
  const legacy = { schemaVersion: 1 as const, scopeId: 's', runId: 'r', action: 'resume' as const, expectedRevision: 1, commandId: 'legacy-resume' };
  const decision = { schemaVersion: 1 as const, deciderClass: 'ai-policy' as const, step: 'operator-control' as const, policyRevision: 'old', ruleId: 'old-operator-rule' };
  const original = await old.store.commitRunLifecycle({ ...legacy, actor: { id: ai.id, issuer: ai.issuer, subject: ai.subject, assurance: ai.assurance },
    decision, now: 50, timeoutMs: 1000 }, (audit, snapshot) => new AuditApplication(audit, old.integrity).record({
    schemaVersion: 1, eventId: 'legacy-audit', scopeId: 's', principal: { issuer: ai.issuer, subject: ai.subject }, policyRevision: 'old', atMs: 50,
    subject: { kind: 'run-lifecycle', action: 'resume', deciderClass: 'ai-policy', decisionRuleId: decision.ruleId, runId: 'r',
      commandId: legacy.commandId, taskId: null, revision: snapshot.revision, evidence: null },
  }));
  const baseline = old.durable();
  const replay = () => { old.sequence.length = 0; return old.lifecycle.execute(legacy, undefined, 'mcp'); };
  expect(await replay()).toEqual(original);
  expect(old.sequence).toEqual(sequence('reserve'));
  expect(JSON.parse(original.command).decision).toEqual(decision);
  expect(old.durable()).toEqual(baseline);
  old.as(otherAi);
  await expect(replay()).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  expect(old.sequence).toEqual([...sequence('reserve'), 'inspect', 'policy']);
  expect(old.durable()).toEqual(baseline);
  old.delegate();
  await expect(replay()).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  expect(old.sequence).toEqual([...sequence('reserve'), 'inspect', 'policy']);
  expect(old.durable()).toEqual(baseline);
  old.as(ai); old.denyControl();
  await expect(replay()).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  expect(old.sequence).toEqual(['authenticate', 'reserve', 'policy']);
  expect(old.durable()).toEqual(baseline);
});

it('a safety hold upgrades an operator hold, survives an overlay round trip, and its overlay is lifted only by a person', async () => {
  const upgraded = holdRun(holdRun(baseRun(), 0, 'operator note', 10, 1000), 1, 'Auditor park', 20, 1000, 'auditor');
  expect(upgraded.state).toEqual({ kind: 'parked', reason: 'operator-hold', note: 'Auditor park', holdSource: 'auditor', since: 10, deadline: 1010 });
  expect(() => holdRun(upgraded, upgraded.revision, 'again', 30, 1000, 'nervous')).toThrow('RUN_PARKED');
  // Overlay on a quota park; when the quota is released the overlay becomes the Run's hold state with its source intact.
  const overlaid = holdRun(quotaRun(), 0, 'Nervous pause', 20, 1000, 'nervous');
  expect(overlaid.state).toMatchObject({ reason: 'quota-exhausted', operatorHold: { schemaVersion: 1, note: 'Nervous pause', source: 'nervous' } });
  expect(releaseRunQuota(overlaid, 'channel', 30)!.state).toEqual({ kind: 'parked', reason: 'operator-hold', note: 'Nervous pause', holdSource: 'nervous', since: 10, deadline: 1010 });
  // The source belongs to a hold only.
  expect(() => runSnapshotSchema.parse({ ...quotaRun(), state: { ...quotaRun().state, holdSource: 'nervous' } })).toThrow('RUN_SNAPSHOT_INCONSISTENT');
  const progression = parkRunProgression(baseRun(), 0, 'PROGRESSION_FAILED', 10, 1000), f = await fixture(progression); f.delegate(); f.as(ai);
  const held = await f.lifecycle.holdFrom('nervous', { schemaVersion: 1, scopeId: 's', runId: 'r', commandId: 'pause', expectedRevision: progression.revision, holdReason: 'Nervous pause' });
  await expect(f.lifecycle.execute(command('resume', held.snapshot.revision))).rejects.toMatchObject({ code: 'RUN_HOLD_PERSON_REQUIRED' });
  f.as(human, true);
  expect((await f.lifecycle.execute(command('resume', held.snapshot.revision, { commandId: 'person' }))).snapshot.state).toEqual(progression.state);
});

it('S6R-3 holdOnce: the Nervous broker\'s hold is written at the current revision once; a replay returns its receipt and a Run already held by Nervous stays as it is', async () => {
  const f = await fixture(baseRun());
  const command = { schemaVersion: 1, scopeId: 's', runId: 'r', commandId: 'nervous-hold:case-a', holdReason: 'nervous:termination-required:launcher-dead-gone:abc' };
  const first = await f.lifecycle.holdOnce('nervous', command);
  expect((await f.read()).state).toMatchObject({ kind: 'parked', reason: 'operator-hold', holdSource: 'nervous', note: command.holdReason });
  const raw = f.raw(), audits = f.audits.length;
  expect(await f.lifecycle.holdOnce('nervous', command)).toEqual(first);
  expect(await f.lifecycle.holdOnce('nervous', { ...command, commandId: 'nervous-hold:case-b' })).toBeNull();
  expect(f.raw()).toBe(raw); expect(f.audits).toHaveLength(audits);
  await expect(f.lifecycle.holdOnce('nervous', { ...command, expectedRevision: 0 })).rejects.toThrow();
});
