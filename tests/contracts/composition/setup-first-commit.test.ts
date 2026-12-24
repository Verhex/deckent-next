import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { configuredApproval, revokeConfiguredStandingGrant } from '#composition/core/approvals/index.js';
import { personEnv, unsetRunnerMarkers } from '../support/person-env.js';
import { applyPolicyTemplateInstallation } from '#composition/core/installation/index.js';
import { configuredSetup } from '#composition/core/setup/index.js';
import { configuredAttachmentStore, inspectConfiguredInstallationSource, loadConfiguredScopeContext } from '#composition/core/scoped-request/index.js';
import * as scopedRequest from '#composition/core/scoped-request/index.js';
import { loadComposedConfig } from '#composition/core/root/index.js';
import { resolveConfiguredConfigPrincipal } from '#composition/core/config/index.js';
import { rebaselineConfiguredAudit } from '#composition/core/audit/index.js';
import { localProjectAttachmentPorts, openLocalIntegrityAuthority, openReadOnlyApprovalStore, openSqliteApprovalStore, readAttachmentBootstrapConfig, readLocalOsIdentity, withLocalPrincipalChannel } from '#adapters/index.js';
import { ApprovalApplication, AuditApplication, ProjectAttachmentApplication, requestTaskApproval } from '#engine/index.js';
import { clearConfigCache, inspectProductFile, productResourcePath } from '#platform/index.js';
import { registerApprovalAssuranceProducer } from '../../../src/extensions.js';
import registrationV3Fixture from '../../fixtures/attachment-registration-v3.json' with { type: 'json' };

const witness = vi.hoisted(() => ({ person: true }));
// Inject the host attestation in this author fixture; actual PTY custody remains a separate lead acceptance step.
vi.mock('#adapters/core/local-principal/internal/interactive.js', async original => ({ ...await original<object>(),
  attestLocalInteractiveTerminal: async () => witness.person }));
const roots: string[] = [], execute = promisify(execFile);
// A distribution's producer that registers (before the registry seals) but whose factory returns no attester; only the person-writer part selects it.
registerApprovalAssuranceProducer({ manifest: { schemaVersion: 1, id: 'enterprise.broken', version: 1, level: 'enterprise-broken', rank: 2 }, create: () => ({}) as never });
afterEach(async () => { witness.person = true; vi.restoreAllMocks(); vi.unstubAllEnvs(); clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
it.skipIf(process.platform !== 'linux')('U4E G1: actual installed grant → approved card → one durable first commit; replay, MCP and false witness cannot commit again; person writers repair nothing for a marked principal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'deckent-first-commit-policy-')); roots.push(root);
  // Q1: the person approves the card (no runner AI/CI marker); MCP and a false witness stay the refusals below.
  unsetRunnerMarkers();
  const env = { ...personEnv(process.env), HOME: root, DECKENT_GLOBAL_HOME: join(root, 'global'), GIT_CONFIG_NOSYSTEM: '1' }, options = { env };
  const git = async (...args: string[]) => (await execute('git', args, { cwd: root, env })).stdout.trim();
  await git('init', '-q'); await git('config', 'user.name', 'Person'); await git('config', 'user.email', 'person@example.test'); await git('config', 'commit.gpgsign', 'false');
  await writeFile(join(root, 'README.md'), 'Public project\n');
  await writeFile(join(root, 'notes.txt'), `${'x'.repeat(70_000)}\n-----BEGIN PRIVATE KEY-----\nfixture\n`);
  await applyPolicyTemplateInstallation(root, 's', options);
  const onboarding = await configuredSetup({}).openOnboarding(root, 's', '.', options);
  const preview = await onboarding.previewFirstCommit('Initial commit');
  if (preview.state !== 'offered') throw new Error('missing first-commit offer');
  expect(preview.rows.find(row => row.path === 'notes.txt')?.flag).toBe('secret-content');
  const input = { message: 'Initial commit', digest: preview.digest };
  const result = await onboarding.firstCommit(input);
  expect(result.status).toBe('settled');
  const head = await git('rev-parse', 'HEAD'), index = await readFile(join(root, '.git/index'));
  expect(await git('ls-tree', '--name-only', 'HEAD')).toBe('README.md');
  const db = new DatabaseSync(join(root, '.deckent/state/ledger.db'), { readOnly: true });
  try {
    // The effect cannot run until its real required-approval card is durably allowed and sealed.
    const approvals = db.prepare('SELECT snapshot FROM approvals WHERE current=1').all();
    expect(approvals).toHaveLength(1);
    const approval = JSON.parse(String(approvals[0]!['snapshot']));
    expect(await configuredApproval(root, 'inspect', { schemaVersion: 1, scopeId: 's', approvalId: approval.request.approvalId }, options))
      .toMatchObject({ status: 'decided', decision: { decision: 'allow', deciderClass: 'human-tty' } });
    const effects = db.prepare('SELECT count(*) AS n FROM effect_intents').get()!['n'];
    expect(effects).toBe(1);
    expect(await onboarding.firstCommit(input)).toEqual(result);
    const policyPath = join(root, '.deckent/policy.json'), policyBytes = await readFile(policyPath, 'utf8'), policy = JSON.parse(policyBytes);
    await writeFile(policyPath, JSON.stringify({ ...policy, grants: policy.grants.map((row: { id: string }) => row.id === 'first-run-first-commit' ? { ...row, effect: 'deny' } : row) }));
    await expect(onboarding.firstCommit(input)).rejects.toMatchObject({ code: 'POLICY_DENIED' });
    await writeFile(policyPath, policyBytes);
    await expect(withLocalPrincipalChannel('mcp', () => onboarding.firstCommit(input))).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    witness.person = false;
    await expect(onboarding.firstCommit(input)).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
    expect(await git('rev-parse', 'HEAD')).toBe(head); expect(await git('rev-list', '--count', 'HEAD')).toBe('1');
    expect(await readFile(join(root, '.git/index'))).toEqual(index);
    expect(db.prepare('SELECT count(*) AS n FROM effect_intents').get()!['n']).toBe(effects);
  } finally { db.close(); }
  await personWritersRepair();
});

/** Q1 stage 6 (Answer 205): person writers decide on inputs that need no repair. A registered source with a device-only half write refuses its read
 * context and is repaired by a write context: a marked principal repairs nothing; an authorised decision and re-baseline still reach the conditional
 * repair. The person's terminal is the synthetic witness above (the real launch classifier is tested in peer-authentication). */
async function personWritersRepair() {
  witness.person = false;
  const filesystem = await import('#adapters/core/installation-files/internal/filesystem-identity.js');
  vi.spyOn(filesystem, 'inspectFilesystemIdentity').mockResolvedValue({ status: 'available', identity: registrationV3Fixture.source.location.filesystemIdentity } as never);
  const root = await mkdtemp(join(tmpdir(), 'deckent-person-repair-')); roots.push(root);
  const a = join(root, 'A'), options = { env: { HOME: join(root, 'home'), DECKENT_GLOBAL_HOME: join(root, 'global') } };
  await mkdir(a, { mode: 0o700 }); await applyPolicyTemplateInstallation(a, 'source', options);
  const bootstrap = await readAttachmentBootstrapConfig(a, options), store = configuredAttachmentStore(bootstrap, options);
  const attach = new ProjectAttachmentApplication({ store, ...localProjectAttachmentPorts(bootstrap, options, store), authorize: async () => {},
    source: (target, scope, actor) => inspectConfiguredInstallationSource(target, scope, actor, options), install: async () => { throw new Error('not installed here'); } });
  await attach.register(a, 'source', (await attach.registrationPreview(a, 'source')).planDigest);
  const config = await loadComposedConfig(a, options);
  const identity = join(productResourcePath(config.productLayout, 'installationIdentity'), 'identity.json'), record = JSON.parse(await readFile(identity, 'utf8'));
  const halfWrite = async () => {
    const { machineDigest, canonicalRoot, inode } = record.binding, registration = (await store.registration())!;
    await writeFile(identity, JSON.stringify({ ...record, binding: { schemaVersion: 1, machineDigest, canonicalRoot, inode, device: '0' } }));
    await store.hold(() => store.write(registration, { ...registration, source: { ...registration.source, location: { ...registration.source.location, device: '0' } } }));
  };
  const registrationFile = productResourcePath(store.global, 'installationRegistration');
  // The new device number stops no reader; it stays unrecorded until a write context repairs it.
  const unrepaired = async () => (await loadConfiguredScopeContext(a, 'source', options, 'read')).identity.installation.pendingDevice === true;
  await halfWrite(); expect(await unrepaired()).toBe(true);
  const halfWritten = [await readFile(identity), await readFile(registrationFile)] as const; // restored as bytes for the second round
  // A marked caller resolves its config principal without the write context's repair.
  vi.stubEnv(config.cli.agentEnvironment[0]!, '1');
  expect(await resolveConfiguredConfigPrincipal(a, 'source', options)).toMatchObject({ scopeIds: ['source'] });
  expect(await unrepaired()).toBe(true);
  // The person (no marker, a terminal) decides a pending approval and re-baselines the audit: both still reach the conditional repair.
  for (const name of [...config.cli.agentEnvironment, 'CI']) vi.stubEnv(name, '');
  witness.person = true;
  const integrity = await openLocalIntegrityAuthority(config.productLayout, config.approvals.keyFile, true), me = readLocalOsIdentity(), now = Date.now();
  const ledger = await inspectProductFile(config.productLayout, 'ledger', ['-wal', '-shm', '-journal']), journal = openSqliteApprovalStore(ledger, config.storage.sqlite);
  const [pending, moved, revoked, due] = (() => { try { return ['task', 'moved', 'revoked', 'due'].map(taskId => requestTaskApproval(journal.store, integrity, { scopeId: 'source', runId: 'run', taskId,
    requester: { id: me.id, issuer: me.issuer, subject: me.subject }, actionDigest: 'a'.repeat(64), policyRevision: 'p', summary: 'task', createdAt: now, expiresAt: now + (taskId === 'due' ? 1 : 600_000) })); } finally { journal.close(); } })() as ReturnType<typeof requestTaskApproval>[] as [ReturnType<typeof requestTaskApproval>, ReturnType<typeof requestTaskApproval>, ReturnType<typeof requestTaskApproval>, ReturnType<typeof requestTaskApproval>];
  const decide = (approvalId: string, commandId: string, extra: Record<string, unknown> = {}) => configuredApproval(a, 'decide', { schemaVersion: 1, scopeId: 'source', approvalId,
    commandId, expectedRevision: 0, decision: 'allow', reason: 'Reviewed', ...extra }, options);
  const ledgerOf = <T>(read: (db: DatabaseSync) => T) => { const db = new DatabaseSync(ledger); try { return read(db); } finally { db.close(); } };
  const mode = (set = '') => ledgerOf(db => db.prepare(`PRAGMA journal_mode${set && `=${set}`}`).get()?.['journal_mode']);
  // Q1 stage 8: a refusal the read-only pre-check reaches opens nothing writable: the ledger keeps its journal mode and the source stays unrepaired.
  expect(mode('DELETE')).toBe('delete');
  await expect(decide(pending.request.approvalId, 'unregistered', { channel: 'unregistered' })).rejects.toMatchObject({ code: 'APPROVAL_INVALID' });
  expect(mode()).toBe('delete'); expect(await unrepaired()).toBe(true);
  // Its read-only opens create no SQLite file either: on a WAL ledger whose `-wal` and `-shm` are gone (the last connection closed), the same refusal leaves none.
  const sidecars = () => Promise.all(['-wal', '-shm'].map(suffix => stat(`${ledger}${suffix}`).then(() => suffix, () => null)));
  expect(mode('WAL')).toBe('wal'); expect(await sidecars()).toEqual([null, null]);
  await expect(decide(pending.request.approvalId, 'unregistered', { channel: 'unregistered' })).rejects.toMatchObject({ code: 'APPROVAL_INVALID' });
  expect(await sidecars()).toEqual([null, null]); expect(mode('DELETE')).toBe('delete');
  // Q1 stage 9: the read-only open's version read keeps the common SQLite mapping: a writer's exclusive lock is bounded busy.
  const holder = new DatabaseSync(ledger); holder.exec('BEGIN EXCLUSIVE');
  try { expect(() => openReadOnlyApprovalStore(ledger, { ...config.storage.sqlite, busyTimeoutMs: 0 })).toThrow(expect.objectContaining({ code: 'ATTEMPT_STORE_BUSY' })); }
  finally { holder.exec('ROLLBACK'); holder.close(); }
  expect(await decide(pending.request.approvalId, 'person-decides')).toMatchObject({ status: 'decided', decision: { decision: 'allow' } });
  expect(await unrepaired()).toBe(false);
  // Q1 stage 8/10: the decision runs on the one context `load` verified (its ledger, key and actor); a verified context naming another ledger stops
  // before anything opens it for writing (the other file is never created).
  const verified = scopedRequest.loadConfiguredScopeContext, revision = (approvalId: string) => ledgerOf(db => db.prepare('SELECT revision FROM approvals WHERE approval_id = ?').get(approvalId));
  vi.spyOn(scopedRequest, 'loadConfiguredScopeContext').mockImplementationOnce(async (...args) => ({ ...await verified(...args), path: async () => join(root, 'moved.db') }));
  await expect(decide(moved.request.approvalId, 'other-ledger')).rejects.toMatchObject({ code: 'RUN_CONTROL_BINDING_CHANGED' });
  expect(revision(moved.request.approvalId)).toEqual({ revision: 0 }); await expect(readFile(join(root, 'moved.db'))).rejects.toMatchObject({ code: 'ENOENT' });
  // Q1: the producers are resolved before the engine runs: an unregistered selection (refused by the pre-check, no inventory audit) and a
  // registered one whose factory returns no attester (after its inventory audit) both refuse a replay and a due record's expiry.
  const configFile = join(a, '.deckent', 'config.json'), configBytes = await readFile(configFile), configured = JSON.parse(configBytes.toString('utf8'));
  for (const [id, code] of [['enterprise.unregistered', 'APPROVAL_ASSURANCE_INSUFFICIENT'], ['enterprise.broken', 'QUERY_UNEXPECTED_FAILURE']]) {
    await writeFile(configFile, JSON.stringify({ ...configured, approvals: { ...configured.approvals, assuranceProducers: [{ id, version: 1 }] } })); clearConfigCache();
    await expect(decide(pending.request.approvalId, 'person-decides')).rejects.toMatchObject({ code });
    await expect(decide(due.request.approvalId, 'due')).rejects.toMatchObject({ code });
    expect(ledgerOf(db => db.prepare("SELECT json_extract(snapshot, '$.status') AS status, revision FROM approvals WHERE approval_id = ?").get(due.request.approvalId))).toEqual({ status: 'pending', revision: 0 });
  }
  await writeFile(configFile, configBytes); clearConfigCache();
  const policyFile = productResourcePath(config.productLayout, 'policy'), policyBytes = await readFile(policyFile), policy = JSON.parse(policyBytes.toString('utf8'));
  const noDecide = JSON.stringify({ ...policy, revision: 'no-decide', grants: [...policy.grants, { id: 'no-decide', effect: 'deny', actions: ['decide'], scopes: ['source'],
    principals: [{ issuer: me.issuer, subject: me.subject }], resource: { kind: 'approval', ids: 'all' } }] });
  // Q1 stage 10: the full context authorises itself before it opens anything for writing: `decide` dropped after the repair-free pre-check keeps the journal mode.
  expect(mode('DELETE')).toBe('delete');
  vi.spyOn(scopedRequest, 'loadConfiguredScopeContext').mockImplementationOnce(async (...args) => { await writeFile(policyFile, noDecide); return verified(...args); });
  await expect(decide(moved.request.approvalId, 'own-authority')).rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
  expect(mode()).toBe('delete'); await writeFile(policyFile, policyBytes);
  // Q1 stage 11: the full context samples the terminal again after its load, before its authority and anything writable (HEAD's order).
  vi.spyOn(scopedRequest, 'loadConfiguredScopeContext').mockImplementationOnce(async (...args) => { const context = await verified(...args); witness.person = false; return context; });
  await expect(decide(moved.request.approvalId, 'terminal-lost')).rejects.toMatchObject({ code: 'APPROVAL_INTERACTIVE_REQUIRED' });
  expect(mode()).toBe('delete'); witness.person = true;
  // Q1 stage 10: the final authority check re-reads the full context (`change` lands after the verified context's first engine check, at its receipt read):
  // a dropped `decide` refuses there, and so does a withdrawn scope membership, with the membership's own POLICY_DENIED.
  const replayed = Reflect.get(ApprovalApplication.prototype, 'replayed') as (...args: unknown[]) => Promise<unknown>;
  const atFinalCheck = (change: () => Promise<void>) => { let armed = false;
    vi.spyOn(scopedRequest, 'loadConfiguredScopeContext').mockImplementationOnce(async (...args) => { const context = await verified(...args); armed = true; return context; });
    vi.spyOn(ApprovalApplication.prototype as never, 'replayed').mockImplementation(async function (this: unknown, ...args: unknown[]) {
      const result = await replayed.apply(this, args); if (armed) { armed = false; await change(); } return result; }); };
  atFinalCheck(() => writeFile(policyFile, noDecide));
  await expect(decide(revoked.request.approvalId, 'policy-revoked')).rejects.toMatchObject({ code: 'APPROVAL_DENIED' }); await writeFile(policyFile, policyBytes);
  atFinalCheck(() => writeFile(policyFile, policyBytes.toString('utf8').replaceAll(`"issuer":${JSON.stringify(me.issuer)}`, '"issuer":"someone-else"'))); // no allow grant left for the person
  await expect(decide(revoked.request.approvalId, 'membership-withdrawn')).rejects.toMatchObject({ code: 'POLICY_DENIED' });
  expect(revision(revoked.request.approvalId)).toEqual({ revision: 0 });
  await writeFile(policyFile, policyBytes);
  // Q1 stage 11: authority, the live session and the clock are read again after the producer work (its inventory audit), as at HEAD.
  const recordAudit = AuditApplication.prototype.record;
  vi.spyOn(AuditApplication.prototype, 'record').mockImplementation(function (this: AuditApplication, ...args: Parameters<AuditApplication['record']>) {
    const written = recordAudit.apply(this, args); if (args[0].subject.kind === 'approval-assurance-registration') writeFileSync(policyFile, noDecide); return written; });
  await expect(decide(revoked.request.approvalId, 'after-producers')).rejects.toMatchObject({ code: 'APPROVAL_DENIED' });
  expect(revision(revoked.request.approvalId)).toEqual({ revision: 0 }); vi.mocked(AuditApplication.prototype.record).mockRestore(); await writeFile(policyFile, policyBytes);
  // Q1 stage 11: the re-baseline's write context authorises itself, samples the person again and must resolve to the pre-check's location before its
  // audit store opens: a dropped `decide`, a lost terminal and another ledger each refuse with the ledger's journal mode kept and no other file created.
  const rebaseline = () => rebaselineConfiguredAudit(a, { schemaVersion: 1, scopeId: 'source', reason: 'reviewed' }, options, async () => false);
  expect(mode('DELETE')).toBe('delete');
  vi.spyOn(scopedRequest, 'loadConfiguredScopeContext').mockImplementationOnce(async (...args) => { await writeFile(policyFile, noDecide); return verified(...args); });
  await expect(rebaseline()).rejects.toMatchObject({ code: 'APPROVAL_DENIED' }); expect(mode()).toBe('delete'); await writeFile(policyFile, policyBytes);
  vi.spyOn(scopedRequest, 'loadConfiguredScopeContext').mockImplementationOnce(async (...args) => { const context = await verified(...args); witness.person = false; return context; });
  await expect(rebaseline()).rejects.toMatchObject({ code: 'AUDIT_REBASELINE_INTERACTIVE_REQUIRED' }); expect(mode()).toBe('delete'); witness.person = true;
  vi.spyOn(scopedRequest, 'loadConfiguredScopeContext').mockImplementationOnce(async (...args) => ({ ...await verified(...args), path: async () => join(root, 'moved-audit.db') }));
  await expect(rebaseline()).rejects.toMatchObject({ code: 'RUN_CONTROL_BINDING_CHANGED' }); expect(mode()).toBe('delete');
  await expect(readFile(join(root, 'moved-audit.db'))).rejects.toMatchObject({ code: 'ENOENT' });
  await writeFile(identity, halfWritten[0]); await writeFile(registrationFile, halfWritten[1]); clearConfigCache(); expect(await unrepaired()).toBe(true);
  await rebaselineConfiguredAudit(a, { schemaVersion: 1, scopeId: 'source', reason: 'reviewed' }, options, async () => false)
    .catch((error: { code?: string }) => { expect(error.code).toBe('AUDIT_REBASELINE_REFUSED'); });
  expect(await unrepaired()).toBe(false);
  // Q1 stage 8 (Q2): the person's own standing permission is shown from policy and membership, so on a source the write context repairs they
  // still remove it.
  await writeFile(identity, halfWritten[0]); await writeFile(registrationFile, halfWritten[1]); clearConfigCache(); expect(await unrepaired()).toBe(true);
  await writeFile(policyFile, JSON.stringify({ ...policy, revision: 'with-standing', grants: [...policy.grants, { id: 'standing-mine', effect: 'allow', actions: ['invoke'],
    scopes: ['source'], principals: [{ issuer: me.issuer, subject: me.subject }], resource: { kind: 'agent-tool-call', ids: ['v1:run_shell:command:npm test'] } }] }));
  expect(await revokeConfiguredStandingGrant(a, { scopeId: 'source', id: 'standing-mine', reason: 'not needed', confirm: async () => true }, options)).toMatchObject({ revoked: true });
  expect(await unrepaired()).toBe(false);
  // Q1 stage 9: the pre-check opens the key before the ledger: a missing ledger alone is MANAGED_FILE_MISSING; with the key missing too, the key's refusal comes first.
  for (const suffix of ['', '-wal', '-shm', '-journal']) await rm(`${ledger}${suffix}`, { force: true });
  await expect(decide(pending.request.approvalId, 'no-ledger')).rejects.toMatchObject({ code: 'MANAGED_FILE_MISSING' });
  await rm(join(productResourcePath(config.productLayout, 'approvals'), config.approvals.keyFile));
  await expect(decide(pending.request.approvalId, 'no-key')).rejects.toMatchObject({ code: 'INTEGRITY_KEY_UNAVAILABLE' });
}
