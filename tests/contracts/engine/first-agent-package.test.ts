import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { TaskGraph } from '#domain/index.js';
import { catalogBuiltinUpstream } from '#adapters/core/agent-catalog-store/index.js';
import { AgentCatalogApplication, configuredWorkClassIds, firstWorkClassId, selectTaskAgents } from '#engine/core/agent-catalog/index.js';
import { FIRST_AGENT_PACKAGE, builtinAgentPackageSchema, builtinPackageState, decodeHubBundle, encodeHubBundle, selectedHubSkillFiles } from '#engine/core/hub-client/index.js';
import { ai, count, person } from '../../fixtures/hub-client.js';
import { firstAgents, signedFirstAgents, throwawaySigner } from '../../fixtures/first-agents.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
const setup = async (extra: Parameters<typeof firstAgents>[0] = {}) => { const f = await firstAgents(extra); roots.push(f.root); return f; };
const code = (value: string) => expect.objectContaining({ code: value });
const rows = (path: string) => Object.fromEntries(['skill_definitions', 'agent_definitions', 'builtin_package_installs', 'audit_events'].map(table => [table, count(path, table)]));
const graph = (...classes: (string | undefined)[]): TaskGraph => ({ schemaVersion: 4, revision: 1, criterionDefinitions: [], tasks: classes.map((workClass, index) => ({ id: `t${index}`, kind: 'coding',
  ...(workClass ? { workClass } : {}), dependencies: [], acceptanceCriteria: ['exit'], workInput: { schemaVersion: 2, task: 'Correct the order.', scope: { paths: [] }, acceptance: 'Order corrected.' } })) });

describe('what this build offers', () => {
  it('has no publisher key: unavailable, and neither an inspection nor a decision opens the ledger', async () => {
    const f = await setup(), app = f.at({ product: FIRST_AGENT_PACKAGE, openStore: async () => { throw new Error('ledger opened'); } }), command = await f.command('c');
    const unavailable = { schemaVersion: 1, scopeId: 's', state: 'unavailable', package: null, members: [], conflicts: [], previewDigest: null };
    expect([await app.inspect('s'), await app.trust(command), await app.install(command)]).toEqual([unavailable, unavailable, unavailable]);
  });
  it('a record with a key but no digest, or a digest but no key, is not a record', async () => {
    const { product } = await signedFirstAgents();
    for (const half of [{ publisher: null }, { manifestDigest: null }]) expect(builtinAgentPackageSchema.safeParse({ ...product, ...half }).success).toBe(false);
  });
  it('says one state, in one order', () => {
    const all = { offered: true, verified: true, revoked: false, installed: false, conflicts: 0, trusted: true };
    expect([{ ...all, offered: false, verified: false }, { ...all, verified: false, revoked: true }, { ...all, revoked: true, installed: true }, { ...all, installed: true, conflicts: 1 }, { ...all, conflicts: 1, trusted: false },
      { ...all, trusted: false }, all].map(builtinPackageState)).toEqual(['unavailable', 'invalid', 'revoked', 'installed', 'conflict', 'untrusted', 'ready']);
  });
  it('a missing, altered, otherwise signed or unexpected package is invalid and cannot be trusted or installed', async () => {
    const f = await setup(), bundle = decodeHubBundle(f.signed.bytes), other = await signedFirstAgents(), command = await f.command('c');
    const altered = { ...bundle, files: bundle.files.map((file, index) => index ? file : { ...file, bytes: Buffer.from(Buffer.from(file.bytes).toString().replace('e', 'a')) }) };
    const unsigned = { ...bundle, envelope: { ...bundle.envelope, signatures: [{ ...bundle.envelope.signatures[0]!, value: Buffer.alloc(64).toString('base64') }] } };
    const cases = [f.at({ readPackage: async () => null }), f.at({ readPackage: async () => Buffer.from('{}') }), f.at({ readPackage: async () => other.bytes }), f.at({ product: { ...f.signed.product, publisher: other.product.publisher } }),
      f.at({ readPackage: async () => Buffer.from(JSON.stringify(altered)) }), f.at({ readPackage: async () => encodeHubBundle(unsigned) }), f.at({ product: { ...f.signed.product, members: f.signed.product.members.slice(1) } })];
    for (const app of cases) for (const state of [await app.inspect('s'), await app.trust(command), await app.install(command)]) expect(state).toMatchObject({ state: 'invalid', members: [], previewDigest: null });
    expect(rows(f.path)).toMatchObject({ skill_definitions: 0, agent_definitions: 0, builtin_package_installs: 0 });
  });
});

describe('trust, then one install', () => {
  it('needs the person\'s trust first; then installs three skills and the author as a candidate, without a Hub record, and its first job really gets the skill file', async () => {
    const f = await setup(), before = await f.app.inspect('s');
    expect(before).toMatchObject({ state: 'untrusted', package: { id: 'deckent/first-agents', version: '1.0.0', publisher: { name: 'Test publisher', keyId: f.signed.keyId } }, conflicts: [] });
    expect(before.members.map(row => [row.id, row.availability, row.workClasses])).toEqual([['bounded-work', 'ready', []], ['independent-review', 'ready', []], ['outcome-walk', 'ready', []],
      ['deckent-author', 'ready', ['feature', 'small']], ['deckent-reviewer', 'waits-reviewer-step', []], ['deckent-walker', 'waits-walker-step', []]]);
    const empty = rows(f.path);
    expect(await f.app.install(await f.command('early'))).toMatchObject({ state: 'untrusted' }); expect(rows(f.path)).toEqual(empty);
    const ready = await f.trust(); expect(ready.state).toBe('ready'); expect(ready.previewDigest).not.toBe(before.previewDigest);
    expect((await f.app.install(await f.command('install'))).state).toBe('installed');
    expect(rows(f.path)).toMatchObject({ skill_definitions: 3, agent_definitions: 1, builtin_package_installs: 1 });
    for (const table of ['hub_sources', 'hub_installs', 'hub_client_receipts']) expect(count(f.path, table)).toBe(0);
    const store = await f.deps.openStore('read');
    try {
      const [receipt] = await store.builtinInstalls('s');
      expect(receipt).toMatchObject({ installedBy: { issuer: person.issuer, subject: person.subject }, commandId: 'install', manifestDigest: f.signed.product.manifestDigest,
        waiting: [{ agentId: 'deckent-reviewer', availability: 'waits-reviewer-step' }, { agentId: 'deckent-walker', availability: 'waits-walker-step' }] });
      expect(await store.retainedArtifacts()).toEqual([receipt!.bundle]);
      const selected = await selectTaskAgents(graph(undefined, 'small'), undefined, 's', store);
      expect([...selected.values()].map(row => [row.seal.agentId, row.seal.workClass, row.seal.standing])).toEqual([['deckent-author', 'feature', 'candidate'], ['deckent-author', 'small', 'candidate']]);
      const files = await selectedHubSkillFiles(store, f.deps.artifacts, 's', selected.get('t0')!.seal);
      expect(files.map(file => file.path)).toEqual(['bounded-work/1/bounded-work/SKILL.md']); expect(Buffer.from(files[0]!.bytes).toString()).toContain('# Bounded work');
      expect(await store.skillBundle('other', 'bounded-work', 1, files[0]!.digest)).toBeNull();
    } finally { store.close(); }
  });
  it('leaves nothing behind when the last write fails', async () => {
    const f = await setup(); await f.trust(); const before = rows(f.path);
    const app = f.at({ openStore: async access => Object.assign(await f.deps.openStore(access), { saveBuiltinInstall: async () => { throw new Error('disk full'); } }) });
    await expect(app.install(await f.command('install'))).rejects.toThrow('disk full');
    expect(rows(f.path)).toEqual(before); expect((await f.app.inspect('s')).state).toBe('ready');
  });
  it('the same command answers the same and writes once; the same command with other content is refused; a second command finds it installed', async () => {
    const f = await setup(); await f.trust(); const command = await f.command('install'), done = await f.app.install(command), after = rows(f.path);
    expect(await f.app.install(command)).toEqual(done);
    await expect(f.app.install({ ...command, previewDigest: 'a'.repeat(64) })).rejects.toThrow(code('HUB_INSTALL_CONFLICT'));
    expect((await f.app.install({ ...command, commandId: 'again' })).state).toBe('installed'); expect((await f.app.trust({ ...command, commandId: 'trust-again' })).state).toBe('installed');
    expect(rows(f.path)).toEqual(after);
  });
  it('two installs at once leave one package', async () => {
    const f = await setup(); await f.trust(); const a = await f.command('a'), ends = await Promise.allSettled([f.app.install(a), f.app.install({ ...a, commandId: 'b' })]);
    expect(ends.filter(end => end.status === 'fulfilled' && end.value.state === 'installed').length).toBeGreaterThanOrEqual(1);
    expect(rows(f.path)).toMatchObject({ skill_definitions: 3, agent_definitions: 1, builtin_package_installs: 1 }); expect((await f.app.inspect('s')).state).toBe('installed');
  });
});

describe('what stops it', () => {
  it('AI principals decide nothing, a card that no longer holds is refused, and a policy refusal writes nothing', async () => {
    const f = await setup(), trust = await f.command('trust'); f.as(ai);
    await expect(f.app.trust(trust)).rejects.toThrow(code('HUB_AUTHORITY_REFUSED')); await expect(f.app.install(trust)).rejects.toThrow(code('HUB_AUTHORITY_REFUSED')); f.as(person);
    await expect(f.app.trust({ ...trust, previewDigest: 'b'.repeat(64) })).rejects.toThrow(code('HUB_INSTALL_CONFLICT')); expect((await f.app.inspect('s')).state).toBe('untrusted');
    await f.trust(); await expect(f.app.install({ ...trust, commandId: 'install' })).rejects.toThrow(code('HUB_INSTALL_CONFLICT'));
    const before = rows(f.path), denied = f.at({ catalog: { ...f.catalog, authorize: async (action: string) => { if (action === 'define') throw new Error('denied'); return { revision: 'p', ruleId: 'r' }; } } });
    await expect(denied.install(await f.command('install'))).rejects.toThrow('denied'); expect(rows(f.path)).toEqual(before);
  });
  it('a person\'s own agent or skill with the same name is named and kept', async () => {
    const f = await setup(); await f.trust(); const ready = await f.command('install'), own = new AgentCatalogApplication(f.catalog);
    await own.defineSkill({ schemaVersion: 1, scopeId: 's', commandId: 'mine', skillId: 'outcome-walk', expectedRevision: null, content: { name: 'Mine', text: 'My own.' } });
    await own.defineAgent({ schemaVersion: 1, scopeId: 's', commandId: 'my-agent', agentId: 'deckent-author', expectedRevision: null, content: { name: 'Mine', persona: 'My own.', workClasses: ['small'], skills: [], parentAgentId: null } });
    const before = rows(f.path);
    expect(await f.app.install(ready)).toMatchObject({ state: 'conflict', conflicts: ['skill/outcome-walk', 'agent/deckent-author'], previewDigest: null }); expect(rows(f.path)).toEqual(before);
  });
  it('binds the class of the installation\'s own first work kind, and an unknown class is named, not guessed', async () => {
    const f = await setup(), catalog = { ...f.catalog, workClassIds: async () => ['small', 'bookkeeping'] };
    expect(await f.at({ catalog, firstWorkClass: async () => null }).inspect('s')).toMatchObject({ state: 'conflict', conflicts: ['work-class/feature'] });
    expect(await f.at({ catalog, firstWorkClass: async () => 'orders' }).inspect('s')).toMatchObject({ state: 'conflict', conflicts: ['work-class/orders'] });
    const app = f.at({ catalog, firstWorkClass: async () => 'bookkeeping' }), command = async (commandId: string) => ({ scopeId: 's', commandId, previewDigest: (await app.inspect('s')).previewDigest });
    await app.trust(await command('trust')); await app.install(await command('install'));
    expect((await app.inspect('s')).members.find(row => row.id === 'deckent-author')!.workClasses).toEqual(['bookkeeping', 'small']);
  });
  it('a withdrawn trust closes the package and new selection; the frozen job keeps its files, and the same key is not trusted again', async () => {
    const f = await setup(); await f.trust(); await f.app.install(await f.command('install'));
    const store = await f.deps.openStore('read');
    try {
      const pick = () => selectTaskAgents(graph(undefined), undefined, 's', store), { seal } = (await pick()).get('t0')!;
      await f.signers.revoke({ schemaVersion: 1, scopeId: 's', commandId: 'revoke', keyId: f.signed.keyId });
      const command = await f.command('again'); expect(await f.app.inspect('s')).toMatchObject({ state: 'revoked', previewDigest: null });
      expect((await f.app.trust(command)).state).toBe('revoked'); expect((await f.app.install(command)).state).toBe('revoked');
      expect((await pick()).size).toBe(0); expect(await store.upstream('s', 'agent', 'deckent-author', 1)).toBe('withdrawn');
      expect(await selectedHubSkillFiles(store, f.deps.artifacts, 's', seal)).toHaveLength(1);
    } finally { store.close(); }
  });
  it('a later release withdraws a key or a version: no install, and installed rows leave selection', async () => {
    const f = await setup(); await f.trust(); const command = await f.command('install'), lists = [{ keyIds: [f.signed.keyId], packages: [] }, { keyIds: [], packages: ['deckent/first-agents@1.0.0'] }];
    for (const revoked of lists) expect((await f.at({ product: { ...f.signed.product, revoked } }).install(command)).state).toBe('revoked');
    await f.app.install(command); const db = new DatabaseSync(f.path, { readOnly: true });
    try {
      const open = (value: unknown) => (JSON.parse(String(value)) as { value: unknown }).value, upstream = (revoked: typeof lists[number] | undefined, id = 'deckent-author') => catalogBuiltinUpstream(db, open, 's', 'agent', id, 1, [], revoked);
      expect([...lists, undefined].map(list => upstream(list))).toEqual(['revoked', 'revoked', 'clear']); expect(upstream(lists[0], 'someone-else')).toBe('clear');
    } finally { db.close(); }
  });
  it('an older build refuses to install over a newer package, and a newer one names the installed version', async () => {
    const f = await setup(), root = await mkdtemp(join(tmpdir(), 'dn-first-agents-')), sources = 'assets/agent-catalog/first-agents', record = 'src/engine/core/hub-client/internal/first-agents.json'; roots.push(root);
    await cp(sources, join(root, sources), { recursive: true }); await mkdir(dirname(join(root, record)), { recursive: true });
    for (const path of [`${sources}/source.json`, record]) await writeFile(join(root, path), (await readFile(path, 'utf8')).replaceAll('"version": "1.0.0"', '"version": "1.1.0"'));
    const next = await signedFirstAgents(f.signed.signer, root), newer = f.at({ product: { ...next.product, version: '1.1.0' }, readPackage: async () => next.bytes });
    await f.trust(); const old = await f.command('old');
    await newer.install({ scopeId: 's', commandId: 'new', previewDigest: (await newer.inspect('s')).previewDigest }); const before = rows(f.path);
    await expect(f.app.install(old)).rejects.toThrow(code('HUB_DOWNGRADE_REFUSED')); expect(rows(f.path)).toEqual(before);
    expect(await f.app.inspect('s')).toMatchObject({ state: 'conflict', conflicts: expect.arrayContaining(['package/deckent/first-agents@1.1.0']) });
  });
});

it('the first work kind decides the first class an example shows', () => {
  expect(firstWorkClassId(undefined)).toBe('feature'); expect(configuredWorkClassIds(undefined)[0]).toBe('feature');
  expect(firstWorkClassId({ broken: true })).toBeNull(); expect(configuredWorkClassIds({ broken: true })).toContain('small');
});
it('two runs never share a publisher key', () => { expect(throwawaySigner().keyId).not.toBe(throwawaySigner().keyId); });
