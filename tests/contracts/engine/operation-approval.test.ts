import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { LocalOsSessionAuthority, openSqliteApprovalStore } from '#adapters/index.js';
import { openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { effectRecordSchema, encodeCommandProjection, type EffectCommand, type EffectRecord, type OperationDescriptor } from '#domain/index.js';
import { ApprovalApplication, EffectApplication, OperationApprovalBroker, OperationPolicyAuthorization, awaitOperationApproval, operationApprovalActionDigest, operationInputDescriber, type EffectApprovalContext } from '#engine/index.js';
import { MAX_WALL_SKEW_MS, createHmacIntegrity } from '#platform/index.js';

const roots: string[] = [];
afterEach(async () => Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))));
const options = { busyTimeoutMs: 1_000, journalMode: 'wal' as const, durability: 'full' as const };
const integrity = createHmacIntegrity('key', randomBytes(32));
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const descriptor: OperationDescriptor = { schemaVersion: 1, operation: { id: 'post-order', version: 1 }, targetKind: 'records', effectClass: 'write', approval: 'policy',
  precondition: 'record-version', compensation: null, inputMaxBytes: 4096 };
const command = (commandId = 'cmd-1', extra: Partial<EffectCommand> = {}): EffectCommand => ({ schemaVersion: 1, commandId, scopeId: 'scope', operation: descriptor.operation,
  target: { kind: 'records', id: 'PO-1' }, idempotencyKey: `key-${commandId}`, input: { amount: 10 }, expectedVersion: '"v1"', ...extra });
const context = (record: EffectRecord | null = null, extra: Partial<EffectApprovalContext> = {}): EffectApprovalContext => ({ record, targetBinding: digest('binding'), inputDigest: digest('input'), ...extra });
const policy = { schemaVersion: 1, revision: 'p1', restrictions: [], grants: [
  { id: 'decide', effect: 'allow', principals: 'all', scopes: ['scope'], actions: 'all', resource: { kind: 'approval', ids: 'all' } }] };

async function fixture(admitWithinMs = 30_000) {
  const root = await mkdtemp(join(tmpdir(), 'dn-op-approval-')); roots.push(root); const path = join(root, 'ledger.db'); openSqliteLedger(path, options).close();
  const journal = openSqliteApprovalStore(path, options);
  const time = { wallMs: 1_000 };
  const clock = { sample: () => ({ wallMs: time.wallMs, monotonicMs: time.wallMs }) };
  const sessions = await LocalOsSessionAuthority.create(['scope'], 600_000, clock); const { principal } = await sessions.verifySession(undefined);
  const decisions = new ApprovalApplication(journal.store, { verify: async () => principal }, sessions, { load: async () => policy }, integrity, clock, 'terminal', 10, undefined, undefined, { interactive: async () => true });
  const broker = new OperationApprovalBroker(journal.store, integrity, { load: async () => policy }, clock, { requestTtlMs: 60_000, defaultAdmitWithinMs: admitWithinMs });
  const decide = (approvalId: string, decision: 'allow' | 'deny', commandId = `decide-${approvalId}`) => decisions.decide({ schemaVersion: 1, scopeId: 'scope', approvalId, commandId,
    expectedRevision: 0, decision, reason: 'Reviewed' });
  const record = (approval: { approvalId: string; actionDigest: string } | null, state: EffectRecord['state'] = 'claimed', cmd = command()): EffectRecord => effectRecordSchema.parse({
    intent: { schemaVersion: 1, command: cmd, descriptor, actor: { id: principal.id, issuer: principal.issuer, subject: principal.subject }, idempotencyKeyHash: digest('k'),
      inputDigest: digest('input'), wireKey: digest('w'), targetBinding: digest('binding'), ...(approval ? { approval } : {}) },
    sequence: 1, state, evidence: state === 'settled' ? { kind: 'idempotency-record', version: '"v2"', observedAt: 1 } : null, refusal: state === 'refused' ? 'EFFECT_REJECTED' : null });
  return { journal, time, sessions, principal, broker, decide, record, close: () => journal.close() };
}

it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] opens one pending request per exact command, admits the same command once its stored allow is verified within the window, and pins the consumed record afterwards', async () => {
  const f = await fixture();
  try {
    const first = await f.broker.admit(descriptor, 'require-approval', command(), f.principal, context());
    if (!first || !('pending' in first)) throw new Error('expected pending');
    expect(first.pending).toMatchObject({ revision: 0, expiresAt: 61_000, summary: expect.stringContaining('post-order@1 · records/PO-1') });
    // Idempotent: the same command asks again and meets the same request; another input, command, binding or expected version is another request.
    expect(await f.broker.admit(descriptor, 'require-approval', command(), f.principal, context())).toEqual(first);
    const others = await Promise.all([
      f.broker.admit(descriptor, 'require-approval', command(), f.principal, context(null, { inputDigest: digest('other') })),
      f.broker.admit(descriptor, 'require-approval', command('cmd-2'), f.principal, context()),
      f.broker.admit(descriptor, 'require-approval', command(), f.principal, context(null, { targetBinding: digest('moved') })),
      f.broker.admit(descriptor, 'require-approval', command('cmd-1', { expectedVersion: '"v9"' }), f.principal, context()),
    ]);
    const ids = new Set(others.map(other => (other && 'pending' in other ? other.pending.approvalId : 'admitted')));
    expect(ids.size).toBe(4); expect(ids.has(first.pending.approvalId)).toBe(false); expect(ids.has('admitted')).toBe(false);
    expect(f.journal.store.list('scope', null, 10)).toHaveLength(5);

    f.time.wallMs = 2_000;
    await f.decide(first.pending.approvalId, 'allow');
    f.time.wallMs = 2_000 + 30_000;
    const admitted = await f.broker.admit(descriptor, 'require-approval', command(), f.principal, context());
    expect(admitted).toEqual({ approval: { approvalId: first.pending.approvalId, actionDigest: expect.stringMatching(/^[a-f0-9]{64}$/) } });
    if (!admitted || !('approval' in admitted)) throw new Error('expected admission');
    expect(admitted.approval.actionDigest).toBe(operationApprovalActionDigest('scope', { kind: 'operation', operation: descriptor.operation, target: { kind: 'records', id: 'PO-1' },
      commandId: 'cmd-1', inputDigest: digest('input'), targetBinding: digest('binding'), expectedVersion: '"v1"', compensates: null },
    { id: f.principal.id, issuer: f.principal.issuer, subject: f.principal.subject }));
    // Consumed: the claimed intent pins the approval; later passes verify that record, whatever the clock says now.
    f.time.wallMs = 500_000;
    expect(await f.broker.admit(descriptor, 'require-approval', command(), f.principal, context(f.record(admitted.approval)))).toEqual(admitted);
    expect(await f.broker.admit(descriptor, 'require-approval', command(), f.principal, context(f.record(admitted.approval, 'unknown')))).toEqual(admitted);
    // A reference to another digest, or an approval of another command, never admits.
    await expect(f.broker.admit(descriptor, 'require-approval', command(), f.principal, context(f.record({ ...admitted.approval, actionDigest: digest('forged') }))))
      .rejects.toMatchObject({ code: 'APPROVAL_CONFLICT' });
    await expect(f.broker.admit(descriptor, 'require-approval', command('cmd-2'), f.principal, context(f.record(admitted.approval, 'claimed', command('cmd-2')))))
      .rejects.toMatchObject({ code: 'APPROVAL_CONFLICT' });
    await expect(f.broker.admit(descriptor, 'require-approval', command(), f.principal, context(f.record({ ...admitted.approval, approvalId: 'missing' }))))
      .rejects.toMatchObject({ code: 'APPROVAL_MISSING' });
    // Without the pinned reference the same command is a fresh check: the allow is outside its window now.
    await expect(f.broker.admit(descriptor, 'require-approval', command(), f.principal, context())).rejects.toMatchObject({ code: 'APPROVAL_EXPIRED' });
    // KC-R4 D2: a configured command binds the installation, project and exact wire key. The decided D1 allow above never admits it: each pair or
    // key opens its own request, the same tuple finds the same one, and a decided D2 allow is pinned under the independently computed digest.
    const [A, B, P] = ['5074d8a1-7643-4c0e-9fd5-dee25b7a9d64', 'd3e07dc3-3d30-4b9d-9145-a63fc6d133f5', 'bd17afe0-ed78-4b7c-8dd9-80f3b751b8e7'];
    const keyed = (installationId: string, projectId: string, wireKey: string) => context(null, { key: { installationId, projectId, wireKey, stored: null } });
    const ask = async (extra: EffectApprovalContext) => { const out = await f.broker.admit(descriptor, 'require-approval', command(), f.principal, extra); return out && 'pending' in out ? out.pending.approvalId : out; };
    const tuples = [keyed(A, P, digest('wire')), keyed(B, P, digest('wire')), keyed(A, A, digest('wire')), keyed(A, P, digest('other-wire'))];
    const pending = [];
    for (const tuple of tuples) pending.push(await ask(tuple));
    expect({ distinct: new Set([...pending, first.pending.approvalId]).size, again: await ask(tuples[0]!) }).toEqual({ distinct: 5, again: pending[0] });
    await f.decide(pending[0] as string, 'allow');
    const requester = { id: f.principal.id, issuer: f.principal.issuer, subject: f.principal.subject };
    const d2 = digest(encodeCommandProjection('operation-approval:2', { scopeId: 'scope', subject: { kind: 'operation', operation: descriptor.operation, target: { kind: 'records', id: 'PO-1' },
      commandId: 'cmd-1', inputDigest: digest('input'), targetBinding: digest('binding'), expectedVersion: '"v1"', compensates: null }, requester, installationId: A, projectId: P, wireKey: digest('wire') }));
    expect(await f.broker.admit(descriptor, 'require-approval', command(), f.principal, tuples[0]!)).toEqual({ approval: { approvalId: pending[0], actionDigest: d2 } });
    // KC-R5 (Astra items 2 and 4): an unused D1 allow decided before the upgrade and still inside its window never admits the keyed command; it
    // opens its own request (the same allow still admits the unkeyed form, so it is live). A consumed D1 pin past its window keeps the stored
    // v1 record resumable without any new request; a stored v2 key pinned under D1 is a conflict.
    f.time.wallMs = 600_000;
    const legacy = await f.broker.admit(descriptor, 'require-approval', command('cmd-legacy'), f.principal, context());
    if (!legacy || !('pending' in legacy)) throw new Error('expected pending');
    await f.decide(legacy.pending.approvalId, 'allow');
    const legacyKeyed = { key: { installationId: A, projectId: P, wireKey: digest('legacy-wire'), stored: null } } as const;
    const reasked = await f.broker.admit(descriptor, 'require-approval', command('cmd-legacy'), f.principal, context(null, legacyKeyed));
    expect(reasked && 'pending' in reasked && reasked.pending.approvalId !== legacy.pending.approvalId).toBe(true);
    expect(await f.broker.admit(descriptor, 'require-approval', command('cmd-legacy'), f.principal, context())).toMatchObject({ approval: { approvalId: legacy.pending.approvalId } });
    const created = vi.spyOn(f.journal.store, 'create');
    const v1Pinned = (stored: 'v1' | 'v2') => context(f.record(admitted.approval, 'unknown'), { key: { installationId: A, projectId: P, wireKey: digest('w'), stored } });
    expect(await f.broker.admit(descriptor, 'require-approval', command(), f.principal, v1Pinned('v1'))).toEqual(admitted);
    await expect(f.broker.admit(descriptor, 'require-approval', command(), f.principal, v1Pinned('v2'))).rejects.toMatchObject({ code: 'APPROVAL_CONFLICT' });
    expect(created).not.toHaveBeenCalled();
  } finally { f.close(); }
});

it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] never reads or opens an approval for a terminal record or an allowed command, and refuses deny, expiry, an unused allow and a decision from the future', async () => {
  const f = await fixture();
  try {
    const find = vi.spyOn(f.journal.store, 'findOperation'), create = vi.spyOn(f.journal.store, 'create');
    expect(await f.broker.admit(descriptor, 'allow', command(), f.principal, context())).toBeUndefined();
    expect(await f.broker.admit(descriptor, 'require-approval', command(), f.principal, context(f.record(null, 'settled')))).toBeUndefined();
    expect(await f.broker.admit(descriptor, 'require-approval', command(), f.principal, context(f.record(null, 'refused')))).toBeUndefined();
    expect(find).not.toHaveBeenCalled(); expect(create).not.toHaveBeenCalled();
    // `approval: 'required'` in the catalog asks even when policy allows.
    const required = await f.broker.admit({ ...descriptor, approval: 'required', admitWithinMs: 1_000 }, 'allow', command(), f.principal, context());
    if (!required || !('pending' in required)) throw new Error('expected pending');
    f.time.wallMs = 2_000; await f.decide(required.pending.approvalId, 'allow');
    f.time.wallMs = 3_001;
    await expect(f.broker.admit({ ...descriptor, approval: 'required', admitWithinMs: 1_000 }, 'allow', command(), f.principal, context())).rejects.toMatchObject({ code: 'APPROVAL_EXPIRED' });
    f.time.wallMs = 3_000;
    expect(await f.broker.admit({ ...descriptor, approval: 'required', admitWithinMs: 1_000 }, 'allow', command(), f.principal, context())).toMatchObject({ approval: { approvalId: required.pending.approvalId } });
    // Deny is a typed refusal for that command.
    const denied = await f.broker.admit(descriptor, 'require-approval', command('cmd-deny'), f.principal, context());
    if (!denied || !('pending' in denied)) throw new Error('expected pending');
    await f.decide(denied.pending.approvalId, 'deny');
    await expect(f.broker.admit(descriptor, 'require-approval', command('cmd-deny'), f.principal, context())).rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
    // An undecided request past its expiry is closed as expired (lazy, sealed) and refused.
    const stale = await f.broker.admit(descriptor, 'require-approval', command('cmd-stale'), f.principal, context());
    if (!stale || !('pending' in stale)) throw new Error('expected pending');
    f.time.wallMs = stale.pending.expiresAt;
    await expect(f.broker.admit(descriptor, 'require-approval', command('cmd-stale'), f.principal, context())).rejects.toMatchObject({ code: 'APPROVAL_EXPIRED' });
    expect(f.journal.store.load('scope', stale.pending.approvalId)).toMatchObject({ status: 'expired', revision: 1 });
    await expect(f.broker.admit(descriptor, 'require-approval', command('cmd-stale'), f.principal, context())).rejects.toMatchObject({ code: 'APPROVAL_EXPIRED' });
    // A decision recorded further ahead than the bounded skew is not trusted to extend the window.
    f.time.wallMs = 1_000;
    const ahead = await f.broker.admit(descriptor, 'require-approval', command('cmd-ahead'), f.principal, context());
    if (!ahead || !('pending' in ahead)) throw new Error('expected pending');
    f.time.wallMs = 20_000; await f.decide(ahead.pending.approvalId, 'allow');
    f.time.wallMs = 20_000 - MAX_WALL_SKEW_MS - 1;
    await expect(f.broker.admit(descriptor, 'require-approval', command('cmd-ahead'), f.principal, context())).rejects.toMatchObject({ code: 'APPROVAL_CONFLICT' });
    f.time.wallMs = 20_000 - MAX_WALL_SKEW_MS;
    expect(await f.broker.admit(descriptor, 'require-approval', command('cmd-ahead'), f.principal, context())).toMatchObject({ approval: { approvalId: ahead.pending.approvalId } });
  } finally { f.close(); }
});

it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] waits for a decision without closing the request: timeout and cancel leave it pending, a decision or expiry ends the wait', async () => {
  const f = await fixture();
  try {
    const opened = await f.broker.admit(descriptor, 'require-approval', command(), f.principal, context());
    if (!opened || !('pending' in opened)) throw new Error('expected pending');
    const key = { scopeId: 'scope', approvalId: opened.pending.approvalId }, now = () => f.time.wallMs;
    // The fixture clock only moves when the test moves it: a timer steps it past the deadline while the wait polls.
    const step = (ms: number, after = 10) => setTimeout(() => { f.time.wallMs += ms; }, after);
    step(100);
    expect(await awaitOperationApproval(f.journal.store, integrity, key, now, f.time.wallMs + 50, undefined, 5)).toBe('timeout');
    const controller = new AbortController(); setTimeout(() => controller.abort(), 10);
    expect(await awaitOperationApproval(f.journal.store, integrity, key, now, f.time.wallMs + 50_000, controller.signal, 5)).toBe('cancelled');
    expect(f.journal.store.load('scope', key.approvalId)?.status).toBe('pending');
    const wait = awaitOperationApproval(f.journal.store, integrity, key, now, f.time.wallMs + 50_000, undefined, 5);
    setTimeout(() => { void f.decide(key.approvalId, 'allow'); }, 20);
    expect(await wait).toBe('allow');
    expect(await awaitOperationApproval(f.journal.store, integrity, { scopeId: 'scope', approvalId: 'absent' }, now, f.time.wallMs + 50, undefined, 5)).toBe('expired');
    const late = await f.broker.admit(descriptor, 'require-approval', command('cmd-late'), f.principal, context());
    if (!late || !('pending' in late)) throw new Error('expected pending');
    step(late.pending.expiresAt - f.time.wallMs);
    expect(await awaitOperationApproval(f.journal.store, integrity, { scopeId: 'scope', approvalId: late.pending.approvalId }, now, late.pending.expiresAt + 50_000, undefined, 5)).toBe('expired');
    // The waiter never closed anything: the request expires through the broker's own lazy close, not the wait.
    expect(f.journal.store.load('scope', late.pending.approvalId)?.status).toBe('pending');
  } finally { f.close(); }
});

it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] re-checks the admission window right before the first intent claim: an allow that expired while the target was observed claims nothing and sends nothing; a consumed intent still recovers (Astra 2128)', async () => {
  const f = await fixture(1_000);
  const gated = { ...policy, grants: [{ id: 'effect', effect: 'require-approval', principals: 'all', scopes: ['scope'], actions: 'all', resource: { kind: 'operation', ids: 'all' } }, ...policy.grants] };
  let saved: EffectRecord | null = null, applied = 0, claims = 0, observeAt = 10_000;
  const target = { kind: 'records', identity: () => 'test-target',
    observe: async () => { f.time.wallMs = observeAt; return { version: '"v1"' }; },
    apply: async () => { applied++; return { version: '"v2"' }; },
    lookup: async () => ({ status: 'absent' as const }) };
  const store = {
    loadEffect: async () => saved,
    claimEffect: async (intent: EffectRecord['intent']) => { claims++; saved = effectRecordSchema.parse({ intent, sequence: 1, state: 'claimed', evidence: null, refusal: null }); return saved; },
    saveEffect: async (_previous: EffectRecord, next: EffectRecord) => { saved = next; return next; },
  };
  const app = new EffectApplication({ resolve: async () => descriptor }, { resolve: () => target }, store, f.broker, f.sessions,
    new OperationPolicyAuthorization({ load: async () => gated }), { sample: () => ({ wallMs: f.time.wallMs, monotonicMs: f.time.wallMs }) }, { producer: { kind: 'principal' } });
  try {
    const first = await app.submit('execute', command());
    if (first.status !== 'approval-pending') throw new Error('expected pending');
    f.time.wallMs = 2_000;
    await f.decide(first.approval.approvalId, 'allow');
    // The window (decidedAt 2000 + 1000) passes while the target is observed: no claim, no effect, typed refusal.
    await expect(app.submit('execute', command())).rejects.toMatchObject({ code: 'APPROVAL_EXPIRED' });
    expect(claims).toBe(0); expect(applied).toBe(0); expect(saved).toBeNull();
    // Within the window the same command claims once and settles; the claimed intent pins the approval.
    const second = await app.submit('execute', command('cmd-2'));
    if (second.status !== 'approval-pending') throw new Error('expected pending');
    f.time.wallMs = 20_000; observeAt = 20_500;
    await f.decide(second.approval.approvalId, 'allow');
    expect(await app.submit('execute', command('cmd-2'))).toMatchObject({ status: 'settled', version: '"v2"' });
    expect(claims).toBe(1); expect(applied).toBe(1); expect(saved?.intent.approval?.approvalId).toBe(second.approval.approvalId);
    // Recovery of a consumed intent is separate from the window: long after it (inside the session), the settled record replays without any approval read.
    f.time.wallMs = 500_000;
    expect(await app.submit('execute', command('cmd-2'))).toMatchObject({ status: 'settled' });
    expect(claims).toBe(1); expect(applied).toBe(1);
  } finally { f.close(); }
});

it('BeUser: the operation card names each input field under the catalog label, redacts credentials and counts what does not fit; the digest line stays first', async () => {
  const labelled = { ...descriptor, inputLabels: { status: 'New status' } };
  const describe = operationInputDescriber({ resolve: async () => labelled }, text => text.replace('sk-live-secret', '[secret]'), key => ['apiToken', 'password'].includes(key), count => `+${count} more`);
  const root = await mkdtemp(join(tmpdir(), 'dn-op-describe-')); roots.push(root); const path = join(root, 'ledger.db'); openSqliteLedger(path, options).close();
  const journal = openSqliteApprovalStore(path, options), clock = { sample: () => ({ wallMs: 1_000, monotonicMs: 1_000 }) };
  try {
    const broker = new OperationApprovalBroker(journal.store, integrity, { load: async () => policy }, clock, { requestTtlMs: 60_000, defaultAdmitWithinMs: 30_000, describe });
    const principal = { id: 'p', issuer: 'host', subject: 'u', assurance: 'os-user' as const, scopeIds: ['scope'] };
    const opened = await broker.admit(labelled, 'require-approval', command('cmd-d', { input: { status: 'approved', note: 'key sk-live-secret', apiToken: 'x' } }), principal, context());
    if (!opened || !('pending' in opened)) throw new Error('expected pending');
    expect(opened.pending.summary.split('\n')).toEqual(['post-order@1 · records/PO-1 · ' + digest('input').slice(0, 12), 'New status: approved', 'note: key [secret]', 'apiToken: [redacted]']);
    expect(await describe(command('cmd-e', { input: { a: 'x'.repeat(30), b: 'y' } }), 40)).toBe('+2 more');
    // Security review 810c25538: a credential under a nested key, in an object or inside an array, never reaches the card.
    const nested = await describe(command('cmd-f', { input: { order: { id: 'PO-1', auth: { apiToken: 'tok-123' } }, lines: [{ sku: 'A', password: 'pw-9' }] } }), 2048);
    expect(nested).not.toContain('tok-123'); expect(nested).not.toContain('pw-9'); expect(nested).toContain('PO-1'); expect(nested).toContain('"sku":"A"');
  } finally { journal.close(); }
});
