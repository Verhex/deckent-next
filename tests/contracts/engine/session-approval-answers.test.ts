import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openSqliteApprovalStore, LocalOsSessionAuthority } from '#adapters/index.js';
import { ApprovalApplication, SessionApprovalAnswers, SessionStanding, approvalCommandSchema, approvalRenewalSchema, approvalCommandFingerprint,
  requestAgentToolApproval, requestTaskApproval, agentToolApprovalFacts, sessionApprovalResultSchema, acceptSessionStandingClearance, OperationApprovalBroker } from '#engine/index.js';
import { STANDING_GRANTS_MAX, type ApprovalRecord } from '#domain/index.js';
import { createHmacIntegrity } from '#platform/index.js';

beforeEach(async context => {
  if (process.platform === 'linux') return;
  await expect(LocalOsSessionAuthority.create(['scope'], 60000, { sample: () => ({ wallMs: Date.now(), monotonicMs: 0 }) }))
    .rejects.toThrow('SESSION_REQUIRED');
  context.skip('SESSION_REQUIRED: local process session evidence requires Linux /proc; real refusal verified');
});

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanups.splice(0)) await close(); });
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; };
async function fixture(beforeCommit?: (record: ApprovalRecord) => void) {
  const root = await mkdtemp(join(tmpdir(), 's02-answer-'));
  const journal = openSqliteApprovalStore(join(root, 'ledger.db'), { busyTimeoutMs: 2000, journalMode: 'wal', durability: 'full' }, 'allow');
  const time = { wallMs: Date.now(), monotonicMs: 0 }, clock = { sample: () => ({ ...time }) };
  const sessions = await LocalOsSessionAuthority.create(['scope'], 60000, clock), { principal } = await sessions.verifySession(undefined);
  const integrity = createHmacIntegrity('key', randomBytes(32));
  const policy = { schemaVersion: 1, revision: 'policy', restrictions: [], grants: [
    { id: 'approval', effect: 'allow', principals: 'all', scopes: ['scope'], actions: 'all', resource: { kind: 'approval', ids: 'all' } }] };
  const controller = new AbortController(), answers = new SessionApprovalAnswers(controller.signal);
  const record = requestAgentToolApproval(journal.store, integrity, { scopeId: 'scope', requester: { id: principal.id, issuer: principal.issuer, subject: principal.subject }, policyRevision: 'policy', summary: 'edit',
    subject: { kind: 'agent-tool-call', turnId: 'turn', round: 1, index: 0, tool: 'edit_file', toolVersion: 1, resource: 'src/a.ts', argsDigest: 'a'.repeat(64) },
    createdAt: time.wallMs, expiresAt: time.wallMs + 30000, facts: agentToolApprovalFacts(policy, 'scope', 'edit-self-source') });
  const command = approvalCommandSchema.parse({ schemaVersion: 1, scopeId: 'scope', approvalId: record.request.approvalId, commandId: 'answer', expectedRevision: 0, decision: 'allow', reason: 'Reviewed', standing: 'session' });
  const app = new ApprovalApplication(journal.store, { verify: async () => principal }, sessions, { load: async () => policy }, integrity, clock, 'test', 20,
    beforeCommit, undefined, { ...({ producers: [{ level: 'turn-bound', rank: 1, attests: () => true }], peerPid: process.pid }), interactive: async () => true });
  // The same OS actor whose current person evidence is absent (a marked shell): it never shares a person's "this session" answer.
  const unwitnessed = new ApprovalApplication(journal.store, { verify: async () => principal }, sessions, { load: async () => policy }, integrity, clock, 'test', 20,
    beforeCommit, undefined, { peerPid: process.pid, interactive: async () => false });
  // The same person in a context whose current policy no longer lets them decide; Q1 stage 11: a shared answer reads it only through the
  // repair-free source, never the context's write-capable loader.
  const revoked = new ApprovalApplication(journal.store, { verify: async () => principal }, sessions, { load: async () => { throw new Error('write-capable loader'); } }, integrity, clock, 'test', 20,
    beforeCommit, undefined, { peerPid: process.pid, interactive: async () => true, repairFreePolicy: { load: async () => ({ ...policy, grants: [...policy.grants,
      { id: 'no-decide', effect: 'deny', principals: 'all', scopes: ['scope'], actions: ['decide'], resource: { kind: 'approval', ids: 'all' } }] }) } });
  const session = SessionStanding.sessionKey('scope', principal, 'conversation'), key = 'self-source-key';
  const register = (remember: Parameters<SessionApprovalAnswers['register']>[0]['remember'], peerPid = process.pid, signal = controller.signal) => answers.register({ record, principal, peerPid, session, key, clock,
    signal, started: { ...time }, remember })!;
  cleanups.push(async () => { controller.abort(); journal.close(); await rm(root, { recursive: true, force: true }); });
  return { path: join(root, 'ledger.db'), answers, principal, record, command, app, unwitnessed, revoked, session, key, register, journal, controller, time, integrity, policy };
}
const unconfirmed = { scope: 'session', status: 'unconfirmed', reason: 'result-unavailable' } as const;
const ledgerSql = (path: string, sql: string) => { const db = new DatabaseSync(path); try { db.exec(sql); } finally { db.close(); } };
/** A producer's saved "this session" answer, then a request's observation of that card (taken before the request's own reads, as the composition does). */
async function savedAnswer(f: Awaited<ReturnType<typeof fixture>>) {
  const card = f.register(async () => { f.answers.memory.remember(f.session, f.key); return true; });
  expect((await f.answers.answer(f.command, f.principal, process.pid, f.app)).standing).toEqual({ scope: 'session', status: 'saved' });
  return { card, seen: f.answers.enter(f.command) };
}
it('joins pending duplicates until the memory barrier; clear during audit prevents resurrection; replay cannot regrant after cleanup/restart', async () => {
  const f = await fixture(), audit = deferred(), entered = deferred(), witness = deferred();
  const remember = vi.fn(async (valid: () => boolean) => { entered.resolve(); await audit.promise; if (!valid()) return false; f.answers.memory.remember(f.session, f.key); return true; });
  const card = f.register(remember);
  const first = f.answers.answer(f.command, f.principal, process.pid, f.app); await entered.promise;
  // A pending claim carries one settle-time sample that every request finding it shares: an observation attaches nothing of its own.
  expect(f.answers.enter(f.command).joined).toBe(f.answers.enter(f.command).joined);
  // The duplicate's person evidence is still pending while the producer settles and its turn closes the card: it keeps the claim it found.
  const evidence = f.app.personEvidence.bind(f.app); vi.spyOn(f.app, 'personEvidence').mockImplementationOnce(async principal => { await witness.promise; return evidence(principal); });
  const second = f.answers.answer(f.command, f.principal, process.pid, f.app);
  let complete = false; void second.then(() => { complete = true; }); await Promise.resolve(); expect(complete).toBe(false);
  f.answers.clear(f.session); audit.resolve();
  const a = await first; await card.wait(); card.close(); witness.resolve(); const b = await second;
  expect(a).toEqual(b); expect(a.standing).toEqual({ scope: 'session', status: 'not-saved', reason: 'revoked' });
  expect(a.record.decision?.decision).toBe('allow'); expect(remember).toHaveBeenCalledTimes(1); expect(f.answers.memory.has(f.session, f.key)).toBe(false);
  for (const owner of [f.answers, new SessionApprovalAnswers()]) {
    expect((await owner.answer(f.command, f.principal, process.pid, f.app)).standing).toEqual({ scope: 'session', status: 'unconfirmed', reason: 'result-unavailable' });
    expect(owner.memory.has(f.session, f.key)).toBe(false);
  }
});
it('samples saved membership; retained replay observes clear without another callback and rejects changed intent or peer', async () => {
  const f = await fixture(); const remember = vi.fn(async () => { f.answers.memory.remember(f.session, f.key); return true; });
  const card = f.register(remember);
  expect(sessionApprovalResultSchema.parse(await f.answers.answer(f.command, f.principal, process.pid, f.app)).standing.status).toBe('saved');
  // Q1: the claimed card's shared result is not handed to the same command without current person evidence.
  await expect(f.answers.answer(f.command, f.principal, process.pid, f.unwitnessed)).rejects.toThrow('AI_AUTHORITY_NON_DELEGABLE');
  // Q1 stage 9: nor to a caller whose current policy no longer grants `decide`; the refusal writes nothing.
  await expect(f.answers.answer(f.command, f.principal, process.pid, f.revoked)).rejects.toThrow('APPROVAL_DENIED');
  expect(remember).toHaveBeenCalledTimes(1);
  await expect(f.answers.answer({ ...f.command, reason: 'Changed' }, f.principal, process.pid, f.app)).rejects.toThrow('APPROVAL_CONFLICT');
  await expect(f.answers.answer(f.command, f.principal, process.pid + 1, f.app)).rejects.toThrow('APPROVAL_DENIED');
  await expect(f.answers.answer(f.command, { ...f.principal, subject: 'another' }, process.pid, f.app)).rejects.toThrow('APPROVAL_DENIED');
  f.answers.clear(SessionStanding.sessionKey('scope', { ...f.principal, subject: 'another' }, 'conversation'));
  expect(f.answers.memory.has(f.session, f.key)).toBe(true);
  // The offer's time runs out during the caller's final check while the card stays open: the remembered permission is still in effect, so "saved" stays.
  const check = f.app.assertDecidable.bind(f.app); vi.spyOn(f.app, 'assertDecidable').mockImplementationOnce(async input => { await check(input); f.time.wallMs += 30000; });
  expect((await f.answers.answer(f.command, f.principal, process.pid, f.app)).standing).toEqual({ scope: 'session', status: 'saved' });
  f.time.wallMs -= 30000;
  // The per-session bound evicts the remembered key during the final check while the card stays valid: "evicted".
  vi.spyOn(f.app, 'assertDecidable').mockImplementationOnce(async input => { await check(input); for (let n = 0; n < STANDING_GRANTS_MAX; n++) f.answers.memory.remember(f.session, `other-${n}`); });
  expect((await f.answers.answer(f.command, f.principal, process.pid, f.app)).standing).toEqual({ scope: 'session', status: 'not-saved', reason: 'evicted' }); f.answers.memory.remember(f.session, f.key);
  // Q1: the shared result is sampled after the caller's final check, so a clear during that check is seen.
  vi.spyOn(f.app, 'assertDecidable').mockImplementationOnce(async input => { f.answers.clear(f.session); return check(input); });
  expect((await f.answers.answer(f.command, f.principal, process.pid, f.app)).standing).toEqual({ scope: 'session', status: 'not-saved', reason: 'revoked' });
  expect(remember).toHaveBeenCalledTimes(1);
  // A different card registered at the address after a request observed this one decides: the old offer's caller is refused against the new offer.
  const seen = f.answers.enter(f.command); card.close(); f.register(remember, process.pid + 1);
  await expect(f.answers.answer(f.command, f.principal, process.pid, f.app, seen)).rejects.toThrow('APPROVAL_DENIED');
});
it.each(['clear', 'cancel', 'wall', 'monotonic'] as const)('refuses a fresh %s-invalidated offer before any receipt or memory write', async mode => {
  const f = await fixture(), remember = vi.fn(async () => true); f.register(remember);
  if (mode === 'clear') f.answers.clear(f.session);
  if (mode === 'cancel') f.controller.abort();
  if (mode === 'wall') f.time.wallMs += 30000;
  if (mode === 'monotonic') f.time.monotonicMs += 30000;
  await expect(f.answers.answer(f.command, f.principal, process.pid, f.app)).rejects.toThrow('APPROVAL_INVALID');
  expect(f.journal.store.receipt('scope', 'answer')).toBeNull(); expect(remember).not.toHaveBeenCalled();
});
it('returns confirmed audit refusal with the sealed allow, and refuses unoffered/session task/always/deny/renewal inputs', async () => {
  const f = await fixture(), evidence = f.app.personEvidence.bind(f.app);
  // No card when the caller enters: a card registered during its person evidence is not selected; the no-card replay refuses a fresh command.
  vi.spyOn(f.app, 'personEvidence').mockImplementationOnce(async principal => { f.register(async (_valid, refuse) => { refuse('audit-unavailable'); return false; }); return evidence(principal); });
  await expect(f.answers.answer(f.command, f.principal, process.pid, f.app)).rejects.toThrow('APPROVAL_INVALID');
  expect((await f.answers.answer(f.command, f.principal, process.pid, f.app)).standing).toEqual({ scope: 'session', status: 'not-saved', reason: 'audit-unavailable' });
  for (const extra of [{ standing: 'always' }, { decision: 'deny' }, { replayed: true }, { actor: 'owner' }, { pattern: '*' }, { standing: null }]) {
    expect(approvalCommandSchema.safeParse({ ...f.command, ...extra }).success).toBe(false);
  }
  expect(approvalRenewalSchema.safeParse(f.command).success).toBe(false);
  const task = requestTaskApproval(f.journal.store, f.integrity, { scopeId: 'scope', runId: 'run', taskId: 'task', requester: { id: f.principal.id, issuer: f.principal.issuer, subject: f.principal.subject },
    actionDigest: 'b'.repeat(64), policyRevision: 'policy', summary: 'task', createdAt: f.time.wallMs, expiresAt: f.time.wallMs + 1000 });
  await expect(f.app.decideWithSettlement({ ...f.command, commandId: 'session-task', approvalId: task.request.approvalId }, undefined, () => undefined)).rejects.toThrow('APPROVAL_INVALID');
  expect(f.journal.store.receipt('scope', 'session-task')).toBeNull(); expect(f.journal.store.load('scope', task.request.approvalId)?.status).toBe('pending');
  const broker = new OperationApprovalBroker(f.journal.store, f.integrity, { load: async () => f.policy }, { sample: () => ({ ...f.time }) }, { requestTtlMs: 30000, defaultAdmitWithinMs: 30000 });
  const operation = { id: 'fixture.write', version: 1 };
  const opened = await broker.admit({ schemaVersion: 1, operation, targetKind: 'record', effectClass: 'write', approval: 'policy', precondition: 'record-version', compensation: null, inputMaxBytes: 4096 }, 'require-approval',
    { schemaVersion: 1, commandId: 'operation', scopeId: 'scope', operation, target: { kind: 'record', id: 'one' }, idempotencyKey: 'operation', expectedVersion: 'v1', input: {} }, f.principal,
    { record: null, targetBinding: 'b'.repeat(64), inputDigest: 'c'.repeat(64) });
  if (!opened || !('pending' in opened)) throw new Error('Expected pending operation');
  await expect(f.app.decideWithSettlement({ ...f.command, commandId: 'session-operation', approvalId: opened.pending.approvalId }, undefined, () => undefined)).rejects.toThrow('APPROVAL_INVALID');
  expect(f.journal.store.receipt('scope', 'session-operation')).toBeNull(); expect(f.journal.store.load('scope', opened.pending.approvalId)?.status).toBe('pending');
  // A different card registered at the address after a request observed the closed one decides: a caller matching the new offer is answered by it.
  const g = await fixture(), { card, seen } = await savedAnswer(g); card.close(); g.register(async () => true, process.pid + 1);
  expect((await g.answers.answer(g.command, g.principal, process.pid + 1, g.app, seen)).standing).toEqual(unconfirmed);
});
it('keeps omitted-standing fingerprint bytes and conflicts once versus session receipts; strict clearance checks both identities', async () => {
  // Golden digest from a2393016's pre-session projection, independently encoded with sorted JSON keys and SHA-256.
  const legacy = approvalCommandSchema.parse({ schemaVersion: 1, commandId: 'legacy-once', scopeId: 'scope', approvalId: 'legacy-approval', expectedRevision: 0, decision: 'allow', reason: 'Reviewed' });
  expect(approvalCommandFingerprint('approval-command:1', legacy, { id: 'legacy-owner', issuer: 'local-os', subject: 'uid-1000' }))
    .toBe('4e94ed452f4a94259b8d2aaddbb7a96414f6e4258c0313c9bc6eaadea5b618c6');
  const f = await fixture(), { standing: _standing, ...once } = f.command as typeof f.command & { standing: 'session' };
  expect(_standing).toBe('session');
  const fingerprint = approvalCommandFingerprint('approval-command:1', once, f.principal);
  const record = await f.app.decide(once); expect(record.decision?.commandDigest).toBe(fingerprint);
  expect(JSON.stringify(await f.app.decide(once))).toBe(JSON.stringify(record));
  await expect(f.answers.answer(f.command, f.principal, process.pid, f.app)).rejects.toThrow('APPROVAL_CONFLICT');
  const input = { schemaVersion: 1 as const, scopeId: 'scope', sessionId: 'conversation' };
  expect(acceptSessionStandingClearance(input, { ...input, cleared: true })).toEqual({ ...input, cleared: true });
  for (const wrong of [{ scopeId: 'other' }, { sessionId: 'other' }, { principal: 'other' }, { cleared: false }]) {
    expect(() => acceptSessionStandingClearance(input, { ...input, cleared: true, ...wrong })).toThrow();
  }
  // The observed card closed normally with nothing in its place: another authorised process of the same person sending the exact command gets the verified replay.
  const g = await fixture(), { card, seen } = await savedAnswer(g);
  // (Before that: a claim already settled when a request finds it is sampled then, so an offer whose time ran out meanwhile answers with its refusal.)
  g.time.wallMs += 30000; g.time.monotonicMs += 30000; const expired = g.answers.enter(g.command);
  expect((await g.answers.answer(g.command, g.principal, process.pid, g.app)).standing).toEqual({ scope: 'session', status: 'not-saved', reason: 'expired' });
  card.close(); expect((await g.answers.answer(g.command, g.principal, process.pid + 1, g.app, seen)).standing).toEqual(unconfirmed);
  // The offer's own caller whose request observed the card after its time ran out (the key still held) gets that observed refusal after the verified replay, not the earlier "saved".
  expect((await g.answers.answer(g.command, g.principal, process.pid, g.app, expired)).standing).toEqual({ scope: 'session', status: 'not-saved', reason: 'expired' });
});

it('a failed precommit attempt releases its join slot so a corrected live answer can retry', async () => {
  let fail = true;
  const f = await fixture(() => { if (fail) throw new Error('injected-commit-refusal'); });
  const remember = vi.fn(async () => { f.answers.memory.remember(f.session, f.key); return true; }); f.register(remember);
  // A duplicate whose own evidence is still pending when that claim rejects receives the producer's error after its evidence; a request observed the claim meanwhile.
  const held = deferred(), evidence = f.app.personEvidence.bind(f.app), failing = f.answers.answer(f.command, f.principal, process.pid, f.app), freed = f.answers.enter(f.command);
  vi.spyOn(f.app, 'personEvidence').mockImplementationOnce(async principal => { await held.promise; return evidence(principal); });
  const joined = f.answers.answer(f.command, f.principal, process.pid, f.app);
  await expect(failing).rejects.toThrow('injected-commit-refusal'); held.resolve(); await expect(joined).rejects.toThrow('injected-commit-refusal');
  expect(f.journal.store.receipt('scope', 'answer')).toBeNull(); expect(remember).not.toHaveBeenCalled();
  // A claim whose own person evidence fails is refused and freed too, with nothing written.
  await expect(f.answers.answer(f.command, f.principal, process.pid, f.unwitnessed)).rejects.toThrow('AI_AUTHORITY_NON_DELEGABLE');
  expect(f.journal.store.receipt('scope', 'answer')).toBeNull(); fail = false;
  // The first caller (its observation's claim was freed, so it looks the card up itself) holds the claim while its person evidence is pending: a later
  // changed command conflicts with it, the same command waits for it, and the first decides.
  const witness = deferred(), entered = deferred();
  vi.spyOn(f.app, 'personEvidence').mockImplementationOnce(async principal => { entered.resolve(); await witness.promise; return evidence(principal); });
  const first = f.answers.answer(f.command, f.principal, process.pid, f.app, freed); await entered.promise;
  await expect(f.answers.answer({ ...f.command, reason: 'Changed' }, f.principal, process.pid, f.app)).rejects.toThrow('APPROVAL_CONFLICT');
  let waited = true; const same = f.answers.answer(f.command, f.principal, process.pid, f.app); void same.then(() => { waited = false; }); await Promise.resolve(); expect(waited).toBe(true);
  witness.resolve(); expect((await first).standing.status).toBe('saved'); expect((await same).standing.status).toBe('saved');
  expect(remember).toHaveBeenCalledTimes(1);
  // A request that observed the card before any claim keeps a claim installed, saved and closed while it ran its own reads (a caller that reached
  // the card before it closed would have joined that claim).
  const g = await fixture(), card = g.register(async () => { g.answers.memory.remember(g.session, g.key); return true; }), seen = g.answers.enter(g.command);
  expect((await g.answers.answer(g.command, g.principal, process.pid, g.app)).standing.status).toBe('saved'); card.close();
  expect((await g.answers.answer(g.command, g.principal, process.pid, g.app, seen)).standing).toEqual({ scope: 'session', status: 'saved' });
  // A request that observed the address before any card: a card registered, answered and closed while it ran its own reads leaves it the historical replay.
  const h = await fixture(), none = h.answers.enter(h.command); expect(none.card).toBeUndefined();
  const late = h.register(async () => { h.answers.memory.remember(h.session, h.key); return true; });
  expect((await h.answers.answer(h.command, h.principal, process.pid, h.app)).standing.status).toBe('saved'); late.close();
  expect((await h.answers.answer(h.command, h.principal, process.pid, h.app, none)).standing).toEqual(unconfirmed);
});
it('a stopped service owner rejects an offer arriving after shutdown even with a still-live producer signal', async () => {
  const f = await fixture(), remember = vi.fn(async () => true);
  f.answers.stop();
  expect(f.controller.signal.aborted).toBe(false);
  expect(f.register(remember)).toBeNull();
  await expect(f.answers.answer(f.command, f.principal, process.pid, f.app)).rejects.toThrow('APPROVAL_INVALID');
  expect(f.journal.store.receipt('scope', 'answer')).toBeNull(); expect(remember).not.toHaveBeenCalled();
  // A card closed during a duplicate's final check keeps "saved" while the memory holds it; afterwards the observed offer's own caller gets the
  // observed sample only with the exact verified replay: with the receipt gone, the replay's own refusal.
  const g = await fixture(), { card, seen } = await savedAnswer(g), check = g.app.assertDecidable.bind(g.app);
  vi.spyOn(g.app, 'assertDecidable').mockImplementationOnce(async input => { await check(input); card.close(); });
  expect((await g.answers.answer(g.command, g.principal, process.pid, g.app)).standing).toEqual({ scope: 'session', status: 'saved' });
  expect((await g.answers.answer(g.command, g.principal, process.pid, g.app, seen)).standing).toEqual({ scope: 'session', status: 'saved' });
  ledgerSql(g.path, 'DELETE FROM approval_receipts');
  await expect(g.answers.answer(g.command, g.principal, process.pid, g.app, seen)).rejects.toThrow('APPROVAL_CONFLICT');
});
it('clear at the final synchronous precommit boundary wins; a second SQLite writer producing exact replay never invokes remember', async () => {
  let onCommit: (record: ApprovalRecord) => void = () => undefined;
  const f = await fixture(record => onCommit(record)), remember = vi.fn(async () => true); f.register(remember);
  onCommit = () => f.answers.clear(f.session);
  await expect(f.answers.answer(f.command, f.principal, process.pid, f.app)).rejects.toThrow('APPROVAL_INVALID');
  expect(f.journal.store.receipt('scope', 'answer')).toBeNull(); expect(remember).not.toHaveBeenCalled();
  let compete: (record: ApprovalRecord) => void = () => undefined;
  const g = await fixture(record => compete(record)), replayRemember = vi.fn(async () => true); g.register(replayRemember);
  const writer = openSqliteApprovalStore(g.path, { busyTimeoutMs: 2000, journalMode: 'wal', durability: 'full' });
  try {
    compete = record => { writer.store.transitionWithSettlement(g.record, record, { scopeId: 'scope', commandId: 'answer', fingerprint: record.decision!.commandDigest, record }); };
    expect((await g.answers.answer(g.command, g.principal, process.pid, g.app)).standing).toEqual({ scope: 'session', status: 'unconfirmed', reason: 'result-unavailable' });
    expect(replayRemember).not.toHaveBeenCalled(); expect(g.answers.memory.has(g.session, g.key)).toBe(false);
  } finally { writer.close(); }
  // stop() during a duplicate's final check clears the memory and closes the card: unconfirmed. A receipt whose seal no longer verifies is refused by
  // the replay even for the observed offer's own caller.
  const h = await fixture(), { seen } = await savedAnswer(h), check = h.app.assertDecidable.bind(h.app);
  vi.spyOn(h.app, 'assertDecidable').mockImplementationOnce(async input => { await check(input); h.answers.stop(); });
  expect((await h.answers.answer(h.command, h.principal, process.pid, h.app)).standing).toEqual(unconfirmed);
  ledgerSql(h.path, `UPDATE approval_receipts SET snapshot = replace(snapshot, '"Reviewed"', '"Rewritten"')`);
  await expect(h.answers.answer(h.command, h.principal, process.pid, h.app, seen)).rejects.toThrow('APPROVAL_INTEGRITY');
  // The offer alone is withdrawn (its own signal; the answers owner keeps running) during a duplicate's final check: the key is still held, so
  // "saved" stays; a request arriving after the withdrawal samples the claim then and gets "cancelled" (an owner stop above gives "unconfirmed").
  const k = await fixture(), offer = new AbortController(), withdrawn = k.app.assertDecidable.bind(k.app);
  k.register(async () => { k.answers.memory.remember(k.session, k.key); return true; }, process.pid, offer.signal);
  expect((await k.answers.answer(k.command, k.principal, process.pid, k.app)).standing).toEqual({ scope: 'session', status: 'saved' });
  vi.spyOn(k.app, 'assertDecidable').mockImplementationOnce(async input => { await withdrawn(input); offer.abort(); });
  expect((await k.answers.answer(k.command, k.principal, process.pid, k.app)).standing).toEqual({ scope: 'session', status: 'saved' });
  expect(k.controller.signal.aborted).toBe(false); expect(k.answers.memory.has(k.session, k.key)).toBe(true);
  expect((await k.answers.answer(k.command, k.principal, process.pid, k.app)).standing).toEqual({ scope: 'session', status: 'not-saved', reason: 'cancelled' });
});
