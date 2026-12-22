import { refusalSubject } from '../../fixtures/audit-refusal.js';
import { encodeCommandProjection, type AuditEvent } from '#domain/index.js';
import { mkdtemp, mkdir, readFile, rm, writeFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import * as adapters from '#adapters/index.js';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { auditCheckpointFixture } from '../support/audit-checkpoint.js';
import { unsetRunnerMarkers } from '../support/person-env.js';
import { verifyAudit, type AuditVerifyQuery } from '../../../src/index.js';
import { checkpointConfiguredAudit, listConfiguredAudit, rebaselineConfiguredAudit } from '#composition/core/audit/index.js';
import { mcpApplications } from '#composition/core/mcp/index.js';
import { clearConfigCache, productResourcePath, t } from '#platform/index.js';
import { main, runKernelCommand } from '#surfaces/core/cli/index.js';
import { createMcpServer } from '#surfaces/core/mcp/index.js';
import { homeEnv } from '../support/host-platform.js';
import { inspectConfiguredInstallationBinding, resolveConfiguredInstallationIdentity, loadConfiguredScopeContext, withScopeAudit } from '#composition/core/scoped-request/index.js';
import { executeRuntimeApproval } from '#composition/core/runtime-service/index.js';
import { createTurnDecisionCapabilities, runtimeServiceRequestSchema, RUNTIME_SERVICE_SCHEMA_VERSION } from '#engine/index.js';

// C-ADMIN: the rebaseline confirmation is the terminal's CLI card (Ink, PTY-proven); here the person's answer is injected at the card launcher.
const cliCard = vi.hoisted(() => ({ answer: null as string | null, requests: [] as unknown[] }));
vi.mock('#surfaces/core/cli-human/index.js', async importOriginal => {
  const real = await importOriginal<typeof import('#surfaces/core/cli-human/index.js')>();
  return { ...real, askCliCard: async (...args: Parameters<typeof real.askCliCard>) => {
    if (cliCard.answer === null) return real.askCliCard(...args);
    cliCard.requests.push(args[0]); return cliCard.answer; } };
});
const roots: string[] = [];
/** The first-use admission pins (`scope_registry`): the fixture's declared scope `s` is unpinned until a write context admits it. */
const scopePins = (ledger: string) => { const db = new DatabaseSync(ledger, { readOnly: true }); try { return db.prepare('SELECT scope_id FROM scope_registry').all(); } finally { db.close(); } };
afterEach(async () => { cliCard.answer = null; cliCard.requests = []; vi.restoreAllMocks(); vi.unstubAllEnvs(); clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

it.skipIf(process.platform === 'win32')('separates existing-key audit writes from read-only observation and refuses a missing key', async () => {
  const f = await auditCheckpointFixture(); roots.push(f.root);
  const c = await loadConfiguredScopeContext(f.root, 's', f.options, 'read');
  const original = await withScopeAudit(c, audit => audit.load('s', 'event'), false, 'read');
  const event = { ...original!.event, eventId: 'existing-key-write' };
  await expect(withScopeAudit(c, audit => audit.record(event), false)).resolves.toMatchObject({ event, sequence: 2 });
  const before = { bytes: await readFile(f.ledger), mtimeMs: (await stat(f.ledger)).mtimeMs };
  await expect(withScopeAudit(c, audit => audit.load('s', event.eventId), false, 'read')).resolves.toMatchObject({ event });
  expect({ bytes: await readFile(f.ledger), mtimeMs: (await stat(f.ledger)).mtimeMs }).toEqual(before);
  await expect(withScopeAudit(c, audit => audit.record({ ...event, eventId: 'observer-write' }), false, 'read'))
    .rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  const missing = { ...c, config: { ...c.config, approvals: { ...c.config.approvals, keyFile: 'missing-audit.key' } } };
  await expect(withScopeAudit(missing, audit => audit.record(event), false)).rejects.toMatchObject({ code: 'INTEGRITY_KEY_UNAVAILABLE' });
  await expect(withScopeAudit(missing, audit => audit.load('s', 'event'), true, 'read')).rejects.toMatchObject({ code: 'INTEGRITY_KEY_UNAVAILABLE' });
  await expect(stat(join(productResourcePath(c.layout, 'approvals'), 'missing-audit.key'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(withScopeAudit(c, audit => audit.load('s', 'observer-write'), false, 'read')).resolves.toBeNull();
});

it.skipIf(process.platform === 'win32')('real SDK, CLI, MCP and doctor share read-only verification/export; policy rewrite is visible on every surface', async () => {
  const f = await auditCheckpointFixture(); roots.push(f.root); const query: AuditVerifyQuery = { schemaVersion: 1, scopeId: 's' };
  expect((await checkpointConfiguredAudit(f.root, f.installationId, f.options))[0]?.status).toBe('match');
  const inspect = (root: string, input: AuditVerifyQuery) => verifyAudit(root, input, f.options);
  const before = await readdir(f.data), policyBefore = await readFile(f.policyPath, 'utf8');
  const sdk = await inspect(f.root, query); expect(sdk.status).toBe('match');
  for (const lang of ['en', 'tr']) {
    let output = '';
    expect(await main(['audit', 'verify', '--scope', 's', '--lang', lang], { root: f.root, env: f.options.env, verifyAudit: inspect,
      stdout: { write: value => { output += value; } } })).toBe(0);
    expect(output).toContain(lang === 'tr' ? 'eşleşiyor' : 'match');
  }
  let json = '';
  expect(await main(['audit', 'verify', '--scope', 's', '--export-checkpoint'], { root: f.root, env: f.options.env, verifyAudit: inspect,
    stdout: { write: value => { json += value; } } })).toBe(0);
  expect(JSON.parse(json)).toEqual(sdk.checkpoint);
  const witnessPath = join(f.root, 'witness.json'); await writeFile(witnessPath, json);
  json = '';
  expect(await main(['audit', 'verify', '--scope', 's', '--checkpoint', witnessPath, '--json'], { root: f.root, env: f.options.env, verifyAudit: inspect,
    stdout: { write: value => { json += value; } } })).toBe(0); expect(JSON.parse(json)).toEqual(sdk);
  await writeFile(witnessPath, 'null');
  expect(await main(['audit', 'verify', '--scope', 's', '--checkpoint', witnessPath], { root: f.root, env: f.options.env, verifyAudit: inspect,
    stdout: { write() {} }, stderr: { write() {} } })).toBe(2);
  const server = createMcpServer(mcpApplications({ inspectRun: async () => null, inspectInventory: async () => null,
    verifyAudit: (input: AuditVerifyQuery) => inspect(f.root, input) }), { maxConcurrentCalls: 2, responseMaxBytes: 65536 }, 'en');
  const [ct, st] = InMemoryTransport.createLinkedPair(), client = new Client({ name: 'audit-proof', version: '1' });
  try {
    await server.connect(st); await client.connect(ct);
    expect((await client.listTools()).tools.find(tool => tool.name === 'verify_audit')?.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    expect((await client.callTool({ name: 'verify_audit', arguments: query })).structuredContent).toEqual(sdk);
    await expect(inspect(f.root, { ...query, scopeId: 'foreign' })).rejects.toBeDefined();
    expect(await readdir(f.data)).toEqual(before); expect(await readFile(f.policyPath, 'utf8')).toBe(policyBefore);
    await writeFile(f.policyPath, JSON.stringify({ ...f.document, grants: [...f.document.grants, { id: 'new-grant', effect: 'allow', actions: ['inspect'],
      scopes: ['s'], principals: f.document.grants[0]!.principals, resource: { kind: 'approval', ids: ['new'] } }] }));
    const drift = await inspect(f.root, query); expect(drift.status).toBe('policy-changed');
    let failed = '';
    expect(await main(['audit', 'verify', '--scope', 's'], { root: f.root, env: f.options.env, verifyAudit: inspect,
      stdout: { write: value => { failed += value; } } })).toBe(1); expect(failed).toContain('policy changed');
    expect((await client.callTool({ name: 'verify_audit', arguments: query })).structuredContent).toEqual(drift);
    json = ''; await runKernelCommand(['doctor', '--json'], { root: f.root, env: f.options.env, verifyAudit: inspect, stdout: { write: value => { json += value; } } });
    expect(JSON.parse(json)).toMatchObject({ status: 'degraded', auditIntegrity: { status: 'policy-changed' } });
    for (const locale of ['en', 'tr'] as const) {
      let human = ''; await runKernelCommand(['doctor', '--lang', locale], { root: f.root, env: f.options.env, verifyAudit: inspect, stdout: { write: value => { human += value; } } });
      expect(human.split('\n')[0]).toContain(locale === 'en' ? 'Installation health: needs attention' : 'Kurulum sağlığı: ilgi bekliyor');
      expect(human).toContain(locale === 'en' ? 'policy changed' : 'politika değişmiş');
    }
    expect((await checkpointConfiguredAudit(f.root, f.installationId, f.options))[0]?.status).toBe('policy-changed');
    expect((await inspect(f.root, query)).checkpoint).toEqual(sdk.checkpoint);
    await writeFile(f.policyPath, JSON.stringify({ ...f.document, grants: [f.document.grants[1]] }));
    await expect(inspect(f.root, query)).rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
    expect((await client.callTool({ name: 'verify_audit', arguments: query })).isError).toBe(true);
    json = ''; await runKernelCommand(['doctor', '--json'], { root: f.root, env: f.options.env, verifyAudit: inspect, stdout: { write: value => { json += value; } } });
    expect(JSON.parse(json)).toMatchObject({ status: 'degraded', auditIntegrity: { status: 'unknown', reason: 'unavailable' } });
    expect(await main(['audit', 'verify', '--scope', 's', '--json'], { root: f.root, env: f.options.env,
      verifyAudit: async () => ({ schemaVersion: 1, scopeId: 's', status: 'unknown', reason: 'unavailable', head: null, checkpoint: null }),
      stdout: { write() {} } })).toBe(1);
  } finally { await client.close(); await server.close(); }
  const { config } = await loadConfiguredScopeContext(f.root, 's', f.options, 'read');
  const identity = join(productResourcePath(config.productLayout, 'installationIdentity'), 'identity.json');
  const initial = JSON.parse(await readFile(identity, 'utf8'));
  const move = async () => writeFile(identity, JSON.stringify({ ...initial, binding: { ...initial.binding, canonicalRoot: f.root } }));
  adapters.registerLedgerScopes(f.ledger, config.storage.sqlite, config.company.id, ['s', 'other']);
  const db = new DatabaseSync(f.ledger);
  try {
    db.exec("CREATE TRIGGER fail_one BEFORE INSERT ON audit_events WHEN NEW.scope_id='s' BEGIN SELECT RAISE(ABORT,'fixture'); END");
    await move();
    const result = await resolveConfiguredInstallationIdentity(f.root, 'new', f.options);
    expect(result).toMatchObject({ previousInstallationId: f.installationId, auditIncomplete: true });
    expect(result.installationId).not.toBe(f.installationId);
    const notice = () => inspectConfiguredInstallationBinding(f.root, f.options);
    expect(await notice()).not.toHaveProperty('auditMissing'); // inspect was withdrawn
    await writeFile(f.policyPath, JSON.stringify(f.document));
    expect(await notice()).toMatchObject({ auditMissing: true });
    const history = () => db.prepare("SELECT record FROM audit_events WHERE scope_id='other' ORDER BY sequence").all().map(row => JSON.parse(String(row.record)).event);
    expect(history()).toMatchObject(['intent', 'succeeded'].map(phase => ({ subject: { phase, transition: 'new', class: null, admission: null, attachments: null } })));
    db.exec('DROP TRIGGER fail_one');
    await move();
    const marked = { env: { ...f.options.env, AI_AGENT: '1' } };
    await expect(resolveConfiguredInstallationIdentity(f.root, 'keep', marked)).rejects.toMatchObject({ code: 'INSTALLATION_IDENTITY_REBIND_REQUIRED' });
    expect(history().at(-1).subject).toMatchObject({ kind: 'access-refusal-summary', evidenceBasis: 'bootstrap-classifier', count: 1 });
    const rule = { ...f.document.grants[0], id: 'move', actions: ['rebind'], scopes: 'all', resource: { kind: 'installation', ids: ['moved'] } };
    await writeFile(f.policyPath, JSON.stringify({ ...f.document, revision: 'new-rule', grants: [...f.document.grants, rule] }));
    await expect(resolveConfiguredInstallationIdentity(f.root, 'keep', marked)).resolves.toMatchObject({ basis: 'ai-policy' });
    expect(history().slice(-2)).toMatchObject(['intent', 'succeeded'].map(phase => ({ policyRevision: 'new-rule', subject: {
      phase, transition: 'keep', class: 'moved', admission: { basis: 'ai-policy', ruleId: 'move', policyRevision: 'new-rule' },
    } })));
    expect(await notice()).not.toHaveProperty('auditMissing');
  } finally { db.close(); }
});

it.skipIf(process.platform !== 'win32')('unsupported Windows policy custody refuses before ledger/key/identity access rather than silently downgrading', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-audit-unsupported-')); roots.push(root);
  const data = join(root, 'data'); await mkdir(data); await mkdir(join(root, '.deckent'));
  await writeFile(join(root, '.deckent/config.json'), JSON.stringify({ layout: { root: data }, terminal: { scopeId: 's' } }));
  await expect(verifyAudit(root, { schemaVersion: 1, scopeId: 's' }, { env: { DECKENT_GLOBAL_HOME: join(root, 'home') } }))
    .rejects.toMatchObject({ code: 'POLICY_UNAVAILABLE' });
  expect(await readdir(data)).toEqual([]);
});

// BeUser S-04: the audit log is readable, not only verifiable: `audit list` pages the scope's verified records (who, what, when; --json is the
// export), `audit show <n>` one in full, an unknown number names the list command, and a foreign scope is refused like verify.
it.skipIf(process.platform === 'win32')('audit list and show read the verified log of the scope; a foreign scope is refused', async () => {
  const f = await auditCheckpointFixture(); roots.push(f.root);
  expect((await checkpointConfiguredAudit(f.root, f.installationId, f.options))[0]?.status).toBe('match');
  const scoped = await loadConfiguredScopeContext(f.root, 's', f.options, 'read');
  const policy: AuditEvent = { schemaVersion: 1, scopeId: 's', eventId: 'policy-allow', principal: { issuer: scoped.principal.issuer, subject: scoped.principal.subject },
    policyRevision: 'p', atMs: 30, subject: { kind: 'policy-turn', turnId: 'turn', ceiling: false, refused: { count: 0, calls: [] },
      allowed: { count: 1, calls: [{ tool: { name: 'read_file', version: 1 }, call: { round: 1, index: 0, callId: 'call' },
        cell: 'read', argsDigest: 'a'.repeat(64), revision: 'p' }] } } };
  const policyRow = await withScopeAudit(scoped, audit => audit.record(policy), false);
  const future: AuditEvent = { ...policy, eventId: 'future-boundary', subject: refusalSubject };
  const integrity = await adapters.openLocalIntegrityAuthority(scoped.layout, scoped.config.approvals.keyFile);
  const signed = { event: future, sequence: policyRow.sequence + 1, keyId: integrity.keyId };
  const fixture = { ...signed, mac: integrity.sign(encodeCommandProjection('audit-record:1', signed)) };
  const raw = new DatabaseSync(f.ledger);
  try { raw.prepare('INSERT INTO audit_events(scope_id,sequence,event_id,kind,at_ms,key_id,mac,record) VALUES(?,?,?,?,?,?,?,?)')
    .run('s', fixture.sequence, future.eventId, future.subject.kind, future.atMs, fixture.keyId, fixture.mac, JSON.stringify(fixture)); }
  finally { raw.close(); }
  const single = await listConfiguredAudit(f.root, { schemaVersion: 1, scopeId: 's', after: policyRow.sequence, limit: 1 }, f.options);
  expect(single.records).toEqual([{ sequence: fixture.sequence, event: future }]);
  expect(single.related).toEqual([{ sequence: policyRow.sequence, event: policy }]);
  expect((await verifyAudit(f.root, { schemaVersion: 1, scopeId: 's' }, f.options)).status).toBe('match');
  const listAudit = (root: string, query: unknown) => listConfiguredAudit(root, query, f.options);
  const run = async (...argv: string[]) => { let out = '', err = ''; const code = await main(['audit', ...argv, '--scope', 's'], { root: f.root, env: f.options.env, listAudit,
    stdout: { write: value => { out += value; } }, stderr: { write: value => { err += value; } } }); return { code, out, err }; };
  const json = await run('list', '--json'), view = JSON.parse(json.out) as { records: { sequence: number; event: { eventId: string; subject: { kind: string } } }[]; next: number | null };
  expect(json.code).toBe(0); expect(view.records.length).toBeGreaterThan(0); expect(view.records.map(record => record.sequence)).toEqual(view.records.map((_, index) => index + 1));
  const text = await run('list', '--limit', '1');
  expect(text.out).toContain('Audit log of scope s'); expect(text.out).toContain(`#1 · `); expect(text.out).toContain(view.records[0]!.event.subject.kind);
  if (view.records.length > 1) expect(text.out).toContain('deckent audit list --scope s --after 1');
  const boundary = await run('show', String(fixture.sequence));
  expect(boundary.code).toBe(0); expect(boundary.out).toContain('Allowed by policy, refused at the boundary');
  expect(boundary.out).toContain('Count is at least 2.'); expect(boundary.out).toContain('Target not resolvable.');
  const shown = await run('show', '1', '--json'); expect(JSON.parse(shown.out).event.eventId).toBe(view.records[0]!.event.eventId);
  const missing = await run('show', String(view.records.length + 50)); expect(missing.code).not.toBe(0); expect(missing.err).toContain('deckent audit list --scope s');
  await expect(listAudit(f.root, { schemaVersion: 1, scopeId: 'foreign' })).rejects.toBeDefined();
});

it('a throwing verifier, an unverified scope and an unavailable result are never healthy: doctor degraded with the reason, audit verify non-zero', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-audit-failopen-')); roots.push(root); await mkdir(join(root, '.deckent'));
  await writeFile(join(root, '.deckent/config.json'), JSON.stringify({ layout: { root: join(root, 'data') }, terminal: { scopeId: 's' } }));
  // The `terminal` section this config names is registered by application ingress; register it here instead of relying on an earlier
  // test in this file having composed the product (on native Windows those tests are skipped, and alone this one would fail).
  adapters.registerProviderConfig();
  const env = { ...homeEnv(join(root, 'home')), DECKENT_GLOBAL_HOME: join(root, 'home/.deckent') }, quiet = { write() {} };
  const result = (reason: 'no-checkpoint-yet' | 'unavailable') => ({ schemaVersion: 1 as const, scopeId: 's', status: 'unknown' as const, reason, head: null, checkpoint: null });
  const verifiers = { throws: async () => { throw new TypeError('verifier bug'); }, unverified: async () => result('no-checkpoint-yet'), unavailable: async () => result('unavailable') };
  for (const [name, verifyAudit] of Object.entries(verifiers)) {
    expect(await main(['audit', 'verify', '--scope', 's', '--json'], { root, env, verifyAudit, stdout: quiet, stderr: quiet }), name).not.toBe(0);
    let json = ''; await runKernelCommand(['doctor', '--json'], { root, env, verifyAudit, stdout: { write: value => { json += value; } }, stderr: quiet });
    expect(JSON.parse(json), name).toMatchObject({ status: 'degraded', auditIntegrity: { status: 'unknown', reason: name === 'unverified' ? 'no-checkpoint-yet' : 'unavailable' } });
    for (const locale of ['en', 'tr'] as const) {
      let human = ''; await runKernelCommand(['doctor', '--lang', locale], { root, env, verifyAudit, stdout: { write: value => { human += value; } }, stderr: quiet });
      expect(human.split('\n')[0], `${name}/${locale}`).toContain(locale === 'en' ? 'Installation health: needs attention' : 'Kurulum sağlığı: ilgi bekliyor');
      expect(human, `${name}/${locale}`).toContain(t(name === 'unverified' ? 'doctor.check.audit.noCheckpoint' : 'cli.audit.reason.unavailable', {}, locale));
    }
  }
});

it.skipIf(process.platform !== 'linux')('deckent audit rebaseline: AI and unwitnessed callers are refused, a declined card writes nothing, an accepted one is audited and verify matches; a runtime decision from a peer without person evidence is refused while the mint step\'s write context still pins a first-use scope (a known limit)', async () => {
  // A service-free project whose declared scope is still unpinned, where a first-use write is observable.
  const g = await auditCheckpointFixture(); roots.push(g.root);
  // This test process as the deciding socket peer: its real credentials and start time, no controlling terminal. The attended-worker step
  // reads the card, loads its write context (which pins the declared scope before the decision's own checks) and mints nothing for it; the
  // decision is refused (APPROVAL_INTERACTIVE_REQUIRED).
  const stat = await readFile('/proc/self/stat', 'utf8'), processStart = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/)[19]!;
  const peer = { pid: process.pid, uid: process.getuid!(), gid: process.getgid!(), assurance: 'linux-so-peercred' as const, connection: new AbortController().signal, isConnectionActive: () => true, processStart };
  const request = runtimeServiceRequestSchema.parse({ schemaVersion: RUNTIME_SERVICE_SCHEMA_VERSION, requestId: 'decide', operation: 'decideApproval', delivery: { maxResultBytes: 65_536 },
    input: { schemaVersion: 1, scopeId: 's', approvalId: 'pending-card', commandId: 'peer-allow', expectedRevision: 0, decision: 'allow', reason: 'Reviewed' } });
  await expect(executeRuntimeApproval(g.root, request, peer, 1_048_576, g.options, createTurnDecisionCapabilities())).rejects.toMatchObject({ code: 'APPROVAL_INTERACTIVE_REQUIRED' });
  expect(scopePins(g.ledger)).toEqual([{ scope_id: 's' }]);
  const f = await auditCheckpointFixture(); roots.push(f.root); const query: AuditVerifyQuery = { schemaVersion: 1, scopeId: 's' };
  const decide = { id: 'rebaseline', effect: 'allow', actions: ['decide'], scopes: ['s'], principals: f.document.grants[0]!.principals, resource: { kind: 'approval', ids: ['audit-rebaseline'] } };
  await writeFile(f.policyPath, JSON.stringify({ ...f.document, grants: [...f.document.grants, decide] }));
  expect((await checkpointConfiguredAudit(f.root, f.installationId, f.options))[0]?.status).toBe('match');
  await writeFile(f.policyPath, JSON.stringify({ ...f.document, grants: [...f.document.grants, decide, { ...decide, id: 'hand-edit', resource: { kind: 'approval', ids: ['other'] } }] }));
  expect((await verifyAudit(f.root, query, f.options)).status).toBe('policy-changed');
  const command = { schemaVersion: 1, scopeId: 's', reason: 'reviewed the hand edit with the security lead' };
  const ledger = f.ledger, events = () => { const db = new DatabaseSync(ledger, { readOnly: true }); try { return db.prepare('SELECT record FROM audit_events ORDER BY sequence').all().map(row => JSON.parse(String(row['record'])).event); } finally { db.close(); } };
  const before = events().length; let asked = 0; const confirm = async () => { asked++; return false; };
  // AI (MCP actor): the AI floor refuses the re-baseline authority even with a granted decide cell; no card is shown.
  await expect(adapters.withMcpPrincipal(() => rebaselineConfiguredAudit(f.root, command, f.options, confirm))).rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
  // No witnessed interactive terminal (this test process): refused before any card.
  await expect(rebaselineConfiguredAudit(f.root, command, f.options, confirm)).rejects.toMatchObject({ code: 'AUDIT_REBASELINE_INTERACTIVE_REQUIRED' });
  expect(asked).toBe(0); expect(events()).toHaveLength(before);
  expect(scopePins(ledger)).toEqual([]); // Q1: both refusals ran on a read-only context: no first-use scope pin
  vi.spyOn(adapters, 'attestLocalInteractiveTerminal').mockResolvedValue(true);
  unsetRunnerMarkers(); // Q1: the person's own process carries no AI-agent or CI marker
  expect(await rebaselineConfiguredAudit(f.root, command, f.options, confirm)).toBeNull();
  expect(asked).toBe(1); expect(events()).toHaveLength(before); expect((await verifyAudit(f.root, query, f.options)).status).toBe('policy-changed');
  // The CLI card: Apply re-baselines (exit 0), the marker carries the person's reason and principal, and verify matches again.
  let out = ''; cliCard.answer = 'apply';
  expect(await main(['audit', 'rebaseline', '--scope', 's', '--reason', command.reason], { root: f.root, env: f.options.env, rebaselineAudit: rebaselineConfiguredAudit,
    stdin: Readable.from([]) as never, stdout: { write: value => { out += value; } }, stderr: { write: () => true } })).toBe(0);
  const card = JSON.stringify(cliCard.requests); cliCard.answer = null;
  expect(card).toContain('policy changed'); expect(card).toContain(command.reason); expect(out).toContain('re-baselined');
  const marker = events().at(-1);
  expect(marker).toMatchObject({ principal: { subject: String(process.getuid!()) }, subject: { kind: 'audit-checkpoint', rebaseline: { reason: command.reason } } });
  expect(await verifyAudit(f.root, query, f.options)).toMatchObject({ status: 'match' });
  // Bound confirmation: a policy change injected between the y and the write refuses that write and asks again over the new state.
  const edit = (id: string) => writeFile(f.policyPath, JSON.stringify({ ...f.document, grants: [...f.document.grants, decide, { ...decide, id, resource: { kind: 'approval', ids: [id] } }] }));
  await edit('second-hand-edit'); const views: { policyDigest: string }[] = [];
  const injecting = async (view: { policyDigest: string }) => { views.push(view); if (views.length === 1) await edit('edited-after-the-answer'); return true; };
  expect(await rebaselineConfiguredAudit(f.root, { ...command, reason: 'second review' }, f.options, injecting)).toMatchObject({ status: 'match' });
  expect(views).toHaveLength(2); expect(views[1]!.policyDigest).not.toBe(views[0]!.policyDigest);
  expect(events().filter(event => event.subject.kind === 'audit-checkpoint' && event.subject.rebaseline?.reason === 'second review')).toHaveLength(1);
  await edit('third-hand-edit'); let changes = 0;
  await expect(rebaselineConfiguredAudit(f.root, { ...command, reason: 'never settles' }, f.options, async () => { await edit(`moving-${++changes}`); return true; }))
    .rejects.toMatchObject({ code: 'AUDIT_REBASELINE_STALE' });
  expect(changes).toBe(3); expect(events().some(event => event.subject.rebaseline?.reason === 'never settles')).toBe(false);
  await edit('settled'); expect(await rebaselineConfiguredAudit(f.root, { ...command, reason: 'settled' }, f.options, async () => true)).toMatchObject({ status: 'match' });
  // REVIEW2561 R2: authority is decided again at every card and inside the write; a grant revoked or denied during the card writes nothing.
  const grants = (list: unknown[]) => writeFile(f.policyPath, JSON.stringify({ ...f.document, grants: [...f.document.grants, ...list] }));
  const markers = () => events().filter(event => event.subject.kind === 'audit-checkpoint').length, deny = { ...decide, id: 'deny-rebaseline', effect: 'deny' };
  await grants([decide, { ...decide, id: 'drift-1', resource: { kind: 'approval', ids: ['drift-1'] } }]); const kept = markers();
  await expect(rebaselineConfiguredAudit(f.root, { ...command, reason: 'revoked during the card' }, f.options, async () => { await grants([{ ...decide, id: 'drift-1', resource: { kind: 'approval', ids: ['drift-1'] } }]); return true; }))
    .rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
  await grants([decide, { ...decide, id: 'drift-2', resource: { kind: 'approval', ids: ['drift-2'] } }]); let cards = 0;
  await expect(rebaselineConfiguredAudit(f.root, { ...command, reason: 'revoked on the re-card' }, f.options, async () => {
    cards++; await (cards === 1 ? grants([decide, { ...decide, id: 'drift-3', resource: { kind: 'approval', ids: ['drift-3'] } }]) : grants([deny, decide])); return true;
  })).rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
  expect(cards).toBe(2);
  await grants([deny, decide]); let shownDenied = 0;
  await expect(rebaselineConfiguredAudit(f.root, { ...command, reason: 'denied before the card' }, f.options, async () => { shownDenied++; return true; })).rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
  expect(shownDenied).toBe(0); expect(markers()).toBe(kept);
  expect((await verifyAudit(f.root, query, f.options)).status).toBe('policy-changed');
  await grants([decide]); expect(await rebaselineConfiguredAudit(f.root, { ...command, reason: 'restored grant' }, f.options, async () => true)).toMatchObject({ status: 'match' });
  expect(await main(['audit', 'rebaseline', '--scope', 's', '--reason', 'again'], { root: f.root, env: f.options.env, rebaselineAudit: rebaselineConfiguredAudit,
    stdin: Readable.from(['y\n']) as never, stdout: { write() {} }, stderr: { write() {} } })).not.toBe(0);
});

it.skipIf(process.platform === 'win32')('REVIEW2561 R3: the real assurance-producer selection is part of the checkpoint; a selection change reads producers-changed on every surface and is not re-based', async () => {
  const f = await auditCheckpointFixture(); roots.push(f.root); const query: AuditVerifyQuery = { schemaVersion: 1, scopeId: 's' };
  expect((await checkpointConfiguredAudit(f.root, f.installationId, f.options))[0]?.status).toBe('match');
  const configPath = join(f.root, '.deckent/config.json'), authored = JSON.parse(await readFile(configPath, 'utf8'));
  await writeFile(configPath, JSON.stringify({ ...authored, approvals: { assuranceProducers: [] } })); clearConfigCache();
  expect(await verifyAudit(f.root, query, f.options)).toMatchObject({ status: 'producers-changed', reason: 'producers' });
  expect((await checkpointConfiguredAudit(f.root, f.installationId, f.options))[0]?.status).toBe('producers-changed');
  let json = ''; await runKernelCommand(['doctor', '--json'], { root: f.root, env: f.options.env, verifyAudit: (root: string, input: AuditVerifyQuery) => verifyAudit(root, input, f.options), stdout: { write: value => { json += value; } } });
  expect(JSON.parse(json)).toMatchObject({ status: 'degraded', auditIntegrity: { status: 'producers-changed' } });
  await writeFile(configPath, JSON.stringify(authored)); clearConfigCache();
  expect((await verifyAudit(f.root, query, f.options)).status).toBe('match');
});
