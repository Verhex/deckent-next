import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SqliteTargetQueue, openSqliteAttemptStore, openSqliteRunProposalStore } from '#adapters/index.js';
import { createProviderSpendAccount, createProviderSpendCheckpoint, ApprovalApplication, RunAdmissionApplication, RunProposalApplication, WorkPermitApplication, admitDecided, approvalRequestDigest, assertStartPermitDrawable, composeRunWorkPermit, composeStartPermitTerms, drawStartPermit, loadStartPermit,
  sealApproval, workspacePatchChangeFacts, standingStartOf, startPermitCheck, startPermitStatus, verifyApproval, withdrawStartPermit, withdrawWorkPermit, witnessedPersonDecision, type StartPermit, type StartPermitAsk, type WorkPermitConditions } from '#engine/index.js';
import { auditEventSchema, encodeCommandProjection, approvalDecisionClass, approvalRecordSchema, mcpPrincipalRef, resolvePolicyBindings, standingDecision, type ApprovalRecord, type RunProposal, type VerifiedPrincipal } from '#domain/index.js';
import { sha256 } from '#platform/index.js';
import { fitStartPermit, workClassRegistryDigest } from '#engine/core/work-permit/index.js';
import { fixtureExecution } from '../support/execution-registry.js';
import { fixtureRunAuthority } from '../support/run-authority.js';

// Owner 375: a person draws one limit; a job nobody at a terminal stands behind starts inside it with one call and no card. Store, seal, policy and admission are the real ones.
const person: VerifiedPrincipal = { id: 'owner', issuer: 'local-test', subject: 'owner', assurance: 'os-user', scopeIds: ['s'] };
const ai: VerifiedPrincipal = { ...person, ...mcpPrincipalRef(person), id: 'mcp', assurance: 'workload-verified' };
const DAY = 86_400_000, START = Date.parse('2027-01-04T10:00:00Z'), ref = 'refs/heads/dogfood/adopted';
const setting = { schemaVersion: 1, enabled: true, validityMs: 60_000, coveredClasses: 'small-and-feature' } as const;
const limit = (over: Partial<StartPermitAsk> = {}): StartPermitAsk => ({ workClasses: ['small', 'feature'], maxJobs: 5, maxJobsPerDay: 5, maxJobsAtOnce: 5, tasksPerJob: 2, paths: ['src'], until: '2027-01-10', timeZone: 'Europe/Istanbul', delivery: false, ...over });
const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0).reverse()) close(); });
const task = (id: string, workClass = 'small', kind = workClass) => ({ id, kind, workClass, dependencies: [], acceptanceCriteria: ['exit'],
  workInput: { schemaVersion: 1, model: { channelId: 'c', modelId: 'm', auxiliaryModelIds: [] }, title: `Part ${id}`, task: `Change ${id}`, acceptance: 'tests pass', scope: { paths: [`src/${id}/**`] } } });

const packaged = (kind: 'allowed' | 'sealed' | 'declared') => ({ schemaVersion: 2, base: { parameters: { nativeSubscription: { schemaVersion: 2, provider: 'claude' } } }, binding: {}, dependencies: kind === 'declared' ? { state: 'declared', layout: 'node-npm' }
  : { state: 'sealed', layout: 'node-npm', platform: 'linux', project: '/p', workTarget: 't', lockfileDigest: 'a'.repeat(64), listDigest: 'b'.repeat(64), approval: { scopeId: 's', commandId: 'c' }, ...(kind === 'allowed' ? { allowance: { partition: 'c'.repeat(64), decisionId: '0b0f7a1e-6a0b-4c1e-9d6e-1f2a3b4c5d6e', version: 1 } } : {}) } });
const BUDGET = createProviderSpendCheckpoint(createProviderSpendAccount({ schemaVersion: 1, scopeId: 's', budgetId: 'b', revision: 1, currency: 'USD', limitMinorUnits: 1000 }), 1, 0);
async function installation(options: { metered?: boolean; delivery?: boolean; /** The job's worker carries packages a person allowed for reuse, sealed or only declared. */ packages?: 'allowed' | 'sealed' | 'declared' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'deckent-start-permit-')), path = join(root, 'ledger.db'), sqlite = { busyTimeoutMs: 2000, journalMode: 'wal', durability: 'full' } as const;
  const state = { now: START, on: { on: true, epoch: 'e'.repeat(64) as string | null }, origin: 'no-person-witness' as 'person-witnessed' | 'marked-automation' | 'no-person-witness' | undefined, rules: [] as object[], sod: [] as object[], assurance: [] as object[], revision: 1, idle: false, principal: ai, beforeRun: undefined as (() => void) | undefined };
  const all = (id: string, kind: string, effect = 'allow') => ({ id, effect, actions: 'all', scopes: ['s'], principals: 'all', resource: { kind, ids: 'all' } });
  const source = { async load() { return resolvePolicyBindings({ schemaVersion: 2, revision: `p${state.revision}`, restrictions: [], roles: [], separationOfDuties: state.sod, ...(state.assurance.length ? { approvalAssurance: state.assurance } : {}), grants: [{ ...all('run', 'run', 'require-approval'), actions: ['create'] }, { ...all('progress', 'run'), actions: ['inspect', 'reserve', 'cancel'], principals: [ai, person].map(({ issuer, subject }) => ({ issuer, subject })) }, ...(state.idle ? [] : [{ ...all('attempt', 'attempt'), actions: ['execute', 'evaluate', 'read-output', 'recover-output'], principals: [ai, person].map(({ issuer, subject }) => ({ issuer, subject })) }]), all('task', 'task'), all('approve', 'approval'), ...state.rules] }, { schemaVersion: 1, revision: 'b1', bindings: [] }); } };
  const cards: ApprovalRecord[] = [], store = await openSqliteAttemptStore(path, sqlite, { now: () => state.now, timeoutMs: 1000 });
  await store.createExecutionPool({ schemaVersion: 1, poolId: 'p', capacity: { executionSlots: 9, inFlightSlots: 9 } });
  const f = fixtureRunAuthority(path, source as never, () => state.now, undefined, state.on, (record, kind) => { if (kind !== 'transition' && kind !== 'standing') cards.push(record); }), proposals = await openSqliteRunProposalStore(path, sqlite);
  closers.push(() => { f.close(); store.close(); proposals.close(); rmSync(root, { recursive: true, force: true }); });
  /** A second process on the same ledger: its own connections and its own admission. */
  const process_ = (authority = f.authority, runStore = store, approvals = proposals) => {
    const runs = new RunAdmissionApplication(runStore, { verify: async () => state.principal }, authority, { authorize: async () => {} }, { async resolve(command: RunProposal) {
      const execution = fixtureExecution({ ...command.graph, tasks: command.graph.tasks.map(({ workInput: _input, ...row }) => { void _input; return row; }) } as never);
      return { now: state.now, layoutRevision: 'l', policy: { schemaVersion: 2, poolId: 'p', capacity: { executionSlots: 9, inFlightSlots: 9 }, ordering: command.graph.tasks.map(row => row.id) },
        execution: { ...execution, tasks: execution.tasks.map(row => ({ ...row, profile: options.packages ? { ...row.profile, adapter: { id: 'native-cli-worker', version: 1 }, parameters: packaged(options.packages) } : { ...row.profile, parameters: { ...row.profile.parameters, ...(options.metered ? {} : { nativeSubscription: { schemaVersion: 2, provider: 'claude' } }) } } })) } }; },
      modelUse: { pin: async (execution: unknown) => { state.beforeRun?.(); return execution; }, async recheck() {} } } as never);
    return new RunProposalApplication(approvals, { verify: async () => state.principal }, authority, runs, { registry: undefined, clock: f.clock, loadBudget: async () => options.metered ? BUDGET : null, origin: async () => state.origin,
      classifySpending: async () => ({ semantics: options.metered ? 'admission-check-only' : 'not-metered', digest: 'd'.repeat(64) }), verifySource: async () => {},
      permit: async (value: RunProposal, binding: never, now: number) => options.delivery ? composeRunWorkPermit({ epoch: state.on.epoch, setting, targetRef: ref, runId: value.runId, graph: value.graph, binding, reattempts: 1, now }) : null } as never);
  };
  const app = process_();
  const proposal = (n: number, tasks: readonly ReturnType<typeof task>[] = [task('a')], over: object = {}) => ({ schemaVersion: 1, commandId: `propose-${n}`, proposalId: `plan-${n}`, scopeId: 's', runId: `r${n}`, proposer: { id: state.principal.id, issuer: state.principal.issuer, subject: state.principal.subject },
    source: { kind: 'human' }, budgetCeiling: { currency: 'USD', limitMinorUnits: 0 }, requiredPermissions: [], graph: { schemaVersion: 4, revision: 1, tasks, criterionDefinitions: [{ id: 'exit', version: 1, description: 'Zero exit', evaluator: { id: 'process-exit', version: 1 }, parameters: {} }] }, ...over }) as unknown as RunProposal;
  const propose = async (n: number, tasks?: readonly ReturnType<typeof task>[], over?: object) => (await app.propose(proposal(n, tasks, over))).proposal;
  const drawing = async (ask: Partial<StartPermitAsk> = {}, by = person) => ({ scopeId: 's', principal: by, policyRevision: 'p1', atMs: state.now, enabled: state.on.on, policy: await source.load() as never,
    terms: composeStartPermitTerms(limit(ask), { epoch: state.on.epoch!, setting, targetRef: ref, reattempts: 1 }) });
  const draw = async (ask?: Partial<StartPermitAsk>, by?: VerifiedPrincipal) => drawStartPermit(f.audit, await drawing(ask, by));
  const withdraw = (by = person, shown: Pick<StartPermit, 'permitId' | 'digest'> = status()?.permit ?? { permitId: '0'.repeat(64), digest: '0'.repeat(64) }) => withdrawStartPermit(f.audit, { scopeId: 's', principal: by, policyRevision: 'p1', atMs: state.now, shown });
  const card = (n: number) => f.approvals.findRunCreate('s', `propose-${n}`)!, status = () => startPermitStatus(f.audit, (scope, id) => f.approvals.standingStarts(scope, id), 's', state.now, state.on.epoch)!;
  const count = (table: string) => Number(f.db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n);
  const sessions = { verifySession: async () => ({ principal: person, session: { schemaVersion: 1, sessionId: 'human', authorityRef: 'verified-test-authority', kind: 'os-user', principalRef: { id: person.id, issuer: person.issuer, subject: person.subject }, scopeIds: ['s'], authenticatedAt: 0, expiresAt: START + 9 * DAY } }), isSessionActive: async () => true, revoke: async () => {} };
  const decide = async (n: number) => new ApprovalApplication(f.approvals, { verify: async () => person }, sessions as never, source as never, f.integrity, f.clock, 'local-terminal-card', 100, undefined, undefined, { interactive: async () => true })
    .decide({ schemaVersion: 1, commandId: `yes-${n}`, scopeId: 's', approvalId: card(n).request.approvalId, expectedRevision: 0, decision: 'allow', reason: 'Read it' });
  return { ...f, path, sqlite, source, state, store, cards, proposal, propose, drawing, draw, withdraw, card, status, count, decide, process_ };
}

describe('inside the limit', () => {
  it('the limit seals the check it showed; one without a check names none, and one taken back names none any more', async () => {
    const f = await installation(), check = { id: 'quick', version: 1, digest: 'd'.repeat(64), command: 'node lint.mjs' }, input = await f.drawing();
    const plain = drawStartPermit(f.audit, input); expect(startPermitCheck(f.audit, 's', plain.permitId)).toBeNull(); await f.withdraw();
    const permit = drawStartPermit(f.audit, { ...input, terms: composeStartPermitTerms(limit(), { epoch: f.state.on.epoch!, setting, targetRef: ref, reattempts: 1, check }) });
    expect(startPermitCheck(f.audit, 's', permit.permitId)).toEqual(check); expect(f.audit.load('s', `permit-granted:${permit.permitId}`)!.event.schemaVersion).toBe(5);
    expect(f.audit.load('s', `permit-granted:${plain.permitId}`)!.event.schemaVersion).toBe(4);
    await f.withdraw(); expect(startPermitCheck(f.audit, 's', permit.permitId)).toBeNull();
  });

  it('one call starts the job: no card was open, no person is named as its decider, and the job counts', async () => {
    const f = await installation(); await f.draw();
    expect((await f.propose(1)).status).toBe('accepted');
    const run = (await f.store.loadRun('s', 'r1'))!, record = f.card(1), decision = standingDecision(record.decision)!;
    expect(f.cards).toEqual([]); // nobody was notified of a request
    expect(record).toMatchObject({ status: 'decided', revision: 1, decision: { schemaVersion: 5, basis: 'standing-permit', actor: { id: 'deckent', issuer: 'system' }, grantedBy: { id: 'owner' } } });
    expect(decision.reason).toBe("Inside owner's standing limit. No person was asked for this job."); expect(decision.reason).not.toMatch(/approved|started/iu); // it is sealed before the job's Run is written
    expect(record.request.summary).toContain('Decision: a standing limit allows this job; nobody was asked.'); expect(record.request.summary).not.toMatch(/approval required|asks you|this yes|this card/iu);
    expect(approvalDecisionClass(record.decision!)).not.toBe('human-tty'); expect(witnessedPersonDecision(record, false)).toBe(false);
    expect(run.authority!.approval!.approvalId).toBe(record.request.approvalId); expect(standingStartOf(f.approvals, f.integrity, run)?.permitId).toBe(decision.permitId); expect(() => standingStartOf({ load: () => null }, f.integrity, run)).toThrow(expect.objectContaining({ code: 'APPROVAL_MISSING' })); expect(run.execution.workerMode).toBeUndefined(); // no card showed a ceiling, so none is recorded
    expect(run.proposal!.origin).toBe('no-person-witness');
    expect(f.status()).toMatchObject({ state: 'active', started: 1, today: 1, open: ['r1'] });
    expect((await f.propose(2, [task('b', 'feature')])).status).toBe('accepted'); expect(standingDecision(f.card(2).decision)!.permitId).toBe(decision.permitId); expect(f.status().started).toBe(2);
  });

  it('a started job replays after the limit ended, was taken back or was turned off; a new one asks', async () => {
    const f = await installation(); await f.draw(); const first = await f.propose(1);
    f.withdraw(); expect(await f.propose(1)).toEqual(first); f.state.now += 30 * DAY; expect(await f.propose(1)).toEqual(first);
    f.state.on.on = false; expect(await f.propose(1)).toEqual(first); expect((await f.propose(2)).status).toBe('pending'); expect(f.count('runs')).toBe(1);
  });
});

describe('outside the limit every job gets the ordinary card', () => {
  type F = Awaited<ReturnType<typeof installation>>;
  const rule = (over: object) => ({ id: 'extra', effect: 'deny', actions: 'all', scopes: ['s'], principals: 'all', resource: { kind: 'work-permit', ids: 'all' }, ...over });
  it.each<[string, (f: F) => unknown, RegExp | null, (readonly ReturnType<typeof task>[])?]>([
    ['turned off', f => { f.state.on.on = false; }, null], ['a person stood behind it', f => { f.state.origin = 'person-witnessed'; }, null], ['nobody recorded who stood behind it', f => { f.state.origin = undefined; }, null],
    ['taken back', f => f.withdraw(), /limit was taken back/u], ['over', f => { f.state.now += 8 * DAY; }, /limit has ended/u],
    ['a class it does not name', () => {}, /class the limit does not name/u, [task('a', 'test')]], ['a named label on a kind of another class', () => {}, /class the limit does not name/u, [task('a', 'small', 'design')]],
    ['a kind of task bound to no class, under a label its proposer chose', () => {}, /bound to no work class/u, [task('a', 'small', 'erp-post')]],
    ['a high-risk part', () => {}, /class the limit does not name/u, [task('a'), task('b', 'security-critical')]], ['too many parts', () => {}, /more parts/u, [task('a'), task('b'), task('c')]],
    ['a rule on the permit', f => { f.state.rules = [rule({})]; }, /policy no longer lets/u], ['a rule that asks about the permit', f => { f.state.rules = [rule({ effect: 'require-approval' })]; }, /policy no longer lets/u],
    ['a proposer that may not carry the work out', f => { f.state.idle = true; }, /does not let its proposer carry the work out/u],
    ['the person may no longer decide', f => { f.state.rules = [rule({ principals: [{ issuer: person.issuer, subject: person.subject }], actions: ['decide'], resource: { kind: 'approval', ids: 'all' } })]; }, /policy no longer lets/u],
    ['the policy wants a stronger answer', f => { f.state.assurance = [{ id: 'strong', scopes: ['s'], subject: 'run-create', minimum: 'turn-bound' }]; }, /stronger confirmation/u],
    ['the proposer is the person themselves and four eyes are required', f => { f.state.principal = person; f.state.sod = [{ id: 'four-eyes', rule: 'requester-cannot-approve', scopes: ['s'] }]; }, /second person/u],
    ['the grant does not verify', f => { f.db.exec('DROP TRIGGER IF EXISTS audit_events_no_update'); f.db.exec("UPDATE audit_events SET record=replace(record,'\"maxJobs\":5','\"maxJobs\":9') WHERE kind='work-permit-granted'"); }, /could not be read/u],
  ])('%s', async (_name, change, reason, tasks) => {
    const f = await installation(); await f.draw(); await change(f);
    expect((await f.propose(1, tasks)).status).toBe('pending'); expect(f.count('runs')).toBe(0);
    const { request, status, decision } = f.card(1); expect([status, decision]).toEqual(['pending', null]); expect(f.cards).toHaveLength(1);
    if (reason) { expect(request.summary).toMatch(/Outside the standing start limit: /u); expect(request.summary).toMatch(reason); } else expect(request.summary).not.toContain('start limit');
  });

  it('a new class binding ends the limit for new jobs, and a small label on a kind bound to feature stays outside it', async () => {
    const f = await installation(), policy = await f.source.load(), registry = { schemaVersion: 2, revision: 'kinds', classes: [], bindings: [{ kind: 'claude-coding', classId: 'feature' }] } as const;
    const job = (digest: string) => ({ runId: 'r', graph: { tasks: [task('a', 'small', 'claude-coding')] }, principal: ai, policy, asked: false, unresolved: false, sealedInputs: false, agentsChanged: false,
      proposal: { admission: { budgetSemantics: 'not-metered', registryDigest: digest } } }) as never;
    const before = await f.draw({ workClasses: ['small'] }), now = { atMs: f.state.now, epoch: f.state.on.epoch, withdrawn: false, starts: [], registry };
    expect(fitStartPermit(before, job(before.registryDigest), now)).toBe('registry');
    const digest = workClassRegistryDigest(registry); expect(digest).not.toBe(before.registryDigest);
    expect(fitStartPermit({ ...before, registryDigest: digest }, job(digest), now)).toBe('class');
  });
  it('a metered or unknown model asks', async () => { const f = await installation({ metered: true }); await f.draw(); const asked = await f.propose(1); expect(asked.status, JSON.stringify(asked)).toBe('pending'); expect(f.card(1).request.summary).toMatch(/billed per use/u); expect(f.count('runs')).toBe(0); });

  it('a policy denial stays a denial', async () => {
    const f = await installation(); await f.draw(); f.state.rules = [{ id: 'no', effect: 'deny', actions: ['create'], scopes: ['s'], principals: 'all', resource: { kind: 'run', ids: 'all' } }];
    await expect(f.propose(1)).rejects.toMatchObject({ code: 'POLICY_DENIED' }); expect([f.count('runs'), f.count('approvals')]).toEqual([0, 0]);
  });

  it('total, open and daily counts hold; the day turns at midnight of the sealed time zone, not of UTC', async () => {
    const f = await installation(); await f.draw({ maxJobs: 3, maxJobsPerDay: 1, maxJobsAtOnce: 3 }); await f.propose(1); expect((await f.propose(2)).status).toBe('pending'); expect(f.card(2).request.summary).toContain("today's jobs of the limit are used");
    f.state.now = Date.parse('2027-01-04T20:59:59Z'); expect((await f.propose(3)).status).toBe('pending');
    f.state.now = Date.parse('2027-01-04T21:00:00Z'); expect((await f.propose(4)).status).toBe('accepted'); // 00:00 in Istanbul
    f.state.now += DAY; expect((await f.propose(5)).status).toBe('accepted'); f.state.now += DAY; expect((await f.propose(6)).status).toBe('pending'); expect(f.card(6).request.summary).toContain('all jobs of the limit are used');
    const g = await installation(); await g.draw({ maxJobsAtOnce: 1 }); await g.propose(1); expect((await g.propose(2)).status).toBe('pending'); expect(g.card(2).request.summary).toContain('are still open');
    await g.store.cancelRun({ commandId: 'stop', scopeId: 's', runId: 'r1', expectedRevision: 0, actor: { id: 'owner', issuer: 'local-test', subject: 'owner' } }); expect((await g.propose(3)).status).toBe('accepted');
  });

  it('a command that already has a card keeps it: a limit drawn later starts nothing the person was asked about', async () => {
    const f = await installation(); expect((await f.propose(1)).status).toBe('pending'); const asked = f.card(1).request.approvalId; await f.draw();
    expect((await f.propose(1)).status).toBe('pending'); expect(f.card(1).request.approvalId).toBe(asked); expect(f.count('runs')).toBe(0);
    await f.decide(1); expect((await f.propose(1)).status).toBe('accepted'); expect(standingDecision(f.card(1).decision)).toBeNull(); expect(standingStartOf(f.approvals, f.integrity, (await f.store.loadRun('s', 'r1'))!)).toBeNull(); expect(f.status().started).toBe(0);
  });

  it('the last place goes to one of two processes; the other one, which had already passed the check, gets a card and stays answerable', async () => {
    // Two proposals at once usually see each other as unsettled work and ask; the second process does not look, so only the count inside the write is left.
    const f = await installation(); await f.draw({ maxJobs: 1, maxJobsPerDay: 1, maxJobsAtOnce: 1 });
    const g = fixtureRunAuthority(f.path, f.source as never, () => f.state.now, f.integrity, f.state.on), store = await openSqliteAttemptStore(f.path, f.sqlite, { now: () => f.state.now, timeoutMs: 1000 }), proposals = await openSqliteRunProposalStore(f.path, f.sqlite);
    closers.push(() => { g.close(); store.close(); proposals.close(); });
    const other = f.process_(g.authority, store, Object.assign(proposals, { previousWork: () => [] })), create = f.store.createRun.bind(f.store); let raced: string | undefined;
    vi.spyOn(f.store, 'createRun').mockImplementationOnce(async (...args) => { raced = (await other.propose(f.proposal(2))).proposal.status; return create(...args); });
    const lost = await f.propose(1); expect(lost.status).toBe('pending'); expect(raced).toBe('accepted'); expect(f.count('runs')).toBe(1); expect(f.status()).toMatchObject({ started: 1, open: ['r2'] });
    expect(f.card(1)).toMatchObject({ status: 'pending', decision: null }); await f.decide(1); expect((await f.propose(1)).status).toBe('accepted'); expect(f.status().started).toBe(1);
  });

  it('a limit taken back between the check and the write starts nothing', async () => {
    const f = await installation(); await f.draw(); const create = f.store.createRun.bind(f.store);
    vi.spyOn(f.store, 'createRun').mockImplementationOnce(async (...args) => { f.withdraw(); return create(...args); });
    expect((await f.propose(1)).status).toBe('pending'); expect(f.count('runs')).toBe(0); expect(f.card(1).status).toBe('pending');
    expect(f.card(1).request.summary).toContain('Outside the standing start limit: the limit was taken back.'); expect(f.card(1).request.summary).toContain('approval required');
  });
  it('another limit drawn between the check and the write does not carry the job either, and the card says what became of the first', async () => {
    const f = await installation(); await f.draw(); const create = f.store.createRun.bind(f.store);
    vi.spyOn(f.store, 'createRun').mockImplementationOnce(async (...args) => { f.withdraw(); await f.draw(); return create(...args); });
    expect((await f.propose(1)).status).toBe('pending'); expect(f.card(1).request.summary).toContain('the limit was taken back'); expect(f.status()).toMatchObject({ state: 'active', started: 0 });
  });
  it('a job prepared before midnight and written after it counts for the day it was checked on', async () => {
    const f = await installation(); await f.draw({ maxJobsPerDay: 1 }); f.state.now = Date.parse('2027-01-04T20:59:59.900Z'); const create = f.store.createRun.bind(f.store);
    vi.spyOn(f.store, 'createRun').mockImplementationOnce(async (...args) => { f.state.now += 200; return create(...args); });
    expect((await f.propose(1)).status).toBe('accepted'); expect(f.status()).toMatchObject({ started: 1, today: 1 });
    expect((await f.propose(2)).status).toBe('pending'); expect(f.card(2).request.summary).toContain("today's jobs of the limit are used"); expect(f.count('runs')).toBe(1);
  });
  it('a limit that ends between the check and the write starts nothing, and the card says so', async () => {
    const f = await installation(); const { endsAt } = await f.draw(); f.state.now = endsAt - 100; const create = f.store.createRun.bind(f.store);
    vi.spyOn(f.store, 'createRun').mockImplementationOnce(async (...args) => { f.state.now = endsAt; return create(...args); });
    expect((await f.propose(1)).status).toBe('pending'); expect(f.count('runs')).toBe(0); expect(f.card(1).request.summary).toContain('the limit has ended');
  });
  it('an allowed job whose Run could not be written is no job of the limit, and its record does not say that it started', async () => {
    const f = await installation(); await f.draw({ maxJobs: 1, maxJobsPerDay: 1, maxJobsAtOnce: 1 }); vi.spyOn(f.store, 'createRun').mockRejectedValueOnce(Object.assign(new Error('disk'), { code: 'ATTEMPT_STORE_BUSY' }));
    await expect(f.propose(1)).rejects.toThrow(); expect(standingDecision(f.card(1).decision)!.reason).not.toMatch(/started|job 1/iu); expect(f.status()).toMatchObject({ started: 0, today: 0 });
    expect((await f.propose(1)).status).toBe('accepted'); expect(f.status().started).toBe(1);
  });
  it.each(['allowed', 'sealed', 'declared'] as const)('a job whose worker carries package input asks, also when a person allowed those packages for reuse (%s)', async packages => {
    const f = await installation({ packages }); await f.draw(); const asked = await f.propose(1).catch((error: unknown) => error); expect(f.count('runs')).toBe(0); // without the package rows the ordinary card itself is refused
    if (packages === 'allowed') { expect(asked).toMatchObject({ status: 'pending' }); expect(f.card(1).request.summary).toContain('sealed inputs only a person may allow'); }
    expect(f.db.prepare("SELECT count(*) AS n FROM approvals WHERE approval_id LIKE 'standing-permit:%'").get()!.n).toBe(0);
  });
});

describe('drawing and taking back', () => {
  it.each<[string, Partial<StartPermitAsk>, RegExp]>([['a high-risk class', { workClasses: ['small', 'design'] }, /low or normal risk/u], ['an unknown class', { workClasses: ['nope'] }, /low or normal risk/u], ['a class twice', { workClasses: ['small', 'small'] }, /each once/u],
    ['too many jobs', { maxJobs: 201 }, /at most 200/u], ['more per day than in all', { maxJobsPerDay: 6 }, /may not pass the total/u], ['too many at once', { maxJobs: 50, maxJobsAtOnce: 17 }, /16 at once/u], ['too many parts', { tasksPerJob: 33 }, /32 parts/u],
    ['a past day', { until: '2027-01-03' }, /last day/u], ['a day too far', { until: '2027-06-01' }, /92 days/u], ['no such day', { until: '2027-02-30' }, /last day/u], ['no such zone', { timeZone: 'Mars/Base' }, /time zone/u], ['no delivery class', { workClasses: ['test'], delivery: true }, /deliveries cannot/u]])('%s is refused', async (_name, ask, words) => {
    const f = await installation(); await expect(f.draw(ask)).rejects.toMatchObject({ code: 'START_PERMIT_REFUSED', message: expect.stringMatching(words) }); expect(f.count('audit_events')).toBe(0);
  });

  it('no AI principal draws, widens or takes back; a second limit needs the first one gone, and a new one starts its own count', async () => {
    const f = await installation(); await expect(f.draw({}, ai)).rejects.toMatchObject({ code: 'POLICY_DENIED' }); expect(f.count('audit_events')).toBe(0);
    expect(() => f.withdraw()).toThrow(expect.objectContaining({ code: 'START_PERMIT_REFUSED' }) as never);
    const first = await f.draw({ maxJobs: 1, maxJobsPerDay: 1, maxJobsAtOnce: 1 }); expect(() => f.withdraw(ai)).toThrow(expect.objectContaining({ code: 'POLICY_DENIED' }) as never); expect(f.status().state).toBe('active');
    await expect(f.draw()).rejects.toMatchObject({ code: 'START_PERMIT_REFUSED', message: expect.stringContaining('already active') });
    await f.propose(1); f.withdraw(); f.withdraw(); const next = await f.draw(); expect(next.permitId).not.toBe(first.permitId); expect(f.status()).toMatchObject({ state: 'active', started: 0 });
    for (let n = 0; n < 6; n++) { f.withdraw(); await f.draw(); } expect(loadStartPermit(f.audit, 's', first.permitId)).toMatchObject({ maxJobs: 1 }); expect((await f.propose(2)).status).toBe('accepted');
    f.state.on.on = false; expect(() => f.withdraw()).not.toThrow(); await expect(f.draw()).rejects.toMatchObject({ message: expect.stringContaining('turned off') });
  });

  it('takes back only the limit the person saw: another one drawn meanwhile stays, and nothing is recorded', async () => {
    const f = await installation(), first = await f.draw(); await f.propose(1); f.withdraw(); const second = await f.draw(), events = f.count('audit_events');
    expect(() => f.withdraw(person, first)).toThrow(expect.objectContaining({ code: 'APPROVAL_STALE' }) as never); expect(() => f.withdraw(person, { ...second, digest: first.digest })).toThrow(expect.objectContaining({ code: 'APPROVAL_STALE' }) as never);
    expect(f.count('audit_events')).toBe(events); expect(f.status()).toMatchObject({ state: 'active', permit: { permitId: second.permitId } }); f.withdraw(person, second); expect(f.status().state).toBe('withdrawn');
  });
  it('a person the policy does not let decide cannot draw, and nothing outside the grant can hold the end of the day', async () => {
    const f = await installation(); const terms = (await f.drawing()).terms; expect(new Date(terms.endsAt).toISOString()).toBe('2027-01-10T20:59:59.999Z');
    f.state.rules = [{ id: 'no', effect: 'deny', actions: ['decide'], scopes: ['s'], principals: 'all', resource: { kind: 'approval', ids: 'all' } }]; const input = await f.drawing();
    expect(() => assertStartPermitDrawable(f.audit, input)).toThrow(expect.objectContaining({ code: 'START_PERMIT_REFUSED' }) as never);
  });
});

it('no reader but a Run start accepts the record, and a changed one is no record at all', async () => {
  const f = await installation(); await f.draw(); await f.propose(1); const record = verifyApproval(f.card(1), f.integrity), at = { now: f.state.now, window: 1000 };
  for (const accepted of [undefined, true, false] as const) expect(() => admitDecided(record, at, accepted)).toThrow(expect.objectContaining({ code: 'APPROVAL_DENIED' }) as never);
  expect(admitDecided(record, at, 'standing-permit')).toEqual(record.decision);
  const human: ApprovalRecord = { ...record, decision: { ...record.decision!, schemaVersion: 1 } as never }; expect(() => approvalRecordSchema.parse(human)).toThrow();
  expect(() => verifyApproval({ ...record, decision: { ...record.decision!, reason: 'other' } } as never, f.integrity)).toThrow(expect.objectContaining({ code: 'APPROVAL_INTEGRITY' }) as never);
  // Only a new Run's request may carry it: any other request, one that named earlier work, or an id outside the permit's range is refused by the contract.
  const parse = (request: object) => approvalRecordSchema.safeParse({ ...record, request: { ...record.request, ...request } }).success;
  expect([parse({}), parse({ approvalId: 'other' }), parse({ previousWork: { schemaVersion: 1, digest: 'a'.repeat(64), shown: [] } })]).toEqual([true, false, false]);
  // A sealed start that names a permit which is not the sealed one starts and replays nothing.
  const forged = sealApproval({ ...record, decision: { ...record.decision!, permitDigest: 'e'.repeat(64) } } as never, f.integrity); expect(forged.decision!.requestDigest).toBe(approvalRequestDigest(record.request));
  f.db.prepare('UPDATE approvals SET snapshot=? WHERE approval_id=?').run(JSON.stringify(forged), record.request.approvalId); await expect(f.propose(1)).rejects.toMatchObject({ code: 'RUN_PROPOSAL_COMMAND_CONFLICT' });
});

describe('the folders the person drew', () => {
  const at = (id: string, ...paths: string[]) => ({ ...task(id), workInput: { ...task(id).workInput, scope: { paths } } });
  it.each<[string, ReturnType<typeof task>[]]>([['a plan that also names another folder', [at('a', 'src/ui/a.ts'), at('b', 'docs/b.md')]], ['one part with a place outside beside one inside', [at('a', 'src/ui/**', 'src/app.ts')]], ['a folder that only begins with the same letters', [at('a', 'src/ui2/**')]],
    ['a pattern wider than the folder', [at('a', 'src/**')]], ['a pattern that is only partly inside', [at('a', 'src/ui*/x.ts')]], ['a pattern that starts anywhere', [at('a', '**/ui/x.ts')]], ['the folder name as a file', [at('a', 'src/ui')]], ['other letters', [at('a', 'src/UI/x.ts')]]])('%s asks, and the card says why', async (_name, tasks) => {
    const f = await installation(); await f.draw({ paths: ['src/ui'] }); expect((await f.propose(1, tasks)).status).toBe('pending'); expect(f.count('runs')).toBe(0); expect(f.card(1).request.summary).toContain('a part of it names a place outside the folders of the limit');
  });
  it('a job inside starts, also over two folders; the sealed list is whole, sorted and without repeats', async () => {
    const f = await installation(), drawn = await f.draw({ paths: ['tests/ui', 'src/ui/', 'src/ui'] }); expect(drawn.folders).toEqual({ matcher: 1, paths: ['src/ui', 'tests/ui'] }); expect(f.status().permit.folders).toEqual(drawn.folders);
    expect((await f.propose(1, [at('a', 'src/ui/**', 'tests/ui/a.test.ts'), at('b', 'src/ui/deep/*.ts')])).status).toBe('accepted');
  });
  it('a part that names no place is not known to stay inside', async () => {
    const f = await installation(), permit = await f.draw(); await f.propose(1); const run = (await f.store.loadRun('s', 'r1'))!, job = { runId: 'r2', graph: { ...run.graph, tasks: [{ ...run.graph.tasks[0]!, workInput: undefined }] }, proposal: run.proposal!, principal: ai, policy: await f.source.load(), asked: false, unresolved: false, sealedInputs: false, agentsChanged: false };
    const now = { atMs: f.state.now, epoch: f.state.on.epoch, withdrawn: false, starts: [] }; expect(fitStartPermit(permit, job as never, now)).toBe('outside'); expect(fitStartPermit(permit, { ...job, graph: { ...run.graph, tasks: [at('a', 'src/../docs/x.md')] } } as never, now)).toBe('outside'); expect(fitStartPermit(permit, { ...job, graph: run.graph } as never, now)).toBeNull();
  });
  it.each(['/etc', '..', 'src/../etc', '.', './src', '', '/', 'src//ui', 'src/**', 'src/u?', 'src/{a,b}', 'src/[ab]', '!src', '~/x', 'C:/x', 'src\\ui', 'src/\u202eiu', `src/${'x'.repeat(160)}`])('%j is no folder to draw', async path => {
    const f = await installation(); await expect(f.draw({ paths: ['src', path] })).rejects.toMatchObject({ code: 'START_PERMIT_REFUSED', message: expect.stringMatching(/1 to 12 folders .*--path.*at most 160 characters/u) }); expect(f.count('audit_events')).toBe(0);
  });
  it('no folder, or more than the card holds, draws no limit; a list changed after the card is refused as well', async () => {
    const f = await installation(); for (const paths of [[], Array.from({ length: 13 }, (_, n) => `src/${n}`)]) await expect(f.draw({ paths })).rejects.toMatchObject({ code: 'START_PERMIT_REFUSED' });
    const input = await f.drawing(); for (const paths of [['src', '../x'], []]) expect(() => drawStartPermit(f.audit, { ...input, terms: { ...input.terms, folders: { matcher: 1, paths } } })).toThrow(expect.objectContaining({ code: 'START_PERMIT_REFUSED' }) as never); expect(f.count('audit_events')).toBe(0);
  });
});

describe('a new permit epoch, as every restore from a backup leaves', () => {
  it('ends the limit for good, says why, and does not stand in the way of a new one', async () => {
    const f = await installation(), first = await f.draw(); expect((await f.propose(1)).status).toBe('accepted');
    f.state.on.epoch = 'a'.repeat(64); expect(f.status()).toMatchObject({ state: 'restored', permit: { permitId: first.permitId } });
    expect((await f.propose(2)).status).toBe('pending'); expect(f.card(2).request.summary).toContain('deckent was restored from a backup, or its identity was settled in a moved or copied folder, after the limit was drawn');
    f.state.on.on = false; await f.propose(3); f.state.on.on = true; expect((await f.propose(4)).status).toBe('pending'); expect(f.count('runs')).toBe(1); // off and on again revives nothing
    expect((await f.draw()).epoch).toBe('a'.repeat(64)); expect((await f.propose(5)).status).toBe('accepted'); expect((await f.propose(2)).status).toBe('pending');
    f.state.on.epoch = null; expect((await f.propose(6)).status).toBe('pending'); // unreadable is never the same
  });
  it('a start already allowed by the old limit, whose Run was not written, asks', async () => {
    const f = await installation(); await f.draw(); vi.spyOn(f.store, 'createRun').mockRejectedValueOnce(Object.assign(new Error('disk'), { code: 'ATTEMPT_STORE_BUSY' })); await expect(f.propose(1)).rejects.toThrow(); expect(standingDecision(f.card(1).decision)).not.toBeNull();
    f.state.on.epoch = 'a'.repeat(64); expect((await f.propose(1)).status).toBe('pending'); expect(f.count('runs')).toBe(0); expect(f.card(1).status).toBe('pending');
  });
  it('a limit of the older record shape stays readable with the same digest, carries nothing and lets a new one be drawn', async () => {
    const f = await installation({ delivery: true }), { terms } = await f.drawing({ delivery: true }), { epoch: _epoch, folders: _folders, ...old } = terms; void _epoch; void _folders;
    const permitId = sha256(encodeCommandProjection('standing-permit-id:1', { scopeId: 's', ordinal: 1 })), subject = { ...old, kind: 'work-permit-granted', permitId, witness: 'interactive-terminal', grantedBy: { id: person.id, issuer: person.issuer, subject: person.subject } };
    const event = { schemaVersion: 1, eventId: `permit-granted:${permitId}`, scopeId: 's', principal: { issuer: person.issuer, subject: person.subject }, policyRevision: 'p1', atMs: START, subject }; f.audit.record(event as never);
    expect(loadStartPermit(f.audit, 's', permitId)!.digest).toBe(sha256(encodeCommandProjection('standing-permit:1', { scopeId: 's', subject: subject as never })));
    expect(f.status().state).toBe('no-folders'); expect((await f.propose(1)).status).toBe('pending'); expect(f.card(1).request.summary).toContain('drawn by an older version and names no folders'); expect((await f.draw()).permitId).not.toBe(permitId);
    // The version names the shape, and half a bound is no record.
    for (const bad of [{ ...event, schemaVersion: 4 }, { ...event, schemaVersion: 4, subject: { ...subject, epoch: terms.epoch } }, { ...event, subject: { ...subject, epoch: terms.epoch, folders: terms.folders } }]) expect(auditEventSchema.safeParse(bad).success).toBe(false);
    expect(auditEventSchema.safeParse({ ...event, schemaVersion: 4, subject: { ...subject, epoch: terms.epoch, folders: terms.folders } }).success).toBe(true);
  });
});

describe('deliveries of a job the limit started', () => {
  const conditions = (over: Partial<WorkPermitConditions> = {}) => async () => ({ permitEpoch: 'e'.repeat(64), workClasses: ['small', 'feature'], alwaysAskPaths: [], limits: { maxFiles: 10, maxLines: 300, maxBytes: 1_000_000 }, targetAllowed: () => true, policy: { schemaVersion: 1, revision: 'p1', restrictions: [], grants: [] } as never, ...over });
  const deliveries = (f: Awaited<ReturnType<typeof installation>>, over?: Partial<WorkPermitConditions>) => new WorkPermitApplication({ visible: async () => true, requeueMax: 0, integrity: f.integrity, audit: f.audit, now: () => f.state.now, conditions: conditions(over), loadRun: (scope, run) => f.store.loadRun(scope, run),
    tickets: () => [], loadApproval: (scope, id) => f.approvals.load(scope, id), summarize: async () => null });
  it('stand on the person who drew it, only inside the delivery terms they saw, and end with it', async () => {
    const f = await installation({ delivery: true }); await f.draw({ delivery: true }); await f.propose(1); const run = (await f.store.loadRun('s', 'r1'))!, app = deliveries(f);
    const active = async (value = app) => { const result = await value.active(run, person); return typeof result === 'string' ? result : 'delivers'; };

    expect(app.grant(run)).toMatchObject({ grantedBy: { id: 'owner' } }); expect(await active()).toBe('delivers');
    expect(await active(deliveries(f, { alwaysAskPaths: ['secret/**'] }))).toBe('rule-changed');
    expect(await active(deliveries(f, { policy: { schemaVersion: 1, revision: 'p2', restrictions: [], grants: [{ id: 'no', effect: 'deny', actions: ['use'], scopes: ['s'], principals: 'all', resource: { kind: 'work-permit', ids: [f.status().permit.permitId] } }] } as never }))).toBe('policy');
    expect(new SqliteTargetQueue(f.db).intentRuns(5)).toEqual([{ scopeId: 's', runId: 'r1', grantedBy: { id: 'owner', issuer: person.issuer, subject: person.subject } }]); // the pass acts as the person, never as the system
    expect(await active(deliveries(f, { permitEpoch: 'a'.repeat(64) }))).toBe('restored'); expect(await active(deliveries(f, { permitEpoch: null }))).toBe('restored');
    // The status says so while the limit is still active: an unchanged installation reports nothing.
    const shown = (setting_: typeof setting | undefined, registry?: Parameters<typeof startableClass>[1]) => startPermitStatus(f.audit, (scope, id) => f.approvals.standingStarts(scope, id), 's', f.state.now, f.state.on.epoch, { registry, setting: setting_ })!;
    expect(shown(setting)).toMatchObject({ state: 'active' }); expect(shown(setting)).not.toHaveProperty('changed');
    expect(shown({ ...setting, alwaysAskPaths: ['secret/**'] })).toMatchObject({ state: 'active', changed: ['delivery'] });
    // Narrowed to the small classes only: the others keep going without a card, so it never says that every delivery asks.
    expect(shown({ ...setting, coveredClasses: 'small' })).toMatchObject({ asking: ['feature'] }); expect(shown({ ...setting, coveredClasses: 'small' })).not.toHaveProperty('changed');
    expect(shown({ ...setting, enabled: false })).toMatchObject({ changed: ['delivery'] });
    f.withdraw(); expect(await active()).toBe('withdrawn'); expect(shown({ ...setting, alwaysAskPaths: ['secret/**'] })).not.toHaveProperty('changed');
  });
  it('hold a real patch to the folders as well: every changed file, both ends of a rename', async () => {
    const f = await installation({ delivery: true }); await f.draw({ delivery: true, paths: ['src/a'] }); expect((await f.propose(1)).status).toBe('accepted'); const run = (await f.store.loadRun('s', 'r1'))!, base = conditions();
    const reason = async (...changedPaths: string[]) => { const app = new WorkPermitApplication({ visible: async () => true, requeueMax: 0, integrity: f.integrity, audit: f.audit, now: () => f.state.now, conditions: base, undone: async () => [], loadRun: async () => run, tickets: () => [], loadApproval: (scope, id) => f.approvals.load(scope, id),
      // The summary itself says that everything stayed in the plan: only the folders are left to refuse.
      summarize: async () => ({ summary: null as never, changedPaths, changedBytes: 1, startsProven: true }) });
      return app.assert({ revision: 1, candidate: {}, verification: {}, request: { commandId: 'c', operation: 'delivery', identity: { scopeId: 's', runId: 'r1', taskId: 'a' }, target: { target: { kind: 'git-ref', id: ref } }, delegation: { intentRef: { runId: 'r1', digest: run.proposal!.digest } } } } as never, person).then(() => null, (error: { params?: { reason?: string } }) => error.params?.reason); };
    expect(await reason('src/a/x.ts')).toBe('unreadable'); // past the folders, at the summary this test leaves out
    for (const paths of [['docs/x.md'], ['src/a/x.ts', 'src/b/x.ts'], ['src/ab/x.ts']]) expect(await reason(...paths)).toBe('scope');
    const row = (path: string, before: string | null, after: string | null) => ({ path, before: before === null ? null : { mode: '100644', text: before, digest: 'x' }, after: after === null ? null : { mode: '100644', text: after, digest: 'x' } });
    for (const [from, to] of [['docs/x.md', 'src/a/x.md'], ['src/a/x.md', 'docs/x.md']] as const) expect(await reason(...workspacePatchChangeFacts({ changes: [row(from, 'a', null), row(to, null, 'a')] } as never, { status: 'in-scope', declared: [], outOfScope: [] } as never).paths)).toBe('scope');
  });
  it.each([[-1, 'ask-each'], [1, 'withdrawn']] as const)('a job set to ask before its start was decided says so, one taken back later says that (%i ms), and the limit taken back changes neither', async (offset, reason) => {
    const f = await installation({ delivery: true }); await f.draw({ delivery: true }); f.state.now += 10; await f.propose(1); const run = (await f.store.loadRun('s', 'r1'))!, app = deliveries(f), decided = standingDecision(f.card(1).decision)!.decidedAt;
    expect(await app.active(run, person)).toMatchObject({ standing: { grantedBy: { id: 'owner' } } });
    withdrawWorkPermit(f.audit, { scopeId: 's', runId: 'r1', principal: person, policyRevision: 'p1', atMs: decided + offset }); expect(await app.active(run, person)).toBe(reason);
    f.withdraw(); expect(await app.active(run, person)).toBe(reason);
  });
  it('ask when the terms were not part of the limit, or do not name the class', async () => {
    const f = await installation({ delivery: true }); await f.draw(); expect((await f.propose(1)).status).toBe('accepted'); expect(deliveries(f).grant((await f.store.loadRun('s', 'r1'))!)).toBeNull();
    expect(await deliveries(f).active((await f.store.loadRun('s', 'r1'))!, person)).toBe('limit'); expect(await deliveries(f).active((await f.store.loadRun('s', 'r1'))!, ai)).toBe('grant-invalid');
    const g = await installation({ delivery: true }), input = await g.drawing({ delivery: true }); drawStartPermit(g.audit, { ...input, terms: { ...input.terms, delivery: { ...input.terms.delivery!, workClasses: ['small'] } } });
    await g.propose(1, [task('a', 'feature')]); expect(deliveries(g).grant((await g.store.loadRun('s', 'r1'))!)).toBeNull(); await g.propose(2); expect(deliveries(g).grant((await g.store.loadRun('s', 'r2'))!)).not.toBeNull();
  });
});
