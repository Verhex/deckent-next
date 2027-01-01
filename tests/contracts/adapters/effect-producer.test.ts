import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { LocalOsSessionAuthority, openSqliteAttemptStore, type SqliteAttemptStore } from '#adapters/index.js';
import { effectIntentSchema, operationDescriptorSchema, settleEffect, type EffectCommand, type EffectIntent, type OperationDescriptor } from '#domain/index.js';
import { EffectApplication, OperationPolicyAuthorization, refuseRequiredApproval } from '#engine/index.js';

// S6R-1 (design §7 step 4, §12): every new effect intent names its producer — the Attempt that ran it or `principal` (a direct command
// with no Attempt). Older intents have none and stay readable; they are the fail-closed window rule's input in S6R-4, never a match.
const roots: string[] = [], stores: SqliteAttemptStore[] = [];
afterEach(async () => { for (const store of stores.splice(0)) store.close(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const options = { busyTimeoutMs: 1000, journalMode: 'wal' as const, durability: 'full' as const };
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const attempt = { scopeId: 's', runId: 'run', taskId: 'task', attemptId: 'attempt-1', layoutRevision: 'layout', generation: 1 };
const descriptor: OperationDescriptor = { schemaVersion: 1, operation: { id: 'record.write', version: 1 }, targetKind: 'record', effectClass: 'write', approval: 'policy',
  precondition: 'none', compensation: null, inputMaxBytes: 4096 };
const command = (commandId = 'op-1'): EffectCommand => ({ schemaVersion: 1, commandId, scopeId: 's', operation: descriptor.operation,
  target: { kind: 'record', id: `item-${commandId}` }, idempotencyKey: `key-${commandId}`, input: { value: 1 }, expectedVersion: null });
const actor = { id: 'author', issuer: 'test', subject: 'fixture' };
const intent = (commandId = 'op-1', extra: Record<string, unknown> = {}) => ({ schemaVersion: 1 as const, command: command(commandId), descriptor, actor,
  idempotencyKeyHash: digest(`s\0key-${commandId}`), inputDigest: digest('input'), ...extra }) as EffectIntent;
async function ledger() {
  const root = await mkdtemp(join(tmpdir(), 'effect-producer-')); roots.push(root);
  const path = join(root, 'ledger.db'), store = await openSqliteAttemptStore(path, options, { now: () => 1, timeoutMs: 1000 }, 'allow');
  stores.push(store); return { store, path };
}

it('refuses a new intent that names no producer, before anything is written', async () => {
  const { store, path } = await ledger();
  await expect(store.claimEffect(intent())).rejects.toMatchObject({ name: 'EffectError', code: 'EFFECT_INVALID' });
  const db = new DatabaseSync(path); try { expect(db.prepare('SELECT COUNT(*) AS n FROM effect_intents').get()).toEqual({ n: 0 }); } finally { db.close(); }
});

it.each([['an Attempt', { kind: 'attempt', identity: attempt }], ['a direct principal command', { kind: 'principal' }]] as const)('records %s as producer and replays the stored intent byte for byte', async (_label, producer) => {
  const { store } = await ledger();
  const claimed = await store.claimEffect(intent('op-1', { producer }));
  expect(claimed.intent.producer).toEqual(producer);
  expect(await store.loadEffect('s', 'op-1')).toEqual(claimed);
  // The CAS compares stored bytes: a settle keeps the producer exactly as claimed.
  const settled = await store.saveEffect(claimed, settleEffect(claimed, { kind: 'idempotency-record', version: '2', observedAt: 3 }));
  expect((await store.loadEffect('s', 'op-1'))!.intent.producer).toEqual(producer);
  expect(settled.state).toBe('settled');
});

it('refuses a producer that is neither a full Attempt identity nor principal', () => {
  for (const producer of [{ kind: 'attempt' }, { kind: 'attempt', identity: { ...attempt, generation: 0 } }, { kind: 'worker' }, { kind: 'principal', identity: attempt }, null]) {
    expect(effectIntentSchema.safeParse(intent('op-1', { producer })).success).toBe(false);
  }
});

it('reads an older intent without producer (legacy row) and settles it without adding one', async () => {
  const { store, path } = await ledger();
  const legacy = { intent: intent('old'), sequence: 1, state: 'claimed', evidence: null, refusal: null };
  const db = new DatabaseSync(path);
  try {
    db.prepare('INSERT INTO effect_intents(scope_id,command_id,target_kind,target_id,sequence,idempotency_key_hash,state,record) VALUES(?,?,?,?,?,?,?,?)')
      .run('s', 'old', 'record', 'item-old', 1, legacy.intent.idempotencyKeyHash, 'claimed', JSON.stringify(legacy));
  } finally { db.close(); }
  const read = (await store.loadEffect('s', 'old'))!;
  expect(read.intent).not.toHaveProperty('producer');
  const settled = await store.saveEffect(read, settleEffect(read, { kind: 'idempotency-record', version: '1', observedAt: 2 }));
  expect(settled.intent).not.toHaveProperty('producer');
});

it('carries an optional task-scoped idempotency declaration on the descriptor without a default (stored descriptors re-parse byte for byte)', async () => {
  const declared = { ...descriptor, idempotencyScope: 'task' as const };
  expect(JSON.stringify(operationDescriptorSchema.parse(declared))).toBe(JSON.stringify(declared));
  expect(operationDescriptorSchema.parse(descriptor)).not.toHaveProperty('idempotencyScope');
  expect(operationDescriptorSchema.parse({ ...descriptor, idempotencyScope: 'command' }).idempotencyScope).toBe('command');
  for (const value of ['attempt', 'run', null, '']) expect(operationDescriptorSchema.safeParse({ ...descriptor, idempotencyScope: value }).success).toBe(false);
  const { store } = await ledger();
  const claimed = await store.claimEffect(intent('op-1', { descriptor: declared, producer: { kind: 'principal' } }));
  expect(JSON.stringify((await store.loadEffect('s', 'op-1'))!.intent.descriptor)).toBe(JSON.stringify(declared));
  expect(claimed.intent.descriptor.idempotencyScope).toBe('task');
});

/** The application states its producer at construction (composition-trusted, never from the wire); a recorded intent is resumed only by
 * the same producer, while an older intent without one stays resumable. */
it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] stamps the composition producer and refuses a resume by another producer', async () => {
  const { store } = await ledger();
  const clock = { sample: () => ({ wallMs: 1_000, monotonicMs: 1_000 }) };
  const sessions = await LocalOsSessionAuthority.create(['s'], 600_000, clock);
  const allow = new OperationPolicyAuthorization({ load: async () => ({ schemaVersion: 1, revision: 'p', restrictions: [],
    grants: [{ id: 'all', effect: 'allow', principals: 'all', scopes: ['s'], actions: 'all', resource: { kind: 'operation', ids: 'all' } }] }) });
  let applied = 0;
  const target = { kind: 'record', identity: () => 'fixture-target', observe: async () => ({ version: null }),
    apply: async () => { applied++; return { version: '2' }; }, lookup: async () => ({ status: 'absent' as const }) };
  const app = (producer: { kind: 'principal' } | { kind: 'attempt'; identity: typeof attempt }) => new EffectApplication({ resolve: async () => descriptor },
    { resolve: () => target }, store, refuseRequiredApproval, sessions, allow, clock, { producer });
  expect(await app({ kind: 'attempt', identity: attempt }).execute(command('op-1'))).toMatchObject({ status: 'settled' });
  expect((await store.loadEffect('s', 'op-1'))!.intent.producer).toEqual({ kind: 'attempt', identity: attempt });
  // An unsettled intent: another Attempt (or a direct command) reusing its command id is a conflict, never a resume.
  const target2 = command('op-2');
  const principal = (await sessions.verifySession(undefined)).principal;
  await store.claimEffect({ ...intent('op-2'), command: target2, actor: { id: principal.id, issuer: principal.issuer, subject: principal.subject },
    producer: { kind: 'attempt', identity: attempt } } as EffectIntent);
  await expect(app({ kind: 'attempt', identity: { ...attempt, attemptId: 'attempt-2', generation: 2 } }).execute(target2)).rejects.toMatchObject({ code: 'EFFECT_CONFLICT' });
  await expect(app({ kind: 'principal' }).execute(target2)).rejects.toMatchObject({ code: 'EFFECT_CONFLICT' });
  expect(applied).toBe(1);
});

it('claims nothing for an unobservable target or an oversized input; a session lapsing after the claim leaves it claimed and the same command resumes it', async () => {
  const { store } = await ledger();
  const clock = { sample: () => ({ wallMs: 1_000, monotonicMs: 1_000 }) }, principalRef = { id: 'person', issuer: 'test', subject: 'person' };
  let calls = 0, lapseAt = 0, admitted = 0, applied = 0, observable = false;
  const sessions = { verifySession: async () => ({ principal: { ...principalRef, assurance: 'token-verified', scopeIds: ['s'] }, session: { schemaVersion: 1, sessionId: 'session',
    authorityRef: 'test', kind: 'token-verified', principalRef, scopeIds: ['s'], authenticatedAt: 1, expiresAt: 10_000 } }), isSessionActive: async () => ++calls !== lapseAt, revoke: async () => {} };
  const allow = new OperationPolicyAuthorization({ load: async () => ({ schemaVersion: 1, revision: 'p', restrictions: [],
    grants: [{ id: 'all', effect: 'allow', principals: 'all', scopes: ['s'], actions: 'all', resource: { kind: 'operation', ids: 'all' } }] }) });
  const target = { kind: 'record', identity: () => 'fixture-target', observe: async () => { if (!observable) throw new Error('down'); return { version: '1' }; },
    apply: async () => { applied++; return { version: '2' }; }, lookup: async () => ({ status: 'absent' as const }) };
  const app = (entry = descriptor) => new EffectApplication({ resolve: async () => entry }, { resolve: () => target }, store, { admit: async () => { admitted++; } },
    sessions, allow, clock, { producer: { kind: 'principal' } });
  // S3-R6/R8: the input bound is checked before the gate is asked; an unobservable target stops before the claim.
  await expect(app().execute({ ...command('big'), input: { value: 'x'.repeat(4096) } })).rejects.toMatchObject({ code: 'EFFECT_INVALID' });
  expect(admitted).toBe(0);
  await expect(app({ ...descriptor, precondition: 'record-version' }).execute({ ...command('down'), expectedVersion: '1' })).rejects.toMatchObject({ code: 'EFFECT_TARGET_UNAVAILABLE' });
  for (const id of ['big', 'down']) expect(await store.loadEffect('s', id)).toBeNull();
  // S3-R10: the session lapses at the re-check right before the send; the claim stays and holds its target.
  observable = true; lapseAt = calls + 2;
  await expect(app().execute(command('op-1'))).rejects.toMatchObject({ code: 'SESSION_INACTIVE' });
  expect((await store.loadEffect('s', 'op-1'))!.state).toBe('claimed');
  // L248: the refusal names the earlier command, only to a person who may inspect it and only inside its scope.
  const blocked = { ...command('op-2'), target: command('op-1').target };
  await expect(app().execute(blocked)).rejects.toMatchObject({ code: 'EFFECT_TARGET_BUSY', params: { earlier: 'op-1' } });
  for (const inspect of [async () => { throw new Error('denied'); }, async () => 'require-approval' as const]) {
    const load = vi.spyOn(allow, 'authorize').mockImplementation(async action => action === 'inspect' ? inspect() : 'allow');
    expect(await app().execute(blocked).catch(error => [error.code, error.params])).toEqual(['EFFECT_TARGET_BUSY', undefined]); load.mockRestore();
  }
  const base = intent('op-3', { producer: { kind: 'principal' } }), other = { ...base, command: { ...base.command, scopeId: 'other', target: blocked.target } };
  expect(await store.claimEffect(other).catch(error => [error.code, error.params])).toEqual(['EFFECT_TARGET_BUSY', undefined]);
  expect(applied).toBe(0);
  expect(await app().execute(command('op-1'))).toMatchObject({ status: 'settled' });
  expect(applied).toBe(1);

  // KC-R4 literal vectors (independent hashlib, KC-R4-DESIGN §4): the configured resolver keys a first claim by installation + project, never by input.
  const A = '5074d8a1-7643-4c0e-9fd5-dee25b7a9d64', B = 'd3e07dc3-3d30-4b9d-9145-a63fc6d133f5', P = 'bd17afe0-ed78-4b7c-8dd9-80f3b751b8e7', Q = 'd0bec780-e055-401a-946f-b34ff3d5c155';
  const invoice: OperationDescriptor = { ...descriptor, operation: { id: 'invoice.post', version: 1 }, targetKind: 'erp' };
  const acme = { ...sessions, verifySession: async () => { const base = await sessions.verifySession(); return { principal: { ...base.principal, scopeIds: ['acme'] }, session: { ...base.session, scopeIds: ['acme'] } }; } };
  const grant = new OperationPolicyAuthorization({ load: async () => ({ schemaVersion: 1, revision: 'p', restrictions: [],
    grants: [{ id: 'acme', effect: 'allow', principals: 'all', scopes: ['acme'], actions: 'all', resource: { kind: 'operation', ids: ['invoice.post'] } }] }) });
  const sent: string[] = []; let reached = 0;
  const erp = { kind: 'erp', identity: () => 'erp-endpoint', observe: async () => { reached++; return { version: null }; },
    apply: async (request: { idempotencyKey: string }) => { sent.push(request.idempotencyKey); return { version: '2' }; }, lookup: async () => { reached++; return { status: 'absent' as const }; } };
  const keyed = async (pair: { installationId: string; projectId: string } | null | undefined, amount = 10) => {
    const isolated = await ledger();
    const result = await new EffectApplication({ resolve: async () => invoice }, { resolve: () => erp, requiresInstallationKey: true } as never, isolated.store, { admit: async () => {} },
      acme as never, grant, clock, { producer: { kind: 'principal' }, custody: { hold: (_target: unknown, work: () => unknown) => work() }, ...(pair === undefined ? {} : { installation: { pair } }) } as never)
      .execute({ schemaVersion: 1, commandId: 'invoice-1', scopeId: 'acme', operation: invoice.operation, target: { kind: 'erp', id: 'INV-1' }, idempotencyKey: 'invoice.post-1',
        input: { amount }, expectedVersion: null }).catch((error: { code?: string }) => error.code);
    return { result: typeof result === 'string' ? result : result.status, stored: (await isolated.store.loadEffect('acme', 'invoice-1'))?.intent.wireKey ?? null };
  };
  const vectors = [await keyed({ installationId: A, projectId: P }), await keyed({ installationId: B, projectId: P }), await keyed({ installationId: A, projectId: Q }),
    await keyed({ installationId: A, projectId: P }, 99)];
  expect({ vectors, sent }).toEqual({ vectors: [
    { result: 'settled', stored: 'bc9f7b5eb8ae24789d4c3e72467bf75e552c90004d7f2958982cad68974cd184' },
    { result: 'settled', stored: 'f15edb76f8ce972fb579930b77fa8d518258422d50e01f7060718f1e1dd5a341' },
    { result: 'settled', stored: 'c1aa2e5b4756ad341b7b6f724ec164a71ac952ce9f24793d62dd4126622d7094' },
    { result: 'settled', stored: 'bc9f7b5eb8ae24789d4c3e72467bf75e552c90004d7f2958982cad68974cd184' }],
    sent: ['bc9f7b5eb8ae24789d4c3e72467bf75e552c90004d7f2958982cad68974cd184', 'f15edb76f8ce972fb579930b77fa8d518258422d50e01f7060718f1e1dd5a341',
      'c1aa2e5b4756ad341b7b6f724ec164a71ac952ce9f24793d62dd4126622d7094', 'bc9f7b5eb8ae24789d4c3e72467bf75e552c90004d7f2958982cad68974cd184'] });
  // The frozen v1 vector stays byte-stable; a missing pair or an invalid UUID reaches no observation, claim, lookup or write.
  expect(digest(['effect-key:1', 'acme', 'erp', 'INV-1', 'invoice.post@1', 'invoice.post-1'].join('\0'))).toBe('df45f315163da0e60f9f4bc45f147c173758a04ffb6a7ee5ddcf45ea85aec012');
  const before = { reached, sent: sent.length };
  expect([await keyed(undefined), await keyed(null), await keyed({ installationId: 'not-a-uuid', projectId: P }), await keyed({ installationId: A, projectId: 'x' })]).toEqual([
    { result: 'INSTALLATION_IDENTITY_UNAVAILABLE', stored: null }, { result: 'INSTALLATION_IDENTITY_UNAVAILABLE', stored: null },
    { result: 'INSTALLATION_IDENTITY_UNAVAILABLE', stored: null }, { result: 'PROJECT_IDENTITY_UNAVAILABLE', stored: null }]);
  expect({ reached, sent: sent.length }).toEqual(before);
});

it('retains lifecycle custody for an unsettled business effect even when its scope has no current installation grant', async () => {
  const { observeUninstallWork } = await import('#adapters/core/installation-removal/index.js');
  const { store, path } = await ledger(), limits = { busyTimeoutMs: options.busyTimeoutMs, maxRecords: 10 };
  {
    expect(observeUninstallWork(path, limits)).toMatchObject({ uncertain: [], complete: true });
    const claimed = await store.claimEffect(intent('uninstall-blocker', { producer: { kind: 'principal' } }));
    expect(observeUninstallWork(path, limits).uncertain).toEqual([expect.objectContaining({ kind: 'effect', id: claimed.intent.command.commandId })]);
    const settled = settleEffect(claimed, { kind: 'idempotency-record', version: 'committed', observedAt: 3 });
    await store.saveEffect(claimed, settled);
    expect(observeUninstallWork(path, limits)).toMatchObject({ uncertain: [], complete: true });
  }
});
