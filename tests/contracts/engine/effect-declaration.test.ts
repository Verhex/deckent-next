import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { openSqliteAttemptStore, type SqliteAttemptStore } from '#adapters/index.js';
import { FileEffectStore } from '#adapters/core/file-effect-store/index.js';
import { assertCompensation, assessRecoveryEffectGate, declareEffect, effectRecordSchema, isEffectOpen, markEffectUnknown, RECOVERY_POLICY_SEED, recoveryGateRefusal, refuseEffect,
  settleEffect, type EffectCommand, type EffectDeclaration, type EffectIntent, type EffectRecord, type OperationDescriptor } from '#domain/index.js';
import { EffectApplication, EffectTargetError, OperationPolicyAuthorization, runtimeOperationOutcomeSchema, type EffectStore } from '#engine/index.js';
import { evaluateOperationEvidence, OPERATION_EVIDENCE_EVALUATOR } from '#capabilities/index.js';
import { createHmacIntegrity } from '#platform/core/integrity/index.js';

const roots: string[] = [], stores: SqliteAttemptStore[] = [];
afterEach(async () => { for (const store of stores.splice(0)) store.close(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const attempt = { scopeId: 's', runId: 'run', taskId: 'task', attemptId: 'attempt-1', layoutRevision: 'layout', generation: 1 };
const descriptor: OperationDescriptor = { schemaVersion: 1, operation: { id: 'invoice.post', version: 1 }, targetKind: 'erp', effectClass: 'write', approval: 'policy',
  precondition: 'none', compensation: { id: 'invoice.cancel', version: 1 }, inputMaxBytes: 4096 };
const person = { id: 'person', issuer: 'test', subject: 'person' };
const command = (commandId: string, extra: Partial<EffectCommand> = {}): EffectCommand => ({ schemaVersion: 1, commandId, scopeId: 's', operation: descriptor.operation,
  target: { kind: 'erp', id: 'invoice-7' }, idempotencyKey: `key-${commandId}`, input: { amount: 10 }, expectedVersion: null, ...extra });
const declaration: EffectDeclaration = { schemaVersion: 1, outcome: 'applied', reason: 'The invoice is in the ERP list', artifact: { reference: 'erp-list.pdf', digest: 'e'.repeat(64) },
  principal: person, approvalId: 'declare-card', declaredAt: 50 };

// Bytes a v81 build stored for its four states. A stored record is replaced by comparing these bytes, so reading one must not change it.
const oldIntent = '{"schemaVersion":1,"command":{"schemaVersion":1,"commandId":"c","scopeId":"s","operation":{"id":"invoice.post","version":1},"target":{"kind":"erp","id":"invoice-7"},"idempotencyKey":"k","input":{"b":1,"a":[2,null]},"expectedVersion":null},'
  + '"descriptor":{"schemaVersion":1,"operation":{"id":"invoice.post","version":1},"targetKind":"erp","effectClass":"write","approval":"policy","precondition":"none","compensation":{"id":"invoice.cancel","version":1},"inputMaxBytes":4096},'
  + `"actor":{"id":"person","issuer":"test","subject":"person"},"idempotencyKeyHash":"${'a'.repeat(64)}","inputDigest":"${'b'.repeat(64)}","wireKey":"${'c'.repeat(64)}","targetBinding":"${'d'.repeat(64)}","producer":{"kind":"principal"}}`;
const old = {
  claimed: `{"intent":${oldIntent},"sequence":4,"state":"claimed","evidence":null,"refusal":null}`,
  settled: `{"intent":${oldIntent},"sequence":4,"state":"settled","evidence":{"kind":"idempotency-record","version":"2","observedAt":9},"refusal":null}`,
  unknown: `{"intent":${oldIntent},"sequence":4,"state":"unknown","evidence":null,"refusal":null}`,
  refused: `{"intent":${oldIntent},"sequence":4,"state":"refused","evidence":null,"refusal":"EFFECT_REJECTED"}`,
};
const read = (state: keyof typeof old): EffectRecord => effectRecordSchema.parse(JSON.parse(old[state]));

it('reads the four older states byte for byte, with no unknown time invented for them', () => {
  for (const state of Object.keys(old) as (keyof typeof old)[]) expect(JSON.stringify(read(state))).toBe(old[state]);
});

it('a declaration closes only an unknown effect, is final, and stands apart from evidence and refusal', () => {
  const declared = declareEffect(read('unknown'), declaration);
  expect(declared).toMatchObject({ state: 'declared', evidence: null, refusal: null, declaration }); expect(isEffectOpen(declared.state)).toBe(false);
  expect(effectRecordSchema.parse(JSON.parse(JSON.stringify(declared)))).toEqual(declared);
  for (const state of ['claimed', 'settled', 'refused'] as const) expect(() => declareEffect(read(state), declaration)).toThrow('EFFECT_CONFLICT');
  for (const change of [() => settleEffect(declared, { kind: 'fence', version: null, observedAt: 60 }), () => refuseEffect(declared, 'EFFECT_REJECTED'), () => markEffectUnknown(declared),
    () => declareEffect(declared, { ...declaration, outcome: 'not-applied' })]) expect(change).toThrow('EFFECT_CONFLICT');
  // No state may borrow another one's proof.
  for (const bad of [{ ...declared, declaration: undefined }, { ...read('unknown'), declaration }, { ...read('settled'), declaration }, { ...declared, evidence: read('settled').evidence },
    { ...declared, declaration: { ...declaration, artifact: null } }, { ...declared, declaration: { ...declaration, reason: ' ' } }, { ...declared, declaration: { ...declaration, schemaVersion: 2 } },
    { ...read('claimed'), unknownAt: 5 }, { ...read('refused'), unknownAt: 5 }]) expect(effectRecordSchema.safeParse(bad).success).toBe(false);
  expect(effectRecordSchema.parse({ ...read('unknown'), unknownAt: 5 }).unknownAt).toBe(5);
  expect(declareEffect({ ...read('unknown'), unknownAt: 5 }, declaration).unknownAt).toBe(5);
  // Compensation reverses a proven effect only.
  expect(() => assertCompensation(declared, { ...command('undo'), operation: descriptor.compensation!, compensates: 'c' })).toThrow('EFFECT_NOT_COMPENSABLE');
});

const sessions = { verifySession: async () => ({ principal: { ...person, assurance: 'token-verified', scopeIds: ['s'] }, session: { schemaVersion: 1, sessionId: 'session',
  authorityRef: 'test', kind: 'token-verified', principalRef: person, scopeIds: ['s'], authenticatedAt: 1, expiresAt: 10_000 } }), isSessionActive: async () => true, revoke: async () => {} };
async function backends(): Promise<[string, EffectStore][]> {
  const root = await mkdtemp(join(tmpdir(), 'effect-declaration-')); roots.push(root);
  const sqlite = await openSqliteAttemptStore(join(root, 'ledger.db'), { busyTimeoutMs: 1000, journalMode: 'wal', durability: 'full' }, { now: () => 1, timeoutMs: 1000 }, 'allow'); stores.push(sqlite);
  if (process.platform !== 'linux') return [['sqlite', sqlite]]; // The file journal needs Linux kernel custody (file-effect-store.test.ts).
  const file = new FileEffectStore(join(root, 'effects'), createHmacIntegrity('fixture', new Uint8Array(32).fill(7)), { maxBytes: 65_536, maxRecords: 10 }); await file.initialize();
  return [['sqlite', sqlite], ['file', file]];
}

it('a repeated command returns the declaration and never asks or writes the target; the target is free for a new command', async () => {
  for (const [name, store] of await backends()) {
    const calls: string[] = []; let endpoint = 'erp-1', answer: 'lost' | 'applied' = 'lost';
    const target = { kind: 'erp', identity: () => endpoint, observe: async () => ({ version: null }),
      apply: async () => { calls.push('apply'); if (answer === 'lost') throw new EffectTargetError('EFFECT_TARGET_UNKNOWN'); return { version: '2' }; },
      lookup: async () => { calls.push('lookup'); return answer === 'lost' && calls.length < 3 ? null : { status: 'absent' as const }; } };
    const app = new EffectApplication({ resolve: async () => descriptor }, { resolve: () => target }, store, { admit: async () => {} }, sessions as never,
      new OperationPolicyAuthorization({ load: async () => ({ schemaVersion: 1, revision: 'p', restrictions: [], grants: [{ id: 'all', effect: 'allow', principals: 'all', scopes: ['s'], actions: 'all', resource: { kind: 'operation', ids: 'all' } }] }) }),
      { sample: () => ({ wallMs: 100, monotonicMs: 100 }) }, { producer: { kind: 'principal' } });
    await expect(app.execute(command('lost')), name).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
    const unknown = (await store.loadEffect('s', 'lost'))!; expect(unknown.state).toBe('unknown');
    await expect(app.execute(command('next'))).rejects.toMatchObject({ code: 'EFFECT_TARGET_BUSY' });
    const declared = await store.saveEffect(unknown, declareEffect(unknown, declaration));
    expect(await store.loadEffect('s', 'lost')).toEqual(declared);
    calls.length = 0; endpoint = 'erp-2'; // A target that answers "absent" now, or moved, must not send the old write again.
    const outcome = await app.submit('execute', command('lost'));
    expect(outcome).toEqual({ schemaVersion: 3, status: 'declared', commandId: 'lost', scopeId: 's', operation: descriptor.operation, target: command('lost').target, sequence: 1,
      declaration: { outcome: 'applied', declaredAt: 50 } });
    // A caller that only knows success or failure gets the uncertainty, never a settlement.
    await expect(app.execute(command('lost'))).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
    expect(calls, name).toEqual([]);
    expect(runtimeOperationOutcomeSchema.parse(outcome)).toEqual(outcome);
    expect(runtimeOperationOutcomeSchema.safeParse({ ...outcome, status: 'settled' }).success).toBe(false);
    answer = 'applied';
    expect(await app.execute(command('next'))).toMatchObject({ status: 'settled', sequence: 2 });
  }
});

it('a declaration is neither acceptance evidence nor a reason to repeat a lost Attempt automatically', async () => {
  const declared = declareEffect(read('unknown'), declaration);
  const verdict = await evaluateOperationEvidence({ loadEffect: async () => declared }, OPERATION_EVIDENCE_EVALUATOR, { id: 'posted', version: 1, description: 'Invoice posted',
    evaluator: { id: OPERATION_EVIDENCE_EVALUATOR.id, version: 1 }, parameters: { commandId: 'c' } }, attempt, { notBefore: 1, principals: [person] });
  expect(verdict).toMatchObject({ verdict: 'unknown', reason: 'OPERATION_EVIDENCE_UNSETTLED' });
  const own = { ...declared, intent: { ...declared.intent, producer: { kind: 'attempt', identity: attempt } } as EffectIntent };
  const gate = assessRecoveryEffectGate(attempt, [own], RECOVERY_POLICY_SEED);
  expect(gate).toMatchObject({ result: 'open', intents: [{ state: 'declared' }], facts: [] }); expect(recoveryGateRefusal(gate)).toBe('RECOVERY_EFFECTS_OPEN');
});

it('sends nothing again when the session or the permission ends while the resend is being counted', async () => {
  for (const [name, store] of await backends()) for (const ends of ['session', 'permission'] as const) {
    let active = true, allowed = true, counting = false, writes = 0; const id = `lost-${ends}`;
    const target = { kind: 'erp', identity: () => 'erp', observe: async () => ({ version: null }), apply: async () => { writes++; throw new EffectTargetError('EFFECT_TARGET_UNKNOWN'); },
      lookup: async () => counting ? { status: 'absent' as const } : null };
    const slow = Object.assign(Object.create(store) as EffectStore, { saveEffect: async (previous: EffectRecord, next: EffectRecord) => {
      const saved = await store.saveEffect(previous, next); if (next.resends) { if (ends === 'session') active = false; else allowed = false; } return saved; } });
    const app = new EffectApplication({ resolve: async () => descriptor }, { resolve: () => target }, slow, { admit: async () => {} }, { ...sessions, isSessionActive: async () => active } as never,
      new OperationPolicyAuthorization({ load: async () => ({ schemaVersion: 1, revision: 'p', restrictions: [], grants: allowed ? [{ id: 'all', effect: 'allow', principals: 'all', scopes: ['s'], actions: 'all', resource: { kind: 'operation', ids: 'all' } }] : [] }) }),
      { sample: () => ({ wallMs: 100, monotonicMs: 100 }) }, { producer: { kind: 'principal' } });
    const own = command(id, { target: { kind: 'erp', id } });
    await expect(app.execute(own), name).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' }); expect(writes).toBe(1); counting = true;
    await expect(app.execute(own), name).rejects.toMatchObject({ code: ends === 'session' ? 'SESSION_INACTIVE' : 'POLICY_DENIED' });
    expect(writes, `${name} ${ends}`).toBe(1); expect(await store.loadEffect('s', id)).toMatchObject({ state: 'unknown', resends: 1 });
  }
});

it('never sends a write after a person closed it: a resend and a close on one target exclude each other, and the unknown time is kept once', async () => {
  for (const [name, store] of await backends()) {
    let wall = 100, lost = true, applied = false, held: Promise<void> | null = null, asked = () => {}; const events: string[] = [];
    let tail: Promise<unknown> = Promise.resolve();
    const custody = { hold: <T>(_target: unknown, work: () => Promise<T>): Promise<T> => { const next = tail.then(work, work); tail = next.catch(() => undefined); return next; } };
    // Only the person's own operating-system session may close a command; every other assurance is under the AI floor.
    const own = { ...sessions, verifySession: async () => { const seen = await sessions.verifySession(); return { principal: { ...seen.principal, assurance: 'os-user' }, session: { ...seen.session, kind: 'os-user' } }; } };
    const target = { kind: 'erp', identity: () => 'erp', observe: async () => ({ version: null }),
      apply: async () => { events.push('write'); if (lost) throw new EffectTargetError('EFFECT_TARGET_UNKNOWN'); return { version: '2' }; },
      lookup: async () => { asked(); await held; return applied ? { status: 'applied' as const, version: '3' } : { status: 'absent' as const }; } };
    const app = (used: EffectStore = store) => new EffectApplication({ resolve: async () => descriptor }, { resolve: () => target, requiresInstallationKey: true } as never, used, { admit: async () => {} }, own as never,
      new OperationPolicyAuthorization({ load: async () => ({ schemaVersion: 1, revision: 'p', restrictions: [], grants: [{ id: 'all', effect: 'allow', principals: 'all', scopes: ['s'], actions: 'all', resource: { kind: 'operation', ids: 'all' } },
        { id: 'declare', effect: 'allow', principals: 'all', scopes: ['s'], actions: ['declare'], resource: { kind: 'operation', ids: 'all' } }] }) as never }),
      { sample: () => ({ wallMs: wall, monotonicMs: wall }) }, { producer: { kind: 'principal' }, custody,
        installation: { pair: { installationId: '5074d8a1-7643-4c0e-9fd5-dee25b7a9d64', projectId: 'bd17afe0-ed78-4b7c-8dd9-80f3b751b8e7' } } } as never);
    await expect(app().execute(command('lost')), name).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
    expect((await store.loadEffect('s', 'lost'))!.unknownAt, name).toBe(100);
    wall = 200; await expect(app().execute(command('lost'))).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' });
    expect((await store.loadEffect('s', 'lost'))!.unknownAt, name).toBe(100);
    lost = false; events.length = 0;
    const gate = { admit: async () => ({ approvalId: 'card', closed: () => () => { events.push('closed'); } }) };
    const close = (commandId: string, outcome: 'applied' | 'not-applied' = 'not-applied') => app().declare({ scopeId: 's', commandId, outcome, reason: 'read in the ERP', artifact: { reference: 'screen.png', digest: 'd'.repeat(64) } }, gate);
    // Only the ledger can keep the close and its audit record together; a store that cannot offers no declaration.
    if (!('closeDeclared' in store)) { await expect(close('lost')).rejects.toMatchObject({ code: 'EFFECT_NOT_DECLARABLE' }); continue; }
    // Whichever pass holds the target first, nothing is written once the close is stored: the second one reads the record again.
    const race = async (first: () => Promise<{ status: string } | null>, second: typeof first) => {
      let release = () => {}; events.length = 0; held = new Promise(resolve => { release = resolve; });
      const reached = new Promise<void>(resolve => { asked = resolve; }), one = first(); await reached; const two = second();
      await new Promise(resolve => setTimeout(resolve, 20)); release();
      const ended = [(await one)!.status, (await two)!.status]; held = null; return [ended, [...events]];
    };
    expect(await race(() => close('lost'), () => app().submit('execute', command('lost')))).toEqual([['declared', 'declared'], ['closed']]);
    expect(await store.loadEffect('s', 'lost')).toMatchObject({ state: 'declared', unknownAt: 100, declaration: { approvalId: 'card', reason: 'read in the ERP' } });
    await expect(close('lost', 'applied')).rejects.toMatchObject({ code: 'EFFECT_NOT_DECLARABLE' });
    lost = true; await expect(app().execute(command('second'))).rejects.toMatchObject({ code: 'EFFECT_OUTCOME_UNKNOWN' }); lost = false;
    expect(await race(() => app().submit('execute', command('second')), () => close('second'))).toEqual([['settled', 'settled'], ['write']]);
    // An intent nobody confirmed (the process stopped after its write) is asked about first: closed as unknown, or settled when the target says so.
    const stopped = Object.assign(Object.create(store) as EffectStore, { saveEffect: async () => { throw new Error('stopped'); } });
    for (const id of ['cut', 'late']) {
      await expect(app(stopped).execute(command(id))).rejects.toThrow(); expect((await store.loadEffect('s', id))!.state).toBe('claimed');
      events.length = 0; applied = id === 'late'; await close(id);
      expect([await store.loadEffect('s', id), events]).toMatchObject(applied ? [{ state: 'settled', evidence: { version: '3' } }, []] : [{ state: 'declared', unknownAt: 200 }, ['closed']]);
    }
  }
});
