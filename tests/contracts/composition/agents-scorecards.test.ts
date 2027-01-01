import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configuredScorecards, enrolConfiguredSigner, listConfiguredSigners, revokeConfiguredSigner, type ScorecardServicePort } from '#composition/core/agent-catalog/index.js';
import { terminalApproval } from '../support/terminal-runtime-client.js';
import { FileInstallationIdentityStore } from '#adapters/core/installation-files/index.js';
import { openLocalIntegrityAuthority } from '#adapters/core/local-keyring/index.js';
import { openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { readLocalOsIdentity, withMcpPrincipal } from '#adapters/index.js';
import { firstRunPolicyTemplate } from '#domain/index.js';
import { clearConfigCache, ErrorRegistry, prepareProductFile, productResourcePath, resolveProductLayout } from '#platform/index.js';

// SA1 `deckent agents setup`, scorecards: one card over three durable effects (signing key, shadow mode, service restart) through the real composition.
// Each run does only what is missing; no second key; a revoked key is never taken again; a changed state needs a new card.
vi.mock('#platform/index.js', async importOriginal => ({ ...await importOriginal<typeof import('#platform/index.js')>(), readRunningBuild: () => ({ sourceTreeSha256: 'own' }) }));
beforeEach(context => { if (process.platform !== 'linux') context.skip('POSIX key custody and the local OS principal'); });
const roots: string[] = [];
afterEach(async () => { clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const person = { attest: async () => true };
const stopped: ScorecardServicePort = { describe: async () => { throw ErrorRegistry.createError('LOCAL_RUNTIME_UNAVAILABLE'); }, manager: async () => null, imageBuildRunning: async () => false, restart: async () => { throw new Error('never'); } };
async function fixture(mode?: 'on') {
  const base = await mkdtemp(join(tmpdir(), 'deckent-scorecards-')); roots.push(base);
  const root = join(base, 'project'), data = join(base, 'data'), env = { HOME: join(base, 'home'), DECKENT_GLOBAL_HOME: join(base, 'global'), NO_COLOR: '1', PATH: process.env.PATH ?? '/usr/bin:/bin' };
  const layout = resolveProductLayout({ projectRoot: root, root: data }), configPath = join(root, '.deckent/config.json');
  for (const dir of [root, join(root, '.deckent'), data, join(data, 'state'), env.HOME]) await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = (path: string, value: unknown) => writeFile(path, JSON.stringify(value), { mode: 0o600 });
  await file(configPath, { layout: { root: data }, backup: { schedule: 'off' }, approvals: { keyFile: 'authority.key' }, ...(mode ? { catalogEvolution: { mode } } : {}) });
  await new FileInstallationIdentityStore(layout, 2000).loadOrCreate();
  await openLocalIntegrityAuthority(layout, 'authority.key', true);
  const template = firstRunPolicyTemplate({ scopeId: 'scope', principal: readLocalOsIdentity(), readToolNames: ['read_file'], scratchToolNames: ['write_scratch'],
    scratchWriteOperationId: 'workspace.scratch.write', editShellToolNames: ['edit_file', 'run_shell'], writeOperationId: 'workspace.file.write', shellOperationId: 'shell.execute',
    proposeMcpToolName: 'propose_mcp_server', mcpCallOperationId: 'mcp.tool.call', policyAdministerOperationId: 'policy.administer' });
  await file(productResourcePath(layout, 'policy'), template.policy); await file(productResourcePath(layout, 'bindings'), template.bindings);
  const ledger = await prepareProductFile(layout, 'ledger', ['-wal', '-shm', '-journal']);
  openSqliteLedger(ledger, { busyTimeoutMs: 1000, journalMode: 'delete', durability: 'full' }).close();
  const me = readLocalOsIdentity(), options = { env }, before = join(base, 'ledger-before.db'), signers = productResourcePath(layout, 'signers');
  const keys = async () => (await readdir(signers).catch(() => [])).filter(name => name.endsWith('.p8')).map(name => name.slice(0, 64));
  const use = (port: ScorecardServicePort = stopped, witness = person) => { const cards = configuredScorecards(port, witness); let n = 0;
    return { inspect: () => cards.inspect(root, 'scope', options), apply: async (previewDigest?: string) => cards.apply(root, { scopeId: 'scope', commandId: `c-${Date.now()}-${++n}`, previewDigest: previewDigest ?? (await cards.inspect(root, 'scope', options)).previewDigest }, options) }; };
  return { root, configPath, options, signers, keys, use, aggregator: { issuer: `${me.issuer}/catalog-aggregator`, subject: me.subject },
    mode: async () => (JSON.parse(await readFile(configPath, 'utf8')) as { catalogEvolution?: { mode?: string } }).catalogEvolution?.mode,
    rows: async () => (await listConfiguredSigners(root, { schemaVersion: 1, scopeId: 'scope' }, options)).items,
    enrol: (commandId: string, principal = { issuer: `${me.issuer}/catalog-aggregator`, subject: me.subject }) => enrolConfiguredSigner(root, { schemaVersion: 1, scopeId: 'scope', commandId, principal, label: 'x' }, options, person),
    revoke: (keyId: string) => revokeConfiguredSigner(root, { schemaVersion: 1, scopeId: 'scope', commandId: 'r1', keyId }, options, person),
    policy: async (effect: 'require-approval' | 'deny') => { const path = productResourcePath(layout, 'policy'), policy = JSON.parse(await readFile(path, 'utf8')) as { grants: unknown[] };
      policy.grants.push({ id: 'company-mode', effect, actions: ['write'], scopes: ['scope'], principals: [{ issuer: me.issuer, subject: me.subject }], resource: { kind: 'config', ids: ['project:catalogEvolution.mode'] } });
      await file(path, policy); clearConfigCache(); },
    allow: (approvalId: string) => terminalApproval(root, 'decide', { schemaVersion: 1, scopeId: 'scope', approvalId, commandId: 'd1', expectedRevision: 0, decision: 'allow', reason: 'Allowed', channel: 'local-terminal-card' }, options),
    save: () => copyFile(ledger, before), restore: async () => { await copyFile(before, ledger); clearConfigCache(); },
    age: async () => { for (const name of await readdir(signers)) await utimes(join(signers, name), 1, 1); } };
}

it('one card adds the key and the shadow mode while the service is stopped, which is not reported as running; a second run has nothing to ask', async () => {
  const f = await fixture(), cards = f.use(), first = await cards.inspect();
  expect(first).toMatchObject({ status: 'needed', mode: 'off', signer: { state: 'none', principal: f.aggregator }, scopes: [{ scopeId: 'scope', signing: false }], service: { state: 'stopped' } });
  expect(await f.keys()).toEqual([]);
  expect(await cards.apply()).toMatchObject({ outcome: 'applied', did: { key: true, mode: true, restart: false }, state: { status: 'service-stopped', mode: 'shadow', signer: { state: 'active' } } });
  expect(await cards.apply()).toMatchObject({ did: { key: false, mode: false, restart: false } });
  expect(await f.keys()).toEqual((await f.rows()).map(row => row.keyId)); expect(await f.keys()).toHaveLength(1);
});

it('negative: an AI channel or an unattested caller writes nothing', async () => {
  const f = await fixture();
  await expect(withMcpPrincipal(() => f.use().apply('0'.repeat(64)))).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  await expect(f.use(stopped, { attest: async () => false }).apply()).rejects.toMatchObject({ code: 'AUTHORITY_WITNESS_REQUIRED' });
  expect([await f.keys(), await f.mode()]).toEqual([[], undefined]);
});

it('a stop after the key keeps it and does only the rest; a key file no ledger row names is used instead of a second key', async () => {
  const f = await fixture(), cards = f.use(); await f.save();
  const { item } = await f.enrol('e1');
  expect(await cards.inspect()).toMatchObject({ status: 'needed', signer: { state: 'active', keyId: item.keyId } });
  await f.restore(); await f.age();
  expect(await cards.inspect()).toMatchObject({ signer: { state: 'none' } });
  expect(await cards.apply()).toMatchObject({ did: { key: true, mode: true }, state: { signer: { state: 'active', keyId: item.keyId } } });
  expect(await f.keys()).toEqual([item.keyId]);
});

it('negative: an unregistered file is not used when its key was revoked, belongs to another identity\'s row, or is not a whole key; nothing is deleted', async () => {
  const f = await fixture(), other = await f.enrol('m1', { issuer: 'local-os/mcp', subject: f.aggregator.subject }); await f.save();
  const { item } = await f.enrol('e1'); await f.revoke(item.keyId); await f.restore();
  await writeFile(join(f.signers, `${'a'.repeat(64)}.p8`), 'half', { mode: 0o600 }); await f.age();
  const done = await f.use().apply(), made = done.state.signer.keyId!;
  expect(done.did.key).toBe(true); expect([item.keyId, other.item.keyId, 'a'.repeat(64)]).not.toContain(made);
  expect((await f.keys()).sort()).toEqual([item.keyId, other.item.keyId, 'a'.repeat(64), made].sort());
});

it('a revoked key is named on the state and only an explicit run makes a new one; a mode already on stays on; a registered key missing here blocks', async () => {
  const f = await fixture('on'), cards = f.use(), { item } = await f.enrol('e1'), before = await cards.inspect();
  expect(before).toMatchObject({ status: 'service-stopped', mode: 'on' });
  await f.revoke(item.keyId);
  expect(await cards.apply(before.previewDigest)).toMatchObject({ outcome: 'changed', did: { key: false }, state: { status: 'needed', signer: { state: 'revoked', keyId: item.keyId } } });
  expect(await f.keys()).toHaveLength(1);
  const done = await cards.apply();
  expect(done).toMatchObject({ did: { key: true, mode: false }, state: { mode: 'on', signer: { state: 'active' } } }); expect(await f.mode()).toBe('on');
  await rm(join(f.signers, `${done.state.signer.keyId}.p8`));
  expect(await cards.apply()).toMatchObject({ did: { key: false }, state: { status: 'blocked', signer: { state: 'file-missing' } } });
});

it('negative: settings changed after the card was shown need a new card; nothing is written', async () => {
  const f = await fixture(), cards = f.use(), shown = await cards.inspect();
  const config = JSON.parse(await readFile(f.configPath, 'utf8')) as object; await writeFile(f.configPath, JSON.stringify({ ...config, language: 'tr' })); clearConfigCache();
  expect(await cards.apply(shown.previewDigest)).toMatchObject({ outcome: 'changed', did: { key: false, mode: false } });
  expect([await f.keys(), await f.mode()]).toEqual([[], undefined]);
});

it('only a running service of this build that no manager owns is restarted, as the shown instance; a failed restart keeps what was done and the next run does only that', async () => {
  const f = await fixture(), calls: string[] = []; let digest = 'old', fail = true;
  const running = (extra: Partial<ScorecardServicePort> = {}, build = 'own'): ScorecardServicePort => ({ ...stopped, describe: async () => ({ instanceId: 'i1', processId: 1, configDigest: digest, build: { sourceTreeSha256: build } }),
    restart: async (_root, _options, inspected) => { calls.push(inspected); if (fail) throw ErrorRegistry.createError('RUNTIME_RESTART_STILL_STOPPING'); }, ...extra });
  const managed = f.use(running({ manager: async () => ({ manager: 'systemd', scope: 'user', unit: 'deckent.service' }) as never }));
  expect(await managed.apply()).toMatchObject({ outcome: 'applied', did: { key: true, mode: true, restart: false }, state: { status: 'service-pending', service: { state: 'managed', command: expect.stringContaining('deckent.service') } } });
  expect(await f.use(running({}, 'other')).inspect()).toMatchObject({ status: 'service-pending', service: { state: 'other-build' } });
  expect(calls).toEqual([]);
  const own = f.use(running());
  expect(await own.apply()).toMatchObject({ outcome: 'failed', failure: { code: 'RUNTIME_RESTART_STILL_STOPPING' }, did: { key: false, mode: false, restart: false }, state: { status: 'needed' } });
  const { restartConfigDigest } = await import('#engine/core/config/internal/restart-digest.js'), { loadConfig } = await import('#platform/index.js');
  fail = false; const current = restartConfigDigest(await loadConfig(f.root, { ...f.options, heal: false, force: true }) as unknown as Record<string, unknown>);
  const again = f.use(running({ restart: async (_root, _options, inspected) => { calls.push(inspected); digest = current; } }));
  expect(await again.apply()).toMatchObject({ outcome: 'applied', did: { key: false, mode: false, restart: true }, state: { status: 'waiting-first-result', service: { current: true } } });
  expect(calls).toEqual(['i1', 'i1']);
});

it('an organization approval for the setting: the key stays, the mode waits; once allowed the next run applies the same request without a second key or approval', async () => {
  const f = await fixture(), cards = f.use(); await f.policy('require-approval');
  expect(await cards.inspect()).toMatchObject({ status: 'needed', permission: { mode: 'require-approval' } });
  const waiting = await cards.apply(); expect(waiting).toMatchObject({ outcome: 'approval-pending', did: { key: true, mode: false }, approvalId: expect.any(String) }); expect(await f.mode()).toBeUndefined();
  expect(await cards.apply()).toMatchObject({ outcome: 'approval-pending', did: { key: false }, approvalId: waiting.approvalId });
  await f.allow(waiting.approvalId!);
  expect(await cards.apply()).toMatchObject({ outcome: 'applied', did: { key: false, mode: true }, state: { mode: 'shadow' } }); expect(await f.keys()).toHaveLength(1);
});

it('negative: a policy that refuses the setting blocks before the key is made', async () => {
  const f = await fixture(), cards = f.use(); await f.policy('deny');
  expect(await cards.apply()).toMatchObject({ did: { key: false, mode: false }, state: { status: 'blocked', permission: { mode: 'deny' } } }); expect([await f.keys(), await f.mode()]).toEqual([[], undefined]);
});
