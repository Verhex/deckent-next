import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { FilePolicySource, LocalOsSessionAuthority, openSqliteApprovalStore, openSqliteAttemptStore, openSqliteAuditStore } from '#adapters/index.js';
import { openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { AUTHORITY_DOCUMENT_TARGET_KIND, getPolicyVocabulary, installationOwnerPermissions, INSTALLATION_OWNER_ROLE_ID, POLICY_ADMINISTER_OPERATION,
  describePolicyChange, firstRunExecutionRules, evaluatePolicy, type AuditEvent, type EffectCommand, type VerifiedPrincipal } from '#domain/index.js';
import { ApprovalApplication, AuditApplication, auditPolicyDigest, AuthorityDocumentTarget, EffectApplication, OperationApprovalBroker, OperationPolicyAuthorization,
  PermissionModeApplication, PersistentStanding, PolicyAdministrationApplication, PolicyAdministrationInspection, PolicyTemplateUpgrade, FIRST_RUN_TOOL_NAMES, policyExecutionLines } from '#engine/index.js';
import { createHmacIntegrity, ErrorRegistry, t } from '#platform/index.js';
import { queryFailure } from '#composition/core/query-errors/index.js';

// POLICY-ADMIN P3: `policy.administer@1` is a Core catalog operation over the C11 effect port. Every change opens a C12 approval (a card)
// even on an allow grant; the change is bounded by the decider's authority at the effect (I3); it is audited before the files change;
// the generic operation producer refuses it (`surface: 'authority'`); `/mode` writes through the same authority writer.
const sqlite = { busyTimeoutMs: 1000, journalMode: 'wal' as const, durability: 'full' as const };
const kinds = getPolicyVocabulary().resources.map(resource => resource.kind);
const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
type Actor = { issuer: string; subject: string };
const readTool = (id: string, principal: Actor) => ({ id, effect: 'allow', actions: ['invoke'], scopes: ['s'], principals: [principal], resource: { kind: 'agent-tool', ids: ['read_file'] } });

async function fixture(grantsFor: (me: Actor) => unknown[], bindingsFor: (me: Actor) => unknown[], modes: (me: Actor) => unknown[] = () => [], restrictions: (me: Actor) => unknown[] = () => []) {
  const root = await mkdtemp(join(tmpdir(), 'deckent-policy-admin-')); closers.push(() => rm(root, { recursive: true, force: true }));
  const ledger = join(root, 'ledger.db'); openSqliteLedger(ledger, sqlite).close();
  const time = { wallMs: 1_000 };
  const clock = { sample: () => ({ wallMs: time.wallMs, monotonicMs: time.wallMs }) };
  const sessions = await LocalOsSessionAuthority.create(['s'], 600_000, clock);
  const { principal } = await sessions.verifySession(undefined);
  const me = { issuer: principal.issuer, subject: principal.subject };
  const policyPath = join(root, 'policy.json'), bindingsPath = join(root, 'bindings.json'), archive = join(root, 'audit', 'authority-revisions');
  await writeFile(policyPath, JSON.stringify({ schemaVersion: 2, revision: 'p1', separationOfDuties: [], restrictions: restrictions(me), grants: grantsFor(me),
    roles: [{ id: INSTALLATION_OWNER_ROLE_ID, permissions: installationOwnerPermissions(kinds) }] }), { mode: 0o600 });
  await writeFile(bindingsPath, JSON.stringify({ schemaVersion: 2, revision: 'b1', bindings: bindingsFor(me), modes: modes(me) }), { mode: 0o600 });
  const source = new FilePolicySource({ path: policyPath, bindingsPath, archivePath: archive, ownerUid: process.getuid!(), maxBytes: 16_384 });
  const integrity = createHmacIntegrity('key', randomBytes(32));
  const effects = await openSqliteAttemptStore(ledger, sqlite, { now: Date.now, timeoutMs: 86400000 }, 'forbid'); closers.push(() => effects.close());
  const journal = openSqliteApprovalStore(ledger, sqlite); closers.push(() => journal.close());
  const auditStore = await openSqliteAuditStore(ledger, sqlite, 'forbid'); closers.push(() => auditStore.close());
  const audit = new AuditApplication(auditStore, integrity);
  const deps = { authority: source, policy: source, effects, approvals: journal.store, integrity, sessions, clock,
    requestTtlMs: 60_000, audit: (event: AuditEvent) => { audit.record(event); } };
  const admin = new PolicyAdministrationApplication(deps);
  // Another local person decides through their own live session (a test witness with the session shape; the OS witness is the caller's).
  const witness = (decider: VerifiedPrincipal) => decider === principal ? sessions : { revoke: async () => undefined, isSessionActive: async () => true,
    verifySession: async () => ({ principal: decider, session: { schemaVersion: 1 as const, sessionId: `session-${decider.subject}`, authorityRef: `authority-${decider.subject}`,
      kind: 'os-user' as const, principalRef: { id: decider.id, issuer: decider.issuer, subject: decider.subject }, scopeIds: ['s'], authenticatedAt: 1_000, expiresAt: 10_000_000 } }) };
  const decide = (decider: VerifiedPrincipal, approvalId: string) => new ApprovalApplication(journal.store, { verify: async () => decider }, witness(decider) as typeof sessions, source, integrity, clock,
    'terminal', 10, undefined, undefined, { interactive: async () => true }).decide({ schemaVersion: 1, scopeId: 's', approvalId, commandId: `decide-${approvalId}`, expectedRevision: 0, decision: 'allow', reason: 'Reviewed' });
  const command = (commandId: string, input: unknown, expectedVersion = 'p1+b1'): EffectCommand => ({ schemaVersion: 1, commandId, scopeId: 's',
    operation: POLICY_ADMINISTER_OPERATION.operation, target: { kind: AUTHORITY_DOCUMENT_TARGET_KIND, id: 'installation' }, idempotencyKey: commandId, input, expectedVersion });
  const files = async () => ({ policy: JSON.parse(await readFile(policyPath, 'utf8')), bindings: JSON.parse(await readFile(bindingsPath, 'utf8')) });
  const events = () => {
    const db = new DatabaseSync(ledger, { readOnly: true });
    try { return db.prepare('SELECT record FROM audit_events ORDER BY sequence').all().map(row => (JSON.parse(String(row.record)) as { event: AuditEvent }).event); }
    finally { db.close(); }
  };
  const person = (subject: string): VerifiedPrincipal => ({ id: `os:${subject}`, issuer: principal.issuer, subject, assurance: 'os-user', scopeIds: ['s'] }) as VerifiedPrincipal;
  return { root, me, principal, person, source, admin, deps, decide, command, files, events, journal, effects, clock, sessions, archive, integrity };
}
const addRead = (id: string, to: Actor) => ({ schemaVersion: 1, changes: [{ kind: 'grant.add', grant: readTool(id, to) }] });
const ownerRoot = (me: Actor) => [{ id: 'root', principals: [me], roles: [INSTALLATION_OWNER_ROLE_ID], scopes: 'all' }];

describe.skipIf(process.platform === 'win32')('119-C2: policy card security', () => {
  it('119-C2-P: AI lines submitted last lead the sealed card; EN/TR disclose omitted and partial changes within 2048', async () => {
    const f = await fixture(() => [], ownerRoot);
    for (const locale of ['en', 'tr'] as const) {
      const human = Array.from({ length: 25 }, (_, i) => ({ ...readTool(`human-${i}`, f.me), actions: ['inspect', 'read-output', 'cancel', 'reserve', 'execute', 'evaluate'], resource: { kind: 'run', ids: 'all' } }));
      const ai = firstRunExecutionRules([], f.me, ['s']).wanted;
      const onlyAi = Array.from({ length: 10 }, (_, i) => firstRunExecutionRules([], { ...f.me, subject: `ai-${i}` }, ['s']).wanted.map(rule => ({ ...rule, id: `ai-${i}-${rule.id}` }))).flat();
      const permissions = Array.from({ length: 60 }, (_, i) => ({ id: `permission-${i}`, effect: 'allow', actions: ['inspect'], resource: { kind: 'run', ids: 'all' } }));
      const inputs = [[...human, ...ai], onlyAi].map(grants => ({ schemaVersion: 1, changes: grants.map(grant => ({ kind: 'grant.add', grant })) }));
      const huge = { schemaVersion: 2, profile: { id: 'large', version: 1, digest: '1'.repeat(64), registryDigest: '2'.repeat(64), previewDigest: '3'.repeat(64) },
        changes: [{ kind: 'role.add', role: { id: 'huge', permissions } }] };
      for (const [index, input] of [...inputs, huge].entries()) {
        const pending = await new PolicyAdministrationApplication({ ...f.deps, locale }).submit(f.command(`order-${locale}-${index}`, input));
        if (pending.status !== 'approval-pending') throw new Error('pending expected');
        const summary = f.journal.store.load('s', pending.approval.approvalId)!.request.summary;
        expect(summary.length).toBeLessThanOrEqual(2048);
        expect(summary).toContain(locale === 'en' ? 'of the changes in full. Review the full change before answering.'
          : 'değişiklik bu kartta tam gösterilmiyor. Cevaplamadan önce değişikliğin tamamını incele.');
        expect(summary).not.toContain(' more');
        if (index === 0) {
          expect(summary.split('\n')[2]).toContain(`+ grant ${ai[0]!.id}:`);
          for (const rule of ai) expect(summary).toContain(`+ grant ${rule.id}:`);
        }
        const complete = describePolicyChange(await f.files(), input)!;
        expect(complete.split('\n')).toHaveLength(input.changes.length + 1);
        expect(complete.length).toBeGreaterThan(2048);
        if (index === 2) expect(summary).toContain(locale === 'en' ? 'This card does not show 1 of the changes in full.' : '1 değişiklik bu kartta tam gösterilmiyor.');
        const binding = summary.split('\n')[0]!;
        expect(summary.slice(binding.length + 1)).toBe(describePolicyChange(await f.files(), input, {
          budget: 2048 - binding.length - 1, elision: count => t('policy.change.elision', { count }, locale) }));
      }
    }
  });
  it('119-C2 P2: a hand-built policy short card makes no unavailable full-text promise in EN/TR', async () => {
    for (const locale of ['en', 'tr'] as const) {
      const f = await fixture(() => [], ownerRoot);
      const actor = { issuer: 'i'.repeat(238), subject: 'u'.repeat(256) };
      const rules = firstRunExecutionRules([], actor, ['s']).wanted;
      const input = { schemaVersion: 1, changes: rules.map(grant => ({ kind: 'grant.add', grant })) };
      const upgrade = new PolicyTemplateUpgrade({ policy: f.source, administration: f.admin, approve: async () => { throw new Error('preview must not approve'); } }, FIRST_RUN_TOOL_NAMES);
      expect(await upgrade.run({ scopeId: 's', principal: f.principal, mode: 'preview', reason: 'hand-built policy' })).toMatchObject({ status: 'unavailable', reason: 'person-not-named' });
      const pending = await new PolicyAdministrationApplication({ ...f.deps, locale }).submit(f.command(`short-${locale}`, input));
      if (pending.status !== 'approval-pending') throw new Error('pending expected');
      const summary = f.journal.store.load('s', pending.approval.approvalId)!.request.summary, binding = summary.split('\n')[0]!;
      const diff = describePolicyChange(await f.files(), input, { budget: 2048 - binding.length - 1, elision: count => t('policy.change.elision', { count }, locale) })!;
      const short = locale === 'en' ? `Standing AI execution grant for ${actor.issuer}/mcp/${actor.subject} in s: beyond this proposal, including your and other actors' Runs.`
        : `Kalıcı yapay zekâ yürütme izni: ${actor.issuer}/mcp/${actor.subject}, s kapsamında bu öneriyle sınırlı değildir; senin ve başkalarının işlerini de kapsar.`;
      expect(summary.slice(binding.length + 1, binding.length + 1 + diff.length)).toBe(diff);
      expect(summary.slice(binding.length + 1 + diff.length)).toBe(`\n${short}`);
      expect(summary.length).toBeLessThanOrEqual(2048);
    }
  });

  it('119-C2 security: reused v21 ids with wider scopes or another principal get only the real diff, including in previews', async () => {
    const f = await fixture(() => [], ownerRoot);
    const genuine = firstRunExecutionRules([], f.me, ['s']).wanted;
    for (const [index, rules] of [genuine.map(rule => ({ ...rule, scopes: ['s', 'other'] })),
      genuine.map((rule, i) => i === 0 ? { ...rule, principals: [{ issuer: `${f.me.issuer}/mcp`, subject: 'other' }] } : rule)].entries()) {
      const input = { schemaVersion: 1, changes: rules.map(grant => ({ kind: 'grant.add', grant })) };
      const pending = await f.admin.submit(f.command(`spoof-${index}`, input));
      if (pending.status !== 'approval-pending') throw new Error('pending expected');
      const summary = f.journal.store.load('s', pending.approval.approvalId)!.request.summary;
      const binding = summary.split('\n')[0]!;
      expect(summary.slice(binding.length + 1)).toBe(describePolicyChange(await f.files(), input, { budget: 2048 - binding.length - 1, elision: count => t('policy.change.elision', { count }, 'en') }));
      expect(policyExecutionLines(rules, 's', 'en')).toEqual([]);
      expect(summary).toContain(index === 0 ? 'scopes[s,other]' : 'principals [' + f.me.issuer + '/mcp:other]');
    }
  });

  it('119-C2 security: the full-budget diff comes first and a whole notice block or none follows near capacity', async () => {
    const f = await fixture(() => [], ownerRoot);
    const rules = firstRunExecutionRules([], f.me, ['s']).wanted;
    const many = Array.from({ length: 10 }, (_, i) => firstRunExecutionRules([], { ...f.me, subject: `actor-${i}` }, ['s']).wanted.map(rule => ({ ...rule, id: i === 0 ? rule.id : `custom-${i}-${rule.id}` }))).flat();
    for (const [index, grants] of [rules, many].entries()) {
      const input = { schemaVersion: 1, changes: grants.map(grant => ({ kind: 'grant.add', grant })) };
      const pending = await f.admin.submit(f.command(`room-${index}`, input));
      if (pending.status !== 'approval-pending') throw new Error('pending expected');
      const summary = f.journal.store.load('s', pending.approval.approvalId)!.request.summary;
      const binding = summary.split('\n')[0]!, diff = describePolicyChange(await f.files(), input, { budget: 2048 - binding.length - 1, elision: count => t('policy.change.elision', { count }, 'en') })!;
      expect(summary.slice(binding.length + 1, binding.length + 1 + diff.length)).toBe(diff);
      const tail = summary.slice(binding.length + 1 + diff.length), notice = policyExecutionLines(grants, 's', 'en').join('\n');
      expect(tail === '' || tail === `\n${notice}`).toBe(true);
      expect(summary.length).toBeLessThanOrEqual(2048);
      if (index === 0) expect(tail).toBe(`\n${notice}`);
      else expect(tail).toBe('');
    }
    // Removal cards must also give the real diff its full budget before an optional withdrawal notice.
    const removal = await fixture(() => many, ownerRoot);
    const input = { schemaVersion: 1, changes: many.map(grant => ({ kind: 'grant.remove', id: grant.id })) };
    const pending = await removal.admin.submit(removal.command('remove-room', input));
    if (pending.status !== 'approval-pending') throw new Error('pending expected');
    const summary = removal.journal.store.load('s', pending.approval.approvalId)!.request.summary, binding = summary.split('\n')[0]!;
    expect(summary.slice(binding.length + 1)).toBe(describePolicyChange(await removal.files(), input, {
      budget: 2048 - binding.length - 1, elision: count => t('policy.change.elision', { count }, 'en') }));
    expect(summary.length).toBeLessThanOrEqual(2048);
  });
});

describe.skipIf(process.platform === 'win32')('policy.administer@1 (POLICY-ADMIN P3)', () => {
  it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] never applies silently: even the owner root with an allow grant and a full-auto mode gets a pending card; after the allow the change settles once, audited and archived', async () => {
    const f = await fixture(() => [], ownerRoot, me => [{ id: 'fa', principal: me, scopes: ['s'], mode: 'full-auto' }]);
    const other = { issuer: f.me.issuer, subject: '424242' };
    // An input that is not a typed, bounded change set is refused before any card is opened.
    for (const input of ['garbage', { schemaVersion: 1, changes: [] }, { schemaVersion: 1, changes: [{ kind: 'mode.set', scopeId: 's', mode: 'full-auto' }] }]) {
      await expect(f.admin.submit(f.command('bad', input))).rejects.toMatchObject({ code: 'POLICY_CHANGE_INVALID' });
    }
    expect(f.journal.store.list('s', null, 10)).toEqual([]);
    const first = await f.admin.submit(f.command('c1', addRead('share', other)));
    expect(first).toMatchObject({ status: 'approval-pending', operation: { id: 'policy.administer', version: 1 } });
    expect((await f.files()).policy.revision).toBe('p1');
    expect(f.events().filter(event => event.subject.kind === 'authority-change')).toEqual([]);
    if (first.status !== 'approval-pending') throw new Error('pending expected');
    await f.decide(f.principal, first.approval.approvalId);
    const settled = await f.admin.submit(f.command('c1', addRead('share', other)));
    expect(settled).toMatchObject({ status: 'settled', version: expect.stringMatching(/^a-[0-9a-f]{40}\+b1$/) });
    const after = await f.files();
    expect(after.policy.grants.map((grant: { id: string }) => grant.id)).toEqual(['share']);
    expect(after.policy.revision).toMatch(/^a-[0-9a-f]{40}$/);
    expect((await f.source.load()).revision).toBe(settled.status === 'settled' ? settled.version : null);
    const changes = f.events().filter(event => event.subject.kind === 'authority-change');
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ principal: f.me, scopeId: 's', policyRevision: 'p1+b1', subject: { kind: 'authority-change',
      operation: { id: 'policy.administer', version: 1 }, commandId: 'c1', approvalId: first.approval.approvalId, decider: f.me,
      revision: { before: 'p1+b1', after: settled.status === 'settled' ? settled.version : '' }, counts: { grantsAdded: 1, grantsRemoved: 0, bindingsAdded: 0, bindingsRemoved: 0 } } });
    expect((await readdir(f.archive)).filter(name => name.startsWith('k-'))).toHaveLength(1);
    // AUDIT-CHECKPOINT: the event seals the audit digest of exactly the policy a load now returns, so a checkpoint accepts this governed change.
    expect(changes[0]!.subject).toMatchObject({ policyDigest: auditPolicyDigest(await f.source.load()), policyDigestBefore: expect.stringMatching(/^[a-f0-9]{64}$/) });
    // Replay of the same command answers the settled outcome; nothing changes twice.
    expect(await f.admin.submit(f.command('c1', addRead('share', other)))).toEqual(settled);
    expect(f.events().filter(event => event.subject.kind === 'authority-change')).toHaveLength(1);
  });

  it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] bounds the change by the decider\'s authority (I3): a member may request, a decider without the authority cannot admit it, the owner can', async () => {
    // The caller holds only the request right (operation policy.administer) and read_file; two other persons may decide approvals.
    const f = await fixture(me => [{ id: 'request', effect: 'allow', actions: ['execute'], scopes: ['s'], principals: [me], resource: { kind: 'operation', ids: ['policy.administer'] } },
      readTool('mine', me), { id: 'decide', effect: 'allow', actions: 'all', scopes: ['s'], principals: 'all', resource: { kind: 'approval', ids: 'all' } }],
    () => [{ id: 'root', principals: [{ issuer: 'placeholder', subject: '1' }], roles: [INSTALLATION_OWNER_ROLE_ID], scopes: 'all' }]);
    // Rebind the owner root to a separate person on the same host (the fixture wrote a placeholder).
    const owner = f.person('7001'), weak = f.person('7002');
    const bindings = (await f.files()).bindings;
    await writeFile(join(f.root, 'bindings.json'), JSON.stringify({ ...bindings, revision: 'b2', bindings: [{ ...bindings.bindings[0], principals: [{ issuer: owner.issuer, subject: owner.subject }] }] }), { mode: 0o600 });
    const wide = { schemaVersion: 1, changes: [{ kind: 'grant.add', grant: { ...readTool('edit', f.me), resource: { kind: 'agent-tool', ids: ['edit_file'] } } }] };
    const pending = await f.admin.submit(f.command('m1', wide, 'p1+b2'));
    if (pending.status !== 'approval-pending') throw new Error('pending expected');
    await f.decide(weak, pending.approval.approvalId);
    await expect(f.admin.submit(f.command('m1', wide, 'p1+b2'))).rejects.toMatchObject({ code: 'POLICY_DELEGATION_EXCEEDS' });
    expect((await f.files()).policy.grants.map((grant: { id: string }) => grant.id)).toEqual(['request', 'mine', 'decide']);
    const again = await f.admin.submit(f.command('m2', wide, 'p1+b2'));
    if (again.status !== 'approval-pending') throw new Error('pending expected');
    await f.decide(owner, again.approval.approvalId);
    expect(await f.admin.submit(f.command('m2', wide, 'p1+b2'))).toMatchObject({ status: 'settled' });
    expect((await f.files()).policy.grants.map((grant: { id: string }) => grant.id)).toEqual(['request', 'mine', 'decide', 'edit']);
    expect(f.events().filter(event => event.subject.kind === 'authority-change')[0]).toMatchObject({ principal: f.me,
      subject: { decider: { issuer: owner.issuer, subject: owner.subject }, commandId: 'm2' } });
  });

  it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] U5-S1: the bound\'s refusal names the cell and a hint from who the policy names; nothing is written', async () => {
    const base = (me: Actor) => [{ id: 'request', effect: 'allow', actions: ['execute'], scopes: ['s'], principals: [me], resource: { kind: 'operation', ids: ['policy.administer'] } },
      readTool('mine', me), { id: 'decide', effect: 'allow', actions: 'all', scopes: ['s'], principals: 'all', resource: { kind: 'approval', ids: 'all' } }];
    const placeholder = () => [{ id: 'root', principals: [{ issuer: 'placeholder', subject: '1' }], roles: [INSTALLATION_OWNER_ROLE_ID], scopes: 'all' }];
    const refusal = async (f: Awaited<ReturnType<typeof fixture>>) => {
      const wide = { schemaVersion: 1, changes: [{ kind: 'grant.add', grant: { ...readTool('resume', { issuer: `${f.me.issuer}/mcp`, subject: f.me.subject }), actions: ['resume'], resource: { kind: 'run-decision', ids: 'all' } } }] };
      const pending = await f.admin.submit(f.command('x', wide));
      if (pending.status !== 'approval-pending') throw new Error('pending expected');
      await f.decide(f.principal, pending.approval.approvalId);
      const error = await f.admin.submit(f.command('x', wide)).then(() => null, (caught: unknown) => caught);
      expect((await f.files()).policy.grants.map((grant: { id: string }) => grant.id)).not.toContain('resume');
      return error as { code: string; detail: string };
    };
    // The sole person this scope's policy names decides a change beyond their own cells: the cell is named, never "ask someone else".
    const sole = await refusal(await fixture(base, placeholder));
    expect(sole).toMatchObject({ code: 'POLICY_DELEGATION_EXCEEDS', detail: 'resume:no-grant' });
    const soleText = queryFailure(sole).message;
    expect(soleText).toContain('resume on run-decision (all, scope s)'); expect(soleText).toContain('only person this policy names'); expect(soleText).not.toContain('{');
    // Another person is named in the scope: the hint names them (the decider is never listed as someone to ask).
    const other = { issuer: 'host', subject: '424242' };
    const shared = queryFailure(await refusal(await fixture(me => [...base(me), readTool('theirs', other)], placeholder)));
    expect(ErrorRegistry.createError('POLICY_DELEGATION_EXCEEDS', { params: { kind: 'k', action: 'a', target: 't', scope: 's', reason: 'no-grant', hint: 'other', people: 'host/424242' }, locale: 'tr' }).message)
      .toContain('s kapsamında politikada adı geçen diğer kişiler: host/424242');
    expect(shared.message).toContain('Other people named by this policy in s: host/424242.');
  });

  it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] refuses a stale revision at the effect (conditional write): nothing is written and the record is not settled', async () => {
    const f = await fixture(() => [], ownerRoot);
    const pending = await f.admin.submit(f.command('s1', addRead('share', f.me)));
    if (pending.status !== 'approval-pending') throw new Error('pending expected');
    await f.decide(f.principal, pending.approval.approvalId);
    const bindings = (await f.files()).bindings;
    await writeFile(join(f.root, 'bindings.json'), JSON.stringify({ ...bindings, revision: 'b9' }), { mode: 0o600 });
    await expect(f.admin.submit(f.command('s1', addRead('share', f.me)))).rejects.toMatchObject({ code: 'EFFECT_PRECONDITION_CHANGED' });
    expect((await f.files()).policy.grants).toEqual([]);
  });

  it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] refuses a change that lands between the observation and the write, inside the write lock: terminal refusal, nothing written', async () => {
    const f = await fixture(() => [], ownerRoot);
    const pending = await f.admin.submit(f.command('w1', addRead('share', f.me)));
    if (pending.status !== 'approval-pending') throw new Error('pending expected');
    await f.decide(f.principal, pending.approval.approvalId);
    // Another writer replaces bindings after the C11 observation passed and before this write takes the store's window.
    const racing = { load: () => f.source.load(), identity: () => f.source.identity(), lookupAuthority: (key: string) => f.source.lookupAuthority(key),
      updateAuthority: async <T>(work: Parameters<typeof f.source.updateAuthority<T>>[0], key?: string) => {
        const bindings = (await f.files()).bindings;
        await writeFile(join(f.root, 'bindings.json'), JSON.stringify({ ...bindings, revision: 'b-race' }), { mode: 0o600 });
        return f.source.updateAuthority(work, key);
      } };
    const raced = new PolicyAdministrationApplication({ ...f.deps, authority: racing });
    await expect(raced.submit(f.command('w1', addRead('share', f.me)))).rejects.toMatchObject({ code: 'EFFECT_PRECONDITION_CHANGED' });
    expect((await f.files()).policy.grants).toEqual([]);
    expect(await f.effects.loadEffect('s', 'w1')).toMatchObject({ state: 'refused', refusal: 'EFFECT_PRECONDITION_CHANGED' });

    // The same race with a hand-written standing grant, this time without advancing either revision.
    const id = 'standing-mine', path = join(f.root, 'policy.json');
    const grant = { ...readTool(id, f.me), resource: { kind: 'agent-tool-call', ids: ['v1:run_shell:command:npm test'] } };
    const policy = { ...(await f.files()).policy, grants: [grant] };
    await writeFile(path, JSON.stringify(policy));
    const replacement = { ...policy, grants: [{ ...grant, effect: 'require-approval' }] };
    const authority = { ...racing, updateAuthority: async <T>(work: Parameters<typeof f.source.updateAuthority<T>>[0], key?: string) => {
      await writeFile(path, JSON.stringify(replacement));
      return f.source.updateAuthority(work, key);
    } };
    const standing = new PersistentStanding({ policy: f.source, administration: new PolicyAdministrationApplication({ ...f.deps, authority }),
      approve: approval => f.decide(f.principal, approval.approvalId) });
    const revoke = { scopeId: 's', principal: f.principal, id, reason: 'Reviewed' };
    const preview = await standing.shown('s', f.me, id);
    await expect(standing.revoke({ ...revoke, expectedVersion: preview!.expectedVersion })).rejects.toMatchObject({ code: 'EFFECT_PRECONDITION_CHANGED' });
    expect(await readFile(path, 'utf8')).toBe(JSON.stringify(replacement));
    expect(f.events().filter(event => event.subject.kind === 'authority-change')).toEqual([]);
    expect(f.events().at(-1)?.subject).toMatchObject({ kind: 'authority-refusal', stage: 'settle', code: 'EFFECT_PRECONDITION_CHANGED' });
    const refreshed = await standing.shown('s', f.me, id);
    expect(refreshed?.allow).toBe(false);
    await standing.revoke({ ...revoke, expectedVersion: refreshed!.expectedVersion });
    expect((await f.files()).policy.grants).toEqual([]);
  });

  it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] is refused by the generic operation producer before any approval, ledger or file access (surface: authority), even with a reachable target', async () => {
    const f = await fixture(() => [], ownerRoot);
    const target = new AuthorityDocumentTarget(f.source, { bound: () => undefined, audit: () => undefined });
    const generic = new EffectApplication({ async resolve(ref) { return ref.id === 'policy.administer' ? POLICY_ADMINISTER_OPERATION : null; } },
      { resolve: kind => kind === AUTHORITY_DOCUMENT_TARGET_KIND ? target : null }, f.effects,
      new OperationApprovalBroker(f.journal.store, f.integrity, f.source, f.clock, { requestTtlMs: 60_000, defaultAdmitWithinMs: 60_000 }), f.sessions,
      new OperationPolicyAuthorization(f.source), f.clock, { producer: { kind: 'principal' } });
    await expect(generic.submit('execute', f.command('g1', addRead('share', f.me)))).rejects.toMatchObject({ code: 'OPERATION_SURFACE_RESTRICTED' });
    expect(f.journal.store.list('s', null, 10)).toEqual([]);
    expect(await f.effects.loadEffect('s', 'g1')).toBeNull();
    expect((await f.files()).policy.revision).toBe('p1');
  });

  it.skipIf(process.platform !== 'linux')('[requires Linux live OS session /proc identity] routes /mode through the same authority writer: the mode write is archived and keeps its own audit event and view', async () => {
    const f = await fixture(me => [{ id: 'set-mode', effect: 'allow', actions: ['set'], scopes: ['s'], principals: [me], resource: { kind: 'permission-mode', ids: 'all' } }], ownerRoot);
    const modes = new PermissionModeApplication(f.source, () => undefined, () => 5);
    expect(await modes.set(f.principal, { schemaVersion: 1, scopeId: 's', mode: 'full-auto', expectedRevision: 'p1+b1' })).toMatchObject({ mode: 'full-auto', changed: true });
    expect((await f.files()).bindings.revision).toMatch(/^m-[0-9a-f]{40}$/);
    // MODES-3: the first write is bindings v3, and the archive keeps the document before it (the migration's backup).
    expect((await f.files()).bindings).toMatchObject({ schemaVersion: 3 });
    const archived = (await readdir(f.archive)).filter(name => name.startsWith('r-'));
    expect(archived).toHaveLength(1);
    const record = JSON.parse(await readFile(join(f.archive, archived[0]!), 'utf8')) as { before: { bindings: { revision: string } }; after: { bindings: { schemaVersion: number } } };
    expect(record.before.bindings).toMatchObject({ revision: 'b1' });
    expect(record.after.bindings).toMatchObject({ schemaVersion: 3 });
  });
});

it.skipIf(process.platform !== 'linux')('POLITIKA-P0: approve the exact v1/v2 removal card then refuse losing the last effective admin without a write or change audit', async () => {
  for (const schemaVersion of [1, 2]) {
    const f = await fixture(() => [], ownerRoot);
    const input = { schemaVersion, changes: [{ kind: 'binding.remove', id: 'root' }], ...(schemaVersion === 2 ? {
      profile: { id: 'test:profile', version: 1, digest: '1'.repeat(64), registryDigest: '2'.repeat(64), previewDigest: '3'.repeat(64) }
    } : {}) };
    const command = f.command(`last-admin-v${schemaVersion}`, input), before = await f.files();
    const pending = await f.admin.submit(command);
    expect(pending.status).toBe('approval-pending');
    if (pending.status !== 'approval-pending') throw new Error('card required');
    await f.decide(f.principal, pending.approval.approvalId);
    await expect(f.admin.submit(command)).rejects.toMatchObject({ code: 'POLICY_LAST_ADMIN' });
    expect(await f.files()).toEqual(before);
    expect(f.events().filter(event => event.subject.kind === 'authority-change')).toEqual([]);
    expect(f.events().filter(event => event.subject.kind === 'authority-refusal')).toMatchObject([{ subject: { code: 'POLICY_LAST_ADMIN', stage: 'settle' } }]);
    expect((await f.effects.loadEffect('s', command.commandId))?.state).toBe('refused');
  }
});

it.skipIf(process.platform !== 'linux')('POLITIKA-P0: two effective admins permit removing one through its approved operation card', async () => {
  const f = await fixture(() => [], me => [...ownerRoot(me), { id: 'second', principals: [{ issuer: me.issuer, subject: '424242' }], roles: [INSTALLATION_OWNER_ROLE_ID], scopes: 'all' }]);
  const command = f.command('remove-one', { schemaVersion: 1, changes: [{ kind: 'binding.remove', id: 'root' }] });
  const pending = await f.admin.submit(command);
  expect(pending.status).toBe('approval-pending'); if (pending.status !== 'approval-pending') throw new Error('card required');
  await f.decide(f.principal, pending.approval.approvalId);
  expect(await f.admin.submit(command)).toMatchObject({ status: 'settled' });
  expect((await f.files()).bindings.bindings).toMatchObject([{ id: 'second' }]);
  expect(f.events().filter(event => event.subject.kind === 'authority-change')).toHaveLength(1);
});

const management = (person: Actor) => [
  { id: `manage-${person.subject}`, effect: 'allow', actions: ['execute'], scopes: ['s'], principals: [person], resource: { kind: 'operation', ids: ['policy.administer'] } },
  { id: `decide-${person.subject}`, effect: 'allow', actions: ['inspect', 'decide'], scopes: ['s'], principals: [person], resource: { kind: 'approval', ids: 'all' } },
];
const narrowApproval = (me: Actor, effect?: string) => ({ id: 'old-approval', ...(effect ? { effect } : {}), actions: ['decide'], scopes: ['s'], principals: [me],
  resource: { kind: 'approval', ids: ['old-X'] } });

it.skipIf(process.platform !== 'linux').each(['deny', 'restriction', 'require-approval'])(
  'POLITIKA-P0 correction: old approval %s leaves new cards usable but cannot remove the sole operation grant', async effect => {
    const f = await fixture(me => [...management(me), ...(effect === 'restriction' ? [] : [narrowApproval(me, effect)])], () => [], () => [],
      me => effect === 'restriction' ? [narrowApproval(me)] : []);
    const before = await Promise.all(['policy.json', 'bindings.json'].map(name => readFile(join(f.root, name))));
    const inspection = new PolicyAdministrationInspection(f.source);
    const command = f.command(`old-${effect}`, { schemaVersion: 1, changes: [{ kind: 'grant.remove', id: `manage-${f.me.subject}` }] });
    const pending = await f.admin.submit(command);
    expect(pending.status).toBe('approval-pending'); if (pending.status !== 'approval-pending') throw new Error('card required');
    expect(pending.approval.approvalId).not.toBe('old-X');
    const document = await f.source.load();
    for (const action of ['inspect', 'decide']) expect(evaluatePolicy(document, { principal: f.principal, scopeId: 's', action,
      resource: { kind: 'approval', id: pending.approval.approvalId } }).decision).toBe('allow');
    expect(evaluatePolicy(document, { principal: f.principal, scopeId: 's', action: 'decide', resource: { kind: 'approval', id: 'old-X' } }).decision)
      .toBe(effect === 'require-approval' ? 'require-approval' : 'deny');
    await f.decide(f.principal, pending.approval.approvalId);
    await expect(f.admin.submit(command)).rejects.toMatchObject({ code: 'POLICY_LAST_ADMIN' });
    expect(await inspection.inspect(f.principal, { schemaVersion: 1, scopeId: 's' })).toMatchObject({ usableAdminCount: 1, admins: [f.me], bootstrapRequired: false, recoveryRequired: false });
    expect(await Promise.all(['policy.json', 'bindings.json'].map(name => readFile(join(f.root, name))))).toEqual(before);
    expect(f.events().filter(event => event.subject.kind === 'authority-change')).toEqual([]);
    expect(f.events().filter(event => event.subject.kind === 'authority-refusal')).toMatchObject([{ subject: { code: 'POLICY_LAST_ADMIN', stage: 'settle', approvalId: pending.approval.approvalId } }]);
    expect((await f.effects.loadEffect('s', command.commandId))?.state).toBe('refused');
    expect(await readdir(f.archive).catch(() => [])).toEqual([]);
  });

it.skipIf(process.platform !== 'linux').each(['deny', 'restriction', 'require-approval'])(
  'POLITIKA-P0 correction: old approval %s permits approved removal when another named administrator remains', async effect => {
    const f = await fixture(me => [...management(me), ...management({ issuer: me.issuer, subject: 'second-admin' }),
      ...(effect === 'restriction' ? [] : [narrowApproval(me, effect)])], () => [], () => [],
      me => effect === 'restriction' ? [narrowApproval(me)] : []);
    const inspection = new PolicyAdministrationInspection(f.source);
    expect(await inspection.inspect(f.principal, { schemaVersion: 1, scopeId: 's' })).toMatchObject({ usableAdminCount: 2 });
    const command = f.command(`two-${effect}`, { schemaVersion: 1, changes: [{ kind: 'grant.remove', id: `manage-${f.me.subject}` }] });
    const pending = await f.admin.submit(command);
    expect(pending.status).toBe('approval-pending'); if (pending.status !== 'approval-pending') throw new Error('card required');
    await f.decide(f.principal, pending.approval.approvalId);
    expect(await f.admin.submit(command)).toMatchObject({ status: 'settled' });
    expect((await f.files()).policy.grants.some((grant: { id: string }) => grant.id === `manage-${f.me.subject}`)).toBe(false);
    expect(await inspection.inspect(f.person('second-admin'), { schemaVersion: 1, scopeId: 's' })).toMatchObject({ usableAdminCount: 1, bootstrapRequired: false, recoveryRequired: false });
    expect(f.events().filter(event => event.subject.kind === 'authority-change')).toHaveLength(1);
    expect(f.events().filter(event => event.subject.kind === 'authority-refusal')).toEqual([]);
    expect((await readdir(f.archive)).filter(name => name.startsWith('k-'))).toHaveLength(1);
  });
