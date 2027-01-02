import { createHash, generateKeyPairSync } from 'node:crypto';
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { prepareConfiguredCatalogAggregation, configuredScorecards, enrolConfiguredSigner, listConfiguredSigners, revokeConfiguredSigner, type ScorecardServicePort } from '#composition/core/agent-catalog/index.js';
import { createConfiguredConfigApplication, resolveConfiguredConfigPrincipal } from '#composition/core/config/index.js';
import { terminalApproval } from '../support/terminal-runtime-client.js';
import { FileInstallationIdentityStore } from '#adapters/core/installation-files/index.js';
import { openLocalIntegrityAuthority } from '#adapters/core/local-keyring/index.js';
import { openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { readLocalOsIdentity, withMcpPrincipal } from '#adapters/index.js';
import { metric } from '../support/catalog-metrics.js';
import { encodeDeckentJson, firstRunPolicyTemplate } from '#domain/index.js';
import { clearConfigCache, ErrorRegistry, prepareProductFile, productResourcePath, resolveGlobalConfigPaths, resolveProductLayout } from '#platform/index.js';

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
    policy: async (effect: 'require-approval' | 'deny', layer = 'project') => { const path = productResourcePath(layout, 'policy'), policy = JSON.parse(await readFile(path, 'utf8')) as { grants: unknown[] };
      policy.grants.push({ id: 'company-mode', effect, actions: ['write'], scopes: ['scope'], principals: [{ issuer: me.issuer, subject: me.subject }], resource: { kind: 'config', ids: [`${layer}:catalogEvolution.mode`] } });
      await file(path, policy); clearConfigCache(); },
    decide: (approvalId: string, decision: 'allow' | 'deny') => terminalApproval(root, 'decide', { schemaVersion: 1, scopeId: 'scope', approvalId, commandId: `d-${approvalId}`, expectedRevision: 0, decision, reason: 'Decided', channel: 'local-terminal-card' }, options),
    /** The scopes this installation's policy and bindings name now. */
    scopes: async (ids: string[]) => { for (const kind of ['policy', 'bindings'] as const) { const path = productResourcePath(layout, kind), text = JSON.stringify(kind === 'policy' ? template.policy : template.bindings);
      await writeFile(path, text.replaceAll('["scope"]', JSON.stringify(ids)), { mode: 0o600 }); } clearConfigCache(); },
    /** One physical settings file for both layers, reached by two names: the global folder is a link to the project's. */
    settings: async (change: (config: Record<string, unknown>) => object) => { await file(configPath, change(JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>)); clearConfigCache(); },
    share: async () => { const target = resolveGlobalConfigPaths(env).platformPath; await mkdir(dirname(dirname(target)), { recursive: true, mode: 0o700 }); await symlink(dirname(configPath), dirname(target)); clearConfigCache(); },
    tree: async () => { const out: string[] = []; for (const row of await readdir(base, { recursive: true, withFileTypes: true })) { const path = join(row.parentPath, row.name); out.push(`${path} ${row.isFile() ? (await readFile(path)).toString('base64') : ''}`); } return out.sort(); },
    ledger, policyPath: productResourcePath(layout, 'policy'), save: () => copyFile(ledger, before), restore: async () => { await copyFile(before, ledger); clearConfigCache(); },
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

it('a stop before the mode keeps the key and does only the rest; a key file no record names is told, never used and never deleted', async () => {
  const f = await fixture(), cards = f.use(); await f.save();
  const { item } = await f.enrol('e1');
  expect(await cards.inspect()).toMatchObject({ status: 'needed', signer: { state: 'active', keyId: item.keyId }, unregisteredKeys: false });
  await f.restore(); await f.age();
  expect(await cards.inspect()).toMatchObject({ signer: { state: 'none' }, unregisteredKeys: true });
  const done = await cards.apply(); expect(done).toMatchObject({ did: { key: true, mode: true }, state: { signer: { state: 'active' }, unregisteredKeys: true } });
  expect(done.state.signer.keyId).not.toBe(item.keyId); expect(await f.keys()).toHaveLength(2);
});

it('negative: the key of a scope taken out of the policy is not bound to another scope', async () => {
  const f = await fixture(); await f.scopes(['scope', 'eski']);
  const old = (await enrolConfiguredSigner(f.root, { schemaVersion: 1, scopeId: 'eski', commandId: 'e1', principal: f.aggregator, label: 'x' }, f.options, person)).item.keyId;
  expect(await f.use().inspect()).toMatchObject({ unregisteredKeys: false });
  await f.scopes(['scope']); await f.age();
  const done = await f.use().apply(); expect(done).toMatchObject({ did: { key: true }, state: { unregisteredKeys: true } });
  expect(done.state.signer.keyId).not.toBe(old); expect((await f.rows()).map(row => row.keyId)).not.toContain(old);
  // Whose it is cannot be proven, so a reader of this scope alone is not told which key it is.
  expect(JSON.stringify([done, await f.use().inspect()])).not.toContain(old);
});

it('--status writes nothing: no identity, membership, lock or database is made on an installation that has none yet', async () => {
  const f = await fixture(), before = await f.tree();
  expect(await f.use().inspect()).toMatchObject({ status: 'needed', permission: { enrol: true, mode: 'allow' } });
  expect(await f.tree()).toEqual(before);
});

it.each([['damaged', (path: string) => writeFile(path, 'x'.repeat(48))], ['open to others', (path: string) => chmod(path, 0o644)],
  ['another key under its name', (path: string) => writeFile(path, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'der' }))]] as const)('negative: a registered key whose file is %s does not count as signing', async (_name, spoil) => {
  const f = await fixture('on'), { item } = await f.enrol('e1'); expect(await f.use().inspect()).toMatchObject({ signer: { state: 'active' } });
  await spoil(join(f.signers, `${item.keyId}.p8`));
  expect(await f.use().inspect()).toMatchObject({ status: 'blocked', signer: { state: 'file-missing', keyId: item.keyId }, scopes: [{ scopeId: 'scope', signing: false }] });
});

it('one file for project and global settings is written as the global layer under its own permission', async () => {
  const f = await fixture(); await f.share(); const cards = f.use();
  await f.policy('deny', 'global'); expect(await cards.inspect()).toMatchObject({ status: 'blocked', layer: 'global', permission: { mode: 'deny' } });
  const g = await fixture(); await g.share();
  expect(await g.use().apply()).toMatchObject({ outcome: 'applied', did: { key: true, mode: true }, state: { layer: 'global', mode: 'shadow' } }); expect(await g.mode()).toBe('shadow');
});

it('negative: a revoked key is not listed as unregistered, half files and other identities stay as they are', async () => {
  const f = await fixture(), other = await f.enrol('m1', { issuer: 'local-os/mcp', subject: f.aggregator.subject }); await f.save();
  const { item } = await f.enrol('e1'); await f.revoke(item.keyId); await f.restore();
  await writeFile(join(f.signers, `${'a'.repeat(64)}.p8`), 'half', { mode: 0o600 });
  const done = await f.use().apply(), made = done.state.signer.keyId!;
  expect(done).toMatchObject({ did: { key: true }, state: { unregisteredKeys: true } }); expect([item.keyId, other.item.keyId, 'a'.repeat(64)]).not.toContain(made);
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
  expect(await managed.apply()).toMatchObject({ outcome: 'applied', did: { key: false, mode: true, restart: false }, state: { status: 'service-pending', keyWaits: true, service: { state: 'managed', command: expect.stringContaining('deckent.service') } } });
  expect(await f.use(running({}, 'other')).inspect()).toMatchObject({ status: 'service-pending', service: { state: 'other-build' } });
  expect([calls, await f.keys()]).toEqual([[], []]);
  const own = f.use(running());
  expect(await own.apply()).toMatchObject({ outcome: 'failed', failure: { code: 'RUNTIME_RESTART_STILL_STOPPING' }, did: { key: false, mode: false, restart: false }, state: { status: 'needed' } });
  const { restartConfigDigest } = await import('#engine/core/config/internal/restart-digest.js'), { loadConfig } = await import('#platform/index.js');
  fail = false; const current = restartConfigDigest(await loadConfig(f.root, { ...f.options, heal: false, force: true }) as unknown as Record<string, unknown>);
  const again = f.use(running({ restart: async (_root, _options, inspected) => { calls.push(inspected); digest = current; } }));
  expect(await again.apply()).toMatchObject({ outcome: 'applied', did: { key: true, mode: false, restart: true }, state: { status: 'waiting-first-result', service: { current: true } } });
  expect(calls).toEqual(['i1', 'i1']);
});

it('negative: a service still running with wider settings gets no key before it has the saved ones', async () => {
  const f = await fixture('on'), { restartConfigDigest } = await import('#engine/core/config/internal/restart-digest.js'), { loadConfig } = await import('#platform/index.js');
  const digest = async () => restartConfigDigest(await loadConfig(f.root, { ...f.options, heal: false, force: true }) as unknown as Record<string, unknown>); let runs = await digest();
  const config = JSON.parse(await readFile(f.configPath, 'utf8')) as object; await writeFile(f.configPath, JSON.stringify({ ...config, catalogEvolution: { mode: 'shadow' } })); clearConfigCache();
  const port: ScorecardServicePort = { ...stopped, describe: async () => ({ instanceId: 'i1', processId: 1, configDigest: runs, build: { sourceTreeSha256: 'own' } }), manager: async () => ({ manager: 'systemd', scope: 'user', unit: 'deckent.service' }) as never };
  expect(await f.use(port).inspect()).toMatchObject({ status: 'service-pending', keyWaits: true });
  expect(await f.use(port).apply()).toMatchObject({ did: { key: false } }); expect(await f.keys()).toEqual([]);
  const order: string[] = [], own = f.use({ ...port, manager: async () => null, restart: async () => { order.push(`restart:${(await f.keys()).length}`); runs = await digest(); } });
  expect(await own.apply()).toMatchObject({ did: { key: true, mode: false, restart: true }, state: { keyWaits: false } }); expect(order).toEqual(['restart:0']);
});

it('an organization approval for the setting: nothing is made while it waits; once allowed the next run applies the same request', async () => {
  const f = await fixture(), cards = f.use(); await f.policy('require-approval');
  expect(await cards.inspect()).toMatchObject({ status: 'needed', permission: { mode: 'require-approval' }, approval: null });
  const waiting = await cards.apply(); expect(waiting).toMatchObject({ outcome: 'approval-pending', did: { key: false, mode: false }, approvalId: expect.any(String), state: { approval: { state: 'pending' } } }); expect([await f.mode(), await f.keys()]).toEqual([undefined, []]);
  expect(await cards.apply()).toMatchObject({ outcome: 'approval-pending', approvalId: waiting.approvalId });
  await f.decide(waiting.approvalId!, 'allow');
  expect(await cards.apply()).toMatchObject({ outcome: 'applied', did: { key: true, mode: true }, state: { mode: 'shadow' } }); expect(await f.keys()).toHaveLength(1);
});

it.each(['project', 'global'] as const)('negative: an allowed approval covers one write; the same change after a full revert needs a new Yes and a new approval (%s layer)', async layer => {
  const f = await fixture(), cards = f.use(); if (layer === 'global') await f.share(); await f.policy('require-approval', layer); const original = await readFile(f.configPath);
  const first = await cards.apply(); await f.decide(first.approvalId!, 'allow'); const shown = await cards.inspect(); expect(shown).toMatchObject({ layer, approval: { state: 'allowed' } });
  expect(await cards.apply()).toMatchObject({ outcome: 'applied', did: { mode: true } });
  await writeFile(f.configPath, original); clearConfigCache();
  expect(await cards.apply(shown.previewDigest)).toMatchObject({ outcome: 'changed', did: { mode: false } });
  expect(await cards.inspect()).toMatchObject({ status: 'needed', approval: { approvalId: first.approvalId, state: 'used' } });
  const second = await cards.apply(); expect(second).toMatchObject({ outcome: 'approval-pending', did: { mode: false }, state: { mode: 'off', approval: { state: 'pending' } } }); expect(second.approvalId).not.toBe(first.approvalId); expect(await f.mode()).toBeUndefined();
  await f.decide(second.approvalId!, 'allow'); expect(await cards.apply()).toMatchObject({ outcome: 'applied', did: { mode: true } });
});

it('negative: an approval used by another run between this run\'s read and its write is not used again', async () => {
  const f = await fixture(), cards = f.use(); await f.policy('require-approval'); const original = await readFile(f.configPath);
  await f.decide((await cards.apply()).approvalId!, 'allow');
  const { previewDigest } = await cards.inspect();
  const { ConfigApplication } = await import('#engine/index.js'), submit = ConfigApplication.prototype.submit, spy = vi.spyOn(ConfigApplication.prototype, 'submit').mockImplementationOnce(async function (this: InstanceType<typeof ConfigApplication>, ...args) {
    expect(await cards.apply()).toMatchObject({ outcome: 'applied' }); await writeFile(f.configPath, original); clearConfigCache(); return submit.apply(this, args); });
  try { expect(await cards.apply(previewDigest)).toMatchObject({ outcome: 'changed', did: { mode: false }, state: { approval: { state: 'used' } } }); } finally { spy.mockRestore(); }
  expect(await f.mode()).toBeUndefined();
});

it('negative: a scope the service does not watch is its own obstacle: nothing is made, and adding it to the list clears it', async () => {
  const f = await fixture(), runtime = (scopeIds: string[]) => ({ scopeIds, pageSize: 8, maxConcurrentReconciliations: 1, pollIntervalMs: 1000, failureBackoffMs: 1000 }); await f.scopes(['scope', 'eski']);
  await f.settings(config => ({ ...config, reconciliationRuntime: runtime(['eski']) }));
  expect(await f.use().apply()).toMatchObject({ did: { key: false, mode: false, restart: false }, state: { status: 'scope-not-watched', scopes: [{ scopeId: 'eski' }] } }); expect([await f.keys(), await f.mode()]).toEqual([[], undefined]);
  // The way the card names: `deckent config set reconciliationRuntime.scopeIds '<whole list>' --scope scope`.
  await createConfiguredConfigApplication(f.root, f.options, undefined, person).set({ keyPath: 'reconciliationRuntime.scopeIds', value: ['eski', 'scope'], layer: 'project', principal: await resolveConfiguredConfigPrincipal(f.root, 'scope', f.options), scopeId: 'scope', commandId: 'watch' });
  expect(await f.use().apply()).toMatchObject({ did: { key: true, mode: true }, state: { status: 'service-stopped' } });
});

it('a refused approval is told and stays refused; only a Yes on the card that says so opens a new request', async () => {
  const f = await fixture(), cards = f.use(); await f.policy('require-approval');
  const first = await cards.apply(), shown = await cards.inspect(); await f.decide(first.approvalId!, 'deny');
  // The card shown before the refusal is no answer to it.
  expect(await cards.apply(shown.previewDigest)).toMatchObject({ outcome: 'changed', state: { status: 'needed', approval: { approvalId: first.approvalId, state: 'refused' } } });
  expect(await cards.inspect()).toMatchObject({ approval: { approvalId: first.approvalId, state: 'refused' } });
  const second = await cards.apply(); expect(second).toMatchObject({ outcome: 'approval-pending', did: { mode: false }, state: { approval: { approvalId: second.approvalId, state: 'pending' } } });
  expect(second.approvalId).not.toBe(first.approvalId); expect(await f.mode()).toBeUndefined();
});

it('an expired approval request, never decided or allowed too long ago, is told and a new Yes opens a new one', async () => {
  const f = await fixture(), cards = f.use(); await f.policy('require-approval'); const now = Date.now(), clock = vi.spyOn(Date, 'now');
  try {
    const first = await cards.apply(); clock.mockReturnValue(now + 30 * 86_400_000);
    expect(await cards.inspect()).toMatchObject({ status: 'needed', approval: { approvalId: first.approvalId, state: 'expired' } });
    const second = await cards.apply(); expect(second).toMatchObject({ outcome: 'approval-pending', state: { approval: { approvalId: second.approvalId, state: 'pending' } } }); expect(second.approvalId).not.toBe(first.approvalId);
    await f.decide(second.approvalId!, 'allow'); expect(await cards.inspect()).toMatchObject({ approval: { state: 'allowed' } });
    clock.mockReturnValue(now + 60 * 86_400_000); expect(await cards.inspect()).toMatchObject({ approval: { approvalId: second.approvalId, state: 'expired' } });
    const third = await cards.apply(); expect(third.outcome).toBe('approval-pending'); expect([first.approvalId, second.approvalId]).not.toContain(third.approvalId); expect(await f.mode()).toBeUndefined();
  } finally { clock.mockRestore(); }
});

it('negative: a policy that refuses the setting blocks before the key is made', async () => {
  const f = await fixture(), cards = f.use(); await f.policy('deny');
  expect(await cards.apply()).toMatchObject({ did: { key: false, mode: false }, state: { status: 'blocked', permission: { mode: 'deny' } } }); expect([await f.keys(), await f.mode()]).toEqual([[], undefined]);
});

it('setup reads only whether a pass exists, even with restricted output and an unreadable job', async () => {
  const f = await fixture('on'), { restartConfigDigest } = await import('#engine/core/config/internal/restart-digest.js'), { loadConfig } = await import('#platform/index.js');
  await f.enrol('e1');
  const configDigest = restartConfigDigest(await loadConfig(f.root, { ...f.options, heal: false, force: true }) as unknown as Record<string, unknown>);
  const cards = f.use({ ...stopped, describe: async () => ({ instanceId: 'i1', processId: 1, configDigest, build: { sourceTreeSha256: 'own' } }) });
  expect((await cards.inspect()).status).toBe('waiting-first-result');
  const value = metric({ task: 'x' }), bytes = encodeDeckentJson(value as never);
  const db = openSqliteLedger(f.ledger, { busyTimeoutMs: 1000, journalMode: 'delete', durability: 'full' });
  try {
    db.prepare("INSERT INTO run_receipts(scope_id,command_id,command,snapshot) VALUES('scope','p1',?,'{}')").run(JSON.stringify({ action: 'apply-task-evaluation', now: Date.now() - 3600000 }));
    db.prepare("INSERT INTO acceptance_metrics(scope_id,producer_command_id,run_id,task_id,attempt_id,outcome_kind,record) VALUES('scope','p1',?,'x',?,'task',?)")
      .run(value.identity.runId, value.identity.attemptId, encodeDeckentJson({ schemaVersion: 1, metric: value, digest: createHash('sha256').update(bytes).digest('hex') } as never));
  } finally { db.close(); }
  expect(await prepareConfiguredCatalogAggregation(f.root, f.options, 'on')!.run('scope')).not.toBeNull();
  const me = readLocalOsIdentity(), policy = JSON.parse(await readFile(f.policyPath, 'utf8')) as { restrictions: unknown[] };
  policy.restrictions.push({ id: 'private', actions: ['read-output'], scopes: ['scope'], principals: [{ issuer: me.issuer, subject: me.subject }], resource: { kind: 'attempt', ids: ['x-a1'] } });
  await writeFile(f.policyPath, JSON.stringify(policy)); clearConfigCache();
  expect.soft((await cards.inspect()).status).toBe('recording');
  const old = openSqliteLedger(f.ledger, { busyTimeoutMs: 1000, journalMode: 'delete', durability: 'full' });
  try { old.exec("INSERT INTO runs(scope_id,run_id,revision,snapshot,policy) VALUES('scope','ancient',1,'{}','{}')"); } finally { old.close(); }
  expect((await cards.inspect()).status).toBe('recording');
});
