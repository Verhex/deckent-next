import { chmod, link, mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { inspectFirstPackage, readFirstPackageText, installFirstPackage, trustFirstPackagePublisher } from '#composition/core/hub/index.js';
import { inspectConfiguredAgentSetupRights } from '#composition/core/agent-catalog/index.js';
import { openSqliteLedger } from '#adapters/core/sqlite-ledger/index.js';
import { openLocalIntegrityAuthority, readLocalOsIdentity, withMcpPrincipal } from '#adapters/index.js';
import { clearConfigCache, loadConfig, prepareProductFile, resolveProductLayout, withConfigWriteLock } from '#platform/index.js';
import { keylessProduct, signedFirstAgents } from '../../fixtures/first-agents.js';

// The configured path (config, policy file, integrity key, SQLite ledger, package cache) with the real sources and a throwaway key through the code-level test seam.
beforeEach(context => { if (process.platform === 'win32') context.skip('LOCAL_OS_PRINCIPAL_UNSUPPORTED: configured policy/integrity flows require a verified POSIX UID'); });
const roots: string[] = [];
afterEach(async () => { vi.unstubAllEnvs(); clearConfigCache(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const person = { attest: async () => true }, nobody = { attest: async () => false }, code = (value: string) => expect.objectContaining({ code: value });
async function fixture(actions = ['inspect', 'import', 'define']) {
  const root = await mkdtemp(join(tmpdir(), 'dn-first-agents-')); roots.push(root);
  const project = join(root, 'project'), data = join(root, 'data'), home = join(root, 'home'), sqlite = { busyTimeoutMs: 1000, journalMode: 'delete' as const, durability: 'full' as const };
  await Promise.all([mkdir(join(project, '.deckent'), { recursive: true, mode: 0o700 }), mkdir(data, { mode: 0o700 }), mkdir(home, { mode: 0o700 })]);
  await writeFile(join(project, '.deckent/config.json'), JSON.stringify({ layout: { root: data }, storage: { driver: 'sqlite', sqlite } }), { mode: 0o600 });
  const ledger = await prepareProductFile(resolveProductLayout({ projectRoot: project, root: data }), 'ledger', ['-wal', '-shm', '-journal']); openSqliteLedger(ledger, sqlite).close();
  await openLocalIntegrityAuthority(resolveProductLayout({ projectRoot: project, root: data }), (await loadConfig(project, { env: { HOME: home } })).approvals.keyFile, true); // the installation makes it
  const { issuer, subject } = readLocalOsIdentity(), grant = (id: string, kind: string, allowed: string[]) => ({ id, effect: 'allow', actions: allowed, scopes: ['scope'], principals: [{ issuer, subject }], resource: { kind, ids: 'all' } });
  await writeFile(join(data, 'policy.json'), JSON.stringify({ schemaVersion: 1, revision: 'first-agents', restrictions: [], grants: [grant('catalog', 'agent-catalog', actions), grant('signers', 'skill-signer', ['inspect', 'add'])] }), { mode: 0o600 });
  const signed = await signedFirstAgents(), ports = { product: signed.product, readPackage: async () => signed.bytes }, options = { env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH ?? '/usr/bin:/bin' } };
  const inspect = () => inspectFirstPackage(project, 'scope', options, ports), command = async (commandId: string) => ({ scopeId: 'scope', commandId, previewDigest: (await inspect()).previewDigest! });
  const skills = () => { const db = new DatabaseSync(ledger, { readOnly: true }); try { return Number(db.prepare('SELECT count(*) AS n FROM skill_definitions').get()!.n); } finally { db.close(); } };
  return { data, project, options, ports, inspect, command, skills };
}
it('a build without a publisher key offers nothing, and no environment value or option brings a key', async () => {
  const f = await fixture(); vi.stubEnv('DECKENT_AGENT_PACKAGE_PUBLIC_KEY', f.ports.product.publisher!.publicKey);
  const options = { ...f.options, product: f.ports.product, readPackage: f.ports.readPackage }, command = { scopeId: 'scope', commandId: 'c', previewDigest: 'a'.repeat(64) }, build = { product: keylessProduct };
  expect((await inspectFirstPackage(f.project, 'scope', options, build)).state).toBe('unavailable');
  expect((await trustFirstPackagePublisher(f.project, command, options, person, build)).state).toBe('unavailable'); expect((await installFirstPackage(f.project, command, options, person, build)).state).toBe('unavailable');
});
it('a person trusts and installs; without the person, or over MCP, both are refused', async () => {
  const f = await fixture(), trust = await f.command('trust');
  for (const decide of [trustFirstPackagePublisher, installFirstPackage]) {
    await expect(decide(f.project, trust, f.options, nobody, f.ports)).rejects.toThrow(code('AUTHORITY_WITNESS_REQUIRED'));
    await expect(withMcpPrincipal(() => decide(f.project, trust, f.options, person, f.ports))).rejects.toThrow(code('AUTHORITY_WITNESS_REQUIRED'));
  }
  expect((await f.inspect()).state).toBe('untrusted');
  expect((await trustFirstPackagePublisher(f.project, trust, f.options, person, f.ports)).state).toBe('ready');
  const installed = await installFirstPackage(f.project, await f.command('install'), f.options, person, f.ports);
  expect(installed).toMatchObject({ state: 'installed', conflicts: [] }); expect(installed.members.find(row => row.id === 'deckent-author')!.workClasses).toEqual(['feature', 'small']); expect(f.skills()).toBe(3);
  // The configured storage, not a stand-in: a healthy copy is `present`, a lost one is put back by the same person's card.
  expect(await f.inspect()).toMatchObject({ state: 'installed', storedCopy: 'present', previewDigest: null });
  const kept = (await readdir(f.data, { recursive: true })).filter(name => /(^|\/)[a-f0-9]{64}\/[a-f0-9]{64}$/u.test(name)); expect(kept).toHaveLength(1); await unlink(join(f.data, kept[0]!));
  expect(await f.inspect()).toMatchObject({ state: 'installed', storedCopy: 'damaged' }); const repair = await f.command('repair');
  await expect(installFirstPackage(f.project, repair, f.options, nobody, f.ports)).rejects.toThrow(code('AUTHORITY_WITNESS_REQUIRED')); expect(await f.inspect()).toMatchObject({ storedCopy: 'damaged' });
  expect(await installFirstPackage(f.project, repair, f.options, person, f.ports)).toMatchObject({ state: 'installed', storedCopy: 'present' }); expect(f.skills()).toBe(3);
  // The same copy open to others: no card is offered and the one file to close is named; with a second name its permission is no longer all that is wrong.
  await chmod(join(f.data, kept[0]!), 0o644); expect(await f.inspect()).toMatchObject({ state: 'installed', storedCopy: 'unsafe', copyFix: { path: join(f.data, kept[0]!), mode: '600' }, previewDigest: null });
  await link(join(f.data, kept[0]!), join(f.data, 'outside')); const linked = await f.inspect(); expect(linked).toMatchObject({ storedCopy: 'unsafe', previewDigest: null }); expect(linked).not.toHaveProperty('copyFix');
});
it('a package store held by another command is told as busy, never as an error or as damage', async () => {
  const f = await fixture(); await trustFirstPackagePublisher(f.project, await f.command('trust'), f.options, person, f.ports); await installFirstPackage(f.project, await f.command('install'), f.options, person, f.ports);
  const cache = (await readdir(f.data, { recursive: true })).find(name => name.endsWith('hub-cache'))!;
  await withConfigWriteLock(join(f.data, cache, 'capacity'), async () => { expect(await f.inspect()).toMatchObject({ state: 'installed', storedCopy: 'busy', previewDigest: null }); });
  expect(await f.inspect()).toMatchObject({ storedCopy: 'present' });
}, 30_000);
it('a policy that lets the person import but not define installs nothing', async () => {
  const f = await fixture(['inspect', 'import']); await trustFirstPackagePublisher(f.project, await f.command('trust'), f.options, person, f.ports);
  await expect(installFirstPackage(f.project, await f.command('install'), f.options, person, f.ports)).rejects.toThrow(code('POLICY_DENIED')); expect(f.skills()).toBe(0); expect((await f.inspect()).state).toBe('ready');
});
it('the purposes of the members are catalog text in both languages', async () => {
  const f = await fixture(), keys = (await f.inspect()).members.map(row => row.purposeKey); expect(keys).toHaveLength(6);
  for (const locale of ['en', 'tr']) expect(Object.keys(JSON.parse(await readFile(`src/platform/core/i18n/locales/${locale}/agents.json`, 'utf8')) as object)).toEqual(expect.arrayContaining(keys));
});
it('before a card: the signed texts are the ones an install writes, and the rights are the policy\'s answer', async () => {
  const f = await fixture(['inspect', 'import']), rows = await readFirstPackageText(f.project, 'scope', f.options, f.ports); expect(rows).toHaveLength(6);
  expect(rows.every(row => row.text.length > 40)).toBe(true); expect(rows.find(row => row.id === 'deckent-author')?.kind).toBe('agent');
  expect(await readFirstPackageText(f.project, 'scope', f.options)).toEqual([]); // this build's own record offers nothing
  expect(await inspectConfiguredAgentSetupRights(f.project, 'scope', f.options)).toEqual({ trust: true, install: false });
  const full = await fixture(); expect(await inspectConfiguredAgentSetupRights(full.project, 'scope', full.options)).toEqual({ trust: true, install: true });
});
